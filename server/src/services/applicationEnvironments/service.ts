import { v4 as uuidv4 } from 'uuid';
import { store } from '../store';
import { reliableOperationsStore } from '../operations/store';
import { k8sService } from '../k8s';
import { K8sContext } from '../k8s/context';
import { isNotFoundError } from '../k8s/helpers';
import { remainingManifest } from '../k8s/manifests';
import { runtimeConfig } from '../../config/platform';
import type { AuthUser, Deployment } from '../../types';
import type { ApplicationEnvironment, EnvironmentVersion } from '../operations/types';
import {
  buildStableManifest,
  buildCandidateManifest,
  type UatApplicationConfig,
} from './manifests';
import { verifyUatVersion, extractVersionConfig } from './verification';
import { applicationAccessService } from './accessService';

export interface GetOrCreateUatInput {
  projectId: string;
  user: AuthUser;
}

export interface CreateCandidateVersionInput {
  environmentId: string;
  deliveryId: string;
  image: string;
  tag: string;
  imageDigest: string;
  sourceRevision: string;
}

export interface ApplyAndVerifyVersionInput {
  environmentId: string;
  versionId: string;
  config: UatApplicationConfig;
  user: AuthUser;
}

export interface ApplyAndVerifyVersionResult {
  environment: ApplicationEnvironment;
  version: EnvironmentVersion;
}

function nowIso(): string {
  return new Date().toISOString();
}

function uatEnvName(projectId: string): string {
  return `uat-${projectId.slice(0, 8)}`;
}

function uatOfficeHost(projectId: string): string {
  return `${uatEnvName(projectId)}.${runtimeConfig.ingressDomain}`;
}

function readEnvironment(id: string): ApplicationEnvironment {
  const env = reliableOperationsStore.read().applicationEnvironments.find((item) => item.id === id);
  if (!env) {
    throw new Error(`Application environment ${id} not found`);
  }
  return env;
}

function readVersion(id: string): EnvironmentVersion {
  const version = reliableOperationsStore.read().environmentVersions.find((item) => item.id === id);
  if (!version) {
    throw new Error(`Environment version ${id} not found`);
  }
  return version;
}

function latestVerifiedVersion(environmentId: string): EnvironmentVersion | undefined {
  return reliableOperationsStore
    .read()
    .environmentVersions.filter((item) => item.environmentId === environmentId && item.status === 'verified')
    .sort((left, right) => {
      const leftTime = left.verifiedAt || left.updatedAt || left.createdAt;
      const rightTime = right.verifiedAt || right.updatedAt || right.createdAt;
      return new Date(rightTime).getTime() - new Date(leftTime).getTime();
    })[0];
}

function updateEnvironment(
  id: string,
  patch: Partial<ApplicationEnvironment>
): ApplicationEnvironment {
  return reliableOperationsStore.update((state) => {
    const index = state.applicationEnvironments.findIndex((item) => item.id === id);
    if (index === -1) {
      throw new Error(`Application environment ${id} not found`);
    }
    state.applicationEnvironments[index] = {
      ...state.applicationEnvironments[index],
      ...patch,
      updatedAt: nowIso(),
    };
    return state.applicationEnvironments[index];
  });
}

function updateVersion(id: string, patch: Partial<EnvironmentVersion>): EnvironmentVersion {
  return reliableOperationsStore.update((state) => {
    const index = state.environmentVersions.findIndex((item) => item.id === id);
    if (index === -1) {
      throw new Error(`Environment version ${id} not found`);
    }
    state.environmentVersions[index] = {
      ...state.environmentVersions[index],
      ...patch,
      updatedAt: nowIso(),
    };
    return state.environmentVersions[index];
  });
}

async function ensureDeploymentReady(name: string, namespace: string): Promise<void> {
  const ctx = new K8sContext();
  if (ctx.mode === 'mock' || !ctx.appsApi) {
    const deployment = store.getDeployments().find((item) => item.name === name && item.namespace === namespace);
    if (deployment) {
      store.updateDeployment(deployment.id, {
        status: 'running',
        availableReplicas: deployment.replicas,
      });
    }
    return;
  }
  await waitForDeploymentReady({ name, namespace }, { find: (ns, n) => k8sService.findDeploymentByName(ns, n) });
}

