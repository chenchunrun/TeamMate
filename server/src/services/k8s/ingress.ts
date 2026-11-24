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
export interface PlatformOfficeIngressApplyResult {
  mode: K8sProviderMode;
  namespace: string;
  appName: string;
  ingressHost?: string;
  resources: {
    namespace: 'created' | 'updated' | 'skipped';
    deployment: 'created' | 'updated' | 'skipped';
    service: 'created' | 'updated' | 'skipped';
    ingress: 'created' | 'updated' | 'skipped';
  };
  verification: {
    namespace: {
      status: 'ready' | 'pending' | 'failed' | 'skipped';
      detail: string;
    };
    deployment: {
      status: 'ready' | 'pending' | 'failed' | 'skipped';
      detail: string;
    };
    service: {
      status: 'ready' | 'pending' | 'failed' | 'skipped';
      detail: string;
    };
    ingress: {
      status: 'ready' | 'pending' | 'failed' | 'skipped';
      detail: string;
    };
  };
}

export interface PlatformOfficeIngressVerifyResult {
  mode: K8sProviderMode;
  namespace: string;
  appName: string;
  ingressHost?: string;
  verification: PlatformOfficeIngressApplyResult['verification'];
}


import type { K8sContext } from './context';
import { toAge, toK8sErrorMessage } from './helpers';
import { createOrPatchDeployment, createOrPatchIngress, createOrPatchNamespace, createOrPatchService } from './create';

export async function listIngresses(ctx: K8sContext, namespace: string): Promise<K8sIngressSummary[]> {
    if (ctx.mode === 'mock' || !ctx.networkingApi) {
      return store
        .getDeployments()
        .filter((item) => item.namespace === namespace && item.ingressEnabled)
        .map((deployment) => ({
          name: `${deployment.name}-ingress`,
          namespace: deployment.namespace,
          host: deployment.ingressHost,
          path: '/',
          backend: {
            serviceName: deployment.name,
            servicePort: deployment.ports[0]?.servicePort || 80,
          },
          age: toAge(ctx, deployment.createdAt),
        }));
    }

    const response = await ctx.networkingApi.listNamespacedIngress(namespace);
    return response.body.items.flatMap((ingress: k8s.V1Ingress) =>
      (ingress.spec?.rules || []).map((rule: k8s.V1IngressRule) => ({
        name: ingress.metadata?.name || 'unknown',
        namespace: ingress.metadata?.namespace || namespace,
        host: rule.host,
        path: rule.http?.paths?.[0]?.path || '/',
        backend: {
          serviceName: rule.http?.paths?.[0]?.backend.service?.name || 'unknown',
          servicePort: rule.http?.paths?.[0]?.backend.service?.port?.number || 80,
        },
        age: toAge(ctx, ingress.metadata?.creationTimestamp),
      }))
    );
  }

export async function applyPlatformOfficeIngress(ctx: K8sContext, 
    options: PlatformIngressManifestOptions = {}
  ): Promise<PlatformOfficeIngressApplyResult> {
    const [namespaceDoc, deploymentDoc, serviceDoc, ingressDoc] = buildPlatformOfficeIngressManifest(options);
    const namespace = namespaceDoc.metadata?.name || 'teamwork-system';
    const appName = deploymentDoc.metadata?.name || 'teamwork-platform';
    const ingressHost = ingressDoc.spec?.rules?.[0]?.host;

    if (ctx.mode === 'mock' || !ctx.coreApi || !ctx.appsApi || !ctx.networkingApi) {
      return {
        mode: ctx.mode,
        namespace,
        appName,
        ingressHost,
        resources: {
          namespace: 'skipped',
          deployment: 'skipped',
          service: 'skipped',
          ingress: 'skipped',
        },
        verification: {
          namespace: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          deployment: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          service: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          ingress: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
        },
      };
    }

    let namespaceResult: 'created' | 'updated' | 'skipped';
    let deploymentResult: 'created' | 'updated' | 'skipped';
    let serviceResult: 'created' | 'updated' | 'skipped';
    let ingressResult: 'created' | 'updated' | 'skipped';

    try {
      namespaceResult = await createOrPatchNamespace(ctx, namespaceDoc as k8s.V1Namespace);
    } catch (error) {
      throw new Error(`平台入口下发失败(namespace): ${toK8sErrorMessage(ctx, error)}`);
    }
    try {
      deploymentResult = await createOrPatchDeployment(ctx, 
        namespace,
        appName,
        deploymentDoc as k8s.V1Deployment
      );
    } catch (error) {
      throw new Error(`平台入口下发失败(deployment): ${toK8sErrorMessage(ctx, error)}`);
    }
    try {
      serviceResult = await createOrPatchService(ctx, 
        namespace,
        appName,
        serviceDoc as k8s.V1Service
      );
    } catch (error) {
      throw new Error(`平台入口下发失败(service): ${toK8sErrorMessage(ctx, error)}`);
    }
    try {
      ingressResult = await createOrPatchIngress(ctx, 
        namespace,
        ingressDoc.metadata?.name || `${appName}-ingress`,
        ingressDoc as k8s.V1Ingress
      );
    } catch (error) {
      throw new Error(`平台入口下发失败(ingress): ${toK8sErrorMessage(ctx, error)}`);
    }
    const verification = await verifyPlatformOfficeIngressResources(ctx, 
      namespace,
      appName,
      ingressDoc.metadata?.name || `${appName}-ingress`,
      ingressHost
    );

    return {
      mode: ctx.mode,
      namespace,
      appName,
      ingressHost,
      resources: {
        namespace: namespaceResult,
        deployment: deploymentResult,
        service: serviceResult,
        ingress: ingressResult,
      },
      verification,
    };
  }

