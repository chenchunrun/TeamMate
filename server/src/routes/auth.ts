import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { body, validationResult } from 'express-validator';
import { store } from '../services/store';
import { ApiResponse, ApiTokenScope, LoginRequest, RegisterRequest } from '../types';
import jwt from 'jsonwebtoken';
import {
  authMiddleware,
  requireRole,
  AuthRequest,
  generateToken,
  JWT_SECRET,
  REFRESH_TOKEN_AUDIENCE,
  TOKEN_ISSUER,
} from '../middleware/auth';
import { v4 as uuidv4 } from 'uuid';
import { invitationsService } from '../services/invitations';
import { passwordSchema } from '../services/passwordPolicy';
import { apiTokenService } from '../services/apiTokens';
import { agentKeyService } from '../services/agentKeys';

const router = Router();
const REFRESH_TOKEN_EXPIRES_IN = (process.env.JWT_REFRESH_EXPIRES_IN || '30d') as jwt.SignOptions['expiresIn'];
const ALLOWED_API_TOKEN_SCOPES: ApiTokenScope[] = [
  'workspace:write',
  'delivery:write',
  'environment:read',
  'environment:operate',
  'access:request',
];

interface RefreshTokenRecord {
  userId: string;
  sessionVersion: number;
  expiresAt: number;
  token: string;
}
const refreshTokenStore = new Map<string, RefreshTokenRecord>();

const issueRefreshToken = (user: { id: string; sessionVersion: number }): string => {
  const jti = uuidv4();
  const token = jwt.sign(
    { id: user.id, type: 'refresh', sessionVersion: user.sessionVersion, jti },
    JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: REFRESH_TOKEN_EXPIRES_IN,
      issuer: TOKEN_ISSUER,
      audience: REFRESH_TOKEN_AUDIENCE,
    }
  );
  const decoded = jwt.decode(token) as { exp?: number } | null;
  refreshTokenStore.set(jti, {
    userId: user.id,
    sessionVersion: user.sessionVersion,
    expiresAt: decoded?.exp ? decoded.exp * 1000 : Date.now() + 30 * 24 * 60 * 60 * 1000,
    token,
  });
  return token;
};

const verifyRefreshToken = (token: string): { userId: string; sessionVersion: number; jti: string } | null => {
  try {
    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: TOKEN_ISSUER,
      audience: REFRESH_TOKEN_AUDIENCE,
    }) as { id?: string; type?: string; sessionVersion?: number; jti?: string };
    if (decoded.type !== 'refresh' || !decoded.id || !decoded.jti || !Number.isInteger(decoded.sessionVersion)) {
      return null;
    }
    const persisted = refreshTokenStore.get(decoded.jti);
    const current = store.getUserById(decoded.id);
    if (
      !persisted
      || persisted.token !== token
      || persisted.userId !== decoded.id
      || persisted.sessionVersion !== decoded.sessionVersion
      || persisted.expiresAt < Date.now()
      || !current
      || current.sessionVersion !== decoded.sessionVersion
    ) {
      refreshTokenStore.delete(decoded.jti);
      return null;
    }
    return { userId: decoded.id, sessionVersion: decoded.sessionVersion as number, jti: decoded.jti };
  } catch {
    return null;
  }
};

function issueAuthCookies(res: Response, token: string, refreshToken: string) {
  const isProd = process.env.NODE_ENV === 'production';
  res.setHeader('Set-Cookie', [
    `auth_token=${token}; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}; Path=/; Max-Age=${15 * 60}`,
    `auth_refresh_token=${refreshToken}; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}; Path=/; Max-Age=${30 * 24 * 60 * 60}`,
  ]);
}

function readRefreshToken(req: Request) {
  const bodyToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '';
  const cookieToken = typeof req.cookies?.auth_refresh_token === 'string'
    ? req.cookies.auth_refresh_token
    : '';
  return bodyToken || cookieToken;
}

function revokeRefreshToken(token: string | undefined) {
  if (!token) return;
  const decoded = jwt.decode(token) as { jti?: string } | null;
  if (decoded?.jti) {
    refreshTokenStore.delete(decoded.jti);
  }
}

export function revokeUserSessions(userId: string): void {
  for (const [jti, record] of refreshTokenStore.entries()) {
    if (record.userId === userId) {
      refreshTokenStore.delete(jti);
    }
  }
}

