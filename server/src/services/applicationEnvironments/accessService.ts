import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { resolveRequestAuthUser, verifyAccessToken, JWT_SECRET, TOKEN_ISSUER } from '../../middleware/auth';
import { reliableOperationsStore } from '../operations/store';
import { canAccessProject, getVisibleProjects } from '../accessControl';
import { runtimeConfig } from '../../config/platform';
import type { Request } from 'express';
import type { AuthUser } from '../../types';
import { accessStore, type AccessGrant, type CreateGrantInput } from './accessStore';
import { publicExposureStore, type PublicExposure } from './publicExposureStore';
import { store } from '../store';
import type { ApplicationEnvironment } from '../operations/types';

export interface AuthorizeOfficeInput {
  host: string;
  user: AuthUser;
  forwardedHost?: string;
}

export interface AuthorizeOfficeResult {
  authorized: boolean;
  status: 200 | 401 | 403;
  environmentId?: string;
  reason?: string;
}

function normalizeHost(value: string): string {
  return value.toLowerCase().split(':')[0];
}

function normalizePublicHost(value: string): string {
  return value.toLowerCase();
}

function findEnvironmentByHost(host: string): ApplicationEnvironment | undefined {
  const normalized = normalizeHost(host);
  return reliableOperationsStore
    .read()
    .applicationEnvironments.find((env) => env.officeHost && normalizeHost(env.officeHost) === normalized);
}

function backfillCreatorGrant(environment: ApplicationEnvironment): AccessGrant | undefined {
  if (!environment.createdBy) {
    return undefined;
  }
  const existing = accessStore.findActive(environment.id, environment.createdBy);
  if (existing) {
    return existing;
  }
  return accessStore.create({
    environmentId: environment.id,
    userId: environment.createdBy,
    role: 'tester',
    grantedBy: environment.createdBy,
  });
}

export function findActiveGrant(environmentId: string, userId: string): AccessGrant | undefined {
  return accessStore.findActive(environmentId, userId);
}

export interface GrantInput extends CreateGrantInput {}

/** Why a grant request cannot be accepted; undefined when it can. */
export function grantInputError(input: {
  userId?: unknown;
  role?: unknown;
  expiresAt?: unknown;
}): string | undefined {
  if (typeof input.userId !== 'string' || !store.getUserById(input.userId)) {
    return 'userId must name an existing user';
  }
  const role = input.role ?? 'tester';
  if (role !== 'tester' && role !== 'viewer') {
    return 'role must be tester or viewer';
  }
  if (input.expiresAt != null) {
    const time = typeof input.expiresAt === 'string' && input.expiresAt.trim() ? Date.parse(input.expiresAt) : Number.NaN;
    if (!Number.isFinite(time)) return 'expiresAt must be a valid date and time';
    if (time <= Date.now()) return 'expiresAt must be in the future';
  }
  return undefined;
}

export function grant(input: GrantInput): AccessGrant {
  return accessStore.create(input);
}

export function revoke(grantId: string, revokedBy: string): AccessGrant | undefined {
  return accessStore.revoke(grantId, revokedBy);
}

export function authorizeOffice(input: AuthorizeOfficeInput): AuthorizeOfficeResult {
  const host = input.forwardedHost || input.host;
  if (!host) {
    return { authorized: false, status: 401, reason: 'missing host' };
  }
  const environment = findEnvironmentByHost(host);
  if (!environment) {
    return { authorized: false, status: 403, reason: 'unknown environment' };
  }

  // Backfill an initial tester grant for environments created before the access service existed.
  backfillCreatorGrant(environment);

  const activeGrant = accessStore.findActive(environment.id, input.user.id);
  if (!activeGrant) {
    return { authorized: false, status: 403, reason: 'no active access grant', environmentId: environment.id };
  }
  return { authorized: true, status: 200, environmentId: environment.id };
}

export function createInitialTesterGrant(environment: ApplicationEnvironment, createdBy: string): AccessGrant {
  return accessStore.create({
    environmentId: environment.id,
    userId: createdBy,
    role: 'tester',
    grantedBy: createdBy,
  });
}

export function resolveAuthUserFromRequest(req: Request): AuthUser | null {
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader && authHeader.startsWith('Bearer ')
    ? authHeader.split(' ')[1]
    : null;
  if (bearerToken) {
    return verifyAccessToken(bearerToken);
  }
  const cookieToken = req.cookies?.auth_token;
  if (typeof cookieToken === 'string') {
    return verifyAccessToken(cookieToken);
  }
  return null;
}

