import { Router, Response } from 'express';
import { AuthRequest, requireRole } from '../middleware/auth';
import { migrationService } from '../services/migrations/service';
import { OperationError } from '../services/operations/orchestrator';
import { ApiResponse } from '../types';

const router = Router();

function handleError(res: Response, error: unknown) {
  const status = error instanceof OperationError ? error.statusCode : 500;
  return res.status(status).json({
    success: false,
    error: error instanceof Error ? error.message : 'Migration operation failed',
  } as ApiResponse);
}

router.get('/', requireRole('admin', 'developer', 'viewer'), (req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: migrationService.listMigrations(req.user!) } as ApiResponse);
  } catch (error) {
    handleError(res, error);
  }
});

router.post('/', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    const { name, projectId, environmentId, namespace, sourceReference } = req.body;
    if (!projectId || !environmentId || !namespace || !sourceReference) {
      return res.status(400).json({
        success: false,
        error: 'projectId, environmentId, namespace and sourceReference are required',
      } as ApiResponse);
    }
    const run = await migrationService.createMigration({
      name: typeof name === 'string' ? name : 'Docker migration',
      projectId: String(projectId),
      environmentId: String(environmentId),
      namespace: String(namespace),
      sourceReference: String(sourceReference),
      idempotencyKey: req.header('Idempotency-Key') || undefined,
      user: req.user!,
    });
    return res.status(201).json({ success: true, data: run } as ApiResponse);
  } catch (error) {
    return handleError(res, error);
  }
});

router.get('/:id', requireRole('admin', 'developer', 'viewer'), async (req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: await migrationService.getMigration(req.params.id, req.user!) } as ApiResponse);
  } catch (error) {
    handleError(res, error);
  }
});

router.post('/:id/plan/confirm', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: await migrationService.confirmMigrationPlan(req.params.id, req.user!) } as ApiResponse);
  } catch (error) {
    handleError(res, error);
  }
});

router.post('/:id/start', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: await migrationService.startMigration(req.params.id, req.user!) } as ApiResponse);
  } catch (error) {
    handleError(res, error);
  }
});

router.post('/:id/retry', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: await migrationService.retryMigration(req.params.id, req.user!) } as ApiResponse);
  } catch (error) {
    handleError(res, error);
  }
});

router.post('/:id/rollback', requireRole('admin'), async (req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: await migrationService.rollbackMigration(req.params.id, req.user!) } as ApiResponse);
  } catch (error) {
    handleError(res, error);
  }
});

router.post('/:id/cancel', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: await migrationService.cancelMigration(req.params.id, req.user!) } as ApiResponse);
  } catch (error) {
    handleError(res, error);
  }
});

export default router;
