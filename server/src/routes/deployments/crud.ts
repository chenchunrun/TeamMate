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
  canReadDeployment,
  canWriteDeployment,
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

router.get('/', async (_req: AuthRequest, res: Response) => {
  try {
    const deployments = (await k8sService.listDeployments()).map(sanitizeDeploymentForResponse).filter((deployment) => canReadDeployment(_req.user, deployment));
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
    if (!canReadDeployment(req.user, deployment)) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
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
    const deployment = await k8sService.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({ success: false, error: 'Deployment not found' } as ApiResponse);
    }
    if (!canReadDeployment(req.user, deployment)) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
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
    if (!canAccessProject(req.user!, req.body.projectId, 'write')) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
    try {
      const result = k8sService.validateDeploymentManifestBundle(req.body.manifest, req.body.projectId, req.user!);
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
    if (!config.projectId) {
      return res.status(400).json({ success: false, error: 'projectId is required' } as ApiResponse);
    }
    const targetProject = store.getTeamProjectById(config.projectId);
    if (!targetProject) {
      return res.status(404).json({ success: false, error: 'Project not found' } as ApiResponse);
    }
    if (!canAccessProject(req.user!, targetProject.id, 'write')) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
    if (!targetProject.namespaces.includes(config.namespace)) {
      return res.status(400).json({ success: false, error: 'Namespace is not allowed for this project' } as ApiResponse);
    }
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

router.put('/:id', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    const current = await k8sService.getDeploymentById(req.params.id);
    if (!current) {
      return res.status(404).json({ success: false, error: 'Deployment not found' } as ApiResponse);
    }
    if (!canWriteDeployment(req.user, current)) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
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

    broadcast('deployment', { type: 'updated', deployment }, deploymentAudience(deployment));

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

router.post('/:id/restart', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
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

    broadcast('deployment', { type: 'restarted', deployment: updated }, deploymentAudience(updated));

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

router.post('/:id/stop', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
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

    broadcast('deployment', { type: 'stopped', deployment: updated }, deploymentAudience(updated));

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

router.delete('/:id', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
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

    broadcast('deployment', { type: 'deleted', deploymentId: req.params.id }, deploymentAudience(deployment));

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
