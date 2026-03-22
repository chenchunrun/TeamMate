import { Router, Response } from 'express';
import { AuthRequest, requireRole } from '../middleware/auth';
import { ApiResponse } from '../types';
import { harborService } from '../services/harbor';
import { store } from '../services/store';

const router = Router();

// Get Harbor projects
router.get('/projects', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  harborService.listProjects().then((projects) => {
    res.json({
      success: true,
      data: projects,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch Harbor projects',
    } as ApiResponse);
  });
});

// Get repositories in a project
router.get('/projects/:id/repositories', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  harborService.listRepositories(req.params.id).then((repositories) => {
    res.json({
      success: true,
      data: repositories,
    } as ApiResponse);
  }).catch((error) => {
    res.status(error instanceof Error && error.message === 'Harbor project not found' ? 404 : 500).json({
      success: false,
      error: error instanceof Error && error.message === 'Harbor project not found'
        ? error.message
        : 'Failed to fetch repositories',
    } as ApiResponse);
  });
});

router.get('/diagnostics', requireRole('admin', 'developer'), async (_req: AuthRequest, res: Response) => {
  try {
    const runtime = harborService.getRuntimeStatus();
    const projects = await harborService.listProjects();
    const repositoryGroups = await Promise.all(
      projects.map(async (project) => ({
        projectId: project.id,
        projectName: project.name,
        repositories: await harborService.listRepositories(project.id),
      }))
    );

    const summaries = repositoryGroups.map((group) => ({
      projectId: group.projectId,
      projectName: group.projectName,
      repositoryCount: group.repositories.length,
      tagCount: group.repositories.reduce((sum, repository) => sum + repository.tagCount, 0),
      totalSize: group.repositories.reduce((sum, repository) => sum + repository.totalSize, 0),
      latestUpdateTime:
        group.repositories
          .map((repository) => repository.updateTime)
          .sort((left, right) => new Date(right).getTime() - new Date(left).getTime())[0] || null,
    }));

    res.json({
      success: true,
      data: {
        runtime,
        summary: {
          projectCount: projects.length,
          repositoryCount: summaries.reduce((sum, item) => sum + item.repositoryCount, 0),
          tagCount: summaries.reduce((sum, item) => sum + item.tagCount, 0),
          totalSize: summaries.reduce((sum, item) => sum + item.totalSize, 0),
        },
        projects: summaries,
      },
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch Harbor diagnostics',
    } as ApiResponse);
  }
});

// Scan image for vulnerabilities
router.post('/scan/:imageId', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  try {
    const image = store.getImageById(req.params.imageId);
    if (!image) {
      return res.status(404).json({
        success: false,
        error: 'Image not found',
      } as ApiResponse);
    }

    harborService.scanImage(image).then((scanResult) => {
      res.json({
        success: true,
        data: scanResult,
        message: 'Image scan completed',
      } as ApiResponse);
    }).catch(() => {
      res.status(500).json({
        success: false,
        error: 'Failed to scan image',
      } as ApiResponse);
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to scan image',
    } as ApiResponse);
  }
});

export default router;
