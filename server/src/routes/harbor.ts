import { Router, Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse } from '../types';

const router = Router();

// Get Harbor projects
router.get('/projects', (req: AuthRequest, res: Response) => {
  try {
    const projects = store.getHarborProjects();
    res.json({
      success: true,
      data: projects,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch Harbor projects',
    } as ApiResponse);
  }
});

// Get repositories in a project
router.get('/projects/:id/repositories', (req: AuthRequest, res: Response) => {
  try {
    const images = store.getImages().filter(i => i.projectId === req.params.id);
    const repositories = images.map(img => ({
      id: img.id,
      name: img.name,
      tag: img.tag,
      fullName: img.fullName,
      size: img.size,
      pushedAt: img.pushedAt,
      vulnerabilities: img.vulnerabilities,
    }));

    res.json({
      success: true,
      data: repositories,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch repositories',
    } as ApiResponse);
  }
});

// Scan image for vulnerabilities
router.post('/scan/:imageId', (req: AuthRequest, res: Response) => {
  try {
    const image = store.getImageById(req.params.imageId);
    if (!image) {
      return res.status(404).json({
        success: false,
        error: 'Image not found',
      } as ApiResponse);
    }

    // Simulate scanning
    res.json({
      success: true,
      data: {
        imageId: image.id,
        scanStatus: 'completed',
        vulnerabilities: image.vulnerabilities,
        scannedAt: new Date().toISOString(),
      },
      message: 'Image scan completed',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to scan image',
    } as ApiResponse);
  }
});

export default router;
