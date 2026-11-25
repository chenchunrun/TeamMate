import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { AuthRequest, requireRole } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse } from '../types';
import { inviteMailer } from '../services/inviteMailer';
import { invitationsService } from '../services/invitations';
import { harborService } from '../services/harbor';
import { revokeUserSessions } from './auth';
import { canAccessProject, getVisibleProjects } from '../services/accessControl';
import { resolvePublicBaseUrl } from '../services/securityConfig';

const router = Router();

const harborRoleMapping = {
  admin: 'projectAdmin',
  developer: 'maintainer',
  viewer: 'guest',
} as const;

const platformRolePermissions = {
  admin: ['image:create', 'image:read', 'image:update', 'image:delete', 'deployment:create', 'deployment:read', 'deployment:update', 'deployment:delete', 'monitor:read', 'user:manage'],
  developer: ['image:create', 'image:read', 'image:update', 'deployment:create', 'deployment:read', 'deployment:update', 'monitor:read'],
  viewer: ['image:read', 'deployment:read', 'monitor:read'],
} as const;

function sanitizeUser<T extends { password?: string }>(user: T): Omit<T, 'password'> {
  const { password, ...safe } = user;
  return safe;
}

function buildInviteAcceptUrl(req: AuthRequest, token: string) {
  const base = process.env.INVITE_ACCEPT_URL || `${resolvePublicBaseUrl(req)}/`;
  // Use path parameter instead of query string to avoid token leakage in logs
  return `${base.replace(/\/$/, '')}/invitations/accept/${encodeURIComponent(token)}`;
}

function toHarborProjectId(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

// Get team projects
router.get('/projects', (req: AuthRequest, res: Response) => {
  try {
    const projects = getVisibleProjects(req.user!);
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

router.post(
  '/projects',
  requireRole('admin'),
  [
    body('name').notEmpty().withMessage('Project name is required'),
    body('description').optional().isString().withMessage('Description must be a string'),
    body('harborProjectId').optional().isString().withMessage('Harbor project id must be a string'),
    body('namespaces').optional().isArray().withMessage('Namespaces must be an array'),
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
      const { name, description = '', harborProjectId, namespaces = [] } = req.body as {
        name: string;
        description?: string;
        harborProjectId?: string;
        namespaces?: string[];
      };

      const normalizedName = name.trim();
      const resolvedHarborProjectId = toHarborProjectId(harborProjectId || normalizedName);
      if (!resolvedHarborProjectId) {
        return res.status(400).json({
          success: false,
          error: 'Harbor 项目标识无效，请使用字母数字和连字符',
        } as ApiResponse);
      }

      const projects = store.getTeamProjects();
      if (projects.some((project) => project.name === normalizedName)) {
        return res.status(409).json({
          success: false,
          error: 'Project name already exists',
        } as ApiResponse);
      }
      if (projects.some((project) => project.harborProjectId === resolvedHarborProjectId)) {
        return res.status(409).json({
          success: false,
          error: 'Harbor project id already exists',
        } as ApiResponse);
      }

      const created = store.createTeamProject({
        name: normalizedName,
        description: description.trim(),
        harborProjectId: resolvedHarborProjectId,
        namespaces: Array.from(new Set(namespaces.map((item) => String(item).trim()).filter(Boolean))),
        members: req.user ? [req.user.id] : [],
      });

      store.addActivityLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: '创建项目',
        resource: '项目',
        resourceId: created.id,
        details: `创建团队项目 ${created.name}（Harbor: ${created.harborProjectId}）`,
        type: 'success',
      });

      return res.status(201).json({
        success: true,
        data: created,
      } as ApiResponse);
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: 'Failed to create project',
      } as ApiResponse);
    }
  }
);

