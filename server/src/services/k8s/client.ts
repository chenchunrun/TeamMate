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
import { parseCpu, parseCpuUsageToMilli, parseMemory, parseMemoryUsageToGi } from './helpers';

export function getRuntimeStatus(ctx: K8sContext) {
    return {
      provider: ctx.mode,
      configured: ctx.mode === 'mock' || (!ctx.initError && ctx.missingConfig.length === 0),
      missingConfig: ctx.missingConfig,
      initError: ctx.initError || null,
      clusterName: runtimeConfig.clusterName,
      clusterVersion: runtimeConfig.clusterVersion,
      kubeconfig: ctx.mode === 'real' ? process.env.KUBECONFIG || 'default' : null,
    };
  }

export async function getClusterInfo(ctx: K8sContext): Promise<K8sCluster> {
    if (ctx.mode === 'mock' || !ctx.coreApi) {
      return store.getK8sCluster();
    }

    const [nodes, pods, services, ingresses] = await Promise.all([
      listNodes(ctx, ),
      ctx.coreApi.listPodForAllNamespaces(),
      ctx.coreApi.listServiceForAllNamespaces(),
      ctx.networkingApi!.listIngressForAllNamespaces(),
    ]);

    return {
      name: runtimeConfig.clusterName,
      version: runtimeConfig.clusterVersion,
      nodes,
      totalPods: pods.body.items.length,
      totalServices: services.body.items.length,
      totalIngresses: ingresses.body.items.length,
    };
  }

export async function listNodes(ctx: K8sContext): Promise<K8sNode[]> {
    if (ctx.mode === 'mock' || !ctx.coreApi) {
      return store.getK8sCluster().nodes;
    }

    const response = await ctx.coreApi.listNode();
    return response.body.items.map((node: k8s.V1Node) => {
      const cpu = node.status?.capacity?.cpu || '0';
      const memory = node.status?.capacity?.memory || '0';
      const statusCondition = node.status?.conditions?.find((condition: k8s.V1NodeCondition) => condition.type === 'Ready');
      return {
        name: node.metadata?.name || 'unknown',
        role: node.metadata?.labels?.['node-role.kubernetes.io/control-plane'] ? 'master' : 'worker',
        status: statusCondition?.status === 'True' ? 'Ready' : 'NotReady',
        cpu: { current: 0, total: parseCpu(ctx, cpu), unit: 'm' },
        memory: { current: 0, total: parseMemory(ctx, memory), unit: 'Gi' },
        pods: 0,
        version: node.status?.nodeInfo?.kubeletVersion || runtimeConfig.clusterVersion,
      };
    });
  }

export async function listNamespaces(ctx: K8sContext): Promise<K8sNamespace[]> {
    if (ctx.mode === 'mock' || !ctx.coreApi) {
      return [
        { name: 'default', status: 'Active' },
        { name: 'production', status: 'Active' },
        { name: 'staging', status: 'Active' },
        { name: 'ai-platform', status: 'Active' },
        { name: 'data-science', status: 'Active' },
        { name: 'training', status: 'Active' },
        { name: 'kube-system', status: 'Active' },
      ];
    }

    const response = await ctx.coreApi.listNamespace();
    return response.body.items.map((item: k8s.V1Namespace) => ({
      name: item.metadata?.name || 'default',
      status: item.status?.phase || 'Unknown',
    }));
  }

export async function listPodUsageMetrics(ctx: K8sContext, namespace: string): Promise<
    Array<{
      name: string;
      namespace: string;
      cpuMilli: number;
      memoryGi: number;
      timestamp?: string;
    }>
  > {
    if (ctx.mode === 'mock' || !ctx.customObjectsApi) {
      return [];
    }

    try {
      const response = await ctx.customObjectsApi.listNamespacedCustomObject(
        'metrics.k8s.io',
        'v1beta1',
        namespace,
        'pods'
      );
      const body = response.body as {
        items?: Array<{
          metadata?: { name?: string; namespace?: string };
          timestamp?: string;
          containers?: Array<{ usage?: { cpu?: string; memory?: string } }>;
        }>;
      };

      return (body.items || []).map((item) => {
        const cpuMilli = (item.containers || []).reduce((sum, container) => {
          return sum + parseCpuUsageToMilli(ctx, container.usage?.cpu);
        }, 0);
        const memoryGi = (item.containers || []).reduce((sum, container) => {
          return sum + parseMemoryUsageToGi(ctx, container.usage?.memory);
        }, 0);

        return {
          name: item.metadata?.name || 'unknown',
          namespace: item.metadata?.namespace || namespace,
          cpuMilli: Number(cpuMilli.toFixed(2)),
          memoryGi: Number(memoryGi.toFixed(4)),
          timestamp: item.timestamp,
        };
      });
    } catch {
      return [];
    }
  }

export async function probePodMetricsApi(ctx: K8sContext, namespace: string): Promise<{
    available: boolean;
    detail: string;
    sampleCount: number;
  }> {
    if (ctx.mode === 'mock') {
      return {
        available: false,
        detail: 'mock 模式下未启用 metrics.k8s.io',
        sampleCount: 0,
      };
    }
    if (!ctx.customObjectsApi) {
      return {
        available: false,
        detail: 'Kubernetes CustomObjectsApi 未初始化',
        sampleCount: 0,
      };
    }

    try {
      const response = await ctx.customObjectsApi.listNamespacedCustomObject(
        'metrics.k8s.io',
        'v1beta1',
        namespace,
        'pods'
      );
      const body = response.body as { items?: unknown[] };
      const sampleCount = (body.items || []).length;
      return {
        available: true,
        detail: sampleCount > 0 ? `已获取 ${sampleCount} 条 Pod 指标样本` : 'metrics API 可访问，但当前无 Pod 指标样本',
        sampleCount,
      };
    } catch (error) {
      return {
        available: false,
        detail: error instanceof Error ? error.message : '读取 metrics.k8s.io 失败',
        sampleCount: 0,
      };
    }
  }