export function listVisibleEnvironmentsWithAccess(user: AuthUser): {
  id: string;
  projectId?: string;
  name: string;
  officeHost?: string;
  status?: string;
  access: 'granted' | 'denied';
}[] {
  const visibleProjectIds = new Set(getVisibleProjects(user).map((project) => project.id));
  const environments = reliableOperationsStore.read().applicationEnvironments;
  return environments
    .filter((environment) => environment.projectId && visibleProjectIds.has(environment.projectId))
    .map((environment) => ({
      id: environment.id,
      projectId: environment.projectId,
      name: environment.name,
      officeHost: environment.officeHost,
      status: environment.status,
      access: accessStore.findActive(environment.id, user.id) ? 'granted' : 'denied',
    }));
}

export function canManageAccess(user: AuthUser, environment: ApplicationEnvironment): boolean {
  if (!environment.projectId) return false;
  return canAccessProject(user, environment.projectId, 'write');
}

export function getEnvironmentByPublicHost(host: string): ApplicationEnvironment | undefined {
  return findEnvironmentByPublicHost(host);
}

export function findPublicExposureForEnvironment(environmentId: string): PublicExposure | undefined {
  return publicExposureStore.findForEnvironment(environmentId);
}

export function getPublicExposureById(exposureId: string): PublicExposure | undefined {
  return publicExposureStore.getById(exposureId);
}

export interface PublicExposureRequestInput {
  environmentId: string;
  publicHost: string;
  requestedBy: string;
}

export interface PublicExposureApproveInput {
  exposureId: string;
  approvedBy: string;
  tls: boolean;
}

export interface PublicExposureRevokeInput {
  exposureId: string;
  revokedBy: string;
}

export interface ShareLinkInput {
  exposureId: string;
  host: string;
}

export interface ShareTokenClaims {
  type: 'share';
  env: string;
  host: string;
  jti: string;
}

export interface ExchangeShareTokenInput {
  token: string;
  host: string;
}

export interface AuthorizePublicInput {
  host: string;
  cookieName: string;
  cookieValue: string;
}

export interface AuthorizePublicResult {
  authorized: boolean;
  status: 200 | 401 | 403;
  environmentId?: string;
  reason?: string;
}

const SHARE_TOKEN_AUDIENCE = 'teamwork-uat-share';
const SHARE_TOKEN_MAX_AGE_MS = 10 * 60 * 1000;
const PUBLIC_COOKIE_MAX_AGE_MS = 4 * 60 * 60 * 1000;

function hashJti(jti: string): string {
  return crypto.createHash('sha256').update(jti).digest('hex');
}

function findEnvironmentByPublicHost(host: string): ApplicationEnvironment | undefined {
  const exposure = publicExposureStore.findApprovedForHost(host);
  if (!exposure) {
    return undefined;
  }
  return reliableOperationsStore.read().applicationEnvironments.find((env) => env.id === exposure.environmentId);
}

export function publicCookieName(environmentId: string): string {
  return `twk_pe_${environmentId}`;
}

export function requestPublicExposure(input: PublicExposureRequestInput): PublicExposure {
  return publicExposureStore.create({
    environmentId: input.environmentId,
    publicHost: input.publicHost,
    requestedBy: input.requestedBy,
  });
}

/** Another environment already holds this public host. */
export class PublicHostTakenError extends Error {
  constructor(readonly holderEnvironmentId: string) {
    super('Public host is already approved for another environment');
  }
}

export function approvePublicExposure(input: PublicExposureApproveInput): PublicExposure | undefined {
  const pending = publicExposureStore.getById(input.exposureId);
  if (!pending) {
    return undefined;
  }
  // A public host leads to exactly one environment. Approved for a second one,
  // the first would stay approved yet answer nothing.
  const holder = publicExposureStore.findApprovedForHost(pending.publicHost);
  if (holder && holder.environmentId !== pending.environmentId) {
    throw new PublicHostTakenError(holder.environmentId);
  }
  const approved = publicExposureStore.approve(input.exposureId, input.approvedBy, input.tls);
  if (!approved) {
    return undefined;
  }
  // Ensure only one approved exposure per (environment, host). Older approved records and their cookies are invalidated.
  publicExposureStore.supersedeApproved(
    approved.environmentId,
    approved.publicHost,
    approved.id,
    input.approvedBy
  );
  return publicExposureStore.getById(approved.id);
}

export function revokePublicExposure(input: PublicExposureRevokeInput): PublicExposure | undefined {
  return publicExposureStore.revoke(input.exposureId, input.revokedBy);
}

export function createShareLink(input: ShareLinkInput): { token: string; jti: string } {
  const jti = crypto.randomUUID();
  const claims = {
    type: 'share' as const,
    env: input.exposureId,
    host: normalizePublicHost(input.host),
    jti,
  };
  const token = jwt.sign(claims, JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '10m',
    issuer: TOKEN_ISSUER,
    audience: SHARE_TOKEN_AUDIENCE,
  });
  publicExposureStore.markShareJtiIssued(hashJti(jti), input.exposureId);
  return { token, jti };
}

