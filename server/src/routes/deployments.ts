import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { v4 as uuidv4 } from 'uuid';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { createHash } from 'crypto';
import { AuthRequest, requireRole } from '../middleware/auth';
import { store } from '../services/store';
import { broadcast } from '../index';
import { runtimeConfig } from '../config/platform';
import {
  ApiResponse,
  DeploymentAuditExportTask,
  DeploymentAuditExportTaskPage,
  Deployment,
  DeploymentChangeRecord,
  DeploymentChangeLogPage,
  DeploymentConfig,
  DeploymentHealthCheckReport,
  DeploymentManifestImportResult,
  DeploymentManifestValidationResult,
  DeploymentReleaseObservationReport,
  DeploymentReleaseRequest,
  DeploymentReleaseRequestPage,
  DeploymentRollbackCandidate,
} from '../types';
import { k8sService } from '../services/k8s';
import { operationControlService, withRetry } from '../services/operationControl';
import { harborService } from '../services/harbor';
import { monitorService } from '../services/monitor';

const router = Router();
const releaseRequests: DeploymentReleaseRequest[] = [];
const changeRecords: DeploymentChangeRecord[] = [];
const auditExportTasks: DeploymentAuditExportTask[] = [];
const auditExportArtifacts = new Map<string, string>();
const releaseObservations = new Map<string, DeploymentReleaseObservationReport>();
const releaseObservationWindowMs = (() => {
  const raw = Number(process.env.RELEASE_OBSERVATION_WINDOW_MS || 5 * 60 * 1000);
  if (!Number.isFinite(raw) || raw <= 0) {
    return 5 * 60 * 1000;
  }
  return Math.floor(raw);
})();
const autoRollbackOnObservationFailure = process.env.RELEASE_OBSERVATION_AUTO_ROLLBACK !== 'false';
const lightweightDeliveryMode = process.env.LIGHTWEIGHT_DELIVERY_MODE !== 'false';
const persistenceEnabled =
  process.env.DEPLOYMENT_GOVERNANCE_PERSIST !== 'false' && process.env.NODE_ENV !== 'test';
const persistenceFile = process.env.DEPLOYMENT_GOVERNANCE_STATE_FILE
  || join(process.cwd(), '.runtime', 'deployment-governance-state.json');
let persistTimer: NodeJS.Timeout | undefined;

type DeploymentGovernanceSnapshot = {
  version: 1;
  releaseRequests: DeploymentReleaseRequest[];
  changeRecords: DeploymentChangeRecord[];
  auditExportTasks: DeploymentAuditExportTask[];
  auditExportArtifacts: Record<string, string>;
  releaseObservations?: Record<string, DeploymentReleaseObservationReport>;
};

type AuditRange = 'all' | '24h' | '7d' | '30d';

function resolveRangeMs(range: AuditRange) {
  if (range === '24h') return 24 * 60 * 60 * 1000;
  if (range === '7d') return 7 * 24 * 60 * 60 * 1000;
  if (range === '30d') return 30 * 24 * 60 * 60 * 1000;
  return null;
}

function requireAdminAction(req: AuthRequest, res: Response): boolean {
  if (req.user?.role !== 'admin') {
    res.status(403).json({
      success: false,
      error: 'Insufficient permissions',
    } as ApiResponse);
    return false;
  }
  return true;
}

function persistGovernanceState() {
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
    const directory = dirname(persistenceFile);
    mkdirSync(directory, { recursive: true });
    const tempFile = `${persistenceFile}.tmp`;
    writeFileSync(tempFile, JSON.stringify(snapshot, null, 2), 'utf-8');
    renameSync(tempFile, persistenceFile);
  } catch (error) {
    console.error('Failed to persist deployment governance state:', error);
  }
}