router.get('/harbor-access', (req: AuthRequest, res: Response) => {
  try {
    const users = store.getUsers();
    const userMap = new Map(users.map((user) => [user.id, user]));
    const projects = getVisibleProjects(req.user!);

    const report = {
      generatedAt: new Date().toISOString(),
      roleMapping: harborRoleMapping,
      projects: projects.map((project) => {
        const members = project.members
          .map((memberId) => userMap.get(memberId))
          .filter((user): user is NonNullable<typeof user> => Boolean(user))
          .map((user) => ({
            userId: user.id,
            name: user.name,
            email: user.email,
            platformRole: user.role,
            harborRole: harborRoleMapping[user.role],
            permissions: [...platformRolePermissions[user.role]],
          }));

        return {
          projectId: project.id,
          projectName: project.name,
          harborProjectId: project.harborProjectId,
          memberCount: members.length,
          roleCounts: {
            admin: members.filter((member) => member.platformRole === 'admin').length,
            developer: members.filter((member) => member.platformRole === 'developer').length,
            viewer: members.filter((member) => member.platformRole === 'viewer').length,
          },
          members,
        };
      }),
    };

    res.json({
      success: true,
      data: report,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to build Harbor access report',
    } as ApiResponse);
  }
});

router.post(
  '/harbor-access/check',
  [
    body('userId').notEmpty().withMessage('User id is required'),
    body('projectId').notEmpty().withMessage('Project id is required'),
    body('action').notEmpty().withMessage('Action is required'),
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
      const { userId, projectId, action } = req.body as {
        userId: string;
        projectId: string;
        action: string;
      };

      const user = store.getUserById(userId);
      if (!user) {
        return res.status(404).json({
          success: false,
          error: 'User not found',
        } as ApiResponse);
      }

      const project = store.getTeamProjectById(projectId);
      if (!project) {
        return res.status(404).json({
          success: false,
          error: 'Project not found',
        } as ApiResponse);
      }

      const inProject = project.members.includes(user.id);
      if (!inProject) {
        return res.json({
          success: true,
          data: {
            allowed: false,
            reason: 'User is not a member of the project',
            user: {
              id: user.id,
              name: user.name,
              role: user.role,
            },
            project: {
              id: project.id,
              name: project.name,
              harborProjectId: project.harborProjectId,
            },
            expectedHarborRole: harborRoleMapping[user.role],
          },
        } as ApiResponse);
      }

      const allowed = (platformRolePermissions[user.role] as readonly string[]).includes(action);

      res.json({
        success: true,
        data: {
          allowed,
          reason: allowed
            ? `Allowed by platform role ${user.role}`
            : `Action ${action} is not allowed for role ${user.role}`,
          user: {
            id: user.id,
            name: user.name,
            role: user.role,
          },
          project: {
            id: project.id,
            name: project.name,
            harborProjectId: project.harborProjectId,
          },
          expectedHarborRole: harborRoleMapping[user.role],
        },
      } as ApiResponse);
    } catch (error) {
      res.status(500).json({
        success: false,
        error: 'Failed to evaluate Harbor access',
      } as ApiResponse);
    }
  }
);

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
    if (!canAccessProject(req.user!, project.id, 'read')) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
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

router.delete('/projects/:id', requireRole('admin'), (req: AuthRequest, res: Response) => {
  try {
    const project = store.getTeamProjectById(req.params.id);
    if (!project) {
      return res.status(404).json({
        success: false,
        error: 'Project not found',
      } as ApiResponse);
    }

    const linkedImages = store.getImages().some((image) => image.projectId === req.params.id);
    const linkedDeployments = store.getDeployments().some((deployment) =>
      deployment.image.includes(`/${project.harborProjectId}/`)
    );
    if (linkedImages || linkedDeployments) {
      return res.status(409).json({
        success: false,
        error: 'Project is in use by images or deployments',
      } as ApiResponse);
    }

    const deleted = store.deleteTeamProject(req.params.id);
    if (!deleted) {
      return res.status(404).json({
        success: false,
        error: 'Project not found',
      } as ApiResponse);
    }

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '删除项目',
      resource: '项目',
      resourceId: req.params.id,
      details: `删除团队项目 ${deleted.name}`,
      type: 'warning',
    });

    return res.json({
      success: true,
      data: deleted,
    } as ApiResponse);
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'Failed to delete project',
    } as ApiResponse);
  }
});

