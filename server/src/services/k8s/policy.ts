import * as k8s from '@kubernetes/client-node';
import { runtimeConfig } from '../../config/platform';
import type { AuthUser, TeamProject } from '../../types';

export interface ManifestPolicyError {
  index: number;
  kind: string;
  namespace: string;
  name: string;
  reason: string;
}

export interface ManifestPolicyResult {
  valid: boolean;
  documents: Array<Record<string, unknown>>;
  errors: ManifestPolicyError[];
}

const SUPPORTED_KINDS = new Set(['Namespace', 'PersistentVolumeClaim', 'ConfigMap', 'Secret', 'Deployment', 'Service', 'Job', 'Ingress']);
const SENSITIVE_ENV = /(PASS(WORD)?|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY)/i;
const DEFAULT_SECRET_VALUES = new Set(['change-me', 'demo123']);

function accessAuthorizeUrl(): string {
  return process.env.PLATFORM_ACCESS_AUTHORIZE_URL || '';
}

function isAllowedIngressHost(host: string): boolean {
  if (host === runtimeConfig.ingressDomain || host.endsWith(`.${runtimeConfig.ingressDomain}`)) return true;
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) || (parts[0] === 192 && parts[1] === 168);
}

export interface ManifestOwnership {
  migrationRunId?: string;
  applicationEnvironmentId?: string;
  deliveryRunId?: string;
  managed?: boolean;
}

function normalizeDocument(item: Record<string, unknown>, project: TeamProject, ownership: ManifestOwnership = {}): Record<string, unknown> {
  const document = structuredClone(item);
  const metadata = (document.metadata || {}) as k8s.V1ObjectMeta;
  document.metadata = metadata;
  if (document.kind !== 'Namespace') {
    metadata.namespace = metadata.namespace || 'default';
  }

  const hasOwnership = ownership.managed || ownership.migrationRunId || ownership.applicationEnvironmentId || ownership.deliveryRunId;
  if (hasOwnership) {
    metadata.annotations = {
      ...(metadata.annotations || {}),
      'teamwork/project-id': project.id,
      ...(ownership.migrationRunId ? { 'teamwork/migration-run-id': ownership.migrationRunId } : {}),
      ...(ownership.applicationEnvironmentId ? { 'teamwork/application-environment-id': ownership.applicationEnvironmentId } : {}),
      ...(ownership.deliveryRunId ? { 'teamwork/delivery-run-id': ownership.deliveryRunId } : {}),
      ...(ownership.managed ? { 'teamwork/managed': 'true' } : {}),
    };
  }
  if (document.kind === 'Deployment' || document.kind === 'Job') {
    metadata.annotations = {
      ...(metadata.annotations || {}),
      'teamwork/project-id': project.id,
    };
  }
  if (document.kind === 'Service') {
    const service = document as unknown as k8s.V1Service;
    service.spec = { ...(service.spec || {}), type: 'ClusterIP' };
  }
  if (document.kind === 'Ingress') {
    const ingress = document as unknown as k8s.V1Ingress;
    ingress.metadata = {
      ...(ingress.metadata || {}),
      annotations: {
        ...(ingress.metadata?.annotations || {}),
        'kubernetes.io/ingress.class': runtimeConfig.ingressClassName,
        'nginx.ingress.kubernetes.io/whitelist-source-range': runtimeConfig.officeNetworkCidrs,
        'teamwork/office-network-only': 'true',
      },
    };
    ingress.spec = { ...(ingress.spec || {}), ingressClassName: runtimeConfig.ingressClassName };
  }
  return document;
}

function podSpecFor(document: Record<string, unknown>): k8s.V1PodSpec | undefined {
  if (document.kind === 'Deployment') {
    return (document as unknown as k8s.V1Deployment).spec?.template?.spec;
  }
  if (document.kind === 'Job') {
    return (document as unknown as k8s.V1Job).spec?.template?.spec;
  }
  return undefined;
}

