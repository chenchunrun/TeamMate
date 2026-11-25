import { Request, Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { ApiResponse } from '../types';
import { environmentBindingService } from '../services/environmentBinding';
import { resolveApiBaseUrl } from '../services/securityConfig';

const router = Router();

router.post(
  '/bind-with-token',
  [
    body('token').notEmpty().withMessage('Binding token is required'),
    body('deviceName').notEmpty().withMessage('Device name is required'),
    body('ipAddress').isIP().withMessage('Valid IP address is required'),
  ],
  (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const environment = environmentBindingService.bindWithToken({
        token: req.body.token,
        deviceName: req.body.deviceName,
        ipAddress: req.body.ipAddress,
        apiBaseUrl: resolveApiBaseUrl(req),
        associatedTools: req.body.associatedTools,
      });

      res.status(201).json({
        success: true,
        data: environment,
      } as ApiResponse);
    } catch (error) {
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to bind environment with token',
      } as ApiResponse);
    }
  }
);

router.post(
  '/heartbeat',
  [
    body('environmentId').notEmpty().withMessage('Environment id is required'),
    body('token').notEmpty().withMessage('Heartbeat token is required'),
  ],
  (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const environment = environmentBindingService.heartbeat({
        environmentId: req.body.environmentId,
        token: req.body.token,
        ipAddress: req.body.ipAddress,
        transport: 'http',
        clientType: typeof req.body.clientType === 'string' ? req.body.clientType : undefined,
        userAgent: typeof req.body.userAgent === 'string' ? req.body.userAgent : undefined,
      });

      res.json({
        success: true,
        data: environment,
      } as ApiResponse);
    } catch (error) {
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update heartbeat',
      } as ApiResponse);
    }
  }
);

export default router;
