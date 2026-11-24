import * as k8s from '@kubernetes/client-node';
import YAML from 'yaml';
import { runtimeConfig } from '../../config/platform';
import { store } from '../store';
import { buildPlatformOfficeIngressManifest, PlatformIngressManifestOptions } from '../platformIngressManifest';
import type {
  Deployment,
  DeploymentHealthCheckReport,
  DeploymentManifestImportResult,
  DeploymentManifestValidationResult,
  DeploymentConfig,
  K8sCluster,
  K8sEventSummary,
  K8sIngressSummary,
  K8sNamespace,
  K8sNode,
  K8sPodLog,
  K8sPodSummary,
  K8sServiceSummary,
  PortMapping,
} from '../../types';
import type { K8sProviderMode } from './context';
import type { K8sContext } from './context';
import { findDeploymentByName, getDeploymentById } from './workloads';

export async function restartDeployment(ctx: K8sContext, id: string): Promise<Deployment | undefined> {
    if (ctx.mode === 'mock' || !ctx.appsApi) {
      const deployment = store.getDeploymentById(id);
      if (!deployment) return undefined;
      return store.updateDeployment(id, {
        status: 'running',
        availableReplicas: deployment.replicas,
      });
    }

    const deployment = await getDeploymentById(ctx, id);
    if (!deployment) return undefined;
    await ctx.appsApi.patchNamespacedDeployment(
      deployment.name,
      deployment.namespace,
      {
        spec: {
          template: {
            metadata: {
              annotations: {
                'kubectl.kubernetes.io/restartedAt': new Date().toISOString(),
              },
            },
          },
        },
      },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        headers: { 'Content-Type': 'application/merge-patch+json' },
      }
    );
    return findDeploymentByName(ctx, deployment.namespace, deployment.name);
  }

export async function stopDeployment(ctx: K8sContext, id: string): Promise<Deployment | undefined> {
    if (ctx.mode === 'mock' || !ctx.appsApi) {
      return store.updateDeployment(id, {
        status: 'stopped',
        availableReplicas: 0,
      });
    }

    const deployment = await getDeploymentById(ctx, id);
    if (!deployment) return undefined;
    await ctx.appsApi.patchNamespacedDeploymentScale(
      deployment.name,
      deployment.namespace,
      {
        spec: {
          replicas: 0,
        },
      },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        headers: { 'Content-Type': 'application/merge-patch+json' },
      }
    );
    return findDeploymentByName(ctx, deployment.namespace, deployment.name);
  }

export async function rolloutDeploymentImage(ctx: K8sContext, id: string, image: string): Promise<Deployment | undefined> {
    if (ctx.mode === 'mock' || !ctx.appsApi) {
      const deployment = store.getDeploymentById(id);
      if (!deployment) return undefined;
      return store.updateDeployment(id, {
        image,
        status: 'running',
        availableReplicas: deployment.replicas,
      });
    }

    const deployment = await getDeploymentById(ctx, id);
    if (!deployment) return undefined;

    await ctx.appsApi.patchNamespacedDeployment(
      deployment.name,
      deployment.namespace,
      {
        spec: {
          template: {
            spec: {
              containers: [
                {
                  name: deployment.name,
                  image,
                },
              ],
            },
          },
        },
      },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        headers: { 'Content-Type': 'application/strategic-merge-patch+json' },
      }
    );

    return findDeploymentByName(ctx, deployment.namespace, deployment.name);
  }

export async function verifyDeploymentRollout(ctx: K8sContext, 
    id: string,
    expectedImage: string,
    options: { timeoutMs?: number; intervalMs?: number } = {}
  ): Promise<{ passed: boolean; detail: string }> {
    const timeoutMs = Number.isFinite(options.timeoutMs) && (options.timeoutMs as number) > 0
      ? Math.floor(options.timeoutMs as number)
      : 45_000;
    const intervalMs = Number.isFinite(options.intervalMs) && (options.intervalMs as number) > 0
      ? Math.floor(options.intervalMs as number)
      : 3_000;

    if (ctx.mode === 'mock' || !ctx.appsApi) {
      const deployment = store.getDeploymentById(id);
      if (!deployment) {
        return { passed: false, detail: 'Deployment not found' };
      }
      const imageMatched = deployment.image === expectedImage;
      const ready = deployment.status === 'running' && deployment.availableReplicas >= deployment.replicas;
      return {
        passed: imageMatched && ready,
        detail: imageMatched && ready
          ? 'mock 模式下镜像变更已生效且副本可用'
          : `mock 模式校验失败: image=${deployment.image}, available=${deployment.availableReplicas}/${deployment.replicas}, status=${deployment.status}`,
      };
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const deployment = await getDeploymentById(ctx, id);
      if (!deployment) {
        return { passed: false, detail: 'Deployment not found' };
      }
      const imageMatched = deployment.image === expectedImage;
      const ready = deployment.availableReplicas >= deployment.replicas && deployment.replicas > 0;
      if (imageMatched && ready) {
        return {
          passed: true,
          detail: `镜像已切换到 ${expectedImage}，副本就绪 ${deployment.availableReplicas}/${deployment.replicas}`,
        };
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }

    const latest = await getDeploymentById(ctx, id);
    if (!latest) {
      return { passed: false, detail: 'Deployment not found after rollout timeout' };
    }
    return {
      passed: false,
      detail: `发布超时，当前 image=${latest.image}，就绪副本 ${latest.availableReplicas}/${latest.replicas}`,
    };
  }

export async function deleteDeployment(ctx: K8sContext, id: string): Promise<boolean> {
    if (ctx.mode === 'mock' || !ctx.appsApi || !ctx.coreApi) {
      return store.deleteDeployment(id);
    }

    const deployment = await getDeploymentById(ctx, id);
    if (!deployment) return false;

    await ctx.appsApi.deleteNamespacedDeployment(deployment.name, deployment.namespace);
    await ctx.coreApi.deleteNamespacedService(deployment.name, deployment.namespace).catch(() => undefined);
    await ctx.networkingApi?.deleteNamespacedIngress(`${deployment.name}-ingress`, deployment.namespace).catch(() => undefined);
    return true;
  }
