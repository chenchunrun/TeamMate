import { Router, Response } from 'express';
import { param, validationResult } from 'express-validator';
import { AuthRequest, authMiddleware, requireScope } from '../middleware/auth';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { canAccessProject } from '../services/accessControl';
import { ApiResponse } from '../types';

const router = Router();

function requireProjectAccess(user: AuthRequest['user'], projectId: string | undefined, action: 'read' | 'write'): boolean {
  if (!user || !projectId) return false;
  return canAccessProject(user, projectId, action);
}

function redactLogLines(lines: string[]): string[] {
  const secretPattern = /\b\w*(?:password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth)\w*\s*[=:]\s*\S+/gi;
  const urlCredentialPattern = /(https?:\/\/)[^:]+:[^@]+@/gi;
  return lines.map((line) => line
    .replace(secretPattern, (match) => `${match.split('=')[0] || match.split(':')[0] || 'value'}=[REDACTED]`)
    .replace(urlCredentialPattern, '$1[REDACTED]@'));
}

router.get(
  '/:id',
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
      const environment = applicationEnvironmentService.getEnvironment(req.params.id);
      if (!requireProjectAccess(req.user, environment.projectId, 'read')) {
        return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
      }
      return res.json({
        success: true,
        data: environment,
      } as ApiResponse);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch environment';
      return res.status(message.includes('not found') ? 404 : 500).json({
        success: false,
        error: message,
      } as ApiResponse);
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
      const logs = await applicationEnvironmentService.getEnvironmentLogs(req.params.id);
      if (!requireProjectAccess(req.user, logs.projectId, 'read')) {
        return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
      }
      return res.json({
        success: true,
        data: { ...logs, lines: redactLogLines(logs.lines) },
      } as ApiResponse);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch environment logs';
      return res.status(message.includes('not found') ? 404 : 500).json({
        success: false,
        error: message,
      } as ApiResponse);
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
      const environment = await applicationEnvironmentService.restartEnvironment(req.params.id);
      if (!requireProjectAccess(req.user, environment.projectId, 'write')) {
        return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
      }
      return res.json({
        success: true,
        data: environment,
      } as ApiResponse);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to restart environment';
      return res.status(message.includes('not found') ? 404 : 500).json({
        success: false,
        error: message,
      } as ApiResponse);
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
      const environment = await applicationEnvironmentService.stopEnvironment(req.params.id);
      if (!requireProjectAccess(req.user, environment.projectId, 'write')) {
        return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
      }
      return res.json({
        success: true,
        data: environment,
      } as ApiResponse);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to stop environment';
      return res.status(message.includes('not found') ? 404 : 500).json({
        success: false,
        error: message,
      } as ApiResponse);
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
      const environment = await applicationEnvironmentService.startEnvironment(req.params.id);
      if (!requireProjectAccess(req.user, environment.projectId, 'write')) {
        return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
      }
      return res.json({
        success: true,
        data: environment,
      } as ApiResponse);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to start environment';
      return res.status(message.includes('not found') ? 404 : 500).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

export default router;
