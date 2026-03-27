import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { ApiResponse, AuthUser } from '../types';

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

export function verifyAccessToken(token: string): AuthUser | null {
  try {
    return jwt.verify(token, JWT_SECRET) as AuthUser;
  } catch {
    return null;
  }
}

export function resolveRequestAuthUser(req: Request): AuthUser | null {
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader && authHeader.startsWith('Bearer ')
    ? authHeader.split(' ')[1]
    : null;
  const cookieToken = (req as Request & { cookies?: Record<string, string> }).cookies?.auth_token;
  const token = bearerToken || cookieToken;

  if (!token) {
    return null;
  }

  return verifyAccessToken(token);
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

export const authMiddleware = (req: Request, res: Response, next: NextFunction) => {
  const user = resolveRequestAuthUser(req);
  if (!user) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required',
    } as ApiResponse);
  }

  (req as AuthRequest).user = user;
  next();
};

export const requireRole = (...roles: string[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = (req as AuthRequest).user;

    if (!user || !roles.includes(user.role)) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions',
      } as ApiResponse);
    }

    next();
  };
};

export const generateToken = (user: AuthUser): string => {
  return jwt.sign(
    { id: user.id },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );
};

export const generateRefreshToken = (userId: string): string => {
  return jwt.sign({ id: userId, type: 'refresh' }, JWT_SECRET, { expiresIn: '7d' });
};

export const verifyRefreshToken = (token: string): string | null => {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { id: string; type: string };
    if (decoded.type === 'refresh') {
      return decoded.id;
    }
    return null;
  } catch {
    return null;
  }
};
