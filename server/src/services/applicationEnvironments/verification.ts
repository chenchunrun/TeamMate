import { createConnection } from 'net';
import { k8sService } from '../k8s';
import { K8sContext } from '../k8s/context';
import { store } from '../store';
import { runtimeConfig } from '../../config/platform';
import type { Deployment, K8sServiceSummary } from '../../types';
import type { ApplicationEnvironment, EnvironmentVersion } from '../operations/types';
import type { UatApplicationConfig } from './manifests';

export interface UatVerificationCheck {
  type: 'deployment' | 'service' | 'pvc' | 'job' | 'http' | 'tcp' | 'port-stability';
  name: string;
  status: 'passed' | 'failed';
  detail: string;
}

export interface UatVerificationReport {
  passed: boolean;
  checks: UatVerificationCheck[];
}

export interface UatVerificationDependencies {
  listDeployments: () => Promise<Deployment[]>;
  listServices: (namespace: string) => Promise<K8sServiceSummary[]>;
  readPersistentVolumeClaim: (namespace: string, name: string) => Promise<{ status?: { phase?: string } }>;
  readJob: (namespace: string, name: string) => Promise<{ status?: { succeeded?: number } }>;
  probeHttp: (url: string) => Promise<{ ok: boolean; detail: string }>;
  probeTcp: (host: string, port: number) => Promise<{ ok: boolean; detail: string }>;
}

const ctx = new K8sContext();

async function fetchStatus(url: string): Promise<{ status: number }> {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { 'User-Agent': 'teamwork-uat-verifier/1.0' },
  });
  await response.body?.cancel();
  return { status: response.status };
}

async function defaultProbeHttp(url: string): Promise<{ ok: boolean; detail: string }> {
  if (ctx.mode === 'mock' || !ctx.coreApi) {
    return { ok: true, detail: 'mock 模式跳过真实网络探测' };
  }
  try {
    const result = await fetchStatus(url);
    const expected = 200;
    if (result.status === expected) {
      return { ok: true, detail: `HTTP ${result.status}` };
    }
    return { ok: false, detail: `HTTP ${result.status}，期望 ${expected}` };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : 'HTTP 探测失败' };
  }
}

async function defaultProbeTcp(host: string, port: number): Promise<{ ok: boolean; detail: string }> {
  if (ctx.mode === 'mock' || !ctx.coreApi) {
    return { ok: true, detail: 'mock 模式跳过真实网络探测' };
  }
  return new Promise((resolve) => {
    const socket = createConnection({ host, port, timeout: 5000 });
    socket.once('connect', () => {
      socket.end();
      resolve({ ok: true, detail: 'TCP 已连接' });
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve({ ok: false, detail: 'TCP 探测超时' });
    });
    socket.once('error', (error) => {
      resolve({ ok: false, detail: error instanceof Error ? error.message : 'TCP 连接失败' });
    });
  });
}

const defaultDependencies: UatVerificationDependencies = {
  listDeployments: () => k8sService.listDeployments(),
  listServices: (namespace) => k8sService.listServices(namespace),
  readPersistentVolumeClaim: async (namespace, name) => {
    if (ctx.mode === 'mock' || !ctx.coreApi) {
      return { status: { phase: 'Bound' } };
    }
    return ctx.coreApi.readNamespacedPersistentVolumeClaim({ namespace, name });
  },
  readJob: async (namespace, name) => {
    if (ctx.mode === 'mock' || !ctx.batchApi) {
      return { status: { succeeded: 1 } };
    }
    return ctx.batchApi.readNamespacedJob({ namespace, name });
  },
  probeHttp: defaultProbeHttp,
  probeTcp: defaultProbeTcp,
};

function joinPath(path: unknown): string {
  const value = typeof path === 'string' && path.startsWith('/') ? path : `/${String(path || '')}`;
  return value === '//' ? '/' : value;
}

