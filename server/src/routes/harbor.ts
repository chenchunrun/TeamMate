import { Router, Response } from 'express';
import { AuthRequest, requireRole } from '../middleware/auth';
import { ApiResponse } from '../types';
import { harborService } from '../services/harbor';
import { store } from '../services/store';
import { canAccessProject, resolveImageProject } from '../services/accessControl';

const router = Router();

function canReadHarborProject(req: AuthRequest, reference: string, harborName?: string): boolean {
  if (req.user?.role === 'admin') return true;
  const project = store.getTeamProjects().find(
    (item) => item.id === reference || item.harborProjectId === reference || item.harborProjectId === harborName
  );
  return Boolean(project && canAccessProject(req.user!, project.id, 'read'));
}

// Get Harbor projects
router.get('/projects', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  harborService.listProjects().then((projects) => {
    res.json({
      success: true,
      data: projects.filter((project) => canReadHarborProject(req, project.id, project.name)),
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch Harbor projects',
    } as ApiResponse);
  });
});

// Get repositories in a project
router.get('/projects/:id/repositories', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    const projects = await harborService.listProjects();
    const target = projects.find((project) => project.id === req.params.id || project.name === req.params.id);
    if (!target) {
      return res.status(404).json({ success: false, error: 'Harbor project not found' } as ApiResponse);
    }
    if (!canReadHarborProject(req, target.id, target.name)) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
    const repositories = await harborService.listRepositories(target.id);
    return res.json({ success: true, data: repositories } as ApiResponse);
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'Failed to fetch repositories',
    } as ApiResponse);
  }
});

router.get('/diagnostics', requireRole('admin', 'developer'), async (_req: AuthRequest, res: Response) => {
  try {
    const runtime = harborService.getRuntimeStatus();
    const projects = (await harborService.listProjects()).filter((project) => canReadHarborProject(_req, project.id, project.name));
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
    const project = resolveImageProject(image, store.getHarborProjects());
    if (req.user?.role !== 'admin' && (!project || !canAccessProject(req.user!, project.id, 'read'))) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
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
