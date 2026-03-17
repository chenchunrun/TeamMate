import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { AuthRequest } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse } from '../types';

const router = Router();

// Get all environments
router.get('/', (req: AuthRequest, res: Response) => {
  try {
    const environments = store.getDevEnvironments();
    res.json({
      success: true,
      data: environments,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch environments',
    } as ApiResponse);
  }
});

// Get environment by ID
router.get('/:id', (req: AuthRequest, res: Response) => {
  try {
    const environment = store.getDevEnvironmentById(req.params.id);
    if (!environment) {
      return res.status(404).json({
        success: false,
        error: 'Environment not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: environment,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch environment',
    } as ApiResponse);
  }
});

// Create environment
router.post(
  '/',
  [
    body('deviceName').notEmpty().withMessage('Device name is required'),
    body('ipAddress').isIP().withMessage('Valid IP address is required'),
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
      const environment = store.createDevEnvironment({
        ...req.body,
        userId: req.user!.id,
      });

      store.addActivityLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: '绑定环境',
        resource: '环境',
        resourceId: environment.id!,
        details: `绑定开发环境 ${environment.deviceName}`,
        type: 'success',
      });

      res.status(201).json({
        success: true,
        data: environment,
      } as ApiResponse);
    } catch (error) {
      res.status(500).json({
        success: false,
        error: 'Failed to create environment',
      } as ApiResponse);
    }
  }
);

// Update environment
router.put('/:id', (req: AuthRequest, res: Response) => {
  try {
    const environment = store.updateDevEnvironment(req.params.id, req.body);
    if (!environment) {
      return res.status(404).json({
        success: false,
        error: 'Environment not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: environment,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to update environment',
    } as ApiResponse);
  }
});

// Configure Docker
router.post('/:id/configure-docker', (req: AuthRequest, res: Response) => {
  try {
    const environment = store.updateDevEnvironment(req.params.id, {
      dockerConfigured: true,
    });
    if (!environment) {
      return res.status(404).json({
        success: false,
        error: 'Environment not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: environment,
      message: 'Docker configured successfully',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to configure Docker',
    } as ApiResponse);
  }
});

// Configure Harbor trust
router.post('/:id/configure-harbor', (req: AuthRequest, res: Response) => {
  try {
    const environment = store.updateDevEnvironment(req.params.id, {
      harborTrusted: true,
    });
    if (!environment) {
      return res.status(404).json({
        success: false,
        error: 'Environment not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: environment,
      message: 'Harbor trust configured successfully',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to configure Harbor trust',
    } as ApiResponse);
  }
});

export default router;