function validatePodSpec(spec: k8s.V1PodSpec | undefined): string[] {
  if (!spec) return ['缺少 Pod spec'];
  const errors: string[] = [];
  if (spec.hostPID || spec.hostIPC || spec.hostNetwork) errors.push('禁止使用宿主 PID/IPC/Network');
  if (spec.serviceAccountName && spec.serviceAccountName !== 'default') errors.push('禁止未授权 ServiceAccount');
  if ((spec.volumes || []).some((volume) => volume.hostPath)) errors.push('禁止 hostPath 卷');

  for (const container of spec.containers || []) {
    const security = container.securityContext;
    if (security?.privileged) errors.push(`容器 ${container.name} 禁止 privileged`);
    if (security?.allowPrivilegeEscalation) errors.push(`容器 ${container.name} 禁止提权`);
    if (security?.capabilities?.add?.length) errors.push(`容器 ${container.name} 禁止新增 capabilities`);
    if (!container.image?.trim()) errors.push(`容器 ${container.name} 缺少镜像`);
    for (const env of container.env || []) {
      const value = env.value?.trim();
      if (value && DEFAULT_SECRET_VALUES.has(value.toLowerCase())) {
        errors.push(`环境变量 ${env.name} 禁止使用默认凭据`);
      }
      if (env.name && SENSITIVE_ENV.test(env.name) && env.value !== undefined) {
        errors.push(`敏感环境变量 ${env.name} 必须使用 Secret 引用`);
      }
    }
  }
  return errors;
}

function validateSecret(document: Record<string, unknown>): string[] {
  const secret = document as unknown as k8s.V1Secret;
  const plainValues = Object.values(secret.stringData || {});
  const decodedValues = Object.values(secret.data || {}).map((value) => Buffer.from(value, 'base64').toString('utf8'));
  const hasDefaultCredential = [...plainValues, ...decodedValues]
    .some((value) => DEFAULT_SECRET_VALUES.has(value.trim().toLowerCase()));
  return hasDefaultCredential ? ['Secret 禁止使用默认凭据'] : [];
}

export function validateManifestDocuments(
  documents: unknown[],
  project: TeamProject,
  user: AuthUser,
  ownership: ManifestOwnership = {}
): ManifestPolicyResult {
  const errors: ManifestPolicyError[] = [];
  const normalizedDocuments = documents.map((value, index) => {
    const item = (value || {}) as Record<string, unknown>;
    const metadata = (item.metadata || {}) as k8s.V1ObjectMeta;
    const kind = String(item.kind || '').trim();
    const name = String(metadata.name || '').trim();
    const namespace = String(metadata.namespace || 'default').trim() || 'default';
    const push = (reason: string) => errors.push({ index, kind: kind || 'Unknown', namespace, name: name || '-', reason });

    if (!kind || !name) push('缺少 kind 或 metadata.name');
    if (!SUPPORTED_KINDS.has(kind)) push(`当前不支持导入 ${kind || 'Unknown'}`);
    if (kind === 'Namespace') {
      if (user.role !== 'admin') push('Namespace 导入仅允许 admin');
      if (!project.namespaces.includes(name)) push('Namespace 不在所选项目白名单中');
    } else if (!project.namespaces.includes(namespace)) {
      push('namespace 不在所选项目白名单中');
    }

    const podErrors = kind === 'Deployment' || kind === 'Job'
      ? validatePodSpec(podSpecFor(item))
      : [];
    errors.push(...podErrors.map((reason) => ({ index, kind, namespace, name: name || '-', reason })));

    if (kind === 'Secret') {
      errors.push(...validateSecret(item).map((reason) => ({ index, kind, namespace, name: name || '-', reason })));
    }

    if (kind === 'Service') {
      const type = (item as unknown as k8s.V1Service).spec?.type || 'ClusterIP';
      if (type !== 'ClusterIP') push('Service 仅允许 ClusterIP');
    }
    if (kind === 'Ingress') {
      const rules = (item as unknown as k8s.V1Ingress).spec?.rules || [];
      for (const host of rules.map((rule) => String(rule.host || '').trim()).filter(Boolean)) {
        if (!isAllowedIngressHost(host)) push(`Ingress host 非办公网域: ${host}`);
      }
      const metadata = (item.metadata || {}) as k8s.V1ObjectMeta;
      const annotations = (metadata.annotations || {}) as Record<string, string>;
      const userAuthUrl = annotations['nginx.ingress.kubernetes.io/auth-url'];
      const fixedAuthorizeUrl = accessAuthorizeUrl();
      if (userAuthUrl !== undefined) {
        if (!fixedAuthorizeUrl) {
          push('未配置 PLATFORM_ACCESS_AUTHORIZE_URL，禁止自定义 auth-url');
        } else if (userAuthUrl !== fixedAuthorizeUrl) {
          push(`Ingress auth-url 必须与管理员配置的授权地址一致: ${fixedAuthorizeUrl}`);
        }
      }
    }

    return normalizeDocument(item, project, ownership);
  });

  return { valid: errors.length === 0, documents: normalizedDocuments, errors };
}
