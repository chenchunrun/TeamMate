import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { v4 as uuidv4 } from 'uuid';
import { createHash } from 'crypto';
import { AuthRequest, requireRole } from '../../middleware/auth';
import { store } from '../../services/store';
import { k8sService } from '../../services/k8s';
import { broadcast } from '../../index';
import { canAccessProject } from '../../services/accessControl';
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
  deploymentAudience,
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

    if (!canAccessProject(req.user!, req.body.projectId, 'write')) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }

    try {
      const result = await k8sService.applyDeploymentManifestBundle(req.body.manifest, req.user!.id, req.body.projectId, req.user!);
      if (result.skipped.length > 0 && result.applied.length === 0) {
        return res.status(400).json({ success: false, error: 'Manifest policy validation failed', data: result } as ApiResponse);
      }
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
        broadcast('deployment', { type: 'manifest_imported', deployments: result.deployments }, deploymentAudience(result.deployments[0]));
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

export default router;
