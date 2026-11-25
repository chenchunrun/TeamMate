import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { v4 as uuidv4 } from 'uuid';
import { createHash } from 'crypto';
import { AuthRequest, requireRole } from '../../middleware/auth';
import { store } from '../../services/store';
import { k8sService } from '../../services/k8s';
import { broadcast } from '../../index';
import { runtimeConfig } from '../../config/platform';
import { harborService } from '../../services/harbor';
import { monitorService } from '../../services/monitor';
import { operationControlService, withRetry } from '../../services/operationControl';
import { approveReleaseRequest, rollbackDeployment, submitReleaseRequest } from '../../services/deploymentRelease';
import { createAuditExportTask } from '../../services/deploymentAuditExport';
import { canAccessProject } from '../../services/accessControl';
import {
  addChangeRecord,
  auditExportArtifacts,
  auditExportTasks,
  autoRollbackOnObservationFailure,
  buildReleaseObservation,
  changeRecords,
  ensureBaselineChange,
  filterChangeRecords,
  filterReleaseRequests,
  finalizeReleaseObservation,
  lightweightDeliveryMode,
  listRollbackCandidates,
  releaseObservations,
  releaseRequests,
  resolveRangeMs,
  runReleasePrecheck,
  schedulePersistGovernanceState,
  scheduleReleaseObservation,
  toCsv,
} from '../../services/deploymentGovernance';
import type {
  AuditRange,
  DeploymentGovernanceSnapshot,
} from '../../services/deploymentGovernance';
import type {
  ApiResponse,
  Deployment,
  DeploymentConfig,
  DeploymentReleaseRequest,
  DeploymentChangeRecord,
  DeploymentAuditExportTask,
  DeploymentAuditExportTaskPage,
  DeploymentChangeLogPage,
  DeploymentHealthCheckReport,
  DeploymentManifestImportResult,
  DeploymentManifestValidationResult,
  DeploymentReleaseRequestPage,
} from '../../types';
import {
  buildOfficeIngressHost,
  isOfficeIngressHost,
  isPrivateIPv4,
  isValidHostname,
  isValidIPv4,
  isValidK8sName,
  isValidStorageSize,
  normalizeDnsLabel,
  requireAdminAction,
  sanitizeDeploymentForResponse,
} from './shared';

const router = Router();

function canReadTask(req: AuthRequest, task: DeploymentAuditExportTask) {
  return req.user?.role === 'admin'
    || Boolean(task.projectId && canAccessProject(req.user!, task.projectId, 'read'));
}

router.post('/:id/audit-export-tasks', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    const result = await createAuditExportTask({
      deploymentId: req.params.id,
      filters: {
        range: req.body?.range,
        changeOperator: req.body?.changeOperator,
        applicant: req.body?.applicant,
        reviewer: req.body?.reviewer,
        template: req.body?.template,
      },
      user: req.user!,
    });
    if (!result.task) {
      return res.status(result.status).json({
        success: false,
        error: result.error,
      } as ApiResponse);
    }
    res.status(result.status).json({
      success: true,
      data: result.task,
      message: 'Deployment audit export task created',
    } as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to create deployment audit export task',
    } as ApiResponse);
  }
});

router.get('/audit-export-tasks', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  const deploymentId = typeof req.query.deploymentId === 'string' ? req.query.deploymentId : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : 'all';
  const pageRaw = typeof req.query.page === 'string' ? Number(req.query.page) : 1;
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 10;

  const filtered = auditExportTasks.filter((item) => {
    if (!canReadTask(req, item)) return false;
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

router.get('/audit-export-tasks/:taskId', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  const task = auditExportTasks.find((item) => item.id === req.params.taskId);
  if (!task) {
    return res.status(404).json({
      success: false,
      error: 'Audit export task not found',
    } as ApiResponse);
  }

  if (!canReadTask(req, task)) {
    return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
  }
  res.json({
    success: true,
    data: task,
  } as ApiResponse);
});

router.get('/audit-export-tasks/:taskId/download', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  const task = auditExportTasks.find((item) => item.id === req.params.taskId);
  if (!task) {
    return res.status(404).json({
      success: false,
      error: 'Audit export task not found',
    } as ApiResponse);
  }
  if (!canReadTask(req, task)) {
    return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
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

export default router;
