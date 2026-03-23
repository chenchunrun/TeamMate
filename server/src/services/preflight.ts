import { runProviderSelfCheck } from './selfCheck';
import { k8sService } from './k8s';
import type { DeploymentConfig } from '../types';

export type PreflightStepResult = {
  name: string;
  status: 'passed' | 'skipped' | 'failed';
  detail: string;
};

export type RealPreflightReport = {
  checkedAt: string;
  providers: {
    harbor: string;
    k8s: string;
    monitor: string;
    imagePush: string;
  };
  summary: {
    total: number;
    passed: number;
    skipped: number;
    failed: number;
  };
  results: PreflightStepResult[];
};

export type RunRealPreflightOptions = {
  namespace?: string;
  enableWrite?: boolean;
  image?: string;
};

async function runK8sSmokeChecks(options: RunRealPreflightOptions): Promise<PreflightStepResult[]> {
  const results: PreflightStepResult[] = [];
  const runtime = k8sService.getRuntimeStatus();
  const targetNamespace = options.namespace || 'default';
  const enableWrite = options.enableWrite === true;
  const fixedImage = options.image;

  if (runtime.provider !== 'real') {
    results.push({
      name: 'K8s Smoke',
      status: 'skipped',
      detail: 'K8S_PROVIDER != real，跳过 smoke 检查。',
    });
    return results;
  }

  if (!runtime.configured) {
    const detail = runtime.initError
      ? `K8s 客户端初始化失败: ${runtime.initError}`
      : `K8s 配置缺失: ${(runtime.missingConfig || []).join(', ')}`;
    results.push({
      name: 'K8s Smoke',
      status: 'failed',
      detail,
    });
    return results;
  }

  try {
    const cluster = await k8sService.getClusterInfo();
    results.push({
      name: 'K8s Smoke-集群读取',
      status: 'passed',
      detail: `cluster=${cluster.name} nodes=${cluster.nodes.length}`,
    });
  } catch (error) {
    results.push({
      name: 'K8s Smoke-集群读取',
      status: 'failed',
      detail: error instanceof Error ? error.message : '读取失败',
    });
    return results;
  }

  let namespaces: string[] = [];
  try {
    const namespaceList = await k8sService.listNamespaces();
    namespaces = namespaceList.map((item) => item.name);
    results.push({
      name: 'K8s Smoke-命名空间读取',
      status: 'passed',
      detail: `count=${namespaceList.length}`,
    });
  } catch (error) {
    results.push({
      name: 'K8s Smoke-命名空间读取',
      status: 'failed',
      detail: error instanceof Error ? error.message : '读取失败',
    });
    return results;
  }

  if (!namespaces.includes(targetNamespace)) {
    results.push({
      name: 'K8s Smoke-目标命名空间',
      status: 'failed',
      detail: `命名空间 ${targetNamespace} 不存在`,
    });
    return results;
  }

  results.push({
    name: 'K8s Smoke-目标命名空间',
    status: 'passed',
    detail: `namespace=${targetNamespace}`,
  });

  try {
    const metricsProbe = await k8sService.probePodMetricsApi(targetNamespace);
    const requireMetrics = String(process.env.PREFLIGHT_REQUIRE_METRICS || '').toLowerCase() === 'true';
    results.push({
      name: 'K8s Smoke-metrics.k8s.io',
      status: metricsProbe.available ? 'passed' : requireMetrics ? 'failed' : 'skipped',
      detail: metricsProbe.detail,
    });
  } catch (error) {
    const requireMetrics = String(process.env.PREFLIGHT_REQUIRE_METRICS || '').toLowerCase() === 'true';
    results.push({
      name: 'K8s Smoke-metrics.k8s.io',
      status: requireMetrics ? 'failed' : 'skipped',
      detail: error instanceof Error ? error.message : '探测失败',
    });
  }

  if (!enableWrite) {
    results.push({
      name: 'K8s Smoke-最小写入',
      status: 'skipped',
      detail: '未启用写入检查，仅执行只读验证。',
    });
    return results;
  }

  const existingDeployments = await k8sService.listDeployments();
  const smokeName = `teamwork-preflight-${Date.now().toString().slice(-6)}`;
  const fallbackImage = existingDeployments.find((item) => item.namespace === targetNamespace)?.image
    || existingDeployments[0]?.image
    || 'registry.k8s.io/pause:3.9';
  const image = fixedImage || fallbackImage;
  const config: DeploymentConfig = {
    name: smokeName,
    namespace: targetNamespace,
    image,
    tag: 'preflight',
    replicas: 1,
    ports: [{ containerPort: 80, servicePort: 80, protocol: 'TCP' }],
    ingressEnabled: false,
    env: {},
  };

  let createdDeploymentId: string | null = null;
  try {
    const created = await k8sService.createDeployment(config, 'preflight');
    createdDeploymentId = created.id;
    results.push({
      name: 'K8s Smoke-创建部署',
      status: 'passed',
      detail: `name=${created.name} image=${created.image}`,
    });
  } catch (error) {
    results.push({
      name: 'K8s Smoke-创建部署',
      status: 'failed',
      detail: error instanceof Error ? error.message : '创建失败',
    });
  }

  if (!createdDeploymentId) {
    results.push({
      name: 'K8s Smoke-清理部署',
      status: 'skipped',
      detail: '创建失败，无需清理。',
    });
    return results;
  }

  try {
    const removed = await k8sService.deleteDeployment(createdDeploymentId);
    results.push({
      name: 'K8s Smoke-清理部署',
      status: removed ? 'passed' : 'failed',
      detail: removed ? `已删除 ${smokeName}` : `删除 ${smokeName} 失败`,
    });
  } catch (error) {
    results.push({
      name: 'K8s Smoke-清理部署',
      status: 'failed',
      detail: error instanceof Error ? error.message : '删除失败',
    });
  }

  return results;
}

export async function runRealModePreflight(options: RunRealPreflightOptions = {}): Promise<RealPreflightReport> {
  const providers = {
    harbor: process.env.HARBOR_PROVIDER || 'mock',
    k8s: process.env.K8S_PROVIDER || 'mock',
    monitor: process.env.MONITOR_PROVIDER || 'derived',
    imagePush: process.env.IMAGE_PUSH_PROVIDER || 'mock',
  };

  const results: PreflightStepResult[] = [];
  const selfCheck = await runProviderSelfCheck();
  results.push(
    ...selfCheck.results.map((item) => ({
      name: `Provider 自检-${item.name}`,
      status: item.status,
      detail: item.details,
    }))
  );

  const smokeResults = await runK8sSmokeChecks(options);
  results.push(...smokeResults);

  return {
    checkedAt: new Date().toISOString(),
    providers,
    summary: {
      total: results.length,
      passed: results.filter((item) => item.status === 'passed').length,
      skipped: results.filter((item) => item.status === 'skipped').length,
      failed: results.filter((item) => item.status === 'failed').length,
    },
    results,
  };
}