function schedulePersistGovernanceState() {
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

function loadPersistedGovernanceState() {
  if (!persistenceEnabled || !existsSync(persistenceFile)) {
    return;
  }
  try {
    const content = readFileSync(persistenceFile, 'utf-8');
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

function sanitizeDeploymentForResponse(deployment: Deployment): Deployment {
  const env = { ...(deployment.env || {}) };
  const envSecrets = [...(deployment.envSecrets || [])];
  const sensitiveKeys: Array<[string, string]> = [
    ['DB_PASSWORD', 'db-password'],
    ['MYSQL_PASSWORD', 'password'],
    ['MYSQL_ROOT_PASSWORD', 'root-password'],
    ['POSTGRES_PASSWORD', 'password'],
    ['REDIS_PASSWORD', 'redis-password'],
  ];

  for (const [envName, secretKey] of sensitiveKeys) {
    if (!(envName in env)) {
      continue;
    }
    if (!envSecrets.some((item) => item.envName === envName)) {
      envSecrets.push({
        envName,
        secretName: `${deployment.name}-credentials`,
        secretKey,
      });
    }
    delete env[envName];
  }

  return {
    ...deployment,
    env,
    envSecrets,
  };
}

function ensureBaselineChange(deployment: Deployment) {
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

function addChangeRecord(params: {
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

function listRollbackCandidates(deploymentId: string, currentImage: string): DeploymentRollbackCandidate[] {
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

function filterReleaseRequests(options: {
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

function filterChangeRecords(options: {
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

function toCsv(headers: string[], rows: Array<Array<string | number>>) {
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

function normalizeDnsLabel(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 63);
}

function buildOfficeIngressHost(name: string, namespace: string) {
  const safeName = normalizeDnsLabel(name);
  const safeNamespace = normalizeDnsLabel(namespace);
  const prefix = [safeName, safeNamespace].filter(Boolean).join('-');
  const hostPrefix = prefix || 'app';
  return `${hostPrefix}.${runtimeConfig.ingressDomain}`;
}

function isValidHostname(value: string) {
  if (!value || value.length > 253) {
    return false;
  }
  if (value.includes('/') || value.includes(':') || value.includes(' ')) {
    return false;
  }
  const labels = value.split('.');
  if (labels.some((label) => label.length === 0 || label.length > 63)) {
    return false;
  }
  return labels.every((label) => /^[a-z0-9-]+$/i.test(label) && !label.startsWith('-') && !label.endsWith('-'));
}

function isOfficeIngressHost(value: string) {
  return value === runtimeConfig.ingressDomain || value.endsWith(`.${runtimeConfig.ingressDomain}`);
}

function isValidIPv4(value: string) {
  const segments = value.split('.');
  if (segments.length !== 4) return false;
  return segments.every((segment) => {
    if (!/^\d+$/.test(segment)) return false;
    const num = Number(segment);
    return Number.isInteger(num) && num >= 0 && num <= 255;
  });
}

function isPrivateIPv4(value: string) {
  if (!isValidIPv4(value)) return false;
  const [a, b] = value.split('.').map((item) => Number(item));
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isValidK8sName(value: string) {
  return /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(value) && value.length <= 63;
}

function isValidStorageSize(value: string) {
  return /^[1-9]\d*(Ei|Pi|Ti|Gi|Mi|Ki)$/.test(value);
}

function extractImageHost(image: string) {
  const normalized = image.trim();
  if (!normalized || normalized.includes('://')) {
    return '';
  }
  const [host] = normalized.split('/');
  return host || '';
}

async function runReleasePrecheck(deployment: Deployment, targetImage: string) {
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

function buildReleaseObservation(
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

async function finalizeReleaseObservation(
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

function scheduleReleaseObservation(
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

router.get('/release-requests', (req: AuthRequest, res: Response) => {
  const deploymentId = typeof req.query.deploymentId === 'string' ? req.query.deploymentId : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : 'all';
  const applicant = typeof req.query.applicant === 'string' ? req.query.applicant.trim().toLowerCase() : '';
  const reviewer = typeof req.query.reviewer === 'string' ? req.query.reviewer.trim().toLowerCase() : '';
  const range =
    req.query.range === '24h' || req.query.range === '7d' || req.query.range === '30d' || req.query.range === 'all'
      ? req.query.range
      : 'all';
  const pageRaw = typeof req.query.page === 'string' ? Number(req.query.page) : 1;
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 10;

  const filtered = filterReleaseRequests({
    deploymentId,
    status,
    applicant,
    reviewer,
    range,
  });

  const total = filtered.length;
  const totalPages = Math.max(Math.ceil(total / limit), 1);
  const normalizedPage = Math.min(page, totalPages);
  const start = (normalizedPage - 1) * limit;
  const items = filtered.slice(start, start + limit);
  const payload: DeploymentReleaseRequestPage = {
    items,
    page: normalizedPage,
    limit,
    total,
    totalPages,
  };

  res.json({
    success: true,
    data: payload,
  } as ApiResponse);
});

router.post(
  '/:id/release-precheck',
  requireRole('admin', 'developer'),
  [body('targetImage').notEmpty().withMessage('Target image is required')],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const deployment = await k8sService.getDeploymentById(req.params.id);
      if (!deployment) {
        return res.status(404).json({
          success: false,
          error: 'Deployment not found',
        } as ApiResponse);
      }
      const report = await runReleasePrecheck(deployment, req.body.targetImage);
      return res.json({
        success: true,
        data: report,
      } as ApiResponse);
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to run release precheck',
      } as ApiResponse);
    }
  }
);

router.get('/:id/release-observation', (req: AuthRequest, res: Response) => {
  const report = releaseObservations.get(req.params.id);
  if (!report) {
    return res.status(404).json({
      success: false,
      error: 'Release observation not found',
    } as ApiResponse);
  }
  return res.json({
    success: true,
    data: report,
  } as ApiResponse);
});

router.post(
  '/:id/release-requests',
  requireRole('admin', 'developer'),
  [body('targetImage').notEmpty().withMessage('Target image is required')],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    const idempotencyKey = req.header('Idempotency-Key');
    const operationScope = 'deployments.release-requests';
    const fingerprint = JSON.stringify({
      deploymentId: req.params.id,
      targetImage: req.body.targetImage,
      reason: req.body.reason || '',
      userId: req.user!.id,
    });
    const scopedKey = idempotencyKey ? `${operationScope}:${idempotencyKey}` : null;

    if (scopedKey) {
      const state = operationControlService.begin(scopedKey, fingerprint);
      if (state.state === 'conflict') {
        return res.status(409).json({
          success: false,
          error: 'Idempotency-Key conflicts with a different request payload',
        } as ApiResponse);
      }
      if (state.state === 'in_progress') {
        return res.status(409).json({
          success: false,
          error: 'Request with same Idempotency-Key is still in progress',
        } as ApiResponse);
      }
      if (state.state === 'completed' && state.response) {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(state.response.statusCode).json(state.response.body as ApiResponse);
      }
    }

    try {
      const deployment = await k8sService.getDeploymentById(req.params.id);
      if (!deployment) {
        if (scopedKey) {
          operationControlService.fail(scopedKey);
        }
        return res.status(404).json({
          success: false,
          error: 'Deployment not found',
        } as ApiResponse);
      }
      if (req.body.targetImage === deployment.image) {
        if (scopedKey) {
          operationControlService.fail(scopedKey);
        }
        return res.status(400).json({
          success: false,
          error: 'Target image must be different from current deployment image',
        } as ApiResponse);
      }
      const precheck = await runReleasePrecheck(deployment, req.body.targetImage);
      if (!precheck.passed) {
        if (scopedKey) {
          operationControlService.fail(scopedKey);
        }
        return res.status(400).json({
          success: false,
          error: 'Release precheck failed',
          data: precheck,
        } as ApiResponse);
      }

      ensureBaselineChange(deployment);
      const requestEntry: DeploymentReleaseRequest = {
        id: uuidv4(),
        deploymentId: deployment.id,
        deploymentName: deployment.name,
        namespace: deployment.namespace,
        currentImage: deployment.image,
        targetImage: req.body.targetImage,
        reason: req.body.reason || '发布新版本',
        requestedBy: {
          id: req.user!.id,
          name: req.user!.name,
        },
        requestedAt: new Date().toISOString(),
        status: 'pending',
      };
      releaseRequests.unshift(requestEntry);
      schedulePersistGovernanceState();

      if (lightweightDeliveryMode) {
        const updated = await k8sService.rolloutDeploymentImage(deployment.id, requestEntry.targetImage);
        if (!updated) {
          requestEntry.status = 'rejected';
          requestEntry.reviewedBy = {
            id: req.user!.id,
            name: req.user!.name,
          };
          requestEntry.reviewedAt = new Date().toISOString();
          requestEntry.reviewComment = '轻审批模式自动发布失败：rollout 执行失败';
          schedulePersistGovernanceState();
          if (scopedKey) {
            operationControlService.fail(scopedKey);
          }
          return res.status(500).json({
            success: false,
            error: 'Failed to rollout deployment image',
            data: requestEntry,
          } as ApiResponse);
        }

        const rolloutVerify = await k8sService.verifyDeploymentRollout(updated.id, requestEntry.targetImage, {
          timeoutMs: 45_000,
          intervalMs: 3_000,
        });
        if (!rolloutVerify.passed) {
          const rolledBack = await k8sService.rolloutDeploymentImage(deployment.id, deployment.image);
          requestEntry.status = 'rejected';
          requestEntry.reviewedBy = {
            id: req.user!.id,
            name: req.user!.name,
          };
          requestEntry.reviewedAt = new Date().toISOString();
          requestEntry.reviewComment = `轻审批模式自动发布失败并回滚: ${rolloutVerify.detail}`;
          if (rolledBack) {
            addChangeRecord({
              deployment: rolledBack,
              operator: { id: req.user!.id, name: req.user!.name },
              type: 'rollback',
              fromImage: requestEntry.targetImage,
              toImage: deployment.image,
              reason: `轻审批模式自动发布失败回滚: ${rolloutVerify.detail}`,
              relatedRequestId: requestEntry.id,
            });
            broadcast('deployment', { type: 'rolled_back', deployment: rolledBack });
          }
          schedulePersistGovernanceState();
          if (scopedKey) {
            operationControlService.fail(scopedKey);
          }
          return res.status(409).json({
            success: false,
            error: 'Release rollout verification failed, deployment rolled back',
            data: {
              request: requestEntry,
              verification: rolloutVerify,
              deployment: rolledBack || deployment,
            },
          } as ApiResponse);
        }

        requestEntry.status = 'approved';
        requestEntry.reviewedBy = {
          id: req.user!.id,
          name: req.user!.name,
        };
        requestEntry.reviewedAt = new Date().toISOString();
        requestEntry.reviewComment = '轻审批模式自动发布';

        addChangeRecord({
          deployment: updated,
          operator: { id: req.user!.id, name: req.user!.name },
          type: 'deploy',
          fromImage: deployment.image,
          toImage: requestEntry.targetImage,
          reason: requestEntry.reason,
          relatedRequestId: requestEntry.id,
        });
        scheduleReleaseObservation(requestEntry, updated, { id: req.user!.id, name: req.user!.name });
        schedulePersistGovernanceState();

        store.addActivityLog({
          userId: req.user!.id,
          userName: req.user!.name,
          action: '轻审批自动发布',
          resource: '部署',
          resourceId: deployment.id,
          details: `自动发布 ${deployment.name}: ${deployment.image} -> ${requestEntry.targetImage}`,
          type: 'success',
        });

        broadcast('deployment', { type: 'released', deployment: updated });
      }

      store.addActivityLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: lightweightDeliveryMode ? '提交发布（自动执行）' : '提交发布审批',
        resource: '部署',
        resourceId: deployment.id,
        details: lightweightDeliveryMode
          ? `提交并自动发布 ${deployment.name}: ${deployment.image} -> ${requestEntry.targetImage}`
          : `提交发布审批 ${deployment.name}: ${deployment.image} -> ${requestEntry.targetImage}`,
        type: lightweightDeliveryMode ? 'success' : 'info',
      });

      const responseBody = {
        success: true,
        data: requestEntry,
      } as ApiResponse;
      if (scopedKey) {
        operationControlService.complete(scopedKey, {
          statusCode: 201,
          body: responseBody,
        });
      }
      res.status(201).json(responseBody);
    } catch {
      if (scopedKey) {
        operationControlService.fail(scopedKey);
      }
      res.status(500).json({
        success: false,
        error: 'Failed to create release request',
      } as ApiResponse);
    }
  }
);

router.post('/release-requests/:requestId/approve', async (req: AuthRequest, res: Response) => {
  if (!requireAdminAction(req, res)) {
    return;
  }
  const requestEntry = releaseRequests.find((item) => item.id === req.params.requestId);
  if (!requestEntry) {
    return res.status(404).json({
      success: false,
      error: 'Release request not found',
    } as ApiResponse);
  }
  if (requestEntry.status !== 'pending') {
    return res.status(409).json({
      success: false,
      error: 'Release request has already been reviewed',
    } as ApiResponse);
  }

  try {
    const deployment = await k8sService.getDeploymentById(requestEntry.deploymentId);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }

    const precheck = await runReleasePrecheck(deployment, requestEntry.targetImage);
    if (!precheck.passed) {
      requestEntry.status = 'rejected';
      requestEntry.reviewedBy = {
        id: req.user!.id,
        name: req.user!.name,
      };
      requestEntry.reviewedAt = new Date().toISOString();
      requestEntry.reviewComment = '审批前预检失败，自动驳回';
      schedulePersistGovernanceState();

      return res.status(409).json({
        success: false,
        error: 'Release precheck failed',
        data: {
          request: requestEntry,
          precheck,
        },
      } as ApiResponse);
    }

    ensureBaselineChange(deployment);
    const updated = await k8sService.rolloutDeploymentImage(deployment.id, requestEntry.targetImage);
    if (!updated) {
      return res.status(500).json({
        success: false,
        error: 'Failed to rollout deployment image',
      } as ApiResponse);
    }

    const rolloutVerify = await k8sService.verifyDeploymentRollout(updated.id, requestEntry.targetImage, {
      timeoutMs: 45_000,
      intervalMs: 3_000,
    });
    if (!rolloutVerify.passed) {
      const rolledBack = await k8sService.rolloutDeploymentImage(deployment.id, deployment.image);
      requestEntry.status = 'rejected';
      requestEntry.reviewedBy = {
        id: req.user!.id,
        name: req.user!.name,
      };
      requestEntry.reviewedAt = new Date().toISOString();
      requestEntry.reviewComment = `发布后健康校验失败，已自动回滚: ${rolloutVerify.detail}`;

      if (rolledBack) {
        addChangeRecord({
          deployment: rolledBack,
          operator: { id: req.user!.id, name: req.user!.name },
          type: 'rollback',
          fromImage: requestEntry.targetImage,
          toImage: deployment.image,
          reason: `发布后健康校验失败自动回滚: ${rolloutVerify.detail}`,
          relatedRequestId: requestEntry.id,
        });

        store.addActivityLog({
          userId: req.user!.id,
          userName: req.user!.name,
          action: '发布失败自动回滚',
          resource: '部署',
          resourceId: deployment.id,
          details: `发布失败后自动回滚 ${deployment.name}: ${requestEntry.targetImage} -> ${deployment.image}`,
          type: 'warning',
        });

        broadcast('deployment', { type: 'rolled_back', deployment: rolledBack });
      }
      schedulePersistGovernanceState();

      return res.status(409).json({
        success: false,
        error: 'Release rollout verification failed, deployment rolled back',
        data: {
          request: requestEntry,
          verification: rolloutVerify,
          deployment: rolledBack || deployment,
        },
      } as ApiResponse);
    }

    requestEntry.status = 'approved';
    requestEntry.reviewedBy = {
      id: req.user!.id,
      name: req.user!.name,
    };
    requestEntry.reviewedAt = new Date().toISOString();
    requestEntry.reviewComment = req.body?.comment || '审批通过';

    addChangeRecord({
      deployment: updated,
      operator: { id: req.user!.id, name: req.user!.name },
      type: 'deploy',
      fromImage: deployment.image,
      toImage: requestEntry.targetImage,
      reason: requestEntry.reason,
      relatedRequestId: requestEntry.id,
    });
    scheduleReleaseObservation(requestEntry, updated, { id: req.user!.id, name: req.user!.name });
    schedulePersistGovernanceState();

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '审批并发布',
      resource: '部署',
      resourceId: deployment.id,
      details: `审批发布 ${deployment.name}: ${deployment.image} -> ${requestEntry.targetImage}`,
      type: 'success',
    });

    broadcast('deployment', { type: 'released', deployment: updated });

    res.json({
      success: true,
      data: {
        request: requestEntry,
        deployment: updated,
      },
      message: 'Release request approved and deployed',
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to approve release request',
    } as ApiResponse);
  }
});

router.post('/release-requests/:requestId/reject', (req: AuthRequest, res: Response) => {
  if (!requireAdminAction(req, res)) {
    return;
  }
  const requestEntry = releaseRequests.find((item) => item.id === req.params.requestId);
  if (!requestEntry) {
    return res.status(404).json({
      success: false,
      error: 'Release request not found',
    } as ApiResponse);
  }
  if (requestEntry.status !== 'pending') {
    return res.status(409).json({
      success: false,
      error: 'Release request has already been reviewed',
    } as ApiResponse);
  }

  requestEntry.status = 'rejected';
  requestEntry.reviewedBy = {
    id: req.user!.id,
    name: req.user!.name,
  };
  requestEntry.reviewedAt = new Date().toISOString();
  requestEntry.reviewComment = req.body?.comment || '审批驳回';
  schedulePersistGovernanceState();

  store.addActivityLog({
    userId: req.user!.id,
    userName: req.user!.name,
    action: '驳回发布审批',
    resource: '部署',
    resourceId: requestEntry.deploymentId,
    details: `驳回发布审批 ${requestEntry.deploymentName}: ${requestEntry.currentImage} -> ${requestEntry.targetImage}`,
    type: 'warning',
  });

  res.json({
    success: true,
    data: requestEntry,
    message: 'Release request rejected',
  } as ApiResponse);
});

router.post('/:id/audit-export-tasks', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    const deployment = await k8sService.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    ensureBaselineChange(deployment);

    const range =
      req.body?.range === '24h' || req.body?.range === '7d' || req.body?.range === '30d' || req.body?.range === 'all'
        ? req.body.range
        : 'all';
    const changeOperator = typeof req.body?.changeOperator === 'string' ? req.body.changeOperator.trim() : '';
    const applicant = typeof req.body?.applicant === 'string' ? req.body.applicant.trim() : '';
    const reviewer = typeof req.body?.reviewer === 'string' ? req.body.reviewer.trim() : '';
    const template: 'summary' | 'detailed' = req.body?.template === 'summary' ? 'summary' : 'detailed';

    const task: DeploymentAuditExportTask = {
      id: uuidv4(),
      deploymentId: deployment.id,
      deploymentName: deployment.name,
      requestedBy: {
        id: req.user!.id,
        name: req.user!.name,
      },
      status: 'queued',
      filters: {
        range,
        changeOperator: changeOperator || undefined,
        applicant: applicant || undefined,
        reviewer: reviewer || undefined,
        template,
      },
      summary: {
        changeRecordCount: 0,
        releaseRequestCount: 0,
        opsAuditCount: 0,
      },
      createdAt: new Date().toISOString(),
    };
    auditExportTasks.unshift(task);
    schedulePersistGovernanceState();

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '创建审计导出任务',
      resource: '部署',
      resourceId: deployment.id,
      details: `创建审计导出任务 ${deployment.name}，筛选范围 ${range}`,
      type: 'info',
    });

    setTimeout(async () => {
      task.status = 'running';
      task.startedAt = new Date().toISOString();

      try {
        const filteredChanges = filterChangeRecords({
          deploymentId: deployment.id,
          operator: changeOperator || undefined,
          range,
        });
        const filteredRequests = filterReleaseRequests({
          deploymentId: deployment.id,
          status: 'all',
          applicant: applicant || undefined,
          reviewer: reviewer || undefined,
          range,
        });
        const now = Date.now();
        const rangeMs = resolveRangeMs(range);
        const from =
          rangeMs !== null
            ? new Date(now - rangeMs).toISOString()
            : undefined;
        const filteredOpsAudits = await monitorService.getOpsAuditPage({
          deploymentId: deployment.id,
          actionType: 'all',
          operator: changeOperator || undefined,
          from,
          to: new Date(now).toISOString(),
          page: 1,
          limit: 1000,
        });

        const changeCsv = template === 'summary'
          ? toCsv(
            ['type', 'count', 'latestAt'],
            (['deploy', 'rollback', 'restart', 'stop', 'delete'] as const).map((type) => {
              const matched = filteredChanges.filter((record) => record.type === type);
              return [
                type,
                matched.length,
                matched[0]?.createdAt || '',
              ];
            })
          )
          : toCsv(
            ['recordId', 'deploymentName', 'namespace', 'type', 'fromImage', 'toImage', 'operator', 'reason', 'createdAt'],
            filteredChanges.map((record) => [
              record.id,
              record.deploymentName,
              record.namespace,
              record.type,
              record.fromImage || '',
              record.toImage || '',
              record.operator.name,
              record.reason || '',
              record.createdAt,
            ])
          );
        const requestCsv = template === 'summary'
          ? toCsv(
            ['status', 'count', 'latestAt'],
            (['pending', 'approved', 'rejected'] as const).map((status) => {
              const matched = filteredRequests.filter((item) => item.status === status);
              return [
                status,
                matched.length,
                matched[0]?.requestedAt || '',
              ];
            })
          )
          : toCsv(
            ['requestId', 'deploymentName', 'namespace', 'status', 'currentImage', 'targetImage', 'reason', 'requestedBy', 'requestedAt', 'reviewedBy', 'reviewedAt', 'reviewComment'],
            filteredRequests.map((item) => [
              item.id,
              item.deploymentName,
              item.namespace,
              item.status,
              item.currentImage,
              item.targetImage,
              item.reason,
              item.requestedBy.name,
              item.requestedAt,
              item.reviewedBy?.name || '',
              item.reviewedAt || '',
              item.reviewComment || '',
            ])
          );
        const opsAuditCsv = template === 'summary'
          ? toCsv(
            ['actionType', 'count', 'latestAt', 'topOperator'],
            (['restart', 'stop', 'rollback'] as const).map((actionType) => {
              const matched = filteredOpsAudits.items.filter((item) => item.actionType === actionType);
              const operatorCounter = new Map<string, number>();
              matched.forEach((item) => {
                operatorCounter.set(item.operatorName, (operatorCounter.get(item.operatorName) || 0) + 1);
              });
              const topOperator = Array.from(operatorCounter.entries())
                .sort((left, right) => right[1] - left[1])[0]?.[0] || '';
              return [
                actionType,
                matched.length,
                matched[0]?.timestamp || '',
                topOperator,
              ];
            })
          )
          : toCsv(
            ['recordId', 'deploymentName', 'namespace', 'actionType', 'source', 'operator', 'timestamp', 'detail', 'rawAction'],
            filteredOpsAudits.items.map((item) => [
              item.id,
              item.deploymentName,
              item.namespace,
              item.actionType,
              item.source,
              item.operatorName,
              item.timestamp,
              item.detail,
              item.rawAction,
            ])
          );

        const artifact = [
          '# deployment-change-log',
          changeCsv,
          '',
          '# deployment-release-requests',
          requestCsv,
          '',
          '# deployment-ops-audits',
          opsAuditCsv,
        ].join('\n');
        const artifactDigest = createHash('sha256').update(artifact, 'utf8').digest('hex');
        const artifactSizeBytes = Buffer.byteLength(artifact, 'utf8');

        auditExportArtifacts.set(task.id, artifact);
        task.status = 'succeeded';
        task.completedAt = new Date().toISOString();
        task.summary = {
          changeRecordCount: filteredChanges.length,
          releaseRequestCount: filteredRequests.length,
          opsAuditCount: filteredOpsAudits.items.length,
        };
        task.fileName = `deployment-audit-${template}-${deployment.name}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
        task.artifactDigest = artifactDigest;
        task.artifactSizeBytes = artifactSizeBytes;
        schedulePersistGovernanceState();
      } catch (error) {
        task.status = 'failed';
        task.completedAt = new Date().toISOString();
        task.artifactDigest = undefined;
        task.artifactSizeBytes = undefined;
        task.error = error instanceof Error ? error.message : 'Failed to build export artifact';
        schedulePersistGovernanceState();
      }
    }, 0);

    res.status(202).json({
      success: true,
      data: task,
      message: 'Deployment audit export task created',
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to create deployment audit export task',
    } as ApiResponse);
  }
});

router.get('/audit-export-tasks', (req: AuthRequest, res: Response) => {
  const deploymentId = typeof req.query.deploymentId === 'string' ? req.query.deploymentId : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : 'all';
  const pageRaw = typeof req.query.page === 'string' ? Number(req.query.page) : 1;
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 10;

  const filtered = auditExportTasks.filter((item) => {
    const matchesDeployment = deploymentId ? item.deploymentId === deploymentId : true;
    const matchesStatus = status === 'all' ? true : item.status === status;
    return matchesDeployment && matchesStatus;
  });

  const total = filtered.length;
  const totalPages = Math.max(Math.ceil(total / limit), 1);
  const normalizedPage = Math.min(page, totalPages);
  const start = (normalizedPage - 1) * limit;
  const items = filtered.slice(start, start + limit);
  const payload: DeploymentAuditExportTaskPage = {
    items,
    page: normalizedPage,
    limit,
    total,
    totalPages,
  };

  res.json({
    success: true,
    data: payload,
  } as ApiResponse);
});

router.get('/audit-export-tasks/:taskId', (req: AuthRequest, res: Response) => {
  const task = auditExportTasks.find((item) => item.id === req.params.taskId);
  if (!task) {
    return res.status(404).json({
      success: false,
      error: 'Audit export task not found',
    } as ApiResponse);
  }

  res.json({
    success: true,
    data: task,
  } as ApiResponse);
});

router.get('/audit-export-tasks/:taskId/download', (req: AuthRequest, res: Response) => {
  const task = auditExportTasks.find((item) => item.id === req.params.taskId);
  if (!task) {
    return res.status(404).json({
      success: false,
      error: 'Audit export task not found',
    } as ApiResponse);
  }
  if (task.status !== 'succeeded') {
    return res.status(409).json({
      success: false,
      error: 'Audit export artifact is not ready',
    } as ApiResponse);
  }
  const content = auditExportArtifacts.get(task.id);
  if (!content) {
    return res.status(404).json({
      success: false,
      error: 'Audit export artifact not found',
    } as ApiResponse);
  }

  store.addActivityLog({
    userId: req.user!.id,
    userName: req.user!.name,
    action: '下载审计导出文件',
    resource: '部署',
    resourceId: task.deploymentId,
    details: `下载审计导出文件 ${task.fileName || task.id}`,
    type: 'info',
  });

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename=\"${task.fileName || `${task.id}.csv`}\"`);
  if (task.artifactDigest) {
    res.setHeader('X-Audit-Artifact-SHA256', task.artifactDigest);
  }
  if (typeof task.artifactSizeBytes === 'number') {
    res.setHeader('X-Audit-Artifact-Size', String(task.artifactSizeBytes));
  }
  res.status(200).send(content);
});

// Get all deployments
router.get('/', async (_req: AuthRequest, res: Response) => {
  try {
    const deployments = (await k8sService.listDeployments()).map(sanitizeDeploymentForResponse);
    deployments.forEach((deployment) => ensureBaselineChange(deployment));
    res.json({
      success: true,
      data: deployments,
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch deployments',
    } as ApiResponse);
  }
});

// Get deployment by ID
router.get('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const deployment = await k8sService.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    ensureBaselineChange(deployment);
    res.json({
      success: true,
      data: sanitizeDeploymentForResponse(deployment),
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch deployment',
    } as ApiResponse);
  }
});

router.get('/:id/events', async (req: AuthRequest, res: Response) => {
  try {
    const events = await k8sService.getDeploymentEvents(req.params.id);
    res.json({
      success: true,
      data: events,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch deployment events',
    } as ApiResponse);
  }
});

router.get('/:id/change-log', async (req: AuthRequest, res: Response) => {
  try {
    const deployment = await k8sService.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    ensureBaselineChange(deployment);
    const operator = typeof req.query.operator === 'string' ? req.query.operator.trim().toLowerCase() : '';
    const range =
      req.query.range === '24h' || req.query.range === '7d' || req.query.range === '30d' || req.query.range === 'all'
        ? req.query.range
        : 'all';
    const pageRaw = typeof req.query.page === 'string' ? Number(req.query.page) : 1;
    const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 10;

    const filtered = filterChangeRecords({
      deploymentId: deployment.id,
      operator,
      range,
    });

    const total = filtered.length;
    const totalPages = Math.max(Math.ceil(total / limit), 1);
    const normalizedPage = Math.min(page, totalPages);
    const start = (normalizedPage - 1) * limit;
    const items = filtered.slice(start, start + limit);
    const payload: DeploymentChangeLogPage = {
      items,
      page: normalizedPage,
      limit,
      total,
      totalPages,
    };

    res.json({
      success: true,
      data: payload,
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch deployment change log',
    } as ApiResponse);
  }
});

router.get('/:id/rollback-candidates', async (req: AuthRequest, res: Response) => {
  try {
    const deployment = await k8sService.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    ensureBaselineChange(deployment);
    const candidates = listRollbackCandidates(deployment.id, deployment.image);
    res.json({
      success: true,
      data: candidates,
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch rollback candidates',
    } as ApiResponse);
  }
});

router.post(
  '/import-manifest',
  requireRole('admin', 'developer'),
  [body('manifest').isString().notEmpty().withMessage('Manifest YAML is required')],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const result = await k8sService.applyDeploymentManifestBundle(req.body.manifest, req.user!.id);
      result.deployments.forEach((deployment) => {
        ensureBaselineChange(deployment);
        addChangeRecord({
          deployment,
          operator: { id: req.user!.id, name: req.user!.name },
          type: 'deploy',
          toImage: deployment.image,
          reason: '导入编排 YAML',
        });
      });

      store.addActivityLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: '导入编排',
        resource: '部署',
        resourceId: result.deployments[0]?.id || 'manifest-import',
        details: `导入编排文档，变更 ${result.applied.length} 项，跳过 ${result.skipped.length} 项`,
        type: result.skipped.length ? 'warning' : 'success',
      });

      if (result.deployments.length > 0) {
        broadcast('deployment', { type: 'manifest_imported', deployments: result.deployments });
      }

      return res.json({
        success: true,
        data: result as DeploymentManifestImportResult,
      } as ApiResponse<DeploymentManifestImportResult>);
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to import manifest',
      } as ApiResponse);
    }
  }
);

