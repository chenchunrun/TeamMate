import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { applicationAccessService } from '../services/applicationEnvironments/accessService';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { accessStore } from '../services/applicationEnvironments/accessStore';
import { authMiddleware, AuthRequest, requireRole, JWT_SECRET } from '../middleware/auth';
import { ApiResponse } from '../types';
import { resolvePublicBaseUrl } from '../services/securityConfig';

const router = Router();

// The address the visitor used. A direct API call carries it in x-forwarded-host;
// an ingress forward-auth call rewrites Host to the authorize URL's own host and
// carries it in X-Original-URL instead.
function requestedHost(req: Request): string {
  const forwarded = req.headers['x-forwarded-host'];
  if (typeof forwarded === 'string' && forwarded) return forwarded;
  if (Array.isArray(forwarded) && forwarded.length) return forwarded[0];
  const original = req.headers['x-original-url'];
  if (typeof original === 'string' && original) {
    try {
      return new URL(original).host;
    } catch {
      // Not a URL; fall through to Host.
    }
  }
  const host = req.headers.host || '';
  return typeof host === 'string' ? host : host[0] || '';
}

// Registered for GET as well: nginx auth_request forwards the original request's
// method, and a browser navigating to an office address sends GET.
const authorizeOffice = (req: Request, res: Response) => {
  const user = applicationAccessService.resolveAuthUserFromRequest(req);
  if (!user) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required',
    } as ApiResponse);
  }

  const result = applicationAccessService.authorizeOffice({
    host: requestedHost(req),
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
};

router.get('/authorize', authorizeOffice);
router.post('/authorize', authorizeOffice);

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
      // The same decision the environment's access view reports as canManage.
      if (!applicationAccessService.canManageAccess(req.user!, environment)) {
        return res.status(403).json({
          success: false,
          error: 'Insufficient permissions',
        } as ApiResponse);
      }

      const invalid = applicationAccessService.grantInputError({ userId, role, expiresAt });
      if (invalid) {
        return res.status(400).json({
          success: false,
          error: invalid,
        } as ApiResponse);
      }

      const created = applicationAccessService.grant({
        environmentId,
        userId,
        role: role ?? 'tester',
        grantedBy: req.user!.id,
        expiresAt: expiresAt ?? undefined,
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
    if (!applicationAccessService.canManageAccess(req.user!, environment)) {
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

function publicCookieOptions(maxAgeMs: number): {
  httpOnly: boolean;
  sameSite: 'strict';
  secure: boolean;
  maxAge: number;
  path: string;
} {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: maxAgeMs,
    path: '/',
  };
}

function resolveClientIp(req: Request): string {
  // The caller for the proxies the operator named; the header's first entry is
  // whatever the caller sent.
  return req.ip || 'unknown';
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const publicExchangeBuckets = new Map<string, RateBucket>();

function checkPublicExchangeRateLimit(ip: string, environmentId: string): boolean {
  const key = `${ip}:${environmentId}`;
  const now = Date.now();
  const windowMs = 60 * 1000;
  const bucket = publicExchangeBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    publicExchangeBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= 60) {
    return false;
  }
  bucket.count += 1;
  return true;
}

const publicShareLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { error: 'Too many requests, please try again later.' },
});

router.post(
  '/public-share/links',
  authMiddleware,
  requireRole('admin'),
  (req: AuthRequest, res: Response) => {
    const { environmentId, host } = req.body || {};
    if (!environmentId || !host) {
      return res.status(400).json({
        success: false,
        error: 'environmentId and host are required',
      } as ApiResponse);
    }
    try {
      const environment = applicationEnvironmentService.getEnvironment(environmentId);
      if (!applicationAccessService.canManageAccess(req.user!, environment)) {
        return res.status(403).json({
          success: false,
          error: 'Insufficient permissions',
        } as ApiResponse);
      }
      const exposure = applicationAccessService.findPublicExposureForEnvironment(environmentId);
      if (!exposure || exposure.status !== 'approved') {
        return res.status(403).json({
          success: false,
          error: 'Public exposure is not approved',
        } as ApiResponse);
      }
      const { token, jti } = applicationAccessService.createShareLink({
        exposureId: exposure.id,
        host,
      });
      const baseUrl = process.env.PUBLIC_BASE_URL || `${req.protocol}://${host}`;
      const url = new URL('/api/access/public-share/exchange', baseUrl);
      url.searchParams.set('token', token);
      return res.status(201).json({
        success: true,
        data: {
          url: url.toString(),
          jti,
          expiresIn: 600,
        },
      } as ApiResponse);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create share link';
      return res.status(500).json({
        success: false,
        error: message,
      } as ApiResponse);
    }
  }
);

router.get(
  '/public-share/exchange',
  publicShareLimiter,
  (req: Request, res: Response) => {
    const token = req.query.token;
    if (typeof token !== 'string' || !token) {
      return res.status(403).json({
        success: false,
        error: 'token is required',
      } as ApiResponse);
    }
    const host = req.headers['x-forwarded-host']
      || req.headers.host
      || '';
    const result = applicationAccessService.exchangeShareToken({
      token,
      host: typeof host === 'string' ? host : host[0] || '',
    });
    if (!result.authorized) {
      return res.status(result.status).json({
        success: false,
        error: result.reason || 'Access denied',
      } as ApiResponse);
    }
    const ip = resolveClientIp(req);
    if (!checkPublicExchangeRateLimit(ip, result.environmentId!)) {
      return res.status(429).json({
        success: false,
        error: 'Too many requests for this environment',
      } as ApiResponse);
    }
    const cookieName = applicationAccessService.publicCookieName(result.environmentId!);
    const cookieJti = crypto.randomUUID();
    const cookieToken = jwt.sign(
      {
        type: 'share',
        env: result.environmentId,
        host: typeof host === 'string' ? host.toLowerCase() : host[0]?.toLowerCase(),
        jti: cookieJti,
      },
      JWT_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: result.cookieMaxAgeMs! / 1000,
        issuer: 'teamwork-api',
        audience: 'teamwork-uat-share',
      }
    );
    applicationAccessService.issuePublicCookieCredential(
      cookieJti,
      result.exposure!.id,
      result.environmentId!
    );
    res.cookie(cookieName, cookieToken, publicCookieOptions(result.cookieMaxAgeMs!));
    return res.redirect(302, '/');
  }
);

// Same method story as the office endpoint above: the public ingress
// forward-auth sends the browser's GET.
const authorizePublic = (req: Request, res: Response) => {
  const hostValue = requestedHost(req);
  const cookies = req.cookies || {};

  const environment = applicationAccessService.getEnvironmentByPublicHost(hostValue);
  if (!environment) {
    return res.status(403).json({
      success: false,
      error: 'unknown environment',
    } as ApiResponse);
  }
  const cookieName = applicationAccessService.publicCookieName(environment.id);
  const cookieValue = cookies[cookieName];
  if (typeof cookieValue !== 'string') {
    return res.status(403).json({
      success: false,
      error: 'missing credentials',
    } as ApiResponse);
  }
  const result = applicationAccessService.authorizePublic({
    host: hostValue,
    cookieName,
    cookieValue,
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
};

router.get('/public/authorize', authorizePublic);
router.post('/public/authorize', authorizePublic);

export default router;
