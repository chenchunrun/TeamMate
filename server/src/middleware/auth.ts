import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { ApiResponse, AuthUser, ApiTokenScope } from '../types';
import { store } from '../services/store';
import { apiTokenService } from '../services/apiTokens';
import { agentKeyService } from '../services/agentKeys';
import { canAccessProject } from '../services/accessControl';

const DEFAULT_JWT_SECRET = 'your-super-secret-jwt-key';
const DEV_SECRET_FILE = join(process.cwd(), '.runtime', 'jwt-secret.key');
export const TOKEN_ISSUER = 'teamwork-api';
export const ACCESS_TOKEN_AUDIENCE = 'teamwork-access';
export const REFRESH_TOKEN_AUDIENCE = 'teamwork-refresh';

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

export const JWT_SECRET = process.env.JWT_SECRET
  || (process.env.NODE_ENV === 'production' ? DEFAULT_JWT_SECRET : loadOrGenerateDevSecret());
if (process.env.NODE_ENV === 'production' && JWT_SECRET === DEFAULT_JWT_SECRET) {
  throw new Error('JWT_SECRET must be configured in production');
}

export interface TokenClaims {
  id: string;
  type: 'access' | 'refresh';
  sessionVersion: number;
  jti?: string;
}

export const generateToken = (user: Pick<AuthUser, 'id' | 'sessionVersion'>): string => {
  const claims: TokenClaims = {
    id: user.id,
    type: 'access',
    sessionVersion: user.sessionVersion,
  };
  return jwt.sign(claims, JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '15m',
    issuer: TOKEN_ISSUER,
    audience: ACCESS_TOKEN_AUDIENCE,
  });
};

export function verifyAccessToken(token: string): AuthUser | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: TOKEN_ISSUER,
      audience: ACCESS_TOKEN_AUDIENCE,
    }) as TokenClaims;
    if (decoded.type !== 'access' || !decoded.id || !Number.isInteger(decoded.sessionVersion)) {
      return null;
    }
    const current = store.getUserById(decoded.id);
    if (!current || current.sessionVersion !== decoded.sessionVersion) {
      return null;
    }
    return {
      id: current.id,
      email: current.email,
      name: current.name,
      role: current.role,
      avatar: current.avatar,
      sessionVersion: current.sessionVersion,
    };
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

  return token
    ? (token.startsWith('twk_') ? apiTokenService.verify(token) : verifyAccessToken(token))
    : null;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
  /** The exact request bytes as received, captured by the json body parser. */
  rawBody?: Buffer;
  /** A signature verified earlier in this same request (routes that mount the
   * middleware twice must not spend the nonce a second time). */
  takVerifiedUser?: AuthUser;
}

function stringHeader(req: Request, name: string): string {
  const value = req.headers[name];
  return typeof value === 'string' ? value : '';
}

export const authMiddleware = (req: Request, res: Response, next: NextFunction) => {
  // Agent access keys: the request is authenticated by an HMAC signature over
  // its own bytes, not by any bearer secret on the wire.
  if (typeof req.headers['x-tak-signature'] === 'string') {
    const request = req as AuthRequest;
    if (request.takVerifiedUser) {
      request.user = request.takVerifiedUser;
      return next();
    }
    const result = agentKeyService.verifySignedRequest({
      accessKeyId: stringHeader(req, 'x-tak-key'),
      timestamp: stringHeader(req, 'x-tak-timestamp'),
      nonce: stringHeader(req, 'x-tak-nonce'),
      signature: stringHeader(req, 'x-tak-signature'),
      method: req.method,
      url: req.originalUrl,
      bodySha256Hex: crypto.createHash('sha256').update(request.rawBody ?? '').digest('hex'),
    });
    if (!result.user) {
      return res.status(401).json({
        success: false,
        error: result.code,
        code: result.code,
      } as ApiResponse & { code: string });
    }
    request.takVerifiedUser = result.user;
    request.user = result.user;
    return next();
  }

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

export const requireScope = (scope: ApiTokenScope) => {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = (req as AuthRequest).user;
    const tokenScopes = user?.apiToken?.scopes;

    if (Array.isArray(tokenScopes) && tokenScopes.length > 0 && !tokenScopes.includes(scope)) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient API token scope',
      } as ApiResponse);
    }

    next();
  };
};

/**
 * Whether a user or an API token may act on a project. A project-scoped token
 * stays inside its own projects; the user's role and membership decide the rest.
 * This is the one decision behind every project access check.
 */
export function canReachProject(user: AuthUser, projectId: string, action: 'read' | 'write'): boolean {
  return assertApiTokenProject(user, projectId) && canAccessProject(user, projectId, action);
}

export function assertApiTokenProject(user: AuthUser, projectId: string): boolean {
  const tokenProjectIds = user.apiToken?.projectIds;
  if (!tokenProjectIds || tokenProjectIds.length === 0) {
    return true;
  }
  if (!tokenProjectIds.includes(projectId)) {
    return false;
  }
  return canAccessProject(user, projectId, 'read');
}