/**
 * Waits until the cluster reports every replica of a workload ready. In real
 * mode the cluster is the only place the answer is: a manifest import writes no
 * record in the platform, so nothing there can be asked.
 */
export async function waitForDeploymentReady(
  target: { name: string; namespace: string },
  dependencies: {
    find: (namespace: string, name: string) => Promise<Deployment | undefined>;
    wait?: (ms: number) => Promise<void>;
    now?: () => number;
    timeoutMs?: number;
    intervalMs?: number;
  }
): Promise<void> {
  const wait = dependencies.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = dependencies.now ?? Date.now;
  const timeoutMs = dependencies.timeoutMs ?? 120_000;
  const intervalMs = dependencies.intervalMs ?? 2_000;
  const deadline = now() + timeoutMs;
  let last: Deployment | undefined;
  while (now() < deadline) {
    last = await dependencies.find(target.namespace, target.name);
    if (last && last.replicas > 0 && last.availableReplicas >= last.replicas) return;
    await wait(intervalMs);
  }
  throw new Error(`Deployment ${target.name} 未在 ${timeoutMs / 1000} 秒内就绪：${last ? `状态 ${last.status}，就绪副本 ${last.availableReplicas}/${last.replicas}` : '不存在'}`);
}

/**
 * An environment's workload as the provider knows it. In mock mode the
 * platform's records stand in for the cluster; behind real providers only the
 * cluster knows it, since a manifest import writes no record in the platform.
 */
async function workload(name: string, namespace: string | undefined): Promise<Deployment | undefined> {
  return k8sService.findDeploymentByName(namespace || 'default', name);
}

async function removeCandidateDeployment(environment: ApplicationEnvironment): Promise<void> {
  const candidate = await workload(`${environment.name}-candidate`, environment.namespace);
  if (candidate) {
    await k8sService.deleteDeployment(candidate.id);
  }
}

function redactedConfigForStorage(config: UatApplicationConfig): UatApplicationConfig {
  const secretEnvNames = new Set((config.envSecrets || []).map((ref) => ref.envName));
  return {
    ...config,
    env: config.env
      ? Object.fromEntries(
          Object.entries(config.env).filter(([key]) => !secretEnvNames.has(key))
        )
      : config.env,
  };
}

function recordVersionConfig(versionId: string, config: UatApplicationConfig): void {
  const existing = readVersion(versionId).target || {};
  updateVersion(versionId, {
    target: {
      ...existing,
      config: redactedConfigForStorage(config),
    },
  });
}

function recordAppliedResources(
  versionId: string,
  applied: Array<{ kind: string; namespace: string; name: string; action: 'created' | 'updated' }>
): void {
  const existing = (readVersion(versionId).target?.applied || []) as Array<{
    kind: string;
    namespace: string;
    name: string;
    action: 'created' | 'updated';
  }>;
  const merged = [...existing];
  for (const item of applied) {
    const identity = `${item.kind}:${item.namespace}:${item.name}`;
    const index = merged.findIndex((entry) => `${entry.kind}:${entry.namespace}:${entry.name}` === identity);
    if (index === -1) {
      merged.push(item);
    } else {
      merged[index] = item;
    }
  }
  updateVersion(versionId, {
    target: { ...readVersion(versionId).target, applied: merged },
  });
}

/**
 * Records that the version's deployment became ready. It is what tells the
 * delivery timeline where deploying ends and verifying begins.
 */
function recordDeployed(versionId: string): void {
  updateVersion(versionId, {
    target: { ...readVersion(versionId).target, deployedAt: nowIso() },
  });
}

function ownership(environment: ApplicationEnvironment, version: EnvironmentVersion) {
  return {
    applicationEnvironmentId: environment.id,
    deliveryRunId: version.deliveryId,
    managed: true,
  };
}

const mockSecretFixture = new Map<string, Set<string>>();

export function setMockSecretKeys(namespace: string, secretName: string, keys: string[]): void {
  mockSecretFixture.set(`${namespace}/${secretName}`, new Set(keys));
}

export function clearMockSecretFixtures(): void {
  mockSecretFixture.clear();
}