router.post(
  '/import-manifest/validate',
  requireRole('admin', 'developer'),
  [body('manifest').isString().notEmpty().withMessage('Manifest YAML is required')],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }
    try {
      const result = k8sService.validateDeploymentManifestBundle(req.body.manifest);
      return res.json({
        success: true,
        data: result as DeploymentManifestValidationResult,
      } as ApiResponse<DeploymentManifestValidationResult>);
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to validate manifest',
      } as ApiResponse);
    }
  }
);

router.post(
  '/health-check',
  requireRole('admin', 'developer'),
  [body('deploymentIds').isArray({ min: 1 }).withMessage('deploymentIds is required')],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }
    const deploymentIds = (req.body.deploymentIds as unknown[])
      .map((item) => String(item || '').trim())
      .filter((item) => Boolean(item));
    if (!deploymentIds.length) {
      return res.status(400).json({
        success: false,
        error: 'deploymentIds is required',
      } as ApiResponse);
    }
    try {
      const waitForReady = req.body?.waitForReady === true;
      const timeoutMs = Number(req.body?.timeoutMs);
      const intervalMs = Number(req.body?.intervalMs);
      const reports = await k8sService.runDeploymentHealthChecks(deploymentIds, {
        waitForReady,
        timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : undefined,
        intervalMs: Number.isFinite(intervalMs) && intervalMs > 0 ? Math.floor(intervalMs) : undefined,
      });
      return res.json({
        success: true,
        data: reports as DeploymentHealthCheckReport[],
      } as ApiResponse<DeploymentHealthCheckReport[]>);
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to run deployment health check',
      } as ApiResponse);
    }
  }
);

