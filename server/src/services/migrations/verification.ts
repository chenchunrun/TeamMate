import { createConnection } from 'net';
import { spawn } from 'child_process';
import { k8sService } from '../k8s';
import { K8sContext } from '../k8s/context';
import { operationOrchestrator } from '../operations/orchestrator';
import { reliableOperationsStore } from '../operations/store';
import type { MigrationRun } from '../operations/types';
import type { Deployment, K8sIngressSummary, K8sServiceSummary } from '../../types';

export interface MigrationVerificationCheck {
  type: 'deployment' | 'service' | 'pvc' | 'job' | 'http' | 'tcp';
  name: string;
  status: 'passed' | 'failed';
  detail: string;
}

export interface MigrationVerificationDependencies {
  listDeployments: () => Promise<Deployment[]>;
  listServices: (namespace: string) => Promise<K8sServiceSummary[]>;
  listIngresses: (namespace: string) => Promise<K8sIngressSummary[]>;
  readPersistentVolumeClaim: (namespace: string, name: string) => Promise<{ status?: { phase?: string } }>;
  readJob: (namespace: string, name: string) => Promise<{ status?: { succeeded?: number } }>;
  probeHttp: (input: {
    url: string;
    expectedStatus: number;
    portForward?: { namespace: string; service: string; port: number };
  }) => Promise<{ status: number }>;
  probeTcp: (input: { host: string; port: number }) => Promise<boolean>;
}

const defaultContext = new K8sContext();

async function fetchStatus(url: string): Promise<{ status: number }> {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { 'User-Agent': 'teamwork-migration-verifier/1.0' },
  });
  await response.body?.cancel();
  return { status: response.status };
}

async function defaultProbeHttp(input: {
  url: string;
  expectedStatus: number;
  portForward?: { namespace: string; service: string; port: number };
}): Promise<{ status: number }> {
  if (!input.portForward || defaultContext.mode !== 'real' || !process.env.KUBECONFIG) {
    return fetchStatus(input.url);
  }
  const localPort = 18080 + Math.floor(Math.random() * 1000);
  const child = spawn('kubectl', [
    '--kubeconfig', process.env.KUBECONFIG,
    '--namespace', input.portForward.namespace,
    '--address', '127.0.0.1',
    'port-forward', `service/${input.portForward.service}`,
    `${localPort}:${input.portForward.port}`,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  try {
    const url = new URL(input.url);
    url.hostname = '127.0.0.1';
    url.port = String(localPort);
    const deadline = Date.now() + 15_000;
    let lastError: unknown;
    while (Date.now() < deadline) {
      try {
        return await fetchStatus(url.toString());
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
    throw new Error(`Port-forward probe failed: ${lastError instanceof Error ? lastError.message : 'unknown'}; ${stderr.trim() || 'no kubectl stderr'}`);
  } finally {
    child.kill('SIGTERM');
  }
}

async function defaultProbeTcp(input: { host: string; port: number }): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: input.host, port: input.port, timeout: 5000 });
    socket.once('connect', () => {
      socket.end();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('TCP probe timeout'));
    });
    socket.once('error', reject);
  });
}

const defaultDependencies: MigrationVerificationDependencies = {
  listDeployments: () => k8sService.listDeployments(),
  listServices: (namespace) => k8sService.listServices(namespace),
  listIngresses: (namespace) => k8sService.listIngresses(namespace),
  readPersistentVolumeClaim: async (namespace, name) => {
    if (defaultContext.mode === 'mock' || !defaultContext.coreApi) return { status: { phase: 'Bound' } };
    return defaultContext.coreApi.readNamespacedPersistentVolumeClaim({ namespace, name });
  },
  readJob: async (namespace, name) => {
    if (defaultContext.mode === 'mock' || !defaultContext.batchApi) return { status: { succeeded: 1 } };
    return defaultContext.batchApi.readNamespacedJob({ namespace, name });
  },
  probeHttp: defaultProbeHttp,
  probeTcp: defaultProbeTcp,
};

function assertNoArbitraryTarget(check: Record<string, unknown>): void {
  if (check.url || check.host || check.ip) throw new Error('Refusing arbitrary probe target');
}

function joinPath(path: unknown): string {
  const value = typeof path === 'string' && path.startsWith('/') ? path : `/${String(path || '')}`;
  return value === '//' ? '/' : value;
}

