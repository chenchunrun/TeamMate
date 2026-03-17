import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { AuthRequest } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse } from '../types';

const router = Router();

// Get all images
router.get('/', (req: AuthRequest, res: Response) => {
  try {
    const images = store.getImages();
    res.json({
      success: true,
      data: images,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch images',
    } as ApiResponse);
  }
});

// Get image by ID
router.get('/:id', (req: AuthRequest, res: Response) => {
  try {
    const image = store.getImageById(req.params.id);
    if (!image) {
      return res.status(404).json({
        success: false,
        error: 'Image not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: image,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch image',
    } as ApiResponse);
  }
});

// Push image to Harbor
router.post(
  '/push',
  [
    body('targetProject').notEmpty().withMessage('Target project is required'),
    body('targetName').notEmpty().withMessage('Image name is required'),
    body('targetTag').notEmpty().withMessage('Image tag is required'),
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
      const { targetProject, targetName, targetTag, size, digest } = req.body;
      const project = store.getHarborProjects().find(p => p.id === targetProject);

      const image = store.createImage({
        name: targetName,
        tag: targetTag,
        fullName: `harbor.company.com/${project?.name || targetProject}/${targetName}:${targetTag}`,
        size: size || 0,
        digest: digest || `sha256:${Math.random().toString(36).substr(2, 24)}`,
        pushedBy: req.user!.name,
        projectId: targetProject,
        vulnerabilities: {
          critical: 0,
          high: Math.floor(Math.random() * 3),
          medium: Math.floor(Math.random() * 8),
          low: Math.floor(Math.random() * 15),
        },
      });

      store.addActivityLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: '推送镜像',
        resource: '镜像',
        resourceId: image.id!,
        details: `推送镜像 ${targetName}:${targetTag} 到 Harbor`,
        type: 'success',
      });

      res.status(201).json({
        success: true,
        data: image,
        message: 'Image pushed successfully',
      } as ApiResponse);
    } catch (error) {
      res.status(500).json({
        success: false,
        error: 'Failed to push image',
      } as ApiResponse);
    }
  }
);

// Delete image
router.delete('/:id', (req: AuthRequest, res: Response) => {
  try {
    const image = store.getImageById(req.params.id);
    if (!image) {
      return res.status(404).json({
        success: false,
        error: 'Image not found',
      } as ApiResponse);
    }

    store.deleteImage(req.params.id);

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
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to delete image',
    } as ApiResponse);
  }
});

export default router;
