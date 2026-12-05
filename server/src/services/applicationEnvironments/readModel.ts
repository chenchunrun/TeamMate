/**
 * What the UAT environment page reads. Every view lists its fields by name, so
 * what a record stores for its own use (a version's config, an exposure's
 * token material) cannot leave the server through a spread.
 */
import { reliableOperationsStore } from '../operations/store';
import type { ApplicationEnvironment, EnvironmentVersion } from '../operations/types';
import { accessStore } from './accessStore';
import type { AccessGrant } from './accessStore';
import { publicExposureStore } from './publicExposureStore';
import type { PublicExposure } from './publicExposureStore';
import { store } from '../store';
import { k8sService } from '../k8s';
import type { AuthUser } from '../../types';

/** The fields of a version a reader may see. */
export interface VersionView {
  id: string;
  tag: string;
  image: string;
  imageDigest?: string;
  sourceRevision?: string;
  status: string;
  deliveryId?: string;
  createdAt: string;
  verifiedAt?: string;
}

export function versionView(version: EnvironmentVersion): VersionView {
  return {
    id: version.id,
    tag: version.tag,
    image: version.image,
    ...(version.imageDigest ? { imageDigest: version.imageDigest } : {}),
    ...(version.sourceRevision ? { sourceRevision: version.sourceRevision } : {}),
    status: version.status,
    ...(version.deliveryId ? { deliveryId: version.deliveryId } : {}),
    createdAt: version.createdAt,
    ...(version.verifiedAt ? { verifiedAt: version.verifiedAt } : {}),
  };
}

function versionsOf(environmentId: string): EnvironmentVersion[] {
  return reliableOperationsStore.read().environmentVersions.filter((version) => version.environmentId === environmentId);
}

/** Newest first. Items created in the same millisecond keep their order of creation, the last one first. */
function newestFirst<T>(items: T[], createdAt: (item: T) => string): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => (Date.parse(createdAt(right.item)) - Date.parse(createdAt(left.item))) || (right.index - left.index))
    .map((entry) => entry.item);
}

/** All versions of an environment, newest first. */
export function versionViews(environmentId: string): VersionView[] {
  return newestFirst(versionsOf(environmentId), (version) => version.createdAt).map(versionView);
}

export type RuntimeView =
  | {
      expectedReplicas?: number;
      readyReplicas: number;
      pods: Array<{ name: string; status: string; restarts: number }>;
    }
  | { unavailable: true; reason: string };

/**
 * What the cluster reports for the environment's deployment: the same pods the
 * environment logs read. Readiness is the status the provider gives; the
 * expected count comes from the stored config of the version in effect. A
 * cluster that cannot be queried makes the runtime unavailable, not the detail.
 */
export async function runtimeView(
  environment: ApplicationEnvironment,
  effectiveVersion?: EnvironmentVersion
): Promise<RuntimeView> {
  let pods;
  try {
    pods = (await k8sService.listPods(environment.namespace || 'default'))
      .filter((pod) => pod.deployment === environment.name);
  } catch (error) {
    return {
      unavailable: true,
      reason: error instanceof Error && error.message ? error.message : 'The cluster could not be queried',
    };
  }
  const replicas = (effectiveVersion?.target?.config as { replicas?: unknown } | undefined)?.replicas;
  return {
    ...(typeof replicas === 'number' ? { expectedReplicas: replicas } : {}),
    readyReplicas: pods.filter((pod) => pod.status === 'Running').length,
    pods: pods.map((pod) => ({ name: pod.name, status: pod.status, restarts: pod.restarts })),
  };
}

export type PublicExposureState = 'pending' | 'active' | 'expired' | 'revoked';

/** The rule the share token exchange enforces: approved, and not past its expiry. */
export function publicExposureState(exposure: PublicExposure, now: number = Date.now()): PublicExposureState {
  if (exposure.status === 'revoked') return 'revoked';
  if (exposure.status !== 'approved') return 'pending';
  // An expiry that cannot be read as a time is not a future one.
  if (exposure.expiresAt && !(Date.parse(exposure.expiresAt) > now)) return 'expired';
  return 'active';
}

/** Addresses of the environment. The office address is the one a delivery result returns. */
export function urlsView(
  environment: ApplicationEnvironment,
  exposure: PublicExposure | undefined,
  now: number = Date.now()
): { office?: string; public?: string } {
  const urls: { office?: string; public?: string } = {};
  if (environment.officeHost) urls.office = `http://${environment.officeHost}`;
  if (exposure && publicExposureState(exposure, now) === 'active') {
    urls.public = `${exposure.tls ? 'https' : 'http'}://${exposure.publicHost}`;
  }
  return urls;
}

