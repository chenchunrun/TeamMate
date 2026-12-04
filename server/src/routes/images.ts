import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { AuthRequest, requireRole } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse, ImagePushApprovalRequest } from '../types';
import { harborService } from '../services/harbor';
import { imagePushService } from '../services/imagePush';
import { operationControlService, withRetry } from '../services/operationControl';
import { v4 as uuidv4 } from 'uuid';
import { join } from 'path';
import { loadDocument, saveDocument } from '../services/persistence/documentStore';
import { broadcast } from '../index';
import { canAccessProject, resolveImageProject } from '../services/accessControl';

const router = Router();
const pushApprovalRequests: ImagePushApprovalRequest[] = [];
const lightweightDeliveryMode = process.env.LIGHTWEIGHT_DELIVERY_MODE === 'true';
const pushRequestPersistenceEnabled = process.env.IMAGE_PUSH_REQUEST_PERSIST !== 'false';
const pushRequestPersistenceFile = process.env.IMAGE_PUSH_REQUEST_STATE_FILE
  || join(process.cwd(), '.runtime', 'image-push-requests-state.json');

type ImagePushRequestSnapshot = {
  version: 1;
  requests: ImagePushApprovalRequest[];
};

function persistPushRequests() {
  if (!pushRequestPersistenceEnabled) {
    return;
  }
  const snapshot: ImagePushRequestSnapshot = {
    version: 1,
    requests: pushApprovalRequests,
  };
  try {
    saveDocument('image-push-requests-state', JSON.stringify(snapshot, null, 2), pushRequestPersistenceFile);
  } catch (error) {
    console.error('Failed to persist image push requests:', error);
  }
}

function loadPersistedPushRequests() {
  if (!pushRequestPersistenceEnabled) {
    return;
  }
  const content = loadDocument('image-push-requests-state', pushRequestPersistenceFile);
  if (content === null) {
    return;
  }
  try {
    const snapshot = JSON.parse(content) as Partial<ImagePushRequestSnapshot>;
    if (!Array.isArray(snapshot.requests)) {
      return;
    }
    pushApprovalRequests.splice(0, pushApprovalRequests.length, ...snapshot.requests);
  } catch (error) {
    console.error('Failed to load image push requests:', error);
  }
}

loadPersistedPushRequests();

function broadcastImage(payload: Record<string, unknown>) {
  const task = payload.task as { targetProject?: string } | undefined;
  const request = payload.request as { targetProject?: string } | undefined;
  const reference = task?.targetProject || request?.targetProject;
  const project = store.getTeamProjects().find(
    (item) => item.id === reference || item.harborProjectId === reference
  );
  broadcast('image', payload, project ? { projectId: project.id } : { adminOnly: true });
}

function canReadPushTask(req: AuthRequest, task: { targetProject: string }) {
  if (req.user?.role === 'admin') return true;
  const project = store.getTeamProjects().find(
    (item) => item.id === task.targetProject || item.harborProjectId === task.targetProject
  );
  return Boolean(project && canAccessProject(req.user!, project.id, 'read'));
}

imagePushService.setTaskListener((task) => {
  broadcastImage({
    type: 'task_updated',
    task,
  });
});

// Get all images
router.get('/', (req: AuthRequest, res: Response) => {
  Promise.all([harborService.listImages(), harborService.listProjects()]).then(([images, harborProjects]) => {
    const visible = images.filter((image) => {
      if (req.user?.role === 'admin') return true;
      const project = resolveImageProject(image, harborProjects);
      return Boolean(project && canAccessProject(req.user!, project.id, 'read'));
    });
    res.json({
      success: true,
      data: visible,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch images',
    } as ApiResponse);
  });
});

router.get('/push-tasks', (req: AuthRequest, res: Response) => {
  res.json({
    success: true,
    data: imagePushService.listTasks().filter((task) => canReadPushTask(req, task)),
  } as ApiResponse);
});

router.get('/push-tasks/:id', (req: AuthRequest, res: Response) => {
  const task = imagePushService.getTask(req.params.id);
  if (!task) {
    return res.status(404).json({
      success: false,
      error: 'Push task not found',
    } as ApiResponse);
  }
  if (!canReadPushTask(req, task)) {
    return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
  }

  res.json({
    success: true,
    data: task,
  } as ApiResponse);
});