async function verifyMigrationOnce(
  run: MigrationRun,
  dependencies: MigrationVerificationDependencies
): Promise<{ passed: boolean; checks: MigrationVerificationCheck[] }> {
  const plan = run.plan as unknown as {
    services: Array<{ name: string; ports: number[] }>;
    checks: Array<Record<string, unknown>>;
  };
  const [deployments, services, ingresses] = await Promise.all([
    dependencies.listDeployments(),
    dependencies.listServices(run.target.namespace),
    dependencies.listIngresses(run.target.namespace),
  ]);
  const checks: MigrationVerificationCheck[] = [];

  for (const service of plan.services) {
    const deployment = deployments.find((item) => item.name === service.name && item.namespace === run.target.namespace);
    const ready = Boolean(
      deployment && deployment.status === 'running' && deployment.replicas > 0 && deployment.availableReplicas >= deployment.replicas
    );
    checks.push({
      type: 'deployment',
      name: service.name,
      status: ready ? 'passed' : 'failed',
      detail: deployment
        ? `状态 ${deployment.status}，副本 ${deployment.availableReplicas}/${deployment.replicas}`
        : 'Deployment 不存在',
    });

    if (service.ports.length) {
      const endpoint = services.find((item) => item.name === service.name && item.namespace === run.target.namespace);
      const usable = Boolean(endpoint && endpoint.ports.length && (endpoint.clusterIP || ingresses.some((item) => item.backend.serviceName === service.name)));
      checks.push({
        type: 'service',
        name: service.name,
        status: usable ? 'passed' : 'failed',
        detail: endpoint ? 'Service 与端口已配置' : 'Service 不存在',
      });
    }
  }

  for (const check of plan.checks) {
    assertNoArbitraryTarget(check);
    const type = String(check.type || '');
    if (type === 'pvc') {
      const name = String(check.claimName || '');
      try {
        const pvc = await dependencies.readPersistentVolumeClaim(run.target.namespace, name);
        const bound = pvc.status?.phase === 'Bound';
        checks.push({ type, name, status: bound ? 'passed' : 'failed', detail: `PVC phase=${pvc.status?.phase || 'Unknown'}` });
      } catch (error) {
        checks.push({ type, name, status: 'failed', detail: error instanceof Error ? error.message : 'PVC 读取失败' });
      }
      continue;
    }
    if (type === 'job') {
      const name = String(check.name || '');
      try {
        const job = await dependencies.readJob(run.target.namespace, name);
        const completed = Number(job.status?.succeeded || 0) > 0;
        checks.push({ type, name, status: completed ? 'passed' : 'failed', detail: `Job succeeded=${job.status?.succeeded || 0}` });
      } catch (error) {
        checks.push({ type, name, status: 'failed', detail: error instanceof Error ? error.message : 'Job 读取失败' });
      }
      continue;
    }
    if (type !== 'http' && type !== 'tcp') continue;

    const serviceName = String(check.service || '');
    const service = services.find((item) => item.name === serviceName && item.namespace === run.target.namespace);
    const ingress = ingresses.find((item) => item.backend.serviceName === serviceName && Boolean(item.host));
    const port = Number(service?.ports[0]?.servicePort || ingress?.backend.servicePort || 0);
    const host = ingress?.host || service?.clusterIP || '';
    if (!host || !port) {
      checks.push({ type, name: serviceName, status: 'failed', detail: '未找到允许的探测目标' });
      continue;
    }
    try {
      if (type === 'http') {
        const result = await dependencies.probeHttp({
          url: `http://${host}:${port}${joinPath(check.path)}`,
          expectedStatus: Number(check.expectedStatus || 200),
          portForward: ingress ? undefined : { namespace: run.target.namespace, service: serviceName, port },
        });
        checks.push({
          type,
          name: serviceName,
          status: result.status === Number(check.expectedStatus || 200) ? 'passed' : 'failed',
          detail: `HTTP ${result.status}`,
        });
      } else {
        const connected = await dependencies.probeTcp({ host, port });
        checks.push({ type, name: serviceName, status: connected ? 'passed' : 'failed', detail: connected ? 'TCP 已连接' : 'TCP 连接失败' });
      }
    } catch (error) {
      checks.push({ type, name: serviceName, status: 'failed', detail: error instanceof Error ? error.message : '业务探测失败' });
    }
  }

  return { passed: checks.every((check) => check.status === 'passed'), checks };
}

export async function verifyMigration(
  run: MigrationRun,
  dependencies: MigrationVerificationDependencies = defaultDependencies
): Promise<{ passed: boolean; checks: MigrationVerificationCheck[] }> {
  if (defaultContext.mode !== 'real') return verifyMigrationOnce(run, dependencies);
  const deadline = Date.now() + 60_000;
  let report = await verifyMigrationOnce(run, dependencies);
  while (!report.passed && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    report = await verifyMigrationOnce(run, dependencies);
  }
  return report;
}

operationOrchestrator.setTypedDispatcher('migration.verify', async (operation) => {
  const run = reliableOperationsStore.read().migrationRuns.find((item) => item.id === operation.migrationRunId);
  if (!run) throw new Error('Migration run not found');
  const report = await verifyMigration(run);
  if (!report.passed) {
    await operationOrchestrator.failOperation({
      id: operation.id,
      commandId: operation.commandId,
      error: {
        code: 'migration_verification_failed',
        message: report.checks.filter((check) => check.status === 'failed').map((check) => `${check.type}/${check.name}: ${check.detail}`).join(' | '),
        retryable: true,
      },
    });
    return;
  }
  await operationOrchestrator.completeOperation({
    id: operation.id,
    commandId: operation.commandId,
    requestHash: operation.requestHash,
    result: { verification: report },
  });
});