// Login
router.post(
  '/login',
  [
    body('email').isEmail().withMessage('Invalid email'),
    body('password').notEmpty().withMessage('Password is required'),
  ],
  async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    const { email, password } = req.body as LoginRequest;

    try {
      const user = store.getUserByEmail(email);
      if (!user) {
        return res.status(401).json({
          success: false,
          error: 'Invalid credentials',
        } as ApiResponse);
      }

      const isValidPassword = await bcrypt.compare(password, user.password || '');
      if (!isValidPassword) {
        return res.status(401).json({
          success: false,
          error: 'Invalid credentials',
        } as ApiResponse);
      }

      const token = generateToken({
        id: user.id,
        sessionVersion: user.sessionVersion,
      });

      const refreshToken = issueRefreshToken({ id: user.id, sessionVersion: user.sessionVersion });
      issueAuthCookies(res, token, refreshToken);
      res.json({
        success: true,
        data: {
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            avatar: user.avatar,
          },
          token,
        },
      } as ApiResponse);
    } catch (error) {
      console.error('Login error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      } as ApiResponse);
    }
  }
);

router.get('/me', authMiddleware, (req: Request, res: Response) => {
  const user = (req as AuthRequest).user;
  if (!user) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required',
    } as ApiResponse);
  }
  return res.json({
    success: true,
    data: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      avatar: user.avatar,
    },
  } as ApiResponse);
});

// Register
router.post(
  '/register',
  [
    body('name').notEmpty().withMessage('Name is required'),
    body('email').isEmail().withMessage('Invalid email'),
    body('password').custom((value) => {
      const result = passwordSchema.safeParse(value);
      if (!result.success) {
        const issue = result.error.issues?.[0];
        throw new Error(issue?.message || 'Password validation failed');
      }
      return true;
    }),
  ],
  async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    const { name, email, password } = req.body as RegisterRequest;

    try {
      const existingUser = store.getUserByEmail(email);
      if (existingUser) {
        return res.status(400).json({
          success: false,
          error: 'Email already registered',
        } as ApiResponse);
      }

      const hashedPassword = await bcrypt.hash(password, 10);
      const user = store.createUser({
        name,
        email,
        password: hashedPassword,
        role: 'viewer',
      });

      const token = generateToken({
        id: user.id,
        sessionVersion: user.sessionVersion,
      });

      const refreshToken = issueRefreshToken({ id: user.id, sessionVersion: user.sessionVersion });
      issueAuthCookies(res, token, refreshToken);

      res.status(201).json({
        success: true,
        data: {
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            avatar: user.avatar,
          },
          token,
        },
      } as ApiResponse);
    } catch (error) {
      console.error('Register error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      } as ApiResponse);
    }
  }
);

router.get('/invitations/:token', (req: Request, res: Response) => {
  const invitation = invitationsService.get(req.params.token);
  if (!invitation) {
    return res.status(404).json({
      success: false,
      error: 'Invitation not found',
    } as ApiResponse);
  }
  if (invitationsService.isExpired(invitation)) {
    return res.status(410).json({
      success: false,
      error: 'Invitation expired',
    } as ApiResponse);
  }

  return res.json({
    success: true,
    data: {
      token: invitation.token,
      inviteeName: invitation.inviteeName,
      email: invitation.email,
      role: invitation.role,
      projectId: invitation.projectId,
      projectName: invitation.projectName,
      inviterName: invitation.inviterName,
      expiresAt: invitation.expiresAt,
    },
  } as ApiResponse);
});

router.post(
  '/invitations/:token/accept',
  [
    body('password').custom((value) => {
      const result = passwordSchema.safeParse(value);
      if (!result.success) {
        const issue = result.error.issues?.[0];
        throw new Error(issue?.message || 'Password validation failed');
      }
      return true;
    }),
    body('name').optional().isString().withMessage('Name must be a string'),
  ],
  async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    const accepted = invitationsService.accept(req.params.token);
    if (!accepted.ok) {
      const status =
        accepted.reason === 'EXPIRED'
          ? 410
          : accepted.reason === 'ALREADY_ACCEPTED'
          ? 409
          : 404;
      const message =
        accepted.reason === 'EXPIRED'
          ? 'Invitation expired'
          : accepted.reason === 'ALREADY_ACCEPTED'
          ? 'Invitation already accepted'
          : 'Invitation not found';
      return res.status(status).json({
        success: false,
        error: message,
      } as ApiResponse);
    }

    try {
      const invitation = accepted.invite;
      const user = store.getUserById(invitation.userId);
      if (!user) {
        return res.status(404).json({
          success: false,
          error: 'User not found',
        } as ApiResponse);
      }

      const hashedPassword = await bcrypt.hash(req.body.password, 10);
      const updatedName = typeof req.body.name === 'string' && req.body.name.trim()
        ? req.body.name.trim()
        : user.name;
      const updated = store.updateUser(user.id, {
        password: hashedPassword,
        name: updatedName,
      }) || user;
      revokeUserSessions(updated.id);

      store.addActivityLog({
        userId: updated.id,
        userName: updated.name,
        action: '接受邀请',
        resource: '用户',
        resourceId: updated.id,
        details: `通过邀请加入项目 ${invitation.projectName}`,
        type: 'success',
      });

      const token = generateToken({
        id: updated.id,
        sessionVersion: updated.sessionVersion,
      });
      const newRefreshToken = issueRefreshToken({ id: updated.id, sessionVersion: updated.sessionVersion });
      issueAuthCookies(res, token, newRefreshToken);

      return res.json({
        success: true,
        data: {
          user: {
            id: updated.id,
            email: updated.email,
            name: updated.name,
            role: updated.role,
            avatar: updated.avatar,
          },
          token,
        },
      } as ApiResponse);
    } catch {
      return res.status(500).json({
        success: false,
        error: 'Failed to accept invitation',
      } as ApiResponse);
    }
  }
);