export function exchangeShareToken(input: ExchangeShareTokenInput): {
  authorized: boolean;
  status: 200 | 403;
  exposure?: PublicExposure;
  environmentId?: string;
  cookieMaxAgeMs?: number;
  reason?: string;
} {
  try {
    const decoded = jwt.verify(input.token, JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: TOKEN_ISSUER,
      audience: SHARE_TOKEN_AUDIENCE,
    }) as ShareTokenClaims;
    if (decoded.type !== 'share' || !decoded.env || !decoded.host || !decoded.jti) {
      return { authorized: false, status: 403, reason: 'invalid share token' };
    }
    if (decoded.host !== normalizePublicHost(input.host)) {
      return { authorized: false, status: 403, reason: 'host mismatch' };
    }
    const jtiHash = hashJti(decoded.jti);
    if (publicExposureStore.isJtiConsumed(jtiHash)) {
      return { authorized: false, status: 403, reason: 'token already consumed' };
    }
    const exposure = publicExposureStore.getById(decoded.env);
    if (!exposure) {
      return { authorized: false, status: 403, reason: 'unknown exposure' };
    }
    if (exposure.status !== 'approved') {
      return { authorized: false, status: 403, reason: 'exposure not approved' };
    }
    if (exposure.expiresAt && new Date(exposure.expiresAt).getTime() <= Date.now()) {
      return { authorized: false, status: 403, reason: 'exposure expired' };
    }
    if (!exposure.tls) {
      return { authorized: false, status: 403, reason: 'tls required' };
    }
    const environment = reliableOperationsStore
      .read()
      .applicationEnvironments.find((env) => env.id === exposure.environmentId);
    if (!environment) {
      return { authorized: false, status: 403, reason: 'environment not found' };
    }
    publicExposureStore.consumeJti(jtiHash);
    const remainingMs = exposure.expiresAt
      ? Math.max(0, new Date(exposure.expiresAt).getTime() - Date.now())
      : PUBLIC_COOKIE_MAX_AGE_MS;
    const cookieMaxAgeMs = Math.min(PUBLIC_COOKIE_MAX_AGE_MS, remainingMs);
    return {
      authorized: true,
      status: 200,
      exposure,
      environmentId: environment.id,
      cookieMaxAgeMs,
    };
  } catch {
    return { authorized: false, status: 403, reason: 'invalid or expired token' };
  }
}

export function issuePublicCookieCredential(
  jti: string,
  exposureId: string,
  environmentId: string
): void {
  publicExposureStore.issueCookieCredential({
    jtiHash: hashJti(jti),
    exposureId,
    environmentId,
  });
}

export function authorizePublic(input: AuthorizePublicInput): AuthorizePublicResult {
  if (!input.host || !input.cookieName || !input.cookieValue) {
    return { authorized: false, status: 403, reason: 'missing credentials' };
  }
  const environment = findEnvironmentByPublicHost(input.host);
  if (!environment) {
    return { authorized: false, status: 403, reason: 'unknown environment' };
  }
  const expectedCookieName = publicCookieName(environment.id);
  if (input.cookieName !== expectedCookieName) {
    return { authorized: false, status: 403, reason: 'environment scope mismatch' };
  }
  try {
    const decoded = jwt.verify(input.cookieValue, JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: TOKEN_ISSUER,
      audience: SHARE_TOKEN_AUDIENCE,
    }) as { type: string; env: string; host: string; jti: string };
    if (decoded.type !== 'share' || decoded.env !== environment.id) {
      return { authorized: false, status: 403, reason: 'invalid cookie' };
    }
    if (decoded.host !== normalizePublicHost(input.host)) {
      return { authorized: false, status: 403, reason: 'host mismatch' };
    }
    if (!decoded.jti) {
      return { authorized: false, status: 403, reason: 'missing cookie credential' };
    }
    if (!publicExposureStore.isCookieCredentialValid(hashJti(decoded.jti))) {
      return { authorized: false, status: 403, reason: 'cookie credential revoked' };
    }
    return { authorized: true, status: 200, environmentId: environment.id };
  } catch {
    return { authorized: false, status: 403, reason: 'invalid or expired cookie' };
  }
}

export const applicationAccessService = {
  grant,
  grantInputError,
  revoke,
  authorizeOffice,
  authorizePublic,
  findActiveGrant,
  createInitialTesterGrant,
  resolveAuthUserFromRequest,
  listVisibleEnvironmentsWithAccess,
  canManageAccess,
  requestPublicExposure,
  approvePublicExposure,
  revokePublicExposure,
  createShareLink,
  exchangeShareToken,
  issuePublicCookieCredential,
  publicCookieName,
  getEnvironmentByPublicHost,
  findPublicExposureForEnvironment,
  getPublicExposureById,
};