export async function verifyPlatformOfficeIngress(ctx: K8sContext, options: PlatformIngressManifestOptions = {}): Promise<PlatformOfficeIngressVerifyResult> {
    const [namespaceDoc, deploymentDoc, , ingressDoc] = buildPlatformOfficeIngressManifest(options);
    const namespace = namespaceDoc.metadata?.name || 'teamwork-system';
    const appName = deploymentDoc.metadata?.name || 'teamwork-platform';
    const ingressHost = ingressDoc.spec?.rules?.[0]?.host;
    const ingressName = ingressDoc.metadata?.name || `${appName}-ingress`;

    if (ctx.mode === 'mock' || !ctx.coreApi || !ctx.appsApi || !ctx.networkingApi) {
      return {
        mode: ctx.mode,
        namespace,
        appName,
        ingressHost,
        verification: {
          namespace: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          deployment: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          service: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          ingress: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
        },
      };
    }

    return {
      mode: ctx.mode,
      namespace,
      appName,
      ingressHost,
      verification: await verifyPlatformOfficeIngressResources(ctx, namespace, appName, ingressName, ingressHost),
    };
  }

export function collectIngressHosts(ctx: K8sContext, doc: k8s.V1Ingress): string[] {
    return (doc.spec?.rules || [])
      .map((rule) => String(rule.host || '').trim())
      .filter((host) => Boolean(host));
  }

export function isOfficeIngressHost(ctx: K8sContext, host: string): boolean {
    if (host === runtimeConfig.ingressDomain || host.endsWith(`.${runtimeConfig.ingressDomain}`)) {
      return true;
    }
    return isPrivateIPv4(ctx, host);
  }

export function isPrivateIPv4(ctx: K8sContext, host: string): boolean {
    const segments = host.split('.');
    if (segments.length !== 4 || !segments.every((segment) => /^\d+$/.test(segment))) {
      return false;
    }
    const [a, b, c, d] = segments.map((segment) => Number(segment));
    if ([a, b, c, d].some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return false;
    }
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }

export async function verifyPlatformOfficeIngressResources(ctx: K8sContext, 
    namespace: string,
    appName: string,
    ingressName: string,
    ingressHost?: string
  ): Promise<PlatformOfficeIngressApplyResult['verification']> {
    if (!ctx.coreApi || !ctx.appsApi || !ctx.networkingApi) {
      return {
        namespace: { status: 'skipped', detail: 'K8s 客户端未初始化，跳过校验。' },
        deployment: { status: 'skipped', detail: 'K8s 客户端未初始化，跳过校验。' },
        service: { status: 'skipped', detail: 'K8s 客户端未初始化，跳过校验。' },
        ingress: { status: 'skipped', detail: 'K8s 客户端未初始化，跳过校验。' },
      };
    }

    const namespaceCheck = await safeVerify(ctx, async () => {
      const result = await ctx.coreApi!.readNamespace(namespace);
      const phase = result.body.status?.phase || 'Unknown';
      if (phase === 'Active') {
        return { status: 'ready' as const, detail: `Namespace ${namespace} 已处于 Active。` };
      }
      return { status: 'pending' as const, detail: `Namespace ${namespace} 当前状态: ${phase}。` };
    });

    const deploymentCheck = await safeVerify(ctx, async () => {
      const result = await ctx.appsApi!.readNamespacedDeployment(appName, namespace);
      const desired = result.body.spec?.replicas || 0;
      const available = result.body.status?.availableReplicas || 0;
      if (desired > 0 && available >= desired) {
        return { status: 'ready' as const, detail: `Deployment 就绪副本 ${available}/${desired}。` };
      }
      return { status: 'pending' as const, detail: `Deployment 副本就绪中 ${available}/${desired}。` };
    });

    const serviceCheck = await safeVerify(ctx, async () => {
      const result = await ctx.coreApi!.readNamespacedService(appName, namespace);
      const clusterIP = result.body.spec?.clusterIP;
      if (clusterIP && clusterIP !== 'None') {
        return { status: 'ready' as const, detail: `Service ClusterIP: ${clusterIP}。` };
      }
      return { status: 'pending' as const, detail: 'Service 已创建，等待分配可用 ClusterIP。' };
    });

    const ingressCheck = await safeVerify(ctx, async () => {
      const result = await ctx.networkingApi!.readNamespacedIngress(ingressName, namespace);
      const hosts = (result.body.spec?.rules || []).map((rule) => rule.host).filter(Boolean) as string[];
      const hasHost = ingressHost ? hosts.includes(ingressHost) : hosts.length > 0;
      const className = result.body.spec?.ingressClassName || result.body.metadata?.annotations?.['kubernetes.io/ingress.class'];
      const whitelist = result.body.metadata?.annotations?.['nginx.ingress.kubernetes.io/whitelist-source-range'];
      if (hasHost && className === runtimeConfig.ingressClassName && whitelist === runtimeConfig.officeNetworkCidrs) {
        return { status: 'ready' as const, detail: `Ingress 校验通过，host: ${hosts.join(', ')}。` };
      }
      return {
        status: 'pending' as const,
        detail: `Ingress 已创建，等待配置完全生效（class=${className || 'n/a'}, host=${hosts.join(', ') || 'n/a'}）。`,
      };
    });

    return {
      namespace: namespaceCheck,
      deployment: deploymentCheck,
      service: serviceCheck,
      ingress: ingressCheck,
    };
  }

export async function safeVerify(ctx: K8sContext, 
    reader: () => Promise<{ status: 'ready' | 'pending'; detail: string }>
  ): Promise<{ status: 'ready' | 'pending' | 'failed'; detail: string }> {
    try {
      return await reader();
    } catch (error) {
      return {
        status: 'failed',
        detail: error instanceof Error ? error.message : '校验失败',
      };
    }
  }