export async function verifyUatVersion(
  environment: ApplicationEnvironment,
  _version: EnvironmentVersion,
  config: UatApplicationConfig,
  previousVersion?: EnvironmentVersion,
  dependencies: UatVerificationDependencies = defaultDependencies,
  candidate = false
): Promise<UatVerificationReport> {
  const deploymentName = candidate ? `${environment.name}-candidate` : environment.name;
  const serviceName = deploymentName;
  const namespace = environment.namespace || 'default';
  const checks: UatVerificationCheck[] = [];

  const [deployments, services] = await Promise.all([
    dependencies.listDeployments(),
    dependencies.listServices(namespace),
  ]);

  const deployment = deployments.find((item) => item.name === deploymentName && item.namespace === namespace);
  const ready = Boolean(
    deployment && deployment.status === 'running' && deployment.replicas > 0 && deployment.availableReplicas >= deployment.replicas
  );
  checks.push({
    type: 'deployment',
    name: deploymentName,
    status: ready ? 'passed' : 'failed',
    detail: deployment
      ? `状态 ${deployment.status}，就绪副本 ${deployment.availableReplicas}/${deployment.replicas}`
      : 'Deployment 不存在',
  });
  if (!ready) {
    return { passed: false, checks };
  }

  const service = services.find((item) => item.name === serviceName && item.namespace === namespace);
  const servicePort = service?.ports[0]?.servicePort || config.port;
  const host = service?.clusterIP || `uat-${environment.projectId?.slice(0, 8)}.${runtimeConfig.ingressDomain}`;
  checks.push({
    type: 'service',
    name: serviceName,
    status: service && service.ports.length ? 'passed' : 'failed',
    detail: service ? `Service 端口 ${service.ports.map((port) => String(port.servicePort)).join(', ')}` : 'Service 不存在',
  });
  if (!service || !service.ports.length) {
    return { passed: false, checks };
  }

  if (config.persistence?.enabled && config.persistence.pvcName) {
    try {
      const pvc = await dependencies.readPersistentVolumeClaim(namespace, config.persistence.pvcName);
      const bound = pvc.status?.phase === 'Bound';
      checks.push({
        type: 'pvc',
        name: config.persistence.pvcName,
        status: bound ? 'passed' : 'failed',
        detail: `PVC phase=${pvc.status?.phase || 'Unknown'}`,
      });
    } catch (error) {
      checks.push({
        type: 'pvc',
        name: config.persistence.pvcName,
        status: 'failed',
        detail: error instanceof Error ? error.message : 'PVC 读取失败',
      });
    }
  }

  if (config.initJob) {
    try {
      const job = await dependencies.readJob(namespace, config.initJob.name);
      const completed = Number(job.status?.succeeded || 0) > 0;
      checks.push({
        type: 'job',
        name: config.initJob.name,
        status: completed ? 'passed' : 'failed',
        detail: `Job succeeded=${job.status?.succeeded || 0}`,
      });
    } catch (error) {
      checks.push({
        type: 'job',
        name: config.initJob.name,
        status: 'failed',
        detail: error instanceof Error ? error.message : 'Job 读取失败',
      });
    }
  }

  const previousConfig = previousVersion?.target?.config as { port?: number } | undefined;
  if (previousConfig && previousConfig.port !== undefined && previousConfig.port !== config.port) {
    checks.push({
      type: 'port-stability',
      name: serviceName,
      status: 'failed',
      detail: `固定 UAT 服务端口不可变更：先前 ${previousConfig.port}，当前 ${config.port}`,
    });
  } else if (config.protocol === 'http') {
    const url = `http://${host}:${servicePort}${joinPath(config.healthPath)}`;
    const result = await dependencies.probeHttp(url);
    checks.push({ type: 'http', name: serviceName, status: result.ok ? 'passed' : 'failed', detail: result.detail });
  } else if (config.protocol === 'tcp') {
    const result = await dependencies.probeTcp(host, servicePort);
    checks.push({ type: 'tcp', name: serviceName, status: result.ok ? 'passed' : 'failed', detail: result.detail });
  }

  return {
    passed: checks.every((check) => check.status === 'passed'),
    checks,
  };
}

export function extractVersionConfig(version: EnvironmentVersion): UatApplicationConfig | undefined {
  const stored = version.target?.config as UatApplicationConfig | undefined;
  return stored;
}
