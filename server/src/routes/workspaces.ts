import { Router, Response } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { AuthRequest, authMiddleware, requireScope } from '../middleware/auth';
import { workspaceService } from '../services/workspaces';
import { ApiResponse } from '../types';

const router = Router();

router.post(
  '/register',
  authMiddleware,
  requireScope('workspace:write'),
  [
    body('projectId').notEmpty().withMessage('projectId is required'),
    body('environmentId').notEmpty().withMessage('environmentId is required'),
    body('name').notEmpty().withMessage('name is required'),
    body('rootReference').notEmpty().withMessage('rootReference is required'),
  ],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const workspace = workspaceService.register({
        projectId: req.body.projectId,
        environmentId: req.body.environmentId,
        name: req.body.name,
        rootReference: req.body.rootReference,
        defaultDockerfile: req.body.defaultDockerfile,
      }, req.user!);

      return res.status(201).json({
        success: true,
        data: workspace,
      } as ApiResponse);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
      const message = error instanceof Error ? error.message : 'Failed to register workspace';
      return res.status(status).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

router.get(
  '/',
  authMiddleware,
  requireScope('environment:read'),
  [query('projectId').optional().isString()],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const workspaces = workspaceService.list(req.user!, req.query.projectId as string | undefined);
      return res.json({
        success: true,
        data: workspaces,
      } as ApiResponse);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
      const message = error instanceof Error ? error.message : 'Failed to list workspaces';
      return res.status(status).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

router.get(
  '/:id',
  authMiddleware,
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
      const workspace = workspaceService.get(req.params.id, req.user!);
      if (!workspace) {
        return res.status(404).json({
          success: false,
          error: 'Workspace not found',
        } as ApiResponse);
      }
      return res.json({
        success: true,
        data: workspace,
      } as ApiResponse);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
      const message = error instanceof Error ? error.message : 'Failed to fetch workspace';
      return res.status(status).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

router.delete(
  '/:id',
  authMiddleware,
  requireScope('workspace:write'),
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
      const result = workspaceService.revoke(req.params.id, req.user!);
      if (result.kind === 'not_found') {
        return res.status(404).json({
          success: false,
          error: 'Workspace not found',
        } as ApiResponse);
      }
      if (result.kind === 'already_revoked') {
        return res.json({
          success: true,
          message: 'Workspace already revoked',
        } as ApiResponse);
      }
      return res.json({
        success: true,
        message: 'Workspace revoked',
      } as ApiResponse);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
      const message = error instanceof Error ? error.message : 'Failed to revoke workspace';
      return res.status(status).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

export default router;
