import { v4 as uuidv4 } from 'uuid';
import { join } from 'path';
import { store } from './store';
import { k8sService } from './k8s';
import { harborService } from './harbor';
import { monitorService } from './monitor';
import { broadcast } from '../index';
import { runtimeConfig } from '../config/platform';
import { loadDocument, saveDocument } from './persistence/documentStore';
import type {
  Deployment,
  DeploymentReleaseRequest,
  DeploymentChangeRecord,
  DeploymentAuditExportTask,
  DeploymentReleaseObservationReport,
  DeploymentRollbackCandidate,
} from '../types';

export const releaseRequests: DeploymentReleaseRequest[] = [];

export const changeRecords: DeploymentChangeRecord[] = [];

export const auditExportTasks: DeploymentAuditExportTask[] = [];

export const auditExportArtifacts = new Map<string, string>();

export const releaseObservations = new Map<string, DeploymentReleaseObservationReport>();

export const releaseObservationWindowMs = (() => {
  const raw = Number(process.env.RELEASE_OBSERVATION_WINDOW_MS || 5 * 60 * 1000);
  if (!Number.isFinite(raw) || raw <= 0) {
    return 5 * 60 * 1000;
  }
  return Math.floor(raw);
})();

export const autoRollbackOnObservationFailure = process.env.RELEASE_OBSERVATION_AUTO_ROLLBACK !== 'false';

export const lightweightDeliveryMode = process.env.LIGHTWEIGHT_DELIVERY_MODE !== 'false';

export const persistenceEnabled =
  process.env.DEPLOYMENT_GOVERNANCE_PERSIST !== 'false' && process.env.NODE_ENV !== 'test';

export const persistenceFile = process.env.DEPLOYMENT_GOVERNANCE_STATE_FILE
  || join(process.cwd(), '.runtime', 'deployment-governance-state.json');

export let persistTimer: NodeJS.Timeout | undefined;

export type DeploymentGovernanceSnapshot = {
  version: 1;
  releaseRequests: DeploymentReleaseRequest[];
  changeRecords: DeploymentChangeRecord[];
  auditExportTasks: DeploymentAuditExportTask[];
  auditExportArtifacts: Record<string, string>;
  releaseObservations?: Record<string, DeploymentReleaseObservationReport>;
};

export type AuditRange = 'all' | '24h' | '7d' | '30d';

export function resolveRangeMs(range: AuditRange) {
  if (range === '24h') return 24 * 60 * 60 * 1000;
  if (range === '7d') return 7 * 24 * 60 * 60 * 1000;
  if (range === '30d') return 30 * 24 * 60 * 60 * 1000;
  return null;
}

export function persistGovernanceState() {
  if (!persistenceEnabled) {
    return;
  }
  const snapshot: DeploymentGovernanceSnapshot = {
    version: 1,
    releaseRequests,
    changeRecords,
    auditExportTasks,
    auditExportArtifacts: Object.fromEntries(auditExportArtifacts.entries()),
    releaseObservations: Object.fromEntries(releaseObservations.entries()),
  };
  try {
    saveDocument('deployment-governance-state', JSON.stringify(snapshot, null, 2), persistenceFile);
  } catch (error) {
    console.error('Failed to persist deployment governance state:', error);
  }
}

export function schedulePersistGovernanceState() {
  if (!persistenceEnabled) {
    return;
  }
  if (persistTimer) {
    clearTimeout(persistTimer);
  }
  persistTimer = setTimeout(() => {
    persistGovernanceState();
    persistTimer = undefined;
  }, 50);
}

export function loadPersistedGovernanceState() {
  if (!persistenceEnabled) {
    return;
  }
  const content = loadDocument('deployment-governance-state', persistenceFile);
  if (content === null) {
    return;
  }
  try {
    const snapshot = JSON.parse(content) as Partial<DeploymentGovernanceSnapshot>;
    if (!Array.isArray(snapshot.releaseRequests)
      || !Array.isArray(snapshot.changeRecords)
      || !Array.isArray(snapshot.auditExportTasks)) {
      return;
    }
    releaseRequests.splice(0, releaseRequests.length, ...snapshot.releaseRequests);
    changeRecords.splice(0, changeRecords.length, ...snapshot.changeRecords);
    auditExportTasks.splice(0, auditExportTasks.length, ...snapshot.auditExportTasks);
    auditExportTasks.forEach((task) => {
      task.summary.opsAuditCount = task.summary.opsAuditCount ?? 0;
    });
    auditExportArtifacts.clear();
    const artifacts = snapshot.auditExportArtifacts || {};
    Object.entries(artifacts).forEach(([taskId, artifact]) => {
      if (typeof artifact === 'string') {
        auditExportArtifacts.set(taskId, artifact);
      }
    });
    releaseObservations.clear();
    Object.entries(snapshot.releaseObservations || {}).forEach(([deploymentId, report]) => {
      if (report && typeof report === 'object') {
        releaseObservations.set(deploymentId, report);
      }
    });
  } catch (error) {
    console.error('Failed to load deployment governance state:', error);
  }
}

