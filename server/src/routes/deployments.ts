import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { AuthRequest } from '../middleware/auth';
import { store } from '../services/store';
import { broadcast } from '../index';
import { ApiResponse, DeploymentConfig } from '../types';

const router = Router();

// Get all deployments
router.get('/', (req: AuthRequest, res: Response) => {
  try {
    const deployments = store.getDeployments();
    res.json({
      success: true,
      data: deployments,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch deployments',
    } as ApiResponse);
  }
});

// Get deployment by ID
router.get('/:id', (req: AuthRequest, res: Response) => {
  try {
    const deployment = store.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: deployment,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch deployment',
    } as ApiResponse);
  }
});

// Create deployment
router.post(
  '/',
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

    try {
      const config = req.body as DeploymentConfig;

      const deployment = store.createDeployment({
        name: config.name,
        namespace: config.namespace,
        image: config.image,
        replicas: config.replicas,
        ports: config.ports || [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
        ingressEnabled: config.ingressEnabled || false,
        ingressHost: config.ingressHost,
        labels: { app: config.name },
        env: config.env || {},
        createdBy: req.user!.id,
      });

      store.addActivityLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: '创建部署',
        resource: '部署',
        resourceId: deployment.id!,
        details: `创建部署 ${config.name} 在 ${config.namespace} 命名空间`,
        type: 'success',
      });

      // Simulate deployment progression
      setTimeout(() => {
        const updated = store.updateDeployment(deployment.id!, {
          status: 'running',
          availableReplicas: config.replicas,
        });
        if (updated) {
          broadcast('deployment', { type: 'updated', deployment: updated });
        }
      }, 3000);

      res.status(201).json({
        success: true,
        data: deployment,
        message: 'Deployment created successfully',
      } as ApiResponse);
    } catch (error) {
      res.status(500).json({
        success: false,
        error: 'Failed to create deployment',
      } as ApiResponse);
    }
  }
);

// Update deployment
router.put('/:id', (req: AuthRequest, res: Response) => {
  try {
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

    broadcast('deployment', { type: 'updated', deployment });

    res.json({
      success: true,
      data: deployment,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to update deployment',
    } as ApiResponse);
  }
});

// Restart deployment
router.post('/:id/restart', (req: AuthRequest, res: Response) => {
  try {
    const deployment = store.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }

    const updated = store.updateDeployment(req.params.id, {
      status: 'running',
      availableReplicas: deployment.replicas,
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

    broadcast('deployment', { type: 'restarted', deployment: updated });

    res.json({
      success: true,
      data: updated,
      message: 'Deployment restarted successfully',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to restart deployment',
    } as ApiResponse);
  }
});

// Stop deployment
router.post('/:id/stop', (req: AuthRequest, res: Response) => {
  try {
    const deployment = store.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }

    const updated = store.updateDeployment(req.params.id, {
      status: 'stopped',
      availableReplicas: 0,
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

    broadcast('deployment', { type: 'stopped', deployment: updated });

    res.json({
      success: true,
      data: updated,
      message: 'Deployment stopped successfully',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to stop deployment',
    } as ApiResponse);
  }
});

// Delete deployment
router.delete('/:id', (req: AuthRequest, res: Response) => {
  try {
    const deployment = store.getDeploymentById(req.params.id);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }

    store.deleteDeployment(req.params.id);

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '删除部署',
      resource: '部署',
      resourceId: req.params.id,
      details: `删除部署 ${deployment.name}`,
      type: 'warning',
    });

    broadcast('deployment', { type: 'deleted', deploymentId: req.params.id });

    res.json({
      success: true,
      message: 'Deployment deleted successfully',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to delete deployment',
    } as ApiResponse);
  }
});

export default router;
