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
import type { AuthUser } from '../../types';
import { validateManifestDocuments, ManifestOwnership } from './policy';
import { findDeploymentByName, getDeploymentById, listServices } from './workloads';
import { collectIngressHosts, isOfficeIngressHost, listIngresses } from './ingress';
import { createOrPatchConfigMap, createOrPatchDeployment, createOrPatchIngress, createOrPatchNamespace, createOrPatchPersistentVolumeClaim, createOrPatchSecret, createOrPatchService, createOrReplaceJob } from './create';

export async function applyDeploymentManifestBundle(ctx: K8sContext,
    manifest: string,
    createdBy: string,
    projectId: string,
    user: AuthUser,
    options: { ownership?: ManifestOwnership; stopOnError?: boolean } = {}
  ): Promise<DeploymentManifestImportResult> {
    const parsed = YAML.parseAllDocuments(manifest)
      .map((doc) => doc.toJSON() as Record<string, unknown> | null)
      .filter((doc): doc is Record<string, unknown> => Boolean(doc));
    const applied: DeploymentManifestImportResult['applied'] = [];
    const skipped: DeploymentManifestImportResult['skipped'] = [];
    const warnings: string[] = [];
    const project = store.getTeamProjectById(projectId);
    if (!project) {
      return {
        mode: ctx.mode,
        applied,
        skipped: [{ kind: 'Unknown', namespace: 'default', name: '-', reason: '项目不存在' }],
        warnings: [],
        deployments: [],
      };
    }
    const policy = validateManifestDocuments(parsed, project, user, options.ownership);
    if (!policy.valid) {
      return {
        mode: ctx.mode,
        applied,
        skipped: policy.errors.map((error) => ({
          kind: error.kind,
          namespace: error.namespace,
          name: error.name,
          reason: error.reason,
        })),
        warnings: ['存在不安全文档，未执行任何集群写入。'],
        deployments: [],
      };
    }
    const documents = policy.documents;

    if (!documents.length) {
      return {
        mode: ctx.mode,
        applied,
        skipped: [{ kind: 'Unknown', namespace: 'default', name: '-', reason: '未解析到有效 YAML 文档' }],
        warnings: ['请提供至少一个 Kubernetes 资源文档。'],
        deployments: [],
      };
    }

    if (ctx.mode === 'mock' || !ctx.appsApi || !ctx.coreApi) {
      return applyManifestInMock(ctx, documents, createdBy, projectId);
    }

    const deploymentRefs: Array<{ namespace: string; name: string }> = [];
    for (const item of documents) {
      const kind = String(item.kind || '').trim();
      const metadata = (item.metadata || {}) as Record<string, unknown>;
      const name = String(metadata.name || '').trim();
      const namespace = String(metadata.namespace || 'default').trim() || 'default';
      if (!kind || !name) {
        skipped.push({ kind: kind || 'Unknown', namespace, name: name || '-', reason: '缺少 kind 或 metadata.name' });
        continue;
      }

      try {
        if (kind === 'Namespace') {
          const action = await createOrPatchNamespace(ctx, item as unknown as k8s.V1Namespace);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace: '-', name, action });
          continue;
        }
        if (kind === 'PersistentVolumeClaim') {
          const action = await createOrPatchPersistentVolumeClaim(ctx, namespace, name, item as unknown as k8s.V1PersistentVolumeClaim);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        if (kind === 'ConfigMap') {
          const action = await createOrPatchConfigMap(ctx, namespace, name, item as unknown as k8s.V1ConfigMap);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        if (kind === 'Secret') {
          const action = await createOrPatchSecret(ctx, namespace, name, item as unknown as k8s.V1Secret);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        if (kind === 'Deployment') {
          const deploymentDoc = item as unknown as k8s.V1Deployment;
          deploymentDoc.metadata = {
            ...(deploymentDoc.metadata || {}),
            annotations: {
              ...(deploymentDoc.metadata?.annotations || {}),
              'teamwork/created-by': createdBy,
            },
          };
          const action = await createOrPatchDeployment(ctx, namespace, name, deploymentDoc);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          deploymentRefs.push({ namespace, name });
          continue;
        }
        if (kind === 'Service') {
          const action = await createOrPatchService(ctx, namespace, name, item as unknown as k8s.V1Service);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        if (kind === 'Job') {
          const action = await createOrReplaceJob(ctx, namespace, name, item as unknown as k8s.V1Job);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        if (kind === 'Ingress') {
          const hosts = collectIngressHosts(ctx, item as unknown as k8s.V1Ingress);
          const invalidHosts = hosts.filter((host) => !isOfficeIngressHost(ctx, host));
          if (invalidHosts.length > 0) {
            skipped.push({
              kind,
              namespace,
              name,
              reason: `Ingress host 非办公网域: ${invalidHosts.join(', ')}`,
            });
            warnings.push(`已拒绝 Ingress ${namespace}/${name}，仅允许 ${runtimeConfig.ingressDomain} 域名`);
            continue;
          }
          const action = await createOrPatchIngress(ctx, namespace, name, item as unknown as k8s.V1Ingress);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        skipped.push({ kind, namespace, name, reason: `当前不支持导入 ${kind}` });
      } catch (error) {
        skipped.push({
          kind,
          namespace,
          name,
          reason: error instanceof Error ? error.message : '处理失败',
        });
        if (options.stopOnError) break;
      }
    }

    const deployments = await Promise.all(
      deploymentRefs.map(async (ref) => findDeploymentByName(ctx, ref.namespace, ref.name))
    );

    return {
      mode: ctx.mode,
      applied,
      skipped,
      warnings,
      deployments: deployments.filter((item): item is Deployment => Boolean(item)),
    };
  }

export function validateDeploymentManifestBundle(
    ctx: K8sContext,
    manifest: string,
    projectId: string,
    user: AuthUser
  ): DeploymentManifestValidationResult {
    const documents = YAML.parseAllDocuments(manifest)
      .map((doc) => doc.toJSON() as Record<string, unknown> | null)
      .filter((doc): doc is Record<string, unknown> => Boolean(doc));
    const project = store.getTeamProjectById(projectId);
    const policy = project
      ? validateManifestDocuments(documents, project, user)
      : {
          valid: false,
          documents: [],
          errors: [{ index: 0, kind: 'Unknown', namespace: 'default', name: '-', reason: '项目不存在' }],
        };
    const skipped = policy.errors.map((error) => ({
      kind: error.kind,
      namespace: error.namespace,
      name: error.name,
      reason: error.reason,
    }));

    if (!documents.length) {
      skipped.push({ kind: 'Unknown', namespace: 'default', name: '-', reason: '未解析到有效 YAML 文档' });
    }

    return {
      mode: ctx.mode,
      valid: policy.valid && documents.length > 0,
      parsedDocuments: documents.length,
      applicableDocuments: policy.valid ? documents.length : 0,
      skipped,
      warnings: policy.valid ? [] : ['存在不安全文档，未执行任何集群写入。'],
    };
  }

export function resourceIdentity(document: Record<string, unknown>): string {
  const metadata = (document.metadata || {}) as { name?: string; namespace?: string };
  return `${document.kind}:${metadata.namespace || 'default'}:${metadata.name || ''}`;
}

export function remainingManifest(
  manifest: string,
  applied: Array<{ kind: string; namespace: string; name: string; action?: string }>
): string {
  const completed = new Set(applied.map((item) => `${item.kind}:${item.namespace}:${item.name}`));
  const KIND_ORDER = ['Namespace', 'Secret', 'ConfigMap', 'PersistentVolumeClaim', 'Deployment', 'Service', 'Job', 'Ingress'];
  return YAML.parseAllDocuments(manifest)
    .map((document) => document.toJSON() as Record<string, unknown> | null)
    .filter((document): document is Record<string, unknown> => Boolean(document))
    .filter((document) => !completed.has(resourceIdentity(document)))
    .sort((left, right) => KIND_ORDER.indexOf(String(left.kind)) - KIND_ORDER.indexOf(String(right.kind)))
    .map((document) => YAML.stringify(document))
    .join('---\n');
}

export async function runDeploymentHealthChecks(ctx: K8sContext, 
    deploymentIds: string[],
    options: { waitForReady?: boolean; timeoutMs?: number; intervalMs?: number } = {}
  ): Promise<DeploymentHealthCheckReport[]> {
    const reports: DeploymentHealthCheckReport[] = [];
    const waitForReady = options.waitForReady === true;
    const timeoutMs = Number.isFinite(options.timeoutMs) && (options.timeoutMs as number) > 0
      ? Math.floor(options.timeoutMs as number)
      : 60_000;
    const intervalMs = Number.isFinite(options.intervalMs) && (options.intervalMs as number) > 0
      ? Math.floor(options.intervalMs as number)
      : 3_000;

    for (const deploymentId of deploymentIds) {
      let latest = await evaluateDeploymentHealth(ctx, deploymentId);
      if (waitForReady && latest.level !== 'healthy') {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, intervalMs));
          latest = await evaluateDeploymentHealth(ctx, deploymentId);
          if (latest.level === 'healthy') {
            break;
          }
        }
      }
      reports.push(latest);
    }
    return reports;
  }

export function applyManifestInMock(ctx: K8sContext,
    documents: Array<Record<string, unknown>>,
    createdBy: string,
    projectId: string
  ): DeploymentManifestImportResult {
    const applied: DeploymentManifestImportResult['applied'] = [];
    const skipped: DeploymentManifestImportResult['skipped'] = [];
    const warnings: string[] = [];
    const pvcDefs = new Map<string, { size: string; storageClassName?: string; accessMode?: 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany' }>();
    const ingressByService = new Map<string, string>();

    documents.forEach((item) => {
      const kind = String(item.kind || '').trim();
      const metadata = (item.metadata || {}) as Record<string, unknown>;
      const name = String(metadata.name || '').trim();
      const namespace = String(metadata.namespace || 'default').trim() || 'default';
      if (!kind || !name) {
        return;
      }
      if (kind === 'PersistentVolumeClaim') {
        const spec = (item.spec || {}) as Record<string, unknown>;
        const resources = (spec.resources || {}) as Record<string, unknown>;
        const requests = (resources.requests || {}) as Record<string, unknown>;
        const accessModes = Array.isArray(spec.accessModes) ? spec.accessModes : [];
        pvcDefs.set(`${namespace}/${name}`, {
          size: String(requests.storage || '10Gi'),
          storageClassName: spec.storageClassName ? String(spec.storageClassName) : undefined,
          accessMode: (accessModes[0] as 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany' | undefined) || 'ReadWriteOnce',
        });
      }
      if (kind === 'ConfigMap' || kind === 'Secret' || kind === 'Job' || kind === 'Namespace' || kind === 'Service') {
        applied.push({ kind, namespace, name, action: 'created' });
      }
      if (kind === 'Ingress') {
        const spec = (item.spec || {}) as Record<string, unknown>;
        const rules = Array.isArray(spec.rules) ? spec.rules : [];
        const invalidHosts: string[] = [];
        rules.forEach((rule) => {
          const ruleObj = (rule || {}) as Record<string, unknown>;
          const host = String(ruleObj.host || '').trim();
          if (host && !isOfficeIngressHost(ctx, host)) {
            invalidHosts.push(host);
            return;
          }
          const http = (ruleObj.http || {}) as Record<string, unknown>;
          const paths = Array.isArray(http.paths) ? http.paths : [];
          paths.forEach((path) => {
            const pathObj = (path || {}) as Record<string, unknown>;
            const backend = (pathObj.backend || {}) as Record<string, unknown>;
            const service = (backend.service || {}) as Record<string, unknown>;
            const serviceName = String(service.name || '').trim();
            if (serviceName && host) {
              ingressByService.set(`${namespace}/${serviceName}`, host);
            }
          });
        });
        if (invalidHosts.length > 0) {
          skipped.push({
            kind,
            namespace,
            name,
            reason: `Ingress host 非办公网域: ${invalidHosts.join(', ')}`,
          });
          warnings.push(`mock 模式已拒绝 Ingress ${namespace}/${name}，仅允许 ${runtimeConfig.ingressDomain} 域名`);
        }
      }
    });

    const importedDeployments: Deployment[] = [];
    documents.forEach((item) => {
      const kind = String(item.kind || '').trim();
      const metadata = (item.metadata || {}) as Record<string, unknown>;
      const name = String(metadata.name || '').trim();
      const namespace = String(metadata.namespace || 'default').trim() || 'default';
      if (!kind || !name) {
        skipped.push({ kind: kind || 'Unknown', namespace, name: name || '-', reason: '缺少 kind 或 metadata.name' });
        return;
      }
      if (kind !== 'Deployment') {
        if (!['Service', 'Ingress', 'PersistentVolumeClaim', 'Namespace', 'ConfigMap', 'Secret', 'Job'].includes(kind)) {
          skipped.push({ kind, namespace, name, reason: 'mock 模式仅跟踪 Deployment/Service/Ingress/PVC/ConfigMap/Secret/Job' });
        }
        return;
      }

      const spec = (item.spec || {}) as Record<string, unknown>;
      const template = (spec.template || {}) as Record<string, unknown>;
      const podSpec = ((template.spec || {}) as Record<string, unknown>);
      const containers = Array.isArray(podSpec.containers) ? podSpec.containers : [];
      const primaryContainer = (containers[0] || {}) as Record<string, unknown>;
      const image = String(primaryContainer.image || '').trim();
      if (!image) {
        skipped.push({ kind, namespace, name, reason: 'Deployment 缺少容器镜像' });
        return;
      }

      const ports = (Array.isArray(primaryContainer.ports) ? primaryContainer.ports : [])
        .map((port) => {
          const portObj = (port || {}) as Record<string, unknown>;
          const containerPort = Number(portObj.containerPort || 0);
          return containerPort > 0
            ? { containerPort, servicePort: containerPort, protocol: 'TCP' as const }
            : null;
        })
        .filter((port): port is { containerPort: number; servicePort: number; protocol: 'TCP' } => Boolean(port));
      const envEntries = (Array.isArray(primaryContainer.env) ? primaryContainer.env : [])
        .map((entry) => {
          const envObj = (entry || {}) as Record<string, unknown>;
          const envName = String(envObj.name || '').trim();
          if (!envName) {
            return null;
          }
          if ('value' in envObj && envObj.value !== undefined) {
            return [envName, String(envObj.value || '')] as const;
          }
          return null;
        })
        .filter((entry): entry is readonly [string, string] => Boolean(entry));
      const envSecrets = (Array.isArray(primaryContainer.env) ? primaryContainer.env : [])
        .map((entry) => {
          const envObj = (entry || {}) as Record<string, unknown>;
          const envName = String(envObj.name || '').trim();
          const valueFrom = (envObj.valueFrom || {}) as Record<string, unknown>;
          const secretKeyRef = (valueFrom.secretKeyRef || {}) as Record<string, unknown>;
          const secretName = String(secretKeyRef.name || '').trim();
          const secretKey = String(secretKeyRef.key || '').trim();
          if (!envName || !secretName || !secretKey) {
            return null;
          }
          return { envName, secretName, secretKey };
        })
        .filter((entry): entry is { envName: string; secretName: string; secretKey: string } => Boolean(entry));
      const replicas = Number(spec.replicas || 1);
      const ingressHost = ingressByService.get(`${namespace}/${name}`);

      const volumes = Array.isArray(podSpec.volumes) ? podSpec.volumes : [];
      const pvcVolume = volumes
        .map((volume) => (volume || {}) as Record<string, unknown>)
        .find((volume) => {
          const pvc = (volume.persistentVolumeClaim || {}) as Record<string, unknown>;
          return Boolean(String(pvc.claimName || '').trim());
        });
      const pvcClaimName = pvcVolume
        ? String(((pvcVolume.persistentVolumeClaim || {}) as Record<string, unknown>).claimName || '').trim()
        : '';
      const volumeMounts = Array.isArray(primaryContainer.volumeMounts) ? primaryContainer.volumeMounts : [];
      const matchedMount = volumeMounts
        .map((mount) => (mount || {}) as Record<string, unknown>)
        .find((mount) => String(mount.name || '') === String(pvcVolume?.name || ''));
      const mountPath = String(matchedMount?.mountPath || '/data');
      const pvcKey = `${namespace}/${pvcClaimName}`;
      const pvcDef = pvcDefs.get(pvcKey);

      const persistence = pvcClaimName
        ? {
            enabled: true,
            pvcName: pvcClaimName,
            mountPath,
            size: pvcDef?.size || '10Gi',
            storageClassName: pvcDef?.storageClassName,
            accessMode: pvcDef?.accessMode || 'ReadWriteOnce',
          }
        : undefined;

      const existed = store.getDeployments().find((deployment) => deployment.name === name && deployment.namespace === namespace);
      const payload = {
        name,
        namespace,
        projectId,
        image,
        replicas: Number.isFinite(replicas) && replicas > 0 ? Math.floor(replicas) : 1,
        ports: ports.length ? ports : [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' as const }],
        ingressEnabled: Boolean(ingressHost),
        ingressHost,
        labels: { app: name },
        env: Object.fromEntries(envEntries),
        envSecrets,
        createdBy,
        persistence,
      };

      const deployment = existed
        ? store.updateDeployment(existed.id, payload)
        : store.createDeployment(payload);
      if (deployment) {
        importedDeployments.push(deployment);
      }

      applied.push({
        kind: 'Deployment',
        namespace,
        name,
        action: existed ? 'updated' : 'created',
      });
    });

    if (!applied.length) {
      warnings.push('未在编排文档中识别到可导入的 Deployment。');
    }
    return {
      mode: ctx.mode,
      applied,
      skipped,
      warnings,
      deployments: importedDeployments,
    };
  }

export async function evaluateDeploymentHealth(ctx: K8sContext, deploymentId: string): Promise<DeploymentHealthCheckReport> {
    const deployment = await getDeploymentById(ctx, deploymentId);
    if (!deployment) {
      return {
        deploymentId,
        deploymentName: 'unknown',
        namespace: 'unknown',
        checkedAt: new Date().toISOString(),
        level: 'critical',
        checks: [
          {
            id: 'deployment-exists',
            name: '部署存在性',
            status: 'failed',
            detail: 'Deployment not found',
          },
        ],
      };
    }

    const checks: DeploymentHealthCheckReport['checks'] = [];
    const running = deployment.status === 'running' && deployment.availableReplicas >= deployment.replicas;
    checks.push({
      id: 'deployment-ready',
      name: 'Deployment 副本就绪',
      status: running ? 'passed' : 'failed',
      detail: `状态 ${deployment.status}，就绪副本 ${deployment.availableReplicas}/${deployment.replicas}`,
    });

    const services = await listServices(ctx, deployment.namespace);
    const service = services.find((item) => item.name === deployment.name);
    checks.push({
      id: 'service-exists',
      name: 'Service 可用',
      status: service ? 'passed' : 'failed',
      detail: service ? `端口 ${service.ports.map((port) => String(port.servicePort)).join(', ')}` : '未找到同名 Service',
    });

    if (deployment.ingressEnabled) {
      const ingresses = await listIngresses(ctx, deployment.namespace);
      const ingress = ingresses.find((item) => item.backend.serviceName === deployment.name);
      const host = ingress?.host || deployment.ingressHost || '';
      if (!ingress) {
        checks.push({
          id: 'ingress-exists',
          name: 'Ingress 存在性',
          status: 'failed',
          detail: '未找到关联 Ingress',
        });
      } else if (!host) {
        checks.push({
          id: 'ingress-host',
          name: 'Ingress Host 配置',
          status: 'warning',
          detail: 'Ingress 未配置 host',
        });
      } else if (!isOfficeIngressHost(ctx, host)) {
        checks.push({
          id: 'ingress-office-domain',
          name: 'Ingress 办公网域',
          status: 'failed',
          detail: `Host ${host} 不在办公网域 ${runtimeConfig.ingressDomain} 内`,
        });
      } else {
        checks.push({
          id: 'ingress-office-domain',
          name: 'Ingress 办公网域',
          status: 'passed',
          detail: `Host ${host}`,
        });
      }
    }

    if (deployment.persistence?.enabled && deployment.persistence.pvcName) {
      if (ctx.mode === 'mock' || !ctx.coreApi) {
        checks.push({
          id: 'pvc-bound',
          name: 'PVC 绑定状态',
          status: 'passed',
          detail: `mock 模式按已配置处理: ${deployment.persistence.pvcName}`,
        });
      } else {
        try {
          const pvc = await ctx.coreApi.readNamespacedPersistentVolumeClaim({
            name: deployment.persistence.pvcName,
            namespace: deployment.namespace,
          });
          const phase = pvc.status?.phase || 'Unknown';
          checks.push({
            id: 'pvc-bound',
            name: 'PVC 绑定状态',
            status: phase === 'Bound' ? 'passed' : 'warning',
            detail: `PVC ${deployment.persistence.pvcName} phase=${phase}`,
          });
        } catch (error) {
          checks.push({
            id: 'pvc-bound',
            name: 'PVC 绑定状态',
            status: 'failed',
            detail: error instanceof Error ? error.message : '读取 PVC 失败',
          });
        }
      }
    }

    const hasFailed = checks.some((item) => item.status === 'failed');
    const hasWarning = checks.some((item) => item.status === 'warning');
    return {
      deploymentId: deployment.id,
      deploymentName: deployment.name,
      namespace: deployment.namespace,
      checkedAt: new Date().toISOString(),
      level: hasFailed ? 'critical' : hasWarning ? 'warning' : 'healthy',
      checks,
    };
  }
