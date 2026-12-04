import { resolveRequestAuthUser, verifyAccessToken } from '../../middleware/auth';
import { reliableOperationsStore } from '../operations/store';
import { canAccessProject, getVisibleProjects } from '../accessControl';
import { runtimeConfig } from '../../config/platform';
import type { Request } from 'express';
import type { AuthUser } from '../../types';
import { accessStore, type AccessGrant, type CreateGrantInput } from './accessStore';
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

export const applicationAccessService = {
  grant,
  revoke,
  authorizeOffice,
  findActiveGrant,
  createInitialTesterGrant,
  resolveAuthUserFromRequest,
  listVisibleEnvironmentsWithAccess,
  canManageAccess,
};