router.get('/push-requests', (req: AuthRequest, res: Response) => {
  const isAdmin = req.user?.role === 'admin';
  const list = isAdmin
    ? pushApprovalRequests
    : pushApprovalRequests.filter((item) => item.requestedBy.id === req.user?.id);
  return res.json({
    success: true,
    data: list,
  } as ApiResponse);
});

router.post(
  '/push-requests',
  requireRole('admin', 'developer'),
  [
    body('sourceImage').notEmpty().withMessage('Source image is required'),
    body('targetProject').notEmpty().withMessage('Target project is required'),
    body('targetName').notEmpty().withMessage('Image name is required'),
    body('targetTag').notEmpty().withMessage('Image tag is required'),
    body('reason').optional().isString(),
  ],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    const teamProject = store.getTeamProjects().find(
      (project) => project.id === req.body.targetProject || project.harborProjectId === req.body.targetProject
    );
    if (!teamProject) {
      return res.status(404).json({ success: false, error: 'Target project not found' } as ApiResponse);
    }
    if (!canAccessProject(req.user!, teamProject.id, 'write')) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }

    const idempotencyKey = req.header('Idempotency-Key');
    const operationScope = 'images.push-requests';
    const fingerprint = JSON.stringify({
      sourceImage: req.body.sourceImage,
      targetProject: req.body.targetProject,
      targetName: req.body.targetName,
      targetTag: req.body.targetTag,
      environmentId: req.body.environmentId,
      reason: req.body.reason || '',
      userId: req.user!.id,
    });
    const scopedKey = idempotencyKey ? `${operationScope}:${idempotencyKey}` : null;

    if (scopedKey) {
      const state = operationControlService.begin(scopedKey, fingerprint);
      if (state.state === 'conflict') {
        return res.status(409).json({
          success: false,
          error: 'Idempotency-Key conflicts with a different request payload',
        } as ApiResponse);
      }
      if (state.state === 'in_progress') {
        return res.status(409).json({
          success: false,
          error: 'Request with same Idempotency-Key is still in progress',
        } as ApiResponse);
      }
      if (state.state === 'completed' && state.response) {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(state.response.statusCode).json(state.response.body as ApiResponse);
      }
    }

    try {
      const report = await imagePushService.runPushPrecheck({
        sourceImage: req.body.sourceImage,
        targetProject: req.body.targetProject,
        targetName: req.body.targetName,
        targetTag: req.body.targetTag,
      });
      if (!report.passed) {
        if (scopedKey) {
          operationControlService.fail(scopedKey);
        }
        return res.status(400).json({
          success: false,
          error: 'Push precheck failed',
          data: report,
        } as ApiResponse);
      }

      const requestEntry: ImagePushApprovalRequest = {
        id: uuidv4(),
        sourceImage: req.body.sourceImage,
        targetProject: req.body.targetProject,
        targetName: req.body.targetName,
        targetTag: req.body.targetTag,
        environmentId: req.body.environmentId,
        requestedBy: {
          id: req.user!.id,
          name: req.user!.name,
        },
        requestedAt: new Date().toISOString(),
        status: 'pending',
      };
      pushApprovalRequests.unshift(requestEntry);
      persistPushRequests();
      broadcastImage({
        type: 'request_updated',
        request: requestEntry,
      });

      if (lightweightDeliveryMode) {
        const targetProjects = await harborService.listProjects();
        const targetProject = targetProjects.find(
          (project) => project.id === requestEntry.targetProject || project.name === requestEntry.targetProject
        );
        if (!targetProject) {
          requestEntry.status = 'failed';
          requestEntry.error = 'Target Harbor project not found';
          persistPushRequests();
          broadcastImage({
            type: 'request_updated',
            request: requestEntry,
          });
          if (scopedKey) {
            operationControlService.fail(scopedKey);
          }
          return res.status(400).json({
            success: false,
            error: requestEntry.error,
            data: requestEntry,
          } as ApiResponse);
        }

        try {
          const task = await withRetry(
            () =>
              imagePushService.createTask({
                sourceImage: requestEntry.sourceImage,
                targetProject: requestEntry.targetProject,
                targetProjectName: targetProject.name,
                targetName: requestEntry.targetName,
                targetTag: requestEntry.targetTag,
                requestedByUserId: requestEntry.requestedBy.id,
                requestedByName: requestEntry.requestedBy.name,
                environmentId: requestEntry.environmentId,
              }),
            { retries: 2, baseDelayMs: 120 }
          );
          requestEntry.status = 'executed';
          requestEntry.taskId = task.id;
          requestEntry.reviewComment = '轻审批模式自动执行';
          requestEntry.reviewedAt = new Date().toISOString();
          requestEntry.reviewedBy = {
            id: req.user!.id,
            name: req.user!.name,
          };
          persistPushRequests();
          broadcastImage({
            type: 'request_updated',
            request: requestEntry,
          });

          store.addActivityLog({
            userId: req.user!.id,
            userName: req.user!.name,
            action: '镜像推送自动执行',
            resource: '镜像',
            resourceId: requestEntry.id,
            details: `轻审批模式自动执行 ${requestEntry.sourceImage} -> ${requestEntry.targetName}:${requestEntry.targetTag}`,
            type: 'success',
          });
        } catch (error) {
          requestEntry.status = 'failed';
          requestEntry.error = error instanceof Error ? error.message : 'Failed to execute push task';
          persistPushRequests();
          broadcastImage({
            type: 'request_updated',
            request: requestEntry,
          });
          if (scopedKey) {
            operationControlService.fail(scopedKey);
          }
          return res.status(500).json({
            success: false,
            error: requestEntry.error,
            data: requestEntry,
          } as ApiResponse);
        }
      }

      store.addActivityLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: lightweightDeliveryMode ? '提交镜像推送（自动执行）' : '提交镜像推送审批',
        resource: '镜像',
        resourceId: requestEntry.id,
        details: lightweightDeliveryMode
          ? `提交并自动执行镜像推送 ${requestEntry.sourceImage} -> ${requestEntry.targetName}:${requestEntry.targetTag}`
          : `提交镜像推送审批 ${requestEntry.sourceImage} -> ${requestEntry.targetName}:${requestEntry.targetTag}`,
        type: lightweightDeliveryMode ? 'success' : 'info',
      });

      const responseBody = {
        success: true,
        data: requestEntry,
      } as ApiResponse;
      if (scopedKey) {
        operationControlService.complete(scopedKey, {
          statusCode: 201,
          body: responseBody,
        });
      }
      return res.status(201).json(responseBody);
    } catch (error) {
      if (scopedKey) {
        operationControlService.fail(scopedKey);
      }
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create push request',
      } as ApiResponse);
    }
  }
);

