import { Router, Response } from 'express';
import { param, validationResult } from 'express-validator';
import { AuthRequest, authMiddleware, requireScope, requireRole } from '../middleware/auth';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { applicationAccessService } from '../services/applicationEnvironments/accessService';
import { canAccessProject } from '../services/accessControl';
import { store } from '../services/store';
import { ApiResponse } from '../types';

const router = Router();

class ProjectAccessError extends Error {
  constructor() {
    super('Environment not found');
  }
}

function requireProjectAccess(user: AuthRequest['user'], projectId: string | undefined, action: 'read' | 'write'): boolean {
  if (!user || !projectId) return false;
  return canAccessProject(user, projectId, action);
}

function assertProjectAccess(user: AuthRequest['user'], projectId: string | undefined, action: 'read' | 'write'): void {
  if (!requireProjectAccess(user, projectId, action)) {
    throw new ProjectAccessError();
  }
}

const SECRET_KEY_PATTERN = /\w*(?:password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth|credential|kubeconfig)\w*/i;

function redactForTransport(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactForTransport);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      SECRET_KEY_PATTERN.test(key) ? '[REDACTED]' : redactForTransport(item),
    ]));
  }
  return value;
}

function redactLogLines(lines: string[]): string[] {
  const secretPattern = /\b\w*(?:password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth)\w*\s*[=:]\s*\S+/gi;
  const urlCredentialPattern = /(https?:\/\/)[^:]+:[^@]+@/gi;
  return lines.map((line) => line
    .replace(secretPattern, (match) => `${match.split('=')[0] || match.split(':')[0] || 'value'}=[REDACTED]`)
    .replace(urlCredentialPattern, '$1[REDACTED]@'));
}

function readEnvironmentWithAccess(req: AuthRequest, id: string, action: 'read' | 'write') {
  const environment = applicationEnvironmentService.getEnvironment(id);
  assertProjectAccess(req.user, environment.projectId, action);
  return environment;
}

function handleEnvironmentError(error: unknown) {
  const message = error instanceof Error ? error.message : 'Failed to process environment request';
  return {
    status: message.includes('not found') ? 404 : 500,
    error: message,
  };
}

router.get(
  '/:id',
  authMiddleware,
  requireScope('environment:read'),
  [param('id').notEmpty().withMessage('id is required')],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const environment = readEnvironmentWithAccess(req, req.params.id, 'read');
      return res.json({
        success: true,
        data: redactForTransport(environment),
      } as ApiResponse);
    } catch (error) {
      const { status, error: message } = handleEnvironmentError(error);
      return res.status(status).json({ success: false, error: message } as ApiResponse);
    }
  }
);

router.get(
  '/:id/logs',
  authMiddleware,
  requireScope('environment:read'),
  [param('id').notEmpty().withMessage('id is required')],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const environment = readEnvironmentWithAccess(req, req.params.id, 'read');
      const logs = await applicationEnvironmentService.getEnvironmentLogs(environment.id);
      return res.json({
        success: true,
        data: { ...logs, lines: redactLogLines(logs.lines) },
      } as ApiResponse);
    } catch (error) {
      const { status, error: message } = handleEnvironmentError(error);
      return res.status(status).json({ success: false, error: message } as ApiResponse);
    }
  }
);

router.post(
  '/:id/restart',
  authMiddleware,
  requireScope('environment:operate'),
  [param('id').notEmpty().withMessage('id is required')],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const existing = readEnvironmentWithAccess(req, req.params.id, 'write');
      const environment = await applicationEnvironmentService.restartEnvironment(existing.id);
      return res.json({
        success: true,
        data: redactForTransport(environment),
      } as ApiResponse);
    } catch (error) {
      const { status, error: message } = handleEnvironmentError(error);
      return res.status(status).json({ success: false, error: message } as ApiResponse);
    }
  }
);

router.post(
  '/:id/stop',
  authMiddleware,
  requireScope('environment:operate'),
  [param('id').notEmpty().withMessage('id is required')],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const existing = readEnvironmentWithAccess(req, req.params.id, 'write');
      const environment = await applicationEnvironmentService.stopEnvironment(existing.id);
      return res.json({
        success: true,
        data: redactForTransport(environment),
      } as ApiResponse);
    } catch (error) {
      const { status, error: message } = handleEnvironmentError(error);
      return res.status(status).json({ success: false, error: message } as ApiResponse);
    }
  }
);

router.post(
  '/:id/start',
  authMiddleware,
  requireScope('environment:operate'),
  [param('id').notEmpty().withMessage('id is required')],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const existing = readEnvironmentWithAccess(req, req.params.id, 'write');
      const environment = await applicationEnvironmentService.startEnvironment(existing.id);
      return res.json({
        success: true,
        data: redactForTransport(environment),
      } as ApiResponse);
    } catch (error) {
      const { status, error: message } = handleEnvironmentError(error);
      return res.status(status).json({ success: false, error: message } as ApiResponse);
    }
  }
);

