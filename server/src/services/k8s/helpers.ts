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

export function resolveDeploymentStatus(ctx: K8sContext, availableReplicas = 0, replicas = 0): Deployment['status'] {
    if (replicas === 0) return 'stopped';
    if (availableReplicas >= replicas) return 'running';
    if (availableReplicas > 0) return 'pending';
    return 'pending';
  }

export function parseCpu(ctx: K8sContext, value: string) {
    if (value.endsWith('m')) return Number(value.replace('m', ''));
    return Number(value) * 1000;
  }

export function parseMemory(ctx: K8sContext, value: string) {
    if (value.endsWith('Ki')) return Math.round(Number(value.replace('Ki', '')) / 1024 / 1024);
    if (value.endsWith('Mi')) return Math.round(Number(value.replace('Mi', '')) / 1024);
    if (value.endsWith('Gi')) return Number(value.replace('Gi', ''));
    return Number(value);
  }

export function parseCpuUsageToMilli(ctx: K8sContext, value?: string) {
    if (!value) {
      return 0;
    }
    const normalized = value.trim();
    if (normalized.endsWith('n')) {
      return Number(normalized.slice(0, -1)) / 1_000_000;
    }
    if (normalized.endsWith('u')) {
      return Number(normalized.slice(0, -1)) / 1_000;
    }
    if (normalized.endsWith('m')) {
      return Number(normalized.slice(0, -1));
    }
    const cores = Number(normalized);
    return Number.isFinite(cores) ? cores * 1000 : 0;
  }

export function parseMemoryUsageToGi(ctx: K8sContext, value?: string) {
    if (!value) {
      return 0;
    }
    const bytes = parseMemoryQuantityToBytes(ctx, value);
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return 0;
    }
    return bytes / (1024 * 1024 * 1024);
  }

export function parseMemoryQuantityToBytes(ctx: K8sContext, value: string) {
    const normalized = value.trim();
    const matched = normalized.match(/^([0-9]+(?:\.[0-9]+)?)([a-zA-Z]+)?$/);
    if (!matched) {
      return Number.NaN;
    }
    const amount = Number(matched[1]);
    const unit = matched[2] || '';
    if (!Number.isFinite(amount)) {
      return Number.NaN;
    }
    const factors: Record<string, number> = {
      Ki: 1024,
      Mi: 1024 ** 2,
      Gi: 1024 ** 3,
      Ti: 1024 ** 4,
      Pi: 1024 ** 5,
      Ei: 1024 ** 6,
      K: 1000,
      M: 1000 ** 2,
      G: 1000 ** 3,
      T: 1000 ** 4,
      P: 1000 ** 5,
      E: 1000 ** 6,
      '': 1,
    };
    const factor = factors[unit];
    if (!factor) {
      return Number.NaN;
    }
    return amount * factor;
  }

export function toAge(ctx: K8sContext, value?: string | Date) {
    if (!value) return 'unknown';
    const createdAt = new Date(value);
    const diffMs = Date.now() - createdAt.getTime();
    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    if (days > 0) return `${days}d`;
    const hours = Math.floor(diffMs / (1000 * 60 * 60));
    if (hours > 0) return `${hours}h`;
    const minutes = Math.floor(diffMs / (1000 * 60));
    return `${Math.max(minutes, 1)}m`;
  }

export function buildEventHint(ctx: K8sContext, reason: string, message: string) {
    const normalizedReason = reason.toLowerCase();
    const normalizedMessage = message.toLowerCase();

    if (
      normalizedReason.includes('failedscheduling') ||
      normalizedMessage.includes('insufficient') ||
      normalizedMessage.includes('taint')
    ) {
      return '建议先检查节点可用资源、污点容忍和调度约束。';
    }

    if (
      normalizedReason.includes('failed') &&
      (normalizedMessage.includes('image') || normalizedMessage.includes('pull'))
    ) {
      return '建议检查 Harbor 镜像名称、Tag、拉取凭据和节点到仓库的连通性。';
    }

    if (
      normalizedReason.includes('imagepullbackoff') ||
      normalizedReason.includes('errimagepull') ||
      normalizedMessage.includes('image pull')
    ) {
      return '建议检查 Harbor 镜像名称、Tag、拉取凭据和节点到仓库的连通性。';
    }

    if (
      normalizedReason.includes('backoff') ||
      normalizedMessage.includes('crashloopbackoff') ||
      normalizedMessage.includes('back-off')
    ) {
      return '建议先查看容器启动日志、环境变量和探针配置。';
    }

    if (
      normalizedReason.includes('unhealthy') ||
      normalizedMessage.includes('readiness') ||
      normalizedMessage.includes('liveness')
    ) {
      return '建议检查健康检查探针、端口监听和应用启动耗时。';
    }

    return '建议结合最近事件与 Pod 日志进一步定位。';
  }

export function isNotFoundError(ctx: K8sContext, error: unknown) {
    const statusCode = (error as { statusCode?: number })?.statusCode;
    const exceptionCode = (error as { code?: number })?.code;
    const bodyCode = (error as { body?: { code?: number } })?.body?.code;
    return statusCode === 404 || exceptionCode === 404 || bodyCode === 404;
  }

export function k8sPatchOptions(contentType: 'application/merge-patch+json' | 'application/strategic-merge-patch+json') {
    return k8s.setHeaderOptions('Content-Type', contentType);
  }

export function toK8sErrorMessage(ctx: K8sContext, error: unknown) {
    if (error instanceof Error) {
      const statusCode = (error as { statusCode?: number })?.statusCode;
      const body = (error as { body?: unknown })?.body;
      if (statusCode && body) {
        try {
          return `${error.message} (status=${statusCode}, body=${JSON.stringify(body)})`;
        } catch {
          return `${error.message} (status=${statusCode})`;
        }
      }
      if (statusCode) {
        return `${error.message} (status=${statusCode})`;
      }
      return error.message;
    }
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
