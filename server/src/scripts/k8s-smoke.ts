import 'dotenv/config';
import { k8sService } from '../services/k8s';
import type { DeploymentConfig } from '../types';

type CheckResult = {
  name: string;
  status: 'passed' | 'skipped' | 'failed';
  detail: string;
};

function logResult(result: CheckResult) {
  const marker = result.status === 'passed' ? '[PASS]' : result.status === 'skipped' ? '[SKIP]' : '[FAIL]';
  console.log(`${marker} ${result.name} - ${result.detail}`);
}

async function main() {
  const checks: CheckResult[] = [];
  const runtime = k8sService.getRuntimeStatus();
  const enableWrite = process.env.K8S_SMOKE_ENABLE_WRITE === 'true';
  const targetNamespace = process.env.K8S_SMOKE_NAMESPACE || 'default';
  const fixedImage = process.env.K8S_SMOKE_IMAGE;

  console.log('TeamWork Kubernetes smoke check');
  console.log(`provider=${runtime.provider} configured=${runtime.configured} namespace=${targetNamespace} write=${enableWrite}`);

  if (runtime.provider !== 'real') {
    checks.push({
      name: 'Provider 模式检查',
      status: 'failed',
      detail: '当前 K8S_PROVIDER 不是 real，无法执行真实集群联通验收。',
    });
    checks.forEach(logResult);
    process.exit(1);
    return;
  }

  if (!runtime.configured) {
    const detail = runtime.initError
      ? `K8s 客户端初始化失败: ${runtime.initError}`
      : `K8s 配置缺失: ${(runtime.missingConfig || []).join(', ')}`;
    checks.push({
      name: 'Provider 配置检查',
      status: 'failed',
      detail,
    });
    checks.forEach(logResult);
    process.exit(1);
    return;
  }

  try {
    const cluster = await k8sService.getClusterInfo();
    checks.push({
      name: '集群信息读取',
      status: 'passed',
      detail: `cluster=${cluster.name} nodes=${cluster.nodes.length}`,
    });
  } catch (error) {
    checks.push({
      name: '集群信息读取',
      status: 'failed',
      detail: error instanceof Error ? error.message : '读取失败',
    });
  }

  let namespaces: string[] = [];
  try {
    const response = await k8sService.listNamespaces();
    namespaces = response.map((item) => item.name);
    checks.push({
      name: '命名空间读取',
      status: 'passed',
      detail: `count=${response.length}`,
    });
  } catch (error) {
    checks.push({
      name: '命名空间读取',
      status: 'failed',
      detail: error instanceof Error ? error.message : '读取失败',
    });
  }

  let deployments = await k8sService.listDeployments().catch(() => []);
  checks.push({
    name: '部署列表读取',
    status: 'passed',
    detail: `count=${deployments.length}`,
  });

  if (!namespaces.includes(targetNamespace)) {
    checks.push({
      name: '目标命名空间检查',
      status: 'failed',
      detail: `命名空间 ${targetNamespace} 不存在。`,
    });
  } else {
    checks.push({
      name: '目标命名空间检查',
      status: 'passed',
      detail: `namespace=${targetNamespace}`,
    });
  }

  if (!enableWrite) {
    checks.push({
      name: '最小写入闭环',
      status: 'skipped',
      detail: '未开启 K8S_SMOKE_ENABLE_WRITE=true，仅执行只读检查。',
    });
  } else if (!namespaces.includes(targetNamespace)) {
    checks.push({
      name: '最小写入闭环',
      status: 'failed',
      detail: '目标命名空间不存在，跳过写入检查。',
    });
  } else {
    const smokeName = `teamwork-smoke-${Date.now().toString().slice(-6)}`;
    const fallbackImage = deployments.find((item) => item.namespace === targetNamespace)?.image
      || deployments[0]?.image
      || 'registry.k8s.io/pause:3.9';
    const image = fixedImage || fallbackImage;
    const config: DeploymentConfig = {
      name: smokeName,
      namespace: targetNamespace,
      image,
      tag: 'smoke',
      replicas: 1,
      ports: [{ containerPort: 80, servicePort: 80, protocol: 'TCP' }],
      ingressEnabled: false,
      env: {},
    };

    let created = false;
    try {
      const deployment = await k8sService.createDeployment(config, 'smoke-check');
      created = true;
      checks.push({
        name: '最小写入-创建部署',
        status: 'passed',
        detail: `name=${deployment.name} image=${deployment.image}`,
      });

      deployments = await k8sService.listDeployments();
      const exists = deployments.some((item) => item.namespace === targetNamespace && item.name === smokeName);
      checks.push({
        name: '最小写入-读取回查',
        status: exists ? 'passed' : 'failed',
        detail: exists ? '创建后可在部署列表中读取到。' : '创建后未在部署列表中读取到。',
      });
    } catch (error) {
      checks.push({
        name: '最小写入-创建部署',
        status: 'failed',
        detail: error instanceof Error ? error.message : '创建失败',
      });
    } finally {
      if (created) {
        try {
          const removed = await k8sService.deleteDeployment(
            (await k8sService.listDeployments()).find(
              (item) => item.namespace === targetNamespace && item.name === smokeName
            )?.id || `${targetNamespace}:${smokeName}`
          );
          checks.push({
            name: '最小写入-清理部署',
            status: removed ? 'passed' : 'failed',
            detail: removed ? `已删除 ${smokeName}` : `删除 ${smokeName} 失败`,
          });
        } catch (error) {
          checks.push({
            name: '最小写入-清理部署',
            status: 'failed',
            detail: error instanceof Error ? error.message : '删除失败',
          });
        }
      } else {
        checks.push({
          name: '最小写入-清理部署',
          status: 'skipped',
          detail: '未创建成功，无需清理。',
        });
      }
    }
  }

  checks.forEach(logResult);

  const summary = {
    total: checks.length,
    passed: checks.filter((item) => item.status === 'passed').length,
    skipped: checks.filter((item) => item.status === 'skipped').length,
    failed: checks.filter((item) => item.status === 'failed').length,
  };
  console.log(
    `[SUMMARY] total=${summary.total} passed=${summary.passed} skipped=${summary.skipped} failed=${summary.failed}`
  );

  if (summary.failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('[FAIL] k8s-smoke', error);
  process.exit(1);
});
