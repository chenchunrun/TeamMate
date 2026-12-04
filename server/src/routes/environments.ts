import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { AuthRequest, requireRole } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse } from '../types';
import { environmentBindingService } from '../services/environmentBinding';
import { canAccessEnvironment } from '../services/accessControl';
import { resolveApiBaseUrl } from '../services/securityConfig';

const router = Router();

router.post(
  '/binding-package',
  requireRole('admin', 'developer'),
  [body('deviceName').notEmpty().withMessage('Device name is required')],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const apiBaseUrl = resolveApiBaseUrl(req);
      const bindingPackage = environmentBindingService.createBindingPackage({
        userId: req.user!.id,
        userName: req.user!.name,
        deviceName: req.body.deviceName,
        apiBaseUrl,
      });

      res.status(201).json({
        success: true,
        data: bindingPackage,
      } as ApiResponse);
    } catch (error) {
      res.status(500).json({
        success: false,
        error: 'Failed to create binding package',
      } as ApiResponse);
    }
  }
);

// Get all environments
router.get('/', (req: AuthRequest, res: Response) => {
  try {
    const environments = store.getDevEnvironments().filter((environment) => canAccessEnvironment(req.user!, environment, 'read'));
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

router.get('/:id/heartbeat-guide', (req: AuthRequest, res: Response) => {
  try {
    const environment = store.getDevEnvironmentById(req.params.id);
    if (!environment) {
      return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
    }
    if (!canAccessEnvironment(req.user!, environment, 'read')) {
      return res.status(403).json({ success: false, error: 'Environment access denied' } as ApiResponse);
    }
    const guide = environmentBindingService.getHeartbeatGuide({
      environmentId: req.params.id,
      apiBaseUrl: resolveApiBaseUrl(req),
    });
    res.json({
      success: true,
      data: guide,
    } as ApiResponse);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to fetch heartbeat guide';
    res.status(message === 'Environment not found' ? 404 : 400).json({
      success: false,
      error: message,
    } as ApiResponse);
  }
});

router.post('/:id/heartbeat-diagnostics', (req: AuthRequest, res: Response) => {
  try {
    const environment = store.getDevEnvironmentById(req.params.id);
    if (!environment) {
      return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
    }
    if (!canAccessEnvironment(req.user!, environment, 'read')) {
      return res.status(403).json({ success: false, error: 'Environment access denied' } as ApiResponse);
    }
    const report = environmentBindingService.runHeartbeatDiagnostics({
      environmentId: req.params.id,
      apiBaseUrl: resolveApiBaseUrl(req),
    });
    res.json({
      success: true,
      data: report,
    } as ApiResponse);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to run heartbeat diagnostics';
    res.status(message === 'Environment not found' ? 404 : 400).json({
      success: false,
      error: message,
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
    if (!canAccessEnvironment(req.user!, environment, 'read')) {
      return res.status(403).json({ success: false, error: 'Environment access denied' } as ApiResponse);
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
  requireRole('admin', 'developer'),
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
router.put('/:id', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  try {
    const existing = store.getDevEnvironmentById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
    }
    if (!canAccessEnvironment(req.user!, existing, 'write')) {
      return res.status(403).json({ success: false, error: 'Environment access denied' } as ApiResponse);
    }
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
router.post('/:id/configure-docker', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  try {
    const existing = store.getDevEnvironmentById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
    }
    if (!canAccessEnvironment(req.user!, existing, 'write')) {
      return res.status(403).json({ success: false, error: 'Environment access denied' } as ApiResponse);
    }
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
router.post('/:id/configure-harbor', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  try {
    const existing = store.getDevEnvironmentById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
    }
    if (!canAccessEnvironment(req.user!, existing, 'write')) {
      return res.status(403).json({ success: false, error: 'Environment access denied' } as ApiResponse);
    }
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

router.post('/:id/agent-token/rotate', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  try {
    const environment = store.getDevEnvironmentById(req.params.id);
    if (!environment) {
      return res.status(404).json({ success: false, error: 'Environment not found' } as ApiResponse);
    }
    if (!canAccessEnvironment(req.user!, environment, 'write')) {
      return res.status(403).json({ success: false, error: 'Environment access denied' } as ApiResponse);
    }
    const guide = environmentBindingService.rotateHeartbeatToken({
      environmentId: environment.id,
      apiBaseUrl: resolveApiBaseUrl(req),
    });
    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '轮换 Agent 凭据',
      resource: '环境',
      resourceId: environment.id,
      details: `轮换开发环境 ${environment.deviceName} 的 Agent 凭据`,
      type: 'warning',
    });
    return res.json({ success: true, data: guide } as ApiResponse);
  } catch (error) {
    return res.status(500).json({ success: false, error: 'Failed to rotate agent credential' } as ApiResponse);
  }
});

router.delete('/:id', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  const environment = store.getDevEnvironmentById(req.params.id);
  if (!environment) {
    return res.status(404).json({
      success: false,
      error: 'Environment not found',
    } as ApiResponse);
  }

  const isAdmin = req.user?.role === 'admin';
  if (!isAdmin && req.user?.id !== environment.userId) {
    return res.status(403).json({
      success: false,
      error: 'You can only unbind your own environment',
    } as ApiResponse);
  }

  const removed = environmentBindingService.unbindEnvironment(req.params.id);
  if (!removed) {
    return res.status(404).json({
      success: false,
      error: 'Environment not found',
    } as ApiResponse);
  }

  store.addActivityLog({
    userId: req.user!.id,
    userName: req.user!.name,
    action: '解绑环境',
    resource: '环境',
    resourceId: removed.id,
    details: `解除开发环境绑定 ${removed.deviceName}`,
    type: 'warning',
  });

  return res.json({
    success: true,
    data: removed,
    message: 'Environment unbound successfully',
  } as ApiResponse);
});

export default router;