// Add member to project (admin only)
router.post(
  '/projects/:id/members',
  requireRole('admin'),
  [body('userId').notEmpty().withMessage('User is required')],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const project = store.getTeamProjectById(req.params.id);
      if (!project) {
        return res.status(404).json({
          success: false,
          error: 'Project not found',
        } as ApiResponse);
      }

      const { userId } = req.body as { userId: string };
      const user = store.getUserById(userId);
      if (!user) {
        return res.status(404).json({
          success: false,
          error: 'User not found',
        } as ApiResponse);
      }

      const updatedProject = store.addUserToTeamProject(req.params.id, userId);
      if (updatedProject) {
        await harborService.ensureProjectMember(project.harborProjectId, user.email, user.role);
      }

      store.addActivityLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: '添加项目成员',
        resource: '项目',
        resourceId: req.params.id,
        details: `将 ${user.name} 添加到项目 ${project.name}`,
        type: 'success',
      });

      return res.json({
        success: true,
        data: updatedProject,
      } as ApiResponse);
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: 'Failed to add project member',
      } as ApiResponse);
    }
  }
);

// Remove member from project (admin only)
router.delete('/projects/:id/members/:userId', requireRole('admin'), async (req: AuthRequest, res: Response) => {
  try {
    const project = store.getTeamProjectById(req.params.id);
    if (!project) {
      return res.status(404).json({
        success: false,
        error: 'Project not found',
      } as ApiResponse);
    }

    const user = store.getUserById(req.params.userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      } as ApiResponse);
    }

    const updatedProject = store.removeUserFromTeamProject(req.params.id, req.params.userId);
    if (updatedProject) {
      await harborService.removeProjectMember(project.harborProjectId, user.email);
    }

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '移除项目成员',
      resource: '项目',
      resourceId: req.params.id,
      details: `将 ${user.name} 从项目 ${project.name} 移除`,
      type: 'warning',
    });

    return res.json({
      success: true,
      data: updatedProject,
    } as ApiResponse);
  } catch (error) {
    return res.status(502).json({
      success: false,
      error: 'Harbor permission synchronization failed; review the pending operation and retry',
    } as ApiResponse);
  }
});