async function validateEnvSecretReferences(
  config: UatApplicationConfig,
  namespace: string,
  environmentName: string
): Promise<void> {
  const refs = config.envSecrets || [];
  if (!refs.length) {
    return;
  }

  const ctx = new K8sContext();
  if (ctx.mode === 'mock' || !ctx.coreApi) {
    for (const ref of refs) {
      const secretName = ref.secretName || `${environmentName}-credentials`;
      const fixture = mockSecretFixture.get(`${namespace}/${secretName}`);
      if (fixture && !fixture.has(ref.secretKey)) {
        throw new Error(`Referenced secret key ${secretName}/${ref.secretKey} not found in namespace ${namespace}`);
      }
    }
    return;
  }

  for (const ref of refs) {
    const secretName = ref.secretName || `${environmentName}-credentials`;
    let secret: { data?: Record<string, unknown>; stringData?: Record<string, unknown> } | undefined;
    try {
      secret = await ctx.coreApi.readNamespacedSecret({ name: secretName, namespace });
    } catch (error) {
      if (isNotFoundError(ctx, error)) {
        throw new Error(`Referenced secret ${secretName} not found in namespace ${namespace}`);
      }
      throw new Error(
        `Failed to validate referenced secret ${secretName}: ${error instanceof Error ? error.message : 'unknown error'}`
      );
    }
    const keys = new Set([...Object.keys(secret.data || {}), ...Object.keys(secret.stringData || {})]);
    if (!keys.has(ref.secretKey)) {
      throw new Error(`Referenced secret key ${secretName}/${ref.secretKey} not found in namespace ${namespace}`);
    }
  }
}

async function applyManifest(
  environment: ApplicationEnvironment,
  version: EnvironmentVersion,
  config: UatApplicationConfig,
  user: AuthUser,
  manifest: string
): Promise<ReturnType<typeof k8sService.applyDeploymentManifestBundle>> {
  const project = store.getTeamProjectById(environment.projectId!);
  if (!project) {
    throw new Error(`Project ${environment.projectId} not found`);
  }
  await validateEnvSecretReferences(config, environment.namespace || 'default', environment.name);
  const result = await k8sService.applyDeploymentManifestBundle(manifest, user.id, project.id, user, {
    ownership: ownership(environment, version),
    stopOnError: false,
  });
  if (result.skipped.length > 0 && result.applied.length === 0) {
    throw new Error(`Manifest apply blocked: ${result.skipped.map((item) => `${item.kind}/${item.name}: ${item.reason}`).join(' | ')}`);
  }
  return result;
}

function emitDegraded(
  environment: ApplicationEnvironment,
  version: EnvironmentVersion,
  previousVersion: EnvironmentVersion,
  user: AuthUser,
  reason: string
): void {
  const title = 'UAT 环境已降级';
  const message = `候选版本 ${version.tag} 验证失败，已回退到 ${previousVersion.tag}（${reason}）`;
  store.addNotification({
    title,
    message,
    type: 'warning',
    projectId: environment.projectId,
    targetModule: 'application-environments',
    targetResourceId: environment.id,
  });
  store.addActivityLog({
    userId: user.id,
    userName: user.name,
    action: 'UAT 环境降级',
    resource: '项目',
    resourceId: environment.projectId!,
    details: message,
    type: 'warning',
  });
}

function emitRecovered(environment: ApplicationEnvironment, version: EnvironmentVersion, actor: AuthUser): void {
  const title = 'UAT 环境已恢复';
  const message = `环境已恢复到已验证版本 ${version.tag}`;
  store.addNotification({
    title,
    message,
    type: 'success',
    projectId: environment.projectId,
    targetModule: 'application-environments',
    targetResourceId: environment.id,
  });
  store.addActivityLog({
    userId: actor.id,
    userName: actor.name,
    action: 'UAT 环境恢复',
    resource: '项目',
    resourceId: environment.projectId!,
    details: message,
    type: 'success',
  });
}