loadPersistedGovernanceState();

export function ensureBaselineChange(deployment: Deployment) {
  const hasHistory = changeRecords.some((record) => record.deploymentId === deployment.id);
  if (hasHistory) {
    return;
  }
  changeRecords.unshift({
    id: uuidv4(),
    deploymentId: deployment.id,
    deploymentName: deployment.name,
    namespace: deployment.namespace,
    type: 'deploy',
    toImage: deployment.image,
    reason: 'Initial baseline',
    operator: {
      id: deployment.createdBy || 'system',
      name: deployment.createdBy ? `用户-${deployment.createdBy}` : 'system',
    },
    createdAt: deployment.createdAt,
  });
  schedulePersistGovernanceState();
}

export function addChangeRecord(params: {
  deployment: Deployment;
  operator: { id: string; name: string };
  type: DeploymentChangeRecord['type'];
  fromImage?: string;
  toImage?: string;
  reason?: string;
  relatedRequestId?: string;
}) {
  changeRecords.unshift({
    id: uuidv4(),
    deploymentId: params.deployment.id,
    deploymentName: params.deployment.name,
    namespace: params.deployment.namespace,
    type: params.type,
    fromImage: params.fromImage,
    toImage: params.toImage,
    reason: params.reason,
    operator: params.operator,
    createdAt: new Date().toISOString(),
    relatedRequestId: params.relatedRequestId,
  });
  schedulePersistGovernanceState();
}

export function listRollbackCandidates(deploymentId: string, currentImage: string): DeploymentRollbackCandidate[] {
  const usedImages = new Set<string>();
  return changeRecords
    .filter((record) => record.deploymentId === deploymentId && (record.type === 'deploy' || record.type === 'rollback'))
    .filter((record) => Boolean(record.toImage))
    .filter((record) => record.toImage !== currentImage)
    .filter((record) => {
      const image = record.toImage!;
      if (usedImages.has(image)) {
        return false;
      }
      usedImages.add(image);
      return true;
    })
    .map((record) => ({
      changeId: record.id,
      image: record.toImage!,
      createdAt: record.createdAt,
      operatorName: record.operator.name,
      type: record.type as 'deploy' | 'rollback',
    }));
}

export function filterReleaseRequests(options: {
  deploymentId?: string;
  status?: string;
  applicant?: string;
  reviewer?: string;
  range?: AuditRange;
}) {
  const deploymentId = options.deploymentId;
  const status = options.status || 'all';
  const applicant = options.applicant?.trim().toLowerCase() || '';
  const reviewer = options.reviewer?.trim().toLowerCase() || '';
  const range = options.range || 'all';
  const rangeMs = resolveRangeMs(range);
  const now = Date.now();

  return releaseRequests.filter((item) => {
    const matchesDeployment = deploymentId ? item.deploymentId === deploymentId : true;
    const matchesStatus =
      status === 'all'
        ? true
        : status === 'reviewed'
        ? item.status === 'approved' || item.status === 'rejected'
        : item.status === status;
    const matchesApplicant = applicant ? item.requestedBy.name.toLowerCase().includes(applicant) : true;
    const matchesReviewer = reviewer ? (item.reviewedBy?.name || '').toLowerCase().includes(reviewer) : true;
    const anchorTime = item.reviewedAt || item.requestedAt;
    const matchesRange = rangeMs ? now - new Date(anchorTime).getTime() <= rangeMs : true;

    return matchesDeployment && matchesStatus && matchesApplicant && matchesReviewer && matchesRange;
  });
}

export function filterChangeRecords(options: {
  deploymentId: string;
  operator?: string;
  range?: AuditRange;
}) {
  const operator = options.operator?.trim().toLowerCase() || '';
  const range = options.range || 'all';
  const rangeMs = resolveRangeMs(range);
  const now = Date.now();

  return changeRecords
    .filter((record) => record.deploymentId === options.deploymentId)
    .filter((record) => (operator ? record.operator.name.toLowerCase().includes(operator) : true))
    .filter((record) => (rangeMs ? now - new Date(record.createdAt).getTime() <= rangeMs : true));
}