// Invite user and assign project (admin only)
router.post(
  '/users',
  requireRole('admin'),
  [
    body('name').notEmpty().withMessage('Name is required'),
    body('email').isEmail().withMessage('Valid email is required'),
    body('role').isIn(['admin', 'developer', 'viewer']).withMessage('Invalid role'),
    body('projectId').notEmpty().withMessage('Project is required'),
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
      const { name, email, role, projectId } = req.body;
      const project = store.getTeamProjectById(projectId);
      const defaultAcceptUrl = process.env.INVITE_ACCEPT_URL || `${resolvePublicBaseUrl(req)}/`;
      if (!project) {
        return res.status(404).json({
          success: false,
          error: 'Project not found',
        } as ApiResponse);
      }

      const existing = store.getUserByEmail(email);
      if (existing) {
        store.addUserToTeamProject(projectId, existing.id);
        const updated = store.updateUser(existing.id, { role }) ?? existing;
        revokeUserSessions(updated.id);
        await harborService.ensureProjectMember(project.harborProjectId, updated.email, updated.role);
        const mailResult = await inviteMailer.sendInvite({
          to: updated.email,
          inviteeName: updated.name,
          projectName: project.name,
          role,
          inviterName: req.user?.name || '管理员',
        });
        store.addActivityLog({
          userId: req.user!.id,
          userName: req.user!.name,
          action: '邀请成员',
          resource: '用户',
          resourceId: updated.id,
          details:
            mailResult.mode === 'smtp'
              ? `邀请 ${updated.name} 加入项目 ${project.name}（邮件已发送）`
              : `邀请 ${updated.name} 加入项目 ${project.name}（邮件模拟，文件: ${mailResult.previewPath || '-'})`,
          type: 'success',
        });
        return res.status(200).json({
          success: true,
          data: {
            ...sanitizeUser(updated),
            inviteAcceptUrl: defaultAcceptUrl,
            invitedExistingUser: true,
            mailMode: mailResult.mode,
            mailDelivered: mailResult.delivered,
            mailPreviewPath: mailResult.previewPath,
            mailMessageId: mailResult.messageId,
          },
          message: mailResult.mode === 'smtp' ? '邀请邮件已发送，成员已加入项目' : '成员已加入项目（邮件模拟发送）',
        } as ApiResponse);
      }

      const user = store.createUser({ name, email, role });
      store.addUserToTeamProject(projectId, user.id);
      await harborService.ensureProjectMember(project.harborProjectId, user.email, user.role);
      const invitation = invitationsService.create({
        userId: user.id,
        inviteeName: user.name,
        email: user.email,
        role,
        projectId,
        projectName: project.name,
        inviterName: req.user?.name || '管理员',
      });
      const acceptUrl = buildInviteAcceptUrl(req, invitation.token);
      const mailResult = await inviteMailer.sendInvite({
        to: user.email,
        inviteeName: user.name,
        projectName: project.name,
        role,
        inviterName: req.user?.name || '管理员',
        acceptUrl,
      });
      store.addActivityLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: '邀请成员',
        resource: '用户',
        resourceId: user.id,
        details:
          mailResult.mode === 'smtp'
            ? `邀请 ${name} 加入项目 ${project.name}（邮件已发送）`
            : `邀请 ${name} 加入项目 ${project.name}（邮件模拟，文件: ${mailResult.previewPath || '-'})`,
        type: 'success',
      });

      res.status(201).json({
        success: true,
        data: {
          ...sanitizeUser(user),
          inviteToken: invitation.token,
          inviteExpiresAt: invitation.expiresAt,
          inviteAcceptUrl: acceptUrl,
          invitedExistingUser: false,
          mailMode: mailResult.mode,
          mailDelivered: mailResult.delivered,
          mailPreviewPath: mailResult.previewPath,
          mailMessageId: mailResult.messageId,
        },
        message: mailResult.mode === 'smtp' ? '邀请邮件已发送，成员已加入项目' : '成员已加入项目（邮件模拟发送）',
      } as ApiResponse);
    } catch (error) {
      res.status(502).json({
        success: false,
        error: 'Harbor permission synchronization failed; review the pending operation and retry',
      } as ApiResponse);
    }
  }
);

// Update user role (admin only)
router.put('/users/:id/role', requireRole('admin'), async (req: AuthRequest, res: Response) => {
  try {
    const { role } = req.body;
    if (!['admin', 'developer', 'viewer'].includes(role)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid role',
      } as ApiResponse);
    }

    const user = store.updateUser(req.params.id, { role });
    if (user) {
      revokeUserSessions(user.id);
    }
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      } as ApiResponse);
    }

    const projects = store.getTeamProjects().filter((project) => project.members.includes(user.id));
    for (const project of projects) {
      await harborService.ensureProjectMember(project.harborProjectId, user.email, user.role);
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
      data: sanitizeUser(user),
    } as ApiResponse);
  } catch (error) {
    res.status(502).json({
      success: false,
      error: 'Harbor permission synchronization failed; review the pending operation and retry',
    } as ApiResponse);
  }
});

// Remove user from platform (admin only)
router.delete('/users/:id', requireRole('admin'), async (req: AuthRequest, res: Response) => {
  try {
    const target = store.getUserById(req.params.id);
    if (!target) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      } as ApiResponse);
    }
    const projects = store.getTeamProjects().filter((project) => project.members.includes(target.id));
    for (const project of projects) {
      await harborService.removeProjectMember(project.harborProjectId, target.email);
    }

    const user = store.deleteUser(req.params.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      } as ApiResponse);
    }

    store.addActivityLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: '移除成员',
      resource: '用户',
      resourceId: req.params.id,
      details: `移除成员 ${user.name}`,
      type: 'warning',
    });

    res.json({
      success: true,
      message: 'User deleted successfully',
    } as ApiResponse);
  } catch (error) {
    res.status(502).json({
      success: false,
      error: 'Harbor permission synchronization failed; review the pending operation and retry',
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