router.post('/:id/rollback', async (req: AuthRequest, res: Response) => {
  if (!requireAdminAction(req, res)) {
    return;
  }
  try {
    const deployment = await k8sService.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    ensureBaselineChange(deployment);

    const candidates = listRollbackCandidates(deployment.id, deployment.image);
    const candidate = req.body?.changeId
      ? candidates.find((item) => item.changeId === req.body.changeId)
      : candidates[0];

    if (!candidate) {
      return res.status(400).json({
        success: false,
        error: 'No rollback target available',
      } as ApiResponse);
    }

    const rolledBack = await k8sService.rolloutDeploymentImage(deployment.id, candidate.image);
    if (!rolledBack) {
      return res.status(500).json({
        success: false,
        error: 'Failed to rollback deployment',
      } as ApiResponse);
    }

    addChangeRecord({
      deployment: rolledBack,
      operator: { id: req.user!.id, name: req.user!.name },
      type: 'rollback',
      fromImage: deployment.image,
      toImage: candidate.image,
      reason: req.body?.reason || `Rollback to ${candidate.image}`,
    });

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '回滚部署',
      resource: '部署',
      resourceId: deployment.id,
      details: `回滚部署 ${deployment.name}: ${deployment.image} -> ${candidate.image}`,
      type: 'warning',
    });

    broadcast('deployment', { type: 'rolled_back', deployment: rolledBack });

    res.json({
      success: true,
      data: rolledBack,
      message: 'Deployment rolled back successfully',
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to rollback deployment',
    } as ApiResponse);
  }
});

