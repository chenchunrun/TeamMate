import { Router, Request, Response } from 'express';
import { applicationAccessService } from '../services/applicationEnvironments/accessService';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { accessStore } from '../services/applicationEnvironments/accessStore';
import { authMiddleware, AuthRequest, requireRole } from '../middleware/auth';
import { ApiResponse } from '../types';
import { canAccessProject } from '../services/accessControl';
import { resolvePublicBaseUrl } from '../services/securityConfig';

const router = Router();

router.post('/authorize', (req: Request, res: Response) => {
  const user = applicationAccessService.resolveAuthUserFromRequest(req);
  if (!user) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required',
    } as ApiResponse);
  }

  const host = req.headers['x-forwarded-host']
    || req.headers.host
    || '';
  const result = applicationAccessService.authorizeOffice({
    host: typeof host === 'string' ? host : host[0] || '',
    user,
  });

  if (!result.authorized) {
    return res.status(result.status).json({
      success: false,
      error: result.reason || 'Access denied',
    } as ApiResponse);
  }

  return res.status(200).json({
    success: true,
    data: {
      environmentId: result.environmentId,
      access: 'granted',
    },
  } as ApiResponse);
});

function isSafeInternalRedirect(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) {
    return false;
  }
  if (!value.startsWith('/')) {
    return false;
  }
  if (value.startsWith('//')) {
    return false;
  }
  // Reject protocol-relative or absolute URLs (anything containing a scheme).
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) {
    return false;
  }
  return true;
}

router.get('/signin', (req: Request, res: Response) => {
  const loginUrl = new URL('/login', resolvePublicBaseUrl(req));
  const rd = req.query.rd;
  if (isSafeInternalRedirect(rd)) {
    loginUrl.searchParams.set('rd', rd);
  }
  return res.redirect(302, loginUrl.toString());
});

router.get(
  '/environments',
  authMiddleware,
  (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const environments = applicationAccessService.listVisibleEnvironmentsWithAccess(user);
    return res.json({
      success: true,
      data: { environments },
    } as ApiResponse);
  }
);

router.get(
  '/grants',
  authMiddleware,
  (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const grants = applicationAccessService.listVisibleEnvironmentsWithAccess(user)
      .filter((item) => item.access === 'granted')
      .map((item) => ({
        environmentId: item.id,
        projectId: item.projectId,
        name: item.name,
        officeHost: item.officeHost,
        access: item.access,
      }));
    return res.json({
      success: true,
      data: { grants },
    } as ApiResponse);
  }
);

router.post(
  '/grants',
  authMiddleware,
  requireRole('admin', 'developer'),
  (req: AuthRequest, res: Response) => {
    const { environmentId, userId, role, expiresAt } = req.body || {};
    if (!environmentId || !userId) {
      return res.status(400).json({
        success: false,
        error: 'environmentId and userId are required',
      } as ApiResponse);
    }

    try {
      const environment = applicationEnvironmentService.getEnvironment(environmentId);
      if (!environment.projectId || !canAccessProject(req.user!, environment.projectId, 'write')) {
        return res.status(403).json({
          success: false,
          error: 'Insufficient permissions',
        } as ApiResponse);
      }

      const created = applicationAccessService.grant({
        environmentId,
        userId,
        role: role || 'tester',
        grantedBy: req.user!.id,
        expiresAt,
      });
      return res.status(201).json({
        success: true,
        data: {
          id: created.id,
          environmentId: created.environmentId,
          userId: created.userId,
          role: created.role,
          status: created.status,
          expiresAt: created.expiresAt,
          createdAt: created.createdAt,
        },
      } as ApiResponse);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create grant';
      return res.status(404).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

router.post(
  '/grants/:id/revoke',
  authMiddleware,
  requireRole('admin', 'developer'),
  (req: AuthRequest, res: Response) => {
    const existing = accessStore.getById(req.params.id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Grant not found',
      } as ApiResponse);
    }

    const environment = applicationEnvironmentService.getEnvironment(existing.environmentId);
    if (!environment.projectId || !canAccessProject(req.user!, environment.projectId, 'write')) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions',
      } as ApiResponse);
    }

    const revoked = applicationAccessService.revoke(req.params.id, req.user!.id);
    if (!revoked) {
      return res.status(404).json({
        success: false,
        error: 'Grant not found',
      } as ApiResponse);
    }
    return res.json({
      success: true,
      data: {
        id: revoked.id,
        status: revoked.status,
        revokedAt: revoked.revokedAt,
      },
    } as ApiResponse);
  }
);

export default router;
