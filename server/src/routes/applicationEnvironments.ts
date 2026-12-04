import { Router, Response } from 'express';
import { param, validationResult } from 'express-validator';
import { AuthRequest, authMiddleware, requireScope } from '../middleware/auth';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { canAccessProject } from '../services/accessControl';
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

export default router;
