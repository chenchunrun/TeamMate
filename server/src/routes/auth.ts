import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { body, validationResult } from 'express-validator';
import { store } from '../services/store';
import { ApiResponse, LoginRequest, RegisterRequest } from '../types';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { z } from 'zod';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { v4 as uuidv4 } from 'uuid';
import { invitationsService } from '../services/invitations';

const router = Router();
const DEFAULT_JWT_SECRET = 'your-super-secret-jwt-key';
const DEV_SECRET_FILE = join(process.cwd(), '.runtime', 'jwt-secret.key');

function loadOrGenerateDevSecret(): string {
  const dir = dirname(DEV_SECRET_FILE);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  if (existsSync(DEV_SECRET_FILE)) {
    const secret = readFileSync(DEV_SECRET_FILE, 'utf-8').trim();
    if (secret.length >= 32) {
      return secret;
    }
  }
  const secret = crypto.randomBytes(64).toString('hex');
  writeFileSync(DEV_SECRET_FILE, secret, { mode: 0o600 });
  return secret;
}

const JWT_SECRET = process.env.JWT_SECRET
  || (process.env.NODE_ENV === 'production' ? DEFAULT_JWT_SECRET : loadOrGenerateDevSecret());
if (process.env.NODE_ENV === 'production' && JWT_SECRET === DEFAULT_JWT_SECRET) {
  throw new Error('JWT_SECRET must be configured in production');
}

// Password complexity schema: min 12 chars, requires upper, lower, digit, special
const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
  .regex(/[0-9]/, 'Password must contain at least one digit')
  .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character');
const ACCESS_TOKEN_EXPIRES_IN = (process.env.JWT_EXPIRES_IN || '7d') as jwt.SignOptions['expiresIn'];
const REFRESH_TOKEN_EXPIRES_IN = (process.env.JWT_REFRESH_EXPIRES_IN || '30d') as jwt.SignOptions['expiresIn'];

const refreshTokenStore = new Map<string, { userId: string; expiresAt: number }>();

// Generate token helper
const generateToken = (user: { id: string; email: string; name: string; role: string; avatar?: string }): string => {
  return jwt.sign(user, JWT_SECRET, { expiresIn: ACCESS_TOKEN_EXPIRES_IN });
};

const issueRefreshToken = (userId: string): string => {
  const jti = uuidv4();
  const token = jwt.sign({ id: userId, type: 'refresh', jti }, JWT_SECRET, {
    expiresIn: REFRESH_TOKEN_EXPIRES_IN,
  });
  const decoded = jwt.decode(token) as { exp?: number } | null;
  refreshTokenStore.set(token, {
    userId,
    expiresAt: decoded?.exp ? decoded.exp * 1000 : Date.now() + 30 * 24 * 60 * 60 * 1000,
  });
  return token;
};

const verifyRefreshToken = (token: string): { userId: string } | null => {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { id?: string; type?: string };
    if (decoded.type !== 'refresh' || !decoded.id) {
      return null;
    }
    const persisted = refreshTokenStore.get(token);
    if (!persisted || persisted.userId !== decoded.id || persisted.expiresAt < Date.now()) {
      refreshTokenStore.delete(token);
      return null;
    }
    return { userId: decoded.id };
  } catch {
    return null;
  }
};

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
        email: user.email,
        name: user.name,
        role: user.role,
        avatar: user.avatar,
      });

      const isProd = process.env.NODE_ENV === 'production';
      const refreshToken = issueRefreshToken(user.id);
      res.setHeader('Set-Cookie', [
        `auth_token=${token}; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}; Path=/; Max-Age=${7 * 24 * 60 * 60}`,
        `auth_refresh_token=${refreshToken}; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}; Path=/; Max-Age=${30 * 24 * 60 * 60}`,
      ]);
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
          refreshToken: issueRefreshToken(user.id),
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
        email: user.email,
        name: user.name,
        role: user.role,
        avatar: user.avatar,
      });

      const isProd = process.env.NODE_ENV === 'production';
      const refreshToken = issueRefreshToken(user.id);
      res.setHeader('Set-Cookie', [
        `auth_token=${token}; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}; Path=/; Max-Age=${7 * 24 * 60 * 60}`,
        `auth_refresh_token=${refreshToken}; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}; Path=/; Max-Age=${30 * 24 * 60 * 60}`,
      ]);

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
          refreshToken,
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
        email: updated.email,
        name: updated.name,
        role: updated.role,
        avatar: updated.avatar,
      });
      const newRefreshToken = issueRefreshToken(updated.id);
      const isProd = process.env.NODE_ENV === 'production';
      res.setHeader('Set-Cookie', [
        `auth_token=${token}; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}; Path=/; Max-Age=${7 * 24 * 60 * 60}`,
        `auth_refresh_token=${newRefreshToken}; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}; Path=/; Max-Age=${30 * 24 * 60 * 60}`,
      ]);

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
          refreshToken: newRefreshToken,
        },
      } as ApiResponse);
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: 'Failed to accept invitation',
      } as ApiResponse);
    }
  }
);

// Refresh token
router.post('/refresh', (req: Request, res: Response) => {
  const refreshToken =
    typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '';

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
  refreshTokenStore.delete(refreshToken);
  const user = store.getUserById(verified.userId);
  if (!user) {
    return res.status(401).json({
      success: false,
      error: 'Invalid refresh token',
    } as ApiResponse);
  }

  const token = generateToken({
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    avatar: user.avatar,
  });

  const newRefreshToken = issueRefreshToken(user.id);
  const isProd = process.env.NODE_ENV === 'production';
  res.setHeader('Set-Cookie', [
    `auth_token=${token}; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}; Path=/; Max-Age=${7 * 24 * 60 * 60}`,
    `auth_refresh_token=${newRefreshToken}; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}; Path=/; Max-Age=${30 * 24 * 60 * 60}`,
  ]);

  res.json({
    success: true,
    data: {
      token,
      refreshToken: newRefreshToken,
    },
  } as ApiResponse);
});

// Logout
router.post('/logout', (req: Request, res: Response) => {
  const refreshToken =
    typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined;
  if (refreshToken) {
    refreshTokenStore.delete(refreshToken);
  }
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

export default router;
