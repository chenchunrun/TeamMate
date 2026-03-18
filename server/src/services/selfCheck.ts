import { harborService } from './harbor';
import { k8sService } from './k8s';
import { monitorService } from './monitor';
import { imagePushService } from './imagePush';

export type ProviderCheckResult = {
  name: string;
  provider: string;
  status: 'passed' | 'skipped' | 'failed';
  details: string;
};

export type ProviderSelfCheckReport = {
  checkedAt: string;
  summary: {
    total: number;
    passed: number;
    skipped: number;
    failed: number;
  };
  results: ProviderCheckResult[];
};

export async function runProviderSelfCheck(): Promise<ProviderSelfCheckReport> {
  const results: ProviderCheckResult[] = [];

  const harborRuntime = harborService.getRuntimeStatus();
  if (harborRuntime.provider === 'mock') {
    results.push({
      name: 'Harbor',
      provider: harborRuntime.provider,
      status: 'skipped',
      details: '当前使用 mock provider，未执行真实 Harbor 连通性检查。',
    });
  } else if (!harborRuntime.configured) {
    results.push({
      name: 'Harbor',
      provider: harborRuntime.provider,
      status: 'failed',
      details: `Harbor real 模式配置不完整：缺少 ${harborRuntime.missingConfig.join(', ')}。`,
    });
  } else {
    try {
      const projects = await harborService.listProjects();
      results.push({
        name: 'Harbor',
        provider: harborRuntime.provider,
        status: 'passed',
        details: `成功读取 ${projects.length} 个 Harbor 项目。`,
      });
    } catch (error) {
      results.push({
        name: 'Harbor',
        provider: harborRuntime.provider,
        status: 'failed',
        details: error instanceof Error ? error.message : 'Harbor 检查失败',
      });
    }
  }

  const k8sRuntime = k8sService.getRuntimeStatus();
  if (k8sRuntime.provider === 'mock') {
    results.push({
      name: 'Kubernetes',
      provider: k8sRuntime.provider,
      status: 'skipped',
      details: '当前使用 mock provider，未执行真实 Kubernetes 连通性检查。',
    });
  } else if (!k8sRuntime.configured) {
    const details = k8sRuntime.initError
      ? `Kubernetes real 模式初始化失败：${k8sRuntime.initError}`
      : `Kubernetes real 模式配置不完整：缺少 ${k8sRuntime.missingConfig.join(', ')}。`;
    results.push({
      name: 'Kubernetes',
      provider: k8sRuntime.provider,
      status: 'failed',
      details,
    });
  } else {
    try {
      const cluster = await k8sService.getClusterInfo();
      results.push({
        name: 'Kubernetes',
        provider: k8sRuntime.provider,
        status: 'passed',
        details: `成功读取集群 ${cluster.name}，节点数 ${cluster.nodes.length}。`,
      });
    } catch (error) {
      results.push({
        name: 'Kubernetes',
        provider: k8sRuntime.provider,
        status: 'failed',
        details: error instanceof Error ? error.message : 'Kubernetes 检查失败',
      });
    }
  }

  const monitorRuntime = monitorService.getRuntimeStatus();
  try {
    const dashboard = await monitorService.getDashboardStats();
    results.push({
      name: 'Monitor',
      provider: monitorRuntime.provider,
      status: 'passed',
      details: `成功生成监控摘要，当前部署数 ${dashboard.totalDeployments}。`,
    });
  } catch (error) {
    results.push({
      name: 'Monitor',
      provider: monitorRuntime.provider,
      status: 'failed',
      details: error instanceof Error ? error.message : 'Monitor 检查失败',
      });
  }

  const imagePushRuntime = imagePushService.getRuntimeStatus();
  const imagePushCheck = await imagePushService.runSelfCheck();
  results.push({
    name: 'Image Push',
    provider: imagePushRuntime.provider,
    status: imagePushCheck.status,
    details: imagePushCheck.details,
  });

  return {
    checkedAt: new Date().toISOString(),
    summary: {
      total: results.length,
      passed: results.filter((result) => result.status === 'passed').length,
      skipped: results.filter((result) => result.status === 'skipped').length,
      failed: results.filter((result) => result.status === 'failed').length,
    },
    results,
  };
}
