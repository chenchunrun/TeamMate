import { Router, Response } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { AuthRequest, authMiddleware, requireScope } from '../middleware/auth';
import { deliveryService } from '../services/delivery/service';
import { ApiResponse } from '../types';

const router = Router();

function fieldOf(error: unknown, name: 'statusCode' | 'code' | 'retryable'): unknown {
  return error && typeof error === 'object' && name in error ? (error as Record<string, unknown>)[name] : undefined;
}

/**
 * Answers a failed request. A structured refusal also carries the stable code
 * the service gave it and whether sending the request again can help, so an
 * agent can tell a policy rejection from an outage.
 */
function sendError(res: Response, error: unknown, fallbackMessage: string): Response {
  const statusCode = fieldOf(error, 'statusCode');
  const code = fieldOf(error, 'code');
  const retryable = fieldOf(error, 'retryable');
  const body: ApiResponse = {
    success: false,
    error: error instanceof Error ? error.message : fallbackMessage,
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof retryable === 'boolean' ? { retryable } : {}),
  };
  return res.status(typeof statusCode === 'number' ? statusCode : 500).json(body);
}

router.post(
  '/',
  authMiddleware,
  requireScope('delivery:write'),
  [
    body('workspaceId').notEmpty().withMessage('workspaceId is required'),
    body('config').isObject().withMessage('config is required'),
    body('source').optional().isObject().withMessage('source must be an object'),
  ],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const delivery = await deliveryService.createDelivery({
        workspaceId: req.body.workspaceId,
        config: req.body.config,
        user: req.user!,
        idempotencyKey: req.header('Idempotency-Key'),
        tag: req.body.tag,
        source: req.body.source,
      });

      return res.status(202).json({
        success: true,
        data: delivery,
      } as ApiResponse);
    } catch (error) {
      return sendError(res, error, 'Failed to create delivery');
    }
  }
);

router.get(
  '/',
  authMiddleware,
  requireScope('environment:read'),
  [query('workspaceId').optional().isString()],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const deliveries = deliveryService.listDeliveries(req.query.workspaceId as string | undefined, req.user);
      return res.json({
        success: true,
        data: deliveries,
      } as ApiResponse);
    } catch (error) {
      const statusCode = error && typeof error === 'object' && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
      // Cross-project deliveries must be invisible on list.
      const status = statusCode === 403 ? 404 : statusCode;
      const message = error instanceof Error ? error.message : 'Failed to list deliveries';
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
      const delivery = deliveryService.getDelivery(req.params.id, req.user);
      if (!delivery) {
        return res.status(404).json({
          success: false,
          error: 'Delivery not found',
        } as ApiResponse);
      }
      return res.json({
        success: true,
        data: delivery,
      } as ApiResponse);
    } catch (error) {
      const statusCode = error && typeof error === 'object' && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
      // Cross-project IDs must be invisible.
      const status = statusCode === 403 ? 404 : statusCode;
      const message = error instanceof Error ? error.message : 'Failed to fetch delivery';
      return res.status(status).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

router.post(
  '/:id/sync',
  authMiddleware,
  requireScope('delivery:write'),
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
      const delivery = await deliveryService.syncDelivery(req.params.id, req.user);
      return res.json({
        success: true,
        data: delivery,
      } as ApiResponse);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
      const message = error instanceof Error ? error.message : 'Failed to sync delivery';
      return res.status(status).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

router.post(
  '/:id/cancel',
  authMiddleware,
  requireScope('delivery:write'),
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
      const delivery = deliveryService.cancelDelivery(req.params.id, req.user!);
      return res.json({
        success: true,
        data: delivery,
      } as ApiResponse);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
      const message = error instanceof Error ? error.message : 'Failed to cancel delivery';
      return res.status(status).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

router.post(
  '/:id/retry',
  authMiddleware,
  requireScope('delivery:write'),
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
      const delivery = await deliveryService.retryDelivery(req.params.id, req.user!);
      return res.json({
        success: true,
        data: delivery,
      } as ApiResponse);
    } catch (error) {
      return sendError(res, error, 'Failed to retry delivery');
    }
  }
);

router.post(
  '/:id/rollback',
  authMiddleware,
  requireScope('delivery:write'),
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
      const delivery = await deliveryService.rollbackDelivery(req.params.id, req.user!);
      return res.status(201).json({
        success: true,
        data: delivery,
      } as ApiResponse);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
      const message = error instanceof Error ? error.message : 'Failed to rollback delivery';
      return res.status(status).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

export default router;
