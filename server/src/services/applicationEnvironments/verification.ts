import { createConnection } from 'net';
import { k8sService } from '../k8s';
import { K8sContext } from '../k8s/context';
import { fetchThroughPortForward, withServicePortForward } from '../k8s/portForwardProbe';
import type { PortForwardTarget } from '../k8s/portForwardProbe';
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
  /** `portForward` is given when the target is a Service only the API server can reach. */
  probeHttp: (input: { url: string; portForward?: PortForwardTarget }) => Promise<{ ok: boolean; detail: string }>;
  probeTcp: (input: { host: string; port: number; portForward?: PortForwardTarget }) => Promise<{ ok: boolean; detail: string }>;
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

function connectTcp(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port, timeout: 5000 });
    socket.once('connect', () => {
      socket.end();
      resolve();
    });
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('TCP 探测超时'));
    });
    socket.once('error', reject);
  });
}

const kubeconfig = () => process.env.KUBECONFIG;

/**
 * Both probes go through the API server when the backend holds a kubeconfig —
 * it runs outside the cluster and cannot reach a Service address — and to the
 * address itself otherwise.
 */
export function uatHttpProbe(dependencies: {
  kubeconfig: () => string | undefined;
  forward: typeof fetchThroughPortForward;
  fetchStatus: (url: string) => Promise<{ status: number }>;
}): (input: { url: string; portForward?: PortForwardTarget }) => Promise<{ ok: boolean; detail: string }> {
  return async (input) => {
    try {
      const result = input.portForward && dependencies.kubeconfig()
        ? await dependencies.forward(input.url, input.portForward, dependencies.fetchStatus)
        : await dependencies.fetchStatus(input.url);
      const expected = 200;
      if (result.status === expected) {
        return { ok: true, detail: `HTTP ${result.status}` };
      }
      return { ok: false, detail: `HTTP ${result.status}，期望 ${expected}` };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : 'HTTP 探测失败' };
    }
  };
}

export function uatTcpProbe(dependencies: {
  kubeconfig: () => string | undefined;
  forward: (target: PortForwardTarget, use: (localPort: number) => Promise<void>) => Promise<void>;
  connect: (host: string, port: number) => Promise<void>;
}): (input: { host: string; port: number; portForward?: PortForwardTarget }) => Promise<{ ok: boolean; detail: string }> {
  return async (input) => {
    try {
      if (input.portForward && dependencies.kubeconfig()) {
        await dependencies.forward(input.portForward, (localPort) => dependencies.connect('127.0.0.1', localPort));
      } else {
        await dependencies.connect(input.host, input.port);
      }
      return { ok: true, detail: 'TCP 已连接' };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : 'TCP 连接失败' };
    }
  };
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
  probeHttp: async (input) => {
    if (ctx.mode === 'mock' || !ctx.coreApi) return { ok: true, detail: 'mock 模式跳过真实网络探测' };
    return uatHttpProbe({ kubeconfig, forward: fetchThroughPortForward, fetchStatus })(input);
  },
  probeTcp: async (input) => {
    if (ctx.mode === 'mock' || !ctx.coreApi) return { ok: true, detail: 'mock 模式跳过真实网络探测' };
    return uatTcpProbe({ kubeconfig, forward: withServicePortForward, connect: connectTcp })(input);
  },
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
  const portForward = service.clusterIP ? { namespace, service: serviceName, port: servicePort } : undefined;
  if (previousConfig && previousConfig.port !== undefined && previousConfig.port !== config.port) {
    checks.push({
      type: 'port-stability',
      name: serviceName,
      status: 'failed',
      detail: `固定 UAT 服务端口不可变更：先前 ${previousConfig.port}，当前 ${config.port}`,
    });
  } else if (config.protocol === 'http') {
    const url = `http://${host}:${servicePort}${joinPath(config.healthPath)}`;
    const result = await dependencies.probeHttp({ url, portForward });
    checks.push({ type: 'http', name: serviceName, status: result.ok ? 'passed' : 'failed', detail: result.detail });
  } else if (config.protocol === 'tcp') {
    const result = await dependencies.probeTcp({ host, port: servicePort, portForward });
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