// Create deployment
router.post(
  '/',
  requireRole('admin', 'developer'),
  [
    body('name').notEmpty().withMessage('Deployment name is required'),
    body('namespace').notEmpty().withMessage('Namespace is required'),
    body('image').notEmpty().withMessage('Image is required'),
    body('replicas').isInt({ min: 1, max: 10 }).withMessage('Replicas must be between 1 and 10'),
  ],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    const config = req.body as DeploymentConfig;
    const normalizedConfig: DeploymentConfig = {
      ...config,
      env: Object.fromEntries(
        Object.entries(config.env || {})
          .map(([key, value]) => [String(key).trim(), String(value ?? '')])
          .filter(([key]) => Boolean(key))
      ),
      envSecrets: Array.isArray(config.envSecrets)
        ? config.envSecrets
            .map((item) => ({
              envName: String(item.envName || '').trim(),
              secretName: String(item.secretName || '').trim(),
              secretKey: String(item.secretKey || '').trim(),
            }))
            .filter((item) => item.envName && item.secretName && item.secretKey)
        : undefined,
      ingressHost: config.ingressEnabled
        ? (typeof config.ingressHost === 'string' && config.ingressHost.trim()
            ? config.ingressHost.trim().toLowerCase()
            : buildOfficeIngressHost(config.name, config.namespace))
        : undefined,
      persistence: config.persistence?.enabled
        ? {
            enabled: true,
            pvcName: String(config.persistence.pvcName || '').trim(),
            mountPath: String(config.persistence.mountPath || '').trim(),
            size: String(config.persistence.size || '').trim(),
            storageClassName: String(config.persistence.storageClassName || '').trim() || undefined,
            accessMode: config.persistence.accessMode || 'ReadWriteOnce',
          }
        : undefined,
    };

    if (config.ingressEnabled) {
      if (normalizedConfig.ingressHost) {
        const host = normalizedConfig.ingressHost;
        if (isValidHostname(host)) {
          if (!isOfficeIngressHost(host)) {
            return res.status(400).json({
              success: false,
              error: `Ingress 域名必须位于办公网域 ${runtimeConfig.ingressDomain} 下，不允许公网域名`,
            } as ApiResponse);
          }
        } else if (!isPrivateIPv4(host)) {
          return res.status(400).json({
            success: false,
            error: 'Ingress Host 仅支持办公网域名或私网 IPv4（10/172.16-31/192.168）',
          } as ApiResponse);
        }
      }
    }

    if (normalizedConfig.persistence?.enabled) {
      const persistence = normalizedConfig.persistence;
      if (!isValidK8sName(persistence.pvcName)) {
        return res.status(400).json({
          success: false,
          error: 'PVC 名称不合法，请使用小写字母、数字和连字符，且以字母/数字开头结尾',
        } as ApiResponse);
      }
      if (!persistence.mountPath.startsWith('/')) {
        return res.status(400).json({
          success: false,
          error: 'PVC 挂载路径必须以 / 开头',
        } as ApiResponse);
      }
      if (!isValidStorageSize(persistence.size)) {
        return res.status(400).json({
          success: false,
          error: 'PVC 存储容量格式错误，例如 10Gi / 100Gi',
        } as ApiResponse);
      }
      if (
        persistence.accessMode !== 'ReadWriteOnce'
        && persistence.accessMode !== 'ReadWriteMany'
        && persistence.accessMode !== 'ReadOnlyMany'
      ) {
        return res.status(400).json({
          success: false,
          error: 'PVC 访问模式非法',
        } as ApiResponse);
      }
    }

    if (normalizedConfig.envSecrets?.length) {
      for (const item of normalizedConfig.envSecrets) {
        if (!/^[A-Z_][A-Z0-9_]*$/.test(item.envName)) {
          return res.status(400).json({
            success: false,
            error: `Secret 环境变量名不合法: ${item.envName}`,
          } as ApiResponse);
        }
        if (!isValidK8sName(item.secretName)) {
          return res.status(400).json({
            success: false,
            error: `Secret 名称不合法: ${item.secretName}`,
          } as ApiResponse);
        }
        if (!/^[A-Za-z0-9._-]+$/.test(item.secretKey)) {
          return res.status(400).json({
            success: false,
            error: `Secret Key 不合法: ${item.secretKey}`,
          } as ApiResponse);
        }
        if (!(item.envName in normalizedConfig.env)) {
          return res.status(400).json({
            success: false,
            error: `Secret 环境变量 ${item.envName} 缺少对应值`,
          } as ApiResponse);
        }
      }
    }

    const idempotencyKey = req.header('Idempotency-Key');
    const operationScope = 'deployments.create';
    const fingerprint = JSON.stringify({
      config: normalizedConfig,
      userId: req.user!.id,
    });
    const scopedKey = idempotencyKey ? `${operationScope}:${idempotencyKey}` : null;

    if (scopedKey) {
      const state = operationControlService.begin(scopedKey, fingerprint);
      if (state.state === 'conflict') {
        return res.status(409).json({
          success: false,
          error: 'Idempotency-Key conflicts with a different request payload',
        } as ApiResponse);
      }
      if (state.state === 'in_progress') {
        return res.status(409).json({
          success: false,
          error: 'Request with same Idempotency-Key is still in progress',
        } as ApiResponse);
      }
      if (state.state === 'completed' && state.response) {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(state.response.statusCode).json(state.response.body as ApiResponse);
      }
    }

    withRetry(() => k8sService.createDeployment(normalizedConfig, req.user!.id), {
      retries: 2,
      baseDelayMs: 120,
    }).then((deployment) => {
      const sanitizedDeployment = sanitizeDeploymentForResponse(deployment);
      ensureBaselineChange(deployment);
      addChangeRecord({
        deployment,
        operator: { id: req.user!.id, name: req.user!.name },
        type: 'deploy',
        toImage: deployment.image,
        reason: '创建部署',
      });

      store.addActivityLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: '创建部署',
        resource: '部署',
        resourceId: deployment.id!,
        details: `创建部署 ${normalizedConfig.name} 在 ${normalizedConfig.namespace} 命名空间`,
        type: 'success',
      });

      const responseBody = {
        success: true,
        data: sanitizedDeployment,
        message: 'Deployment created successfully',
      } as ApiResponse;

      if (scopedKey) {
        operationControlService.complete(scopedKey, {
          statusCode: 201,
          body: responseBody,
        });
      }

      res.status(201).json(responseBody);
    }).catch(() => {
      if (scopedKey) {
        operationControlService.fail(scopedKey);
      }
      res.status(500).json({
        success: false,
        error: 'Failed to create deployment',
      } as ApiResponse);
    });
  }
);

