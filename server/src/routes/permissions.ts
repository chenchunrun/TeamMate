import { Router, Response } from 'express';
import { AuthRequest, requireRole } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse } from '../types';

const router = Router();

// Get team projects
router.get('/projects', (req: AuthRequest, res: Response) => {
  try {
    const projects = store.getTeamProjects();
    res.json({
      success: true,
      data: projects,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch team projects',
    } as ApiResponse);
  }
});

// Get team project by ID
router.get('/projects/:id', (req: AuthRequest, res: Response) => {
  try {
    const project = store.getTeamProjectById(req.params.id);
    if (!project) {
      return res.status(404).json({
        success: false,
        error: 'Project not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: project,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch project',
    } as ApiResponse);
  }
});

// Update user role (admin only)
router.put('/users/:id/role', requireRole('admin'), (req: AuthRequest, res: Response) => {
  try {
    const { role } = req.body;
    if (!['admin', 'developer', 'viewer'].includes(role)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid role',
      } as ApiResponse);
    }

    const user = store.updateUser(req.params.id, { role });
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      } as ApiResponse);
    }

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '更新权限',
      resource: '用户',
      resourceId: req.params.id,
      details: `更新用户 ${user.name} 角色为 ${role}`,
      type: 'success',
    });

    res.json({
      success: true,
      data: user,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to update user role',
    } as ApiResponse);
  }
});

// Get role permissions
router.get('/roles', (req: AuthRequest, res: Response) => {
  const roles = {
    admin: {
      name: '管理员',
      description: '拥有所有资源的完全控制权限',
      permissions: ['create', 'read', 'update', 'delete'],
    },
    developer: {
      name: '开发者',
      description: '可以管理镜像和部署，但不能删除',
      permissions: ['create', 'read', 'update'],
    },
    viewer: {
      name: '访客',
      description: '只能查看资源，无法进行修改操作',
      permissions: ['read'],
    },
  };

  res.json({
    success: true,
    data: roles,
  } as ApiResponse);
});

export default router;