router.post('/push-requests/:id/approve', requireRole('admin'), async (req: AuthRequest, res: Response) => {
  const requestEntry = pushApprovalRequests.find((item) => item.id === req.params.id);
  if (!requestEntry) {
    return res.status(404).json({
      success: false,
      error: 'Push request not found',
    } as ApiResponse);
  }
  if (requestEntry.status !== 'pending') {
    return res.status(409).json({
      success: false,
      error: 'Push request has already been reviewed',
    } as ApiResponse);
  }

  try {
    const targetProjects = await harborService.listProjects();
    const targetProject = targetProjects.find(
      (project) => project.id === requestEntry.targetProject || project.name === requestEntry.targetProject
    );
    if (!targetProject) {
      return res.status(400).json({
        success: false,
        error: 'Target Harbor project not found',
      } as ApiResponse);
    }

    requestEntry.status = 'approved';
    requestEntry.reviewedBy = {
      id: req.user!.id,
      name: req.user!.name,
    };
    requestEntry.reviewedAt = new Date().toISOString();
    requestEntry.reviewComment = typeof req.body?.comment === 'string' ? req.body.comment : '审批通过';
    persistPushRequests();
    broadcastImage({
      type: 'request_updated',
      request: requestEntry,
    });

    const task = await withRetry(
      () =>
        imagePushService.createTask({
          sourceImage: requestEntry.sourceImage,
          targetProject: requestEntry.targetProject,
          targetProjectName: targetProject.name,
          targetName: requestEntry.targetName,
          targetTag: requestEntry.targetTag,
          requestedByUserId: requestEntry.requestedBy.id,
          requestedByName: requestEntry.requestedBy.name,
          environmentId: requestEntry.environmentId,
        }),
      { retries: 2, baseDelayMs: 120 }
    );
    requestEntry.taskId = task.id;
    requestEntry.status = 'executed';
    persistPushRequests();
    broadcastImage({
      type: 'request_updated',
      request: requestEntry,
    });

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '审批镜像推送',
      resource: '镜像',
      resourceId: requestEntry.id,
      details: `审批并执行镜像推送 ${requestEntry.sourceImage} -> ${requestEntry.targetName}:${requestEntry.targetTag}`,
      type: 'success',
    });

    return res.json({
      success: true,
      data: {
        request: requestEntry,
        task,
      },
    } as ApiResponse);
  } catch (error) {
    requestEntry.status = 'failed';
    requestEntry.error = error instanceof Error ? error.message : 'Failed to execute push task';
    persistPushRequests();
    broadcastImage({
      type: 'request_updated',
      request: requestEntry,
    });
    return res.status(500).json({
      success: false,
      error: requestEntry.error,
      data: requestEntry,
    } as ApiResponse);
  }
});