async function handleVerificationFailure(
  environment: ApplicationEnvironment,
  version: EnvironmentVersion,
  previousVersion: EnvironmentVersion | undefined,
  verify: { passed: boolean; checks: { type: string; name: string; status: 'passed' | 'failed'; detail: string }[] },
  user: AuthUser
): Promise<ApplyAndVerifyVersionResult> {
  await removeCandidateDeployment(environment);
  const target = readVersion(version.id).target || {};
  updateVersion(version.id, {
    status: 'failed',
    target: { ...target, verification: { passed: false, checks: verify.checks } },
  });
  if (previousVersion) {
    updateEnvironment(environment.id, {
      status: 'degraded',
      desiredVersionId: undefined,
    });
    emitDegraded(environment, version, previousVersion, user, '业务验证未通过');
  } else {
    updateEnvironment(environment.id, {
      status: 'blocked',
      desiredVersionId: undefined,
    });
  }
  return { environment: readEnvironment(environment.id), version: readVersion(version.id) };
}

async function restoreVerifiedStable(
  environment: ApplicationEnvironment,
  previousVersion: EnvironmentVersion,
  user: AuthUser
): Promise<void> {
  const previousConfig = extractVersionConfig(previousVersion);
  if (!previousConfig) {
    return;
  }
  const restoreManifest = buildStableManifest(environment, previousVersion, previousConfig);
  await applyManifest(environment, previousVersion, previousConfig, user, restoreManifest);
  await ensureDeploymentReady(environment.name, environment.namespace || 'default');
}

async function promoteToVerified(
  environment: ApplicationEnvironment,
  version: EnvironmentVersion,
  config: UatApplicationConfig,
  user: AuthUser,
  hadCandidate: boolean
): Promise<ApplyAndVerifyVersionResult> {
  const previousVersion = environment.currentVersionId ? readVersion(environment.currentVersionId) : undefined;
  const previousConfig = previousVersion ? extractVersionConfig(previousVersion) : undefined;

  const stableManifest = buildStableManifest(environment, version, config);
  await applyManifest(environment, version, config, user, stableManifest);
  await ensureDeploymentReady(environment.name, environment.namespace || 'default');
  recordDeployed(version.id);

  const stableVerify = await verifyUatVersion(environment, version, config, previousVersion);
  if (!stableVerify.passed) {
    if (previousVersion && previousConfig) {
      await restoreVerifiedStable(environment, previousVersion, user);
    }
    await removeCandidateDeployment(environment);
    return handleVerificationFailure(environment, version, previousVersion, stableVerify, user);
  }

  if (hadCandidate) {
    await removeCandidateDeployment(environment);
  }

  const time = nowIso();
  updateVersion(version.id, {
    status: 'verified',
    verifiedAt: time,
    target: { ...readVersion(version.id).target, verification: { passed: true, checks: stableVerify.checks } },
  });
  updateEnvironment(environment.id, {
    status: 'ready',
    currentVersionId: version.id,
    desiredVersionId: undefined,
    officeHost: environment.officeHost,
  });
  return { environment: readEnvironment(environment.id), version: readVersion(version.id) };
}