function actorName(userId: string | undefined, field: string): Record<string, string> {
  const user = userId ? store.getUserById(userId) : undefined;
  return user ? { [field]: user.name } : {};
}

export interface PublicExposureView {
  id: string;
  state: PublicExposureState;
  publicHost: string;
  tls: boolean;
  requestedAt: string;
  requestedByName?: string;
  approvedAt?: string;
  approvedByName?: string;
  revokedAt?: string;
  revokedByName?: string;
  expiresAt?: string;
}

/** The latest exposure request of an environment, without any token or cookie material. */
export function publicExposureView(environmentId: string, now: number = Date.now()): PublicExposureView | null {
  const exposure = publicExposureStore.findForEnvironment(environmentId);
  if (!exposure) return null;
  return {
    id: exposure.id,
    state: publicExposureState(exposure, now),
    publicHost: exposure.publicHost,
    tls: exposure.tls,
    requestedAt: exposure.requestedAt,
    ...actorName(exposure.requestedBy, 'requestedByName'),
    ...(exposure.approvedAt ? { approvedAt: exposure.approvedAt } : {}),
    ...actorName(exposure.approvedBy, 'approvedByName'),
    ...(exposure.revokedAt ? { revokedAt: exposure.revokedAt } : {}),
    ...actorName(exposure.revokedBy, 'revokedByName'),
    ...(exposure.expiresAt ? { expiresAt: exposure.expiresAt } : {}),
  };
}

export type GrantEffectiveStatus = 'active' | 'expired' | 'revoked';

/** What a grant means now: a grant still `active` on record but past its time is expired. */
export function grantEffectiveStatus(grant: AccessGrant, now: number = Date.now()): GrantEffectiveStatus {
  if (grant.status === 'revoked') return 'revoked';
  if (grant.status === 'expired') return 'expired';
  if (grant.expiresAt && !(Date.parse(grant.expiresAt) > now)) return 'expired';
  return 'active';
}

export interface GrantView {
  id: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  role: AccessGrant['role'];
  status: AccessGrant['status'];
  effectiveStatus: GrantEffectiveStatus;
  createdAt: string;
  expiresAt?: string;
  revokedAt?: string;
}

/** Every grant of an environment, newest first. */
export function grantViews(environmentId: string, now: number = Date.now()): GrantView[] {
  return newestFirst(accessStore.listForEnvironment(environmentId), (grant) => grant.createdAt)
    .map((grant) => {
      const user = store.getUserById(grant.userId);
      return {
        id: grant.id,
        userId: grant.userId,
        ...(user ? { userName: user.name, userEmail: user.email } : {}),
        role: grant.role,
        status: grant.status,
        effectiveStatus: grantEffectiveStatus(grant, now),
        createdAt: grant.createdAt,
        ...(grant.expiresAt ? { expiresAt: grant.expiresAt } : {}),
        ...(grant.revokedAt ? { revokedAt: grant.revokedAt } : {}),
      };
    });
}

/** The caller's own access, by the grant that is effective now. */
export function callerAccessView(
  user: AuthUser,
  environmentId: string
): { access: 'denied' } | { access: 'granted'; role: AccessGrant['role']; expiresAt?: string } {
  const grant = accessStore.findActive(environmentId, user.id);
  if (!grant) return { access: 'denied' };
  return { access: 'granted', role: grant.role, ...(grant.expiresAt ? { expiresAt: grant.expiresAt } : {}) };
}

/** The environment record with what the page reads next to it. */
export async function environmentDetailView(environment: ApplicationEnvironment) {
  const versions = versionsOf(environment.id);
  const current = versions.find((version) => version.id === environment.currentVersionId);
  const desired = versions.find(
    (version) => version.id === environment.desiredVersionId && version.id !== environment.currentVersionId
  );
  const exposure = publicExposureStore.findForEnvironment(environment.id);
  const now = Date.now();
  return {
    ...environment,
    ...(current ? { currentVersion: versionView(current) } : {}),
    ...(desired ? { desiredVersion: versionView(desired) } : {}),
    runtime: await runtimeView(environment, current ?? desired),
    urls: urlsView(environment, exposure, now),
  };
}