router.post('/push-requests/:id/reject', requireRole('admin'), (req: AuthRequest, res: Response) => {
  const requestEntry = pushApprovalRequests.find((item) => item.id === req.params.id);
  if (!requestEntry) {
    return res.status(404).json({
      success: false,
      error: 'Push request not found',
    } as ApiResponse);
  }
  if (requestEntry.status !== 'pending') {
    return res.status(409).json({
      success: false,
      error: 'Push request has already been reviewed',
    } as ApiResponse);
  }

  requestEntry.status = 'rejected';
  requestEntry.reviewedBy = {
    id: req.user!.id,
    name: req.user!.name,
  };
  requestEntry.reviewedAt = new Date().toISOString();
  requestEntry.reviewComment = typeof req.body?.comment === 'string' ? req.body.comment : '审批驳回';
  persistPushRequests();
  broadcastImage({
    type: 'request_updated',
    request: requestEntry,
  });

  store.addActivityLog({
    userId: req.user!.id,
    userName: req.user!.name,
    action: '驳回镜像推送审批',
    resource: '镜像',
    resourceId: requestEntry.id,
    details: `驳回镜像推送审批 ${requestEntry.sourceImage} -> ${requestEntry.targetName}:${requestEntry.targetTag}`,
    type: 'warning',
  });

  return res.json({
    success: true,
    data: requestEntry,
  } as ApiResponse);
});

router.post(
  '/push/precheck',
  requireRole('admin', 'developer'),
  [
    body('sourceImage').notEmpty().withMessage('Source image is required'),
    body('targetProject').notEmpty().withMessage('Target project is required'),
    body('targetName').notEmpty().withMessage('Image name is required'),
    body('targetTag').notEmpty().withMessage('Image tag is required'),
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
      const report = await imagePushService.runPushPrecheck({
        sourceImage: req.body.sourceImage,
        targetProject: req.body.targetProject,
        targetName: req.body.targetName,
        targetTag: req.body.targetTag,
      });
      return res.json({
        success: true,
        data: report,
      } as ApiResponse);
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Push precheck failed',
      } as ApiResponse);
    }
  }
);

// Get image by ID
router.get('/:id', (req: AuthRequest, res: Response) => {
  harborService.listImages().then((images) => {
    const image = images.find((item) => item.id === req.params.id);
    if (!image) {
      return res.status(404).json({
        success: false,
        error: 'Image not found',
      } as ApiResponse);
    }
    const project = resolveImageProject(image, store.getHarborProjects());
    if (req.user?.role !== 'admin' && (!project || !canAccessProject(req.user!, project.id, 'read'))) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
    res.json({
      success: true,
      data: image,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch image',
    } as ApiResponse);
  });
});