// Update deployment
router.put('/:id', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  try {
    const deployment = store.updateDeployment(req.params.id, req.body);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '更新部署',
      resource: '部署',
      resourceId: req.params.id,
      details: `更新部署 ${deployment.name}`,
      type: 'success',
    });

    broadcast('deployment', { type: 'updated', deployment });

    res.json({
      success: true,
      data: deployment,
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to update deployment',
    } as ApiResponse);
  }
});

// Restart deployment
router.post('/:id/restart', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    const deployment = await k8sService.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    ensureBaselineChange(deployment);

    const updated = await k8sService.restartDeployment(req.params.id);
    addChangeRecord({
      deployment: deployment,
      operator: { id: req.user!.id, name: req.user!.name },
      type: 'restart',
      fromImage: deployment.image,
      toImage: deployment.image,
      reason: '重启部署',
    });

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '重启部署',
      resource: '部署',
      resourceId: req.params.id,
      details: `重启部署 ${deployment.name}`,
      type: 'success',
    });

    broadcast('deployment', { type: 'restarted', deployment: updated });

    res.json({
      success: true,
      data: updated,
      message: 'Deployment restarted successfully',
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to restart deployment',
    } as ApiResponse);
  }
});

// Stop deployment
router.post('/:id/stop', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    const deployment = await k8sService.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    ensureBaselineChange(deployment);

    const updated = await k8sService.stopDeployment(req.params.id);
    addChangeRecord({
      deployment,
      operator: { id: req.user!.id, name: req.user!.name },
      type: 'stop',
      fromImage: deployment.image,
      toImage: deployment.image,
      reason: '停止部署',
    });

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '停止部署',
      resource: '部署',
      resourceId: req.params.id,
      details: `停止部署 ${deployment.name}`,
      type: 'warning',
    });

    broadcast('deployment', { type: 'stopped', deployment: updated });

    res.json({
      success: true,
      data: updated,
      message: 'Deployment stopped successfully',
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to stop deployment',
    } as ApiResponse);
  }
});

// Delete deployment
router.delete('/:id', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    const deployment = await k8sService.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    ensureBaselineChange(deployment);

    await k8sService.deleteDeployment(req.params.id);
    addChangeRecord({
      deployment,
      operator: { id: req.user!.id, name: req.user!.name },
      type: 'delete',
      fromImage: deployment.image,
      reason: '删除部署',
    });

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '删除部署',
      resource: '部署',
      resourceId: req.params.id,
      details: `删除部署 ${deployment.name}`,
      type: 'warning',
    });

    broadcast('deployment', { type: 'deleted', deploymentId: req.params.id });

    res.json({
      success: true,
      message: 'Deployment deleted successfully',
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to delete deployment',
    } as ApiResponse);
  }
});

export default router;
