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
  canReadDeployment,
  canWriteDeployment,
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
  }).filter((request) => {
    const deployment = store.getDeploymentById(request.deploymentId);
    return deployment ? canReadDeployment(req.user, deployment) : req.user?.role === 'admin';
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

router.get('/:id/release-observation', (req: AuthRequest, res: Response) => {
  const report = releaseObservations.get(req.params.id);
  if (!report) {
    return res.status(404).json({
      success: false,
      error: 'Release observation not found',
    } as ApiResponse);
  }
  const deployment = store.getDeploymentById(req.params.id);
  if (deployment && !canReadDeployment(req.user, deployment)) {
    return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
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

    const deployment = await k8sService.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({ success: false, error: 'Deployment not found' } as ApiResponse);
    }
    if (!canWriteDeployment(req.user, deployment)) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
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
      const result = await submitReleaseRequest({
        deploymentId: req.params.id,
        targetImage: req.body.targetImage,
        reason: req.body.reason,
        user: { id: req.user!.id, name: req.user!.name },
      });
      if (scopedKey) {
        if (result.status === 201) {
          operationControlService.complete(scopedKey, {
            statusCode: 201,
            body: result.body as ApiResponse,
          });
        } else {
          operationControlService.fail(scopedKey);
        }
      }
      res.status(result.status).json(result.body as ApiResponse);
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
    const result = await approveReleaseRequest({
      requestEntry,
      comment: req.body?.comment,
      user: { id: req.user!.id, name: req.user!.name },
    });
    res.status(result.status).json(result.body as ApiResponse);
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
    if (!canReadDeployment(req.user, deployment)) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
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
    if (!canReadDeployment(req.user, deployment)) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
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

router.post('/:id/rollback', async (req: AuthRequest, res: Response) => {
  if (!requireAdminAction(req, res)) {
    return;
  }
  try {
    const result = await rollbackDeployment({
      deploymentId: req.params.id,
      changeId: req.body?.changeId,
      reason: req.body?.reason,
      user: { id: req.user!.id, name: req.user!.name },
    });
    res.status(result.status).json(result.body as ApiResponse);
  } catch {
    res.status(500).json({
      success: false,
      error: 'Failed to rollback deployment',
    } as ApiResponse);
  }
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
      if (!canWriteDeployment(req.user, deployment)) {
        return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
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

router.delete('/release-requests/:requestId', async (req: AuthRequest, res: Response) => {
  if (!requireAdminAction(req, res)) {
    return;
  }
  const index = releaseRequests.findIndex((item) => item.id === req.params.requestId);
  if (index === -1) {
    return res.status(404).json({
      success: false,
      error: 'Release request not found',
    } as ApiResponse);
  }
  const [removed] = releaseRequests.splice(index, 1);
  schedulePersistGovernanceState();
  store.addActivityLog({
    userId: req.user!.id,
    userName: req.user!.name,
    action: '删除发布审批单',
    resource: '部署',
    resourceId: removed.deploymentId,
    details: `删除发布审批单 ${removed.id}（${removed.deploymentName}）`,
    type: 'info',
  });
  res.json({
    success: true,
    data: removed,
    message: 'Release request deleted',
  } as ApiResponse);
});

export default router;