// Refresh token
router.post('/refresh', (req: Request, res: Response) => {
  const refreshToken = readRefreshToken(req);

  if (!refreshToken) {
    return res.status(400).json({
      success: false,
      error: 'Refresh token is required',
    } as ApiResponse);
  }

  const verified = verifyRefreshToken(refreshToken);
  if (!verified) {
    return res.status(401).json({
      success: false,
      error: 'Invalid refresh token',
    } as ApiResponse);
  }
  refreshTokenStore.delete(verified.jti);
  const user = store.getUserById(verified.userId);
  if (!user) {
    return res.status(401).json({
      success: false,
      error: 'Invalid refresh token',
    } as ApiResponse);
  }

  const token = generateToken({
    id: user.id,
    sessionVersion: user.sessionVersion,
  });

  const newRefreshToken = issueRefreshToken({ id: user.id, sessionVersion: user.sessionVersion });
  issueAuthCookies(res, token, newRefreshToken);

  res.json({
    success: true,
    data: {
      token,
    },
  } as ApiResponse);
});

// Logout
router.post('/logout', (req: Request, res: Response) => {
  const refreshToken = readRefreshToken(req) || undefined;
  revokeRefreshToken(refreshToken);
  // Clear auth cookies
  res.setHeader('Set-Cookie', [
    'auth_token=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
    'auth_refresh_token=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
  ]);
  res.json({
    success: true,
    message: 'Logged out successfully',
  } as ApiResponse);
});

router.post(
  '/api-tokens',
  authMiddleware,
  requireRole('admin'),
  [
    body('name').isString().notEmpty().withMessage('Token name is required'),
    body('expiresInDays').optional().isInt({ min: 1, max: 365 }).withMessage('Token expiry must be between 1 and 365 days'),
    body('scopes').optional().custom((value) => {
      if (value === undefined) return true;
      if (!Array.isArray(value)) throw new Error('scopes must be an array');
      for (const scope of value) {
        if (!ALLOWED_API_TOKEN_SCOPES.includes(scope)) throw new Error(`Invalid scope: ${scope}`);
      }
      return true;
    }).withMessage('Invalid token scopes'),
    body('projectIds').optional().custom((value) => {
      if (value === undefined) return true;
      if (!Array.isArray(value)) throw new Error('projectIds must be an array');
      for (const id of value) {
        if (typeof id !== 'string' || !id.trim()) throw new Error('Invalid project id');
      }
      return true;
    }).withMessage('Invalid project ids'),
    body('clientType').optional().trim().isString().isLength({ min: 1, max: 64 }).matches(/^[a-zA-Z0-9_-]+$/).withMessage('Invalid client type'),
  ],
  (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, error: errors.array()[0].msg } as ApiResponse);
    }
    try {
      const created = apiTokenService.create({
        userId: (req as AuthRequest).user!.id,
        name: req.body.name,
        expiresInDays: req.body.expiresInDays,
        scopes: req.body.scopes,
        projectIds: req.body.projectIds,
        clientType: req.body.clientType,
      });
      store.addActivityLog({
        userId: (req as AuthRequest).user!.id,
        userName: (req as AuthRequest).user!.name,
        action: '创建 API Token',
        resource: '认证',
        resourceId: created.record.id,
        details: `创建 API Token：${created.record.name}`,
        type: 'success',
      });
      return res.status(201).json({
        success: true,
        data: {
          id: created.record.id,
          name: created.record.name,
          scopes: created.record.scopes,
          projectIds: created.record.projectIds,
          clientType: created.record.clientType,
          expiresAt: created.record.expiresAt,
          createdAt: created.record.createdAt,
          token: created.token,
        },
      } as ApiResponse);
    } catch (error) {
      return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Failed to create API token' } as ApiResponse);
    }
  }
);