export function toCsv(headers: string[], rows: Array<Array<string | number>>) {
  const escape = (value: string | number) => {
    const text = String(value);
    if (text.includes(',') || text.includes('"') || text.includes('\n')) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  };
  return [headers, ...rows]
    .map((row) => row.map((cell) => escape(cell)).join(','))
    .join('\n');
}

export function extractImageHost(image: string) {
  const normalized = image.trim();
  if (!normalized || normalized.includes('://')) {
    return '';
  }
  const [host] = normalized.split('/');
  return host || '';
}

export async function runReleasePrecheck(deployment: Deployment, targetImage: string) {
  const checks: Array<{
    id: string;
    name: string;
    status: 'passed' | 'warning' | 'failed';
    detail: string;
  }> = [];

  checks.push({
    id: 'target-image-diff',
    name: '目标镜像差异检查',
    status: targetImage !== deployment.image ? 'passed' : 'failed',
    detail:
      targetImage !== deployment.image
        ? `目标镜像与当前镜像不同: ${deployment.image} -> ${targetImage}`
        : '目标镜像与当前镜像相同，无法发布',
  });

  const targetHost = extractImageHost(targetImage);
  checks.push({
    id: 'target-image-host',
    name: '镜像仓库域检查',
    status: targetHost === runtimeConfig.harborEndpoint ? 'passed' : 'failed',
    detail:
      targetHost === runtimeConfig.harborEndpoint
        ? `镜像仓库域符合要求: ${targetHost}`
        : `镜像仓库域不符合要求，期望 ${runtimeConfig.harborEndpoint}，实际 ${targetHost || 'unknown'}`,
  });

  try {
    const images = await harborService.listImages();
    const exists = images.some((image) => image.fullName === targetImage);
    checks.push({
      id: 'target-image-exists',
      name: 'Harbor 镜像可见性',
      status: exists ? 'passed' : 'failed',
      detail: exists ? '目标镜像在 Harbor 中可见' : '目标镜像未在 Harbor 中检索到',
    });
  } catch (error) {
    checks.push({
      id: 'target-image-exists',
      name: 'Harbor 镜像可见性',
      status: 'failed',
      detail: error instanceof Error ? error.message : '无法读取 Harbor 镜像列表',
    });
  }

  return {
    deploymentId: deployment.id,
    deploymentName: deployment.name,
    targetImage,
    checkedAt: new Date().toISOString(),
    passed: checks.every((item) => item.status !== 'failed'),
    checks,
  };
}

export function buildReleaseObservation(
  requestEntry: DeploymentReleaseRequest,
  deployment: Deployment
): DeploymentReleaseObservationReport {
  return {
    id: uuidv4(),
    deploymentId: deployment.id,
    deploymentName: deployment.name,
    namespace: deployment.namespace,
    releaseRequestId: requestEntry.id,
    currentImage: requestEntry.currentImage,
    targetImage: requestEntry.targetImage,
    status: 'in_progress',
    summary: `发布后观测中，窗口 ${Math.max(1, Math.round(releaseObservationWindowMs / 60_000))} 分钟`,
    startedAt: new Date().toISOString(),
    windowMinutes: Math.max(1, Math.round(releaseObservationWindowMs / 60_000)),
    checks: [
      {
        id: 'observation-window',
        name: '发布后观测窗口',
        status: 'warning',
        detail: '观测窗口进行中，等待自动判稳',
      },
    ],
  };
}