export async function getOrCreateUat(input: GetOrCreateUatInput): Promise<ApplicationEnvironment> {
  const existing = reliableOperationsStore
    .read()
    .applicationEnvironments.find((item) => item.projectId === input.projectId && item.key === 'uat');
  if (existing) {
    return existing;
  }
  const project = store.getTeamProjectById(input.projectId);
  if (!project) {
    throw new Error(`Project ${input.projectId} not found`);
  }
  const namespace = project.namespaces[0] || 'default';
  const name = uatEnvName(project.id);
  const officeHost = uatOfficeHost(project.id);
  const env: ApplicationEnvironment = {
    id: uuidv4(),
    projectId: input.projectId,
    key: 'uat',
    namespace,
    name,
    officeHost,
    status: 'ready',
    createdBy: input.user.id,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  reliableOperationsStore.update((state) => {
    state.applicationEnvironments.push(env);
  });
  applicationAccessService.createInitialTesterGrant(env, input.user.id);
  return env;
}

export function createCandidateVersion(input: CreateCandidateVersionInput): EnvironmentVersion {
  readEnvironment(input.environmentId); // validates the environment exists
  const version: EnvironmentVersion = {
    id: uuidv4(),
    environmentId: input.environmentId,
    deliveryId: input.deliveryId,
    image: input.image,
    tag: input.tag,
    imageDigest: input.imageDigest,
    sourceRevision: input.sourceRevision,
    status: 'candidate',
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  reliableOperationsStore.update((state) => {
    state.environmentVersions.push(version);
    const env = state.applicationEnvironments.find((item) => item.id === input.environmentId);
    if (env) {
      env.desiredVersionId = version.id;
      env.status = 'updating';
      env.updatedAt = nowIso();
    }
  });
  return version;
}

export async function applyAndVerifyVersion(
  input: ApplyAndVerifyVersionInput
): Promise<ApplyAndVerifyVersionResult> {
  const environment = readEnvironment(input.environmentId);
  const version = readVersion(input.versionId);
  const previousVersion = environment.currentVersionId ? readVersion(environment.currentVersionId) : undefined;

  if (version.status === 'verified' && environment.currentVersionId === version.id) {
    await ensureDeploymentReady(environment.name, environment.namespace || 'default');
    updateEnvironment(environment.id, { status: 'ready', desiredVersionId: undefined });
    return { environment: readEnvironment(environment.id), version };
  }

  updateEnvironment(environment.id, { status: 'updating', desiredVersionId: version.id });
  recordVersionConfig(version.id, input.config);

  try {
    if (!previousVersion) {
      const manifest = buildStableManifest(environment, version, input.config);
      const result = await applyManifest(environment, version, input.config, input.user, manifest);
      recordAppliedResources(version.id, result.applied);
      await ensureDeploymentReady(environment.name, environment.namespace || 'default');
      recordDeployed(version.id);
      const verify = await verifyUatVersion(environment, version, input.config, undefined);
      if (!verify.passed) {
        return handleVerificationFailure(environment, version, undefined, verify, input.user);
      }
      return promoteToVerified(environment, version, input.config, input.user, false);
    }

    const fullCandidateManifest = buildCandidateManifest(environment, version, input.config);
    let candidateManifest = fullCandidateManifest;
    // A verified version's candidate was removed when it was promoted, so what its
    // record lists as applied no longer exists: a return to that version applies
    // the whole candidate again. A candidate still in progress keeps its record,
    // which is how an interrupted apply resumes with what is left.
    const previousApplied = (version.status === 'verified' ? [] : version.target?.applied || []) as Array<{
      kind: string;
      namespace: string;
      name: string;
      action: 'created' | 'updated';
    }>;
    if (previousApplied.length > 0) {
      candidateManifest = remainingManifest(candidateManifest, previousApplied);
    }
    const result = await applyManifest(environment, version, input.config, input.user, candidateManifest);
    recordAppliedResources(version.id, result.applied);
    await ensureDeploymentReady(`${environment.name}-candidate`, environment.namespace || 'default');
    recordDeployed(version.id);
    const verify = await verifyUatVersion(environment, version, input.config, previousVersion, undefined, true);
    if (!verify.passed) {
      return handleVerificationFailure(environment, version, previousVersion, verify, input.user);
    }
    return promoteToVerified(environment, version, input.config, input.user, true);
  } catch (error) {
    await removeCandidateDeployment(environment);
    if (previousVersion) {
      updateEnvironment(environment.id, { status: 'degraded', desiredVersionId: undefined });
      emitDegraded(environment, version, previousVersion, input.user, error instanceof Error ? error.message : 'unknown');
    } else {
      updateEnvironment(environment.id, { status: 'blocked', desiredVersionId: undefined });
    }
    throw error;
  }
}

function systemActor(environment: ApplicationEnvironment): AuthUser {
  return store.getUserById(environment.createdBy || '') || {
    id: '1',
    name: '系统',
    email: 'system@teamwork.local',
    role: 'admin',
    sessionVersion: 0,
  };
}

export async function restartEnvironment(environmentId: string): Promise<ApplicationEnvironment> {
  const environment = readEnvironment(environmentId);
  const wasRecovering = environment.status !== 'ready';
  const version = latestVerifiedVersion(environmentId);
  if (!version) {
    throw new Error(`No verified version for environment ${environmentId}`);
  }
  const config = extractVersionConfig(version);
  if (!config) {
    throw new Error(`Missing stored config for version ${version.id}`);
  }
  const deployment = await workload(environment.name, environment.namespace);
  if (deployment && deployment.status !== 'stopped') {
    await k8sService.restartDeployment(deployment.id);
  } else {
    const user = systemActor(environment);
    const manifest = buildStableManifest(environment, version, config);
    await applyManifest(environment, version, config, user, manifest);
    await ensureDeploymentReady(environment.name, environment.namespace || 'default');
    const verify = await verifyUatVersion(environment, version, config, undefined);
    if (!verify.passed) {
      updateEnvironment(environment.id, { status: 'blocked' });
      throw new Error(`Restart verification failed for environment ${environmentId}`);
    }
  }
  updateEnvironment(environment.id, { status: 'ready', desiredVersionId: undefined });
  if (wasRecovering) {
    emitRecovered(environment, version, systemActor(environment));
  }
  return readEnvironment(environmentId);
}

async function stopDeploymentByName(name: string, namespace: string): Promise<void> {
  const deployment = await workload(name, namespace);
  if (deployment) {
    await k8sService.stopDeployment(deployment.id);
  }
}

export async function stopEnvironment(environmentId: string): Promise<ApplicationEnvironment> {
  const environment = readEnvironment(environmentId);
  const namespace = environment.namespace || 'default';
  await stopDeploymentByName(environment.name, namespace);
  await stopDeploymentByName(`${environment.name}-candidate`, namespace);
  // Draining pods stay Ready (and keep serving the ingress) until their grace
  // period ends; dropping the service's endpoints cuts the address off at once.
  await k8sService.detachServiceEndpoints(environment.name, namespace);
  updateEnvironment(environmentId, {
    status: 'stopped',
    desiredVersionId: undefined,
  });
  return readEnvironment(environmentId);
}

export async function startEnvironment(environmentId: string): Promise<ApplicationEnvironment> {
  const environment = readEnvironment(environmentId);
  if (environment.status === 'ready') {
    return environment;
  }
  const version = latestVerifiedVersion(environmentId);
  if (!version) {
    throw new Error(`No verified version to start environment ${environmentId}`);
  }
  const config = extractVersionConfig(version);
  if (!config) {
    throw new Error(`Missing stored config for version ${version.id}`);
  }
  const actor = systemActor(environment);
  const manifest = buildStableManifest(environment, version, config);
  await applyManifest(environment, version, config, actor, manifest);
  const namespace = environment.namespace || 'default';
  // The manifest's selector patch merges and cannot drop the stop marker on
  // its own; without this the endpoints stay empty and start cannot verify.
  await k8sService.attachServiceEndpoints(environment.name, namespace);
  await ensureDeploymentReady(environment.name, namespace);
  const previousVersion = environment.currentVersionId && environment.currentVersionId !== version.id
    ? readVersion(environment.currentVersionId)
    : undefined;
  // The manifest apply has just restored the service selector a stop detached,
  // and the endpoints repopulate a beat later. The version being started was
  // already verified once, so a transient failure here is timing, not quality.
  let verify = await verifyUatVersion(environment, version, config, previousVersion);
  for (let attempt = 0; attempt < 3 && !verify.passed; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    verify = await verifyUatVersion(environment, version, config, previousVersion);
  }
  if (!verify.passed) {
    updateEnvironment(environment.id, { status: 'blocked' });
    throw new Error(`Start verification failed for environment ${environmentId}`);
  }
  updateEnvironment(environment.id, {
    status: 'ready',
    currentVersionId: version.id,
    desiredVersionId: undefined,
  });
  emitRecovered(environment, version, actor as AuthUser);
  return readEnvironment(environmentId);
}

export async function getEnvironmentLogs(environmentId: string): Promise<{ projectId: string; lines: string[] }> {
  const environment = readEnvironment(environmentId);
  const namespace = environment.namespace || 'default';
  const pods = await k8sService.listPods(namespace);
  const pod = pods.find((item) => item.deployment === environment.name);
  let content = '';
  if (pod) {
    const log = await k8sService.getPodLogs(namespace, pod.name, { tailLines: 200 });
    content = log.content;
  }
  return {
    projectId: environment.projectId!,
    lines: content.split('\n').filter((line) => line.length > 0).slice(0, 200),
  };
}

export function getEnvironment(id: string): ApplicationEnvironment {
  return readEnvironment(id);
}

export const applicationEnvironmentService = {
  getOrCreateUat,
  createCandidateVersion,
  applyAndVerifyVersion,
  getEnvironment,
  restartEnvironment,
  stopEnvironment,
  startEnvironment,
  getEnvironmentLogs,
};