router.get('/api-tokens', authMiddleware, requireRole('admin'), (_req: Request, res: Response) => {
  return res.json({ success: true, data: apiTokenService.list() } as ApiResponse);
});

router.delete('/api-tokens/:id', authMiddleware, requireRole('admin'), (req: Request, res: Response) => {
  if (!apiTokenService.revoke(req.params.id)) {
    return res.status(404).json({ success: false, error: 'API token not found' } as ApiResponse);
  }
  return res.json({ success: true, message: 'API token revoked' } as ApiResponse);
});

// ---- agent access keys (AK/SK): the credential kind for machine clients.

router.post(
  '/agent-keys',
  authMiddleware,
  requireRole('admin'),
  [
    body('name').isString().notEmpty().withMessage('Key name is required'),
    body('expiresInDays').optional().isInt({ min: 1, max: 365 }).withMessage('Key expiry must be between 1 and 365 days'),
    body('scopes').optional().custom((value) => {
      if (value === undefined) return true;
      if (!Array.isArray(value)) throw new Error('scopes must be an array');
      for (const scope of value) {
        if (!ALLOWED_API_TOKEN_SCOPES.includes(scope)) throw new Error(`Invalid scope: ${scope}`);
      }
      return true;
    }).withMessage('Invalid key scopes'),
    body('projectIds').optional().custom((value) => {
      if (value === undefined) return true;
      if (!Array.isArray(value)) throw new Error('projectIds must be an array');
      for (const id of value) {
        if (typeof id !== 'string' || !id.trim()) throw new Error('Invalid project id');
      }
      return true;
    }).withMessage('Invalid project ids'),
    body('clientType').optional().trim().isString().isLength({ min: 1, max: 64 }).matches(/^[a-zA-Z0-9_-]+$/).withMessage('Invalid client type'),
  ],
  (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, error: errors.array()[0].msg } as ApiResponse);
    }
    try {
      const created = agentKeyService.create({
        userId: (req as AuthRequest).user!.id,
        name: req.body.name,
        expiresInDays: req.body.expiresInDays,
        scopes: req.body.scopes,
        projectIds: req.body.projectIds,
        clientType: req.body.clientType,
      });
      store.addActivityLog({
        userId: (req as AuthRequest).user!.id,
        userName: (req as AuthRequest).user!.name,
        action: '创建智能体访问密钥',
        resource: '认证',
        resourceId: created.record.id,
        details: `创建智能体访问密钥：${created.record.name}（${created.record.accessKeyId}）`,
        type: 'success',
      });
      return res.status(201).json({
        success: true,
        data: {
          ...created.record,
          secretKey: created.secretKey,
        },
      } as ApiResponse);
    } catch (error) {
      return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Failed to create agent key' } as ApiResponse);
    }
  }
);

router.get('/agent-keys', authMiddleware, requireRole('admin'), (_req: Request, res: Response) => {
  return res.json({ success: true, data: agentKeyService.list() } as ApiResponse);
});

router.post('/agent-keys/:id/rotate-secret', authMiddleware, requireRole('admin'), (req: Request, res: Response) => {
  try {
    const rotated = agentKeyService.rotateSecret(req.params.id);
    store.addActivityLog({
      userId: (req as AuthRequest).user!.id,
      userName: (req as AuthRequest).user!.name,
      action: '轮换智能体密钥 SecretKey',
      resource: '认证',
      resourceId: rotated.record.id,
      details: `轮换智能体访问密钥 SecretKey：${rotated.record.name}（${rotated.record.accessKeyId}）`,
      type: 'success',
    });
    return res.json({
      success: true,
      data: {
        ...rotated.record,
        secretKey: rotated.secretKey,
      },
    } as ApiResponse);
  } catch {
    return res.status(404).json({ success: false, error: 'Agent key not found' } as ApiResponse);
  }
});

router.delete('/agent-keys/:id', authMiddleware, requireRole('admin'), (req: Request, res: Response) => {
  if (!agentKeyService.revoke(req.params.id)) {
    return res.status(404).json({ success: false, error: 'Agent key not found' } as ApiResponse);
  }
  store.addActivityLog({
    userId: (req as AuthRequest).user!.id,
    userName: (req as AuthRequest).user!.name,
    action: '吊销智能体访问密钥',
    resource: '认证',
    resourceId: req.params.id,
    details: `吊销智能体访问密钥：${req.params.id}`,
    type: 'warning',
  });
  return res.json({ success: true, message: 'Agent key revoked' } as ApiResponse);
});

export default router;