function emitPublicExposureAudit(
  action: string,
  user: AuthRequest['user'],
  environment: { id: string; projectId?: string },
  detail: string,
  type: 'info' | 'success' | 'warning' = 'info'
) {
  if (!user) return;
  store.addActivityLog({
    userId: user.id,
    userName: user.name,
    action,
    resource: 'public-exposure',
    resourceId: environment.id,
    details: detail,
    type,
  });
  store.addNotification({
    title: `公网 Exposure ${action}`,
    message: detail,
    type,
    projectId: environment.projectId,
    targetModule: 'application-environments',
    targetResourceId: environment.id,
  });
}

function handlePublicExposureError(error: unknown) {
  if (error instanceof ProjectAccessError) {
    return { status: 403, error: 'Insufficient permissions' };
  }
  return handleEnvironmentError(error);
}

router.post(
  '/:id/public-exposure/request',
  authMiddleware,
  requireScope('access:request'),
  [param('id').notEmpty().withMessage('id is required')],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const environment = readEnvironmentWithAccess(req, req.params.id, 'read');
      const { publicHost } = req.body || {};
      if (!publicHost || typeof publicHost !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'publicHost is required',
        } as ApiResponse);
      }
      const exposure = applicationAccessService.requestPublicExposure({
        environmentId: environment.id,
        publicHost,
        requestedBy: req.user!.id,
      });
      emitPublicExposureAudit(
        'request public exposure',
        req.user,
        environment,
        `用户 ${req.user!.name} 请求为环境 ${environment.name} 开启公网访问 ${publicHost}`
      );
      return res.status(202).json({
        success: true,
        data: redactForTransport(exposure),
      } as ApiResponse);
    } catch (error) {
      const { status, error: message } = handlePublicExposureError(error);
      return res.status(status).json({ success: false, error: message } as ApiResponse);
    }
  }
);

router.post(
  '/:id/public-exposure/approve',
  authMiddleware,
  requireRole('admin'),
  [param('id').notEmpty().withMessage('id is required')],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const environment = readEnvironmentWithAccess(req, req.params.id, 'write');
      const resolved = applicationAccessService.findPublicExposureForEnvironment(environment.id);
      const exposureId = req.body.exposureId || resolved?.id;
      if (!exposureId) {
        return res.status(404).json({
          success: false,
          error: 'Exposure request not found',
        } as ApiResponse);
      }
      const requestedExposure = applicationAccessService.getPublicExposureById(exposureId);
      if (!requestedExposure || requestedExposure.environmentId !== environment.id) {
        return res.status(403).json({
          success: false,
          error: 'Exposure does not belong to this environment',
        } as ApiResponse);
      }
      const exposure = applicationAccessService.approvePublicExposure({
        exposureId,
        approvedBy: req.user!.id,
        tls: req.body.tls !== false,
      });
      if (!exposure) {
        return res.status(404).json({
          success: false,
          error: 'Exposure request not found',
        } as ApiResponse);
      }
      emitPublicExposureAudit(
        'approve public exposure',
        req.user,
        environment,
        `管理员 ${req.user!.name} 审批通过环境 ${environment.name} 的公网访问 ${exposure.publicHost}，TLS=${exposure.tls}`,
        'success'
      );
      return res.status(200).json({
        success: true,
        data: redactForTransport(exposure),
      } as ApiResponse);
    } catch (error) {
      const { status, error: message } = handlePublicExposureError(error);
      return res.status(status).json({ success: false, error: message } as ApiResponse);
    }
  }
);

router.post(
  '/:id/public-exposure/revoke',
  authMiddleware,
  requireRole('admin'),
  [param('id').notEmpty().withMessage('id is required')],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const environment = readEnvironmentWithAccess(req, req.params.id, 'write');
      const resolved = applicationAccessService.findPublicExposureForEnvironment(environment.id);
      const exposureId = req.body.exposureId || resolved?.id;
      if (!exposureId) {
        return res.status(404).json({
          success: false,
          error: 'Exposure request not found',
        } as ApiResponse);
      }
      const requestedExposure = applicationAccessService.getPublicExposureById(exposureId);
      if (!requestedExposure || requestedExposure.environmentId !== environment.id) {
        return res.status(403).json({
          success: false,
          error: 'Exposure does not belong to this environment',
        } as ApiResponse);
      }
      const exposure = applicationAccessService.revokePublicExposure({
        exposureId,
        revokedBy: req.user!.id,
      });
      if (!exposure) {
        return res.status(404).json({
          success: false,
          error: 'Exposure request not found',
        } as ApiResponse);
      }
      emitPublicExposureAudit(
        'revoke public exposure',
        req.user,
        environment,
        `管理员 ${req.user!.name} 撤销环境 ${environment.name} 的公网访问 ${exposure.publicHost}`,
        'warning'
      );
      return res.status(200).json({
        success: true,
        data: redactForTransport(exposure),
      } as ApiResponse);
    } catch (error) {
      const { status, error: message } = handlePublicExposureError(error);
      return res.status(status).json({ success: false, error: message } as ApiResponse);
    }
  }
);

export default router;