// Push image to Harbor
router.post(
  '/push',
  requireRole('admin'),
  [
    body('sourceImage').notEmpty().withMessage('Source image is required'),
    body('targetProject').notEmpty().withMessage('Target project is required'),
    body('targetName').notEmpty().withMessage('Image name is required'),
    body('targetTag').notEmpty().withMessage('Image tag is required'),
  ],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    const idempotencyKey = req.header('Idempotency-Key');
    const operationScope = 'images.push';
    const fingerprint = JSON.stringify({
      sourceImage: req.body.sourceImage,
      targetProject: req.body.targetProject,
      targetName: req.body.targetName,
      targetTag: req.body.targetTag,
      userId: req.user!.id,
    });
    const scopedKey = idempotencyKey ? `${operationScope}:${idempotencyKey}` : null;

    if (scopedKey) {
      const state = operationControlService.begin(scopedKey, fingerprint);
      if (state.state === 'conflict') {
        return res.status(409).json({
          success: false,
          error: 'Idempotency-Key conflicts with a different request payload',
        } as ApiResponse);
      }
      if (state.state === 'in_progress') {
        return res.status(409).json({
          success: false,
          error: 'Request with same Idempotency-Key is still in progress',
        } as ApiResponse);
      }
      if (state.state === 'completed' && state.response) {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(state.response.statusCode).json(state.response.body as ApiResponse);
      }
    }

    try {
      const precheck = await imagePushService.runPushPrecheck({
        sourceImage: req.body.sourceImage,
        targetProject: req.body.targetProject,
        targetName: req.body.targetName,
        targetTag: req.body.targetTag,
      });
      if (!precheck.passed) {
        return res.status(400).json({
          success: false,
          error: 'Push precheck failed',
          data: precheck,
        } as ApiResponse);
      }

      const targetProjects = await harborService.listProjects();
      const targetProject = targetProjects.find(
        (project) => project.id === req.body.targetProject || project.name === req.body.targetProject
      );
      if (!targetProject) {
        return res.status(400).json({
          success: false,
          error: 'Target Harbor project not found',
        } as ApiResponse);
      }

      const task = await withRetry(
        () =>
          imagePushService.createTask({
            sourceImage: req.body.sourceImage,
            targetProject: req.body.targetProject,
            targetProjectName: targetProject.name,
            targetName: req.body.targetName,
            targetTag: req.body.targetTag,
            requestedByUserId: req.user!.id,
            requestedByName: req.user!.name,
            environmentId: req.body.environmentId,
          }),
        { retries: 2, baseDelayMs: 120 }
      );

      const responseBody = {
        success: true,
        data: task,
        message: 'Image push task created',
      } as ApiResponse;
      broadcastImage({
        type: 'task_updated',
        task,
      });

      if (scopedKey) {
        operationControlService.complete(scopedKey, {
          statusCode: 202,
          body: responseBody,
        });
      }

      res.status(202).json(responseBody);
    } catch (error) {
      if (scopedKey) {
        operationControlService.fail(scopedKey);
      }
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to push image',
      } as ApiResponse);
    }
  }
);

// Delete image - admin only for security
router.delete('/:id', requireRole('admin'), (req: AuthRequest, res: Response) => {
  harborService.listImages().then(async (images) => {
    const image = images.find((item) => item.id === req.params.id);
    if (!image) {
      return res.status(404).json({
        success: false,
        error: 'Image not found',
      } as ApiResponse);
    }

    await harborService.deleteImage(image);
    broadcastImage({
      type: 'image_deleted',
      imageId: req.params.id,
    });

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '删除镜像',
      resource: '镜像',
      resourceId: req.params.id,
      details: `删除镜像 ${image.name}:${image.tag}`,
      type: 'warning',
    });

    res.json({
      success: true,
      message: 'Image deleted successfully',
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to delete image',
    } as ApiResponse);
  });
});

// Delete push approval request (admin, used by e2e cleanup)
router.delete('/push-requests/:requestId', requireRole('admin'), (req: AuthRequest, res: Response) => {
  const index = pushApprovalRequests.findIndex((item) => item.id === req.params.requestId);
  if (index === -1) {
    return res.status(404).json({
      success: false,
      error: 'Push request not found',
    } as ApiResponse);
  }
  const [removed] = pushApprovalRequests.splice(index, 1);
  persistPushRequests();
  res.json({
    success: true,
    data: removed,
    message: 'Push request deleted',
  } as ApiResponse);
});

export default router;