export async function finalizeReleaseObservation(
  requestEntry: DeploymentReleaseRequest,
  reviewer: { id: string; name: string },
  fallbackImage: string
) {
  const report = releaseObservations.get(requestEntry.deploymentId);
  if (!report || report.status !== 'in_progress') {
    return;
  }

  try {
    const [latest, events, metrics] = await Promise.all([
      k8sService.getDeploymentById(requestEntry.deploymentId),
      k8sService.getDeploymentEvents(requestEntry.deploymentId),
      monitorService.getDeploymentMetrics(requestEntry.deploymentId),
    ]);

    if (!latest) {
      report.status = 'unstable';
      report.summary = '观测失败：部署不存在';
      report.completedAt = new Date().toISOString();
      report.checks = [
        {
          id: 'deployment-exists',
          name: '部署存在性检查',
          status: 'failed',
          detail: '部署在观测期间不存在，判定为不稳定',
        },
      ];
      releaseObservations.set(requestEntry.deploymentId, report);
      schedulePersistGovernanceState();
      return;
    }

    const warnings = events.filter((event) => event.type === 'Warning');
    const cpuUsagePercent = metrics?.cpu.limit ? (metrics.cpu.usage / metrics.cpu.limit) * 100 : 0;
    const memoryUsagePercent = metrics?.memory.limit ? (metrics.memory.usage / metrics.memory.limit) * 100 : 0;
    const checks: DeploymentReleaseObservationReport['checks'] = [
      {
        id: 'image-pinned',
        name: '目标镜像保持检查',
        status: latest.image === requestEntry.targetImage ? 'passed' : 'failed',
        detail:
          latest.image === requestEntry.targetImage
            ? `当前镜像保持为 ${requestEntry.targetImage}`
            : `镜像漂移，当前镜像 ${latest.image}`,
      },
      {
        id: 'replicas-ready',
        name: '副本就绪检查',
        status: latest.status === 'running' && latest.availableReplicas >= latest.replicas ? 'passed' : 'failed',
        detail: `可用副本 ${latest.availableReplicas}/${latest.replicas}，状态 ${latest.status}`,
      },
      {
        id: 'warning-events',
        name: '告警事件检查',
        status: warnings.length > 0 ? 'warning' : 'passed',
        detail: warnings.length > 0 ? `窗口内检测到 ${warnings.length} 条 Warning 事件` : '窗口内未检测到 Warning 事件',
      },
      {
        id: 'resource-pressure',
        name: '资源压力检查',
        status: cpuUsagePercent >= 90 || memoryUsagePercent >= 90 ? 'warning' : 'passed',
        detail: `CPU ${cpuUsagePercent.toFixed(1)}% / 内存 ${memoryUsagePercent.toFixed(1)}%`,
      },
    ];

    const hasFailed = checks.some((check) => check.status === 'failed');
    report.checks = checks;
    report.completedAt = new Date().toISOString();

    if (!hasFailed) {
      report.status = 'stable';
      report.summary = warnings.length > 0 ? '发布完成，服务可用（存在告警，建议继续观察）' : '发布完成，判稳通过';
      releaseObservations.set(requestEntry.deploymentId, report);
      schedulePersistGovernanceState();

      store.addActivityLog({
        userId: reviewer.id,
        userName: reviewer.name,
        action: '发布后判稳通过',
        resource: '部署',
        resourceId: requestEntry.deploymentId,
        details: `部署 ${requestEntry.deploymentName} 发布后观测通过，镜像 ${requestEntry.targetImage}`,
        type: warnings.length > 0 ? 'warning' : 'success',
      });
      return;
    }

    report.status = 'unstable';
    report.summary = '发布后观测失败，部署不稳定';

    if (autoRollbackOnObservationFailure) {
      const rolledBack = await k8sService.rolloutDeploymentImage(requestEntry.deploymentId, fallbackImage);
      if (rolledBack) {
        report.status = 'rolled_back';
        report.summary = `发布后观测失败，已自动回滚到 ${fallbackImage}`;
        addChangeRecord({
          deployment: rolledBack,
          operator: reviewer,
          type: 'rollback',
          fromImage: requestEntry.targetImage,
          toImage: fallbackImage,
          reason: '发布后观测窗口判稳失败自动回滚',
          relatedRequestId: requestEntry.id,
        });
        broadcast('deployment', { type: 'rolled_back', deployment: rolledBack });
      }
    }

    releaseObservations.set(requestEntry.deploymentId, report);
    schedulePersistGovernanceState();

    store.addActivityLog({
      userId: reviewer.id,
      userName: reviewer.name,
      action: report.status === 'rolled_back' ? '发布后判稳失败自动回滚' : '发布后判稳失败',
      resource: '部署',
      resourceId: requestEntry.deploymentId,
      details:
        report.status === 'rolled_back'
          ? `部署 ${requestEntry.deploymentName} 发布后观测失败，已自动回滚到 ${fallbackImage}`
          : `部署 ${requestEntry.deploymentName} 发布后观测失败，待人工处置`,
      type: 'warning',
    });
  } catch (error) {
    report.status = 'unstable';
    report.summary = error instanceof Error ? `发布后观测异常: ${error.message}` : '发布后观测异常';
    report.completedAt = new Date().toISOString();
    report.checks = [
      {
        id: 'observation-runtime',
        name: '观测任务执行',
        status: 'failed',
        detail: report.summary,
      },
    ];
    releaseObservations.set(requestEntry.deploymentId, report);
    schedulePersistGovernanceState();
  }
}

export function scheduleReleaseObservation(
  requestEntry: DeploymentReleaseRequest,
  deployment: Deployment,
  reviewer: { id: string; name: string }
) {
  const report = buildReleaseObservation(requestEntry, deployment);
  releaseObservations.set(requestEntry.deploymentId, report);
  schedulePersistGovernanceState();

  const timer = setTimeout(() => {
    void finalizeReleaseObservation(requestEntry, reviewer, requestEntry.currentImage);
  }, releaseObservationWindowMs);
  timer.unref?.();
}
