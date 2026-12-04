import { createHash } from 'crypto';
import request from 'supertest';
import { store } from '../services/store';
import { reliableOperationsStore } from '../services/operations/store';
import { OperationOrchestrator, operationOrchestrator } from '../services/operations/orchestrator';
import { imagePushService } from '../services/imagePush';
import { DeliveryService } from '../services/delivery/service';
import { AgentDockerBuildProvider } from '../services/delivery/agentDocker';
import {
  GIT_CREDENTIAL_REF_PATTERN,
  GIT_COMMIT_SHA_PATTERN,
  GitBuildProvider,
  isGitBuildTarget,
  isGitDockerfilePath,
} from '../services/delivery/gitRunner';
import {
  GIT_CREDENTIAL_REF_PATTERN as AGENT_CREDENTIAL_REF_PATTERN,
  GIT_COMMIT_SHA_PATTERN as AGENT_COMMIT_SHA_PATTERN,
  isGitBuildTarget as agentBuildTarget,
  isGitDockerfilePath as agentDockerfilePath,
} from '../../../tools/agent-protocol.mjs';
import { GIT_BUILD_CAPABILITY } from '../services/agentRegistry';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { handedToAgent } from './deliverySupport';
import type { BuildProvider } from '../services/delivery/types';
import type { AuthUser } from '../types';
import type { UatApplicationConfig } from '../services/applicationEnvironments/manifests';
import type { Operation, DeliveryRun } from '../services/operations/types';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

const RUNNER_ENVIRONMENT_ID = 'git-runner-env-1';
const ALLOWED_REPOSITORY = 'https://git.company.local/team/app.git';
const FULL_COMMIT_SHA = 'abcdef0123456789abcdef0123456789abcdef01';
const PASTED_CREDENTIAL = 'https://builder:token123@git.company.local';

function admin(): AuthUser {
  const user = store.getUserById('1')!;
  return { ...user, sessionVersion: user.sessionVersion };
}

function project() {
  return store.createTeamProject({
    name: `GitDelivery-${Date.now()}-${Math.random()}`,
    harborProjectId: 'ai-platform',
    members: ['1'],
    namespaces: ['uat-ns'],
  });
}

function devEnvironment(userId: string) {
  const env = store.createDevEnvironment({
    userId,
    deviceName: 'workspace-agent',
    ipAddress: '127.0.0.1',
  });
  return store.updateDevEnvironment(env.id, {
    status: 'online',
    agentCapabilities: ['image.build', 'image.push'],
  })!;
}

function uatConfig(): UatApplicationConfig {
  return {
    appName: 'app',
    port: 8080,
    replicas: 1,
    healthPath: '/health',
    protocol: 'http' as const,
  };
}

/** A push service that records every task it is asked to create and then behaves like the real one. */
function recordingPushService(created: unknown[]) {
  return {
    runPushPrecheck: (input: Parameters<typeof imagePushService.runPushPrecheck>[0]) => imagePushService.runPushPrecheck(input),
    createTask: (input: Parameters<typeof imagePushService.createTask>[0]) => {
      created.push(input);
      return imagePushService.createTask(input);
    },
    getTask: (id: string) => imagePushService.getTask(id),
  };
}

function harness(
  options: { buildProvider?: BuildProvider; pushService?: Pick<typeof imagePushService, 'runPushPrecheck' | 'createTask' | 'getTask'> } = {}
) {
  const opsStore = reliableOperationsStore;
  const orchestrator = operationOrchestrator;
  const buildProvider = options.buildProvider || new AgentDockerBuildProvider(orchestrator);
  const gitBuildProvider = new GitBuildProvider(orchestrator);
  const deliveryService = new DeliveryService(
    opsStore,
    orchestrator,
    buildProvider,
    undefined,
    options.pushService,
    gitBuildProvider
  );
  const dispatcher = jest.fn().mockResolvedValue(undefined);
  orchestrator.setDispatcher(dispatcher);
  return { opsStore, orchestrator, deliveryService, dispatcher, gitBuildProvider };
}

function registerWorkspace(projectId: string, environmentId: string) {
  return reliableOperationsStore.update((state) => {
    const ws = {
      id: `ws-${Math.random().toString(36).slice(2)}`,
      projectId,
      environmentId,
      name: 'git-delivery-workspace',
      rootReference: '/host/workspace',
      defaultDockerfile: 'Dockerfile',
      createdBy: admin().id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    state.workspaces.push(ws);
    return ws;
  });
}

function gitSource(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'git' as const,
    repository: ALLOWED_REPOSITORY,
    commitSha: FULL_COMMIT_SHA,
    ...overrides,
  };
}

/** Everything a rejected delivery must leave untouched. */
function persistedState() {
  const state = reliableOperationsStore.read();
  return {
    runs: state.deliveryRuns.length,
    idempotencyRecords: state.idempotencyRecords.length,
    operations: state.operations.length,
    notifications: store.getNotifications().length,
  };
}

function failureNotifications(runId: string): number {
  return store.getNotifications().filter((item) => item.targetResourceId === runId).length;
}

async function expectGitRejection(promise: Promise<unknown>, code: string, statusCode: number) {
  await expect(promise).rejects.toMatchObject({ code, statusCode, retryable: false });
}

async function completeBuildOperation(
  orchestrator: OperationOrchestrator,
  operationId: string,
  result: Record<string, unknown>
): Promise<Operation> {
  const op = orchestrator.getOperation(operationId)!;
  const dispatched = await handedToAgent(orchestrator, op.id);
  await orchestrator.acknowledgeOperation({ id: op.id, commandId: dispatched.commandId, accepted: true });
  await orchestrator.progressOperation({ id: op.id, commandId: dispatched.commandId });
  return orchestrator.completeOperation({
    id: op.id,
    commandId: dispatched.commandId,
    requestHash: op.requestHash,
    result,
  });
}

async function failBuildOperation(
  orchestrator: OperationOrchestrator,
  operationId: string,
  error: { code: string; message: string; retryable: boolean }
): Promise<Operation> {
  const op = orchestrator.getOperation(operationId)!;
  const dispatched = await handedToAgent(orchestrator, op.id);
  await orchestrator.acknowledgeOperation({ id: op.id, commandId: dispatched.commandId, accepted: true });
  await orchestrator.progressOperation({ id: op.id, commandId: dispatched.commandId });
  return orchestrator.failOperation({ id: op.id, commandId: dispatched.commandId, error });
}

async function waitForPushTask(taskId: string, status: 'succeeded' | 'failed', timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const task = imagePushService.getTask(taskId);
    if (task?.status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Push task ${taskId} did not reach ${status}`);
}

/**
 * The idempotency request hash of a workspace delivery as computed before git
 * sources existed: stable serialization over `{ workspaceId, config, tag }`.
 * It must keep matching, or an old idempotency key would turn into a false 409.
 */
function legacyWorkspaceRequestHash(input: Record<string, unknown>): string {
  const stable = (value: unknown): string => {
    if (Array.isArray(value)) return JSON.stringify(value.map(stable));
    if (value && typeof value === 'object') {
      return JSON.stringify(Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, item]) => [key, stable(item)])
      ));
    }
    return JSON.stringify(value);
  };
  return createHash('sha256').update(stable(input)).digest('hex');
}

async function adminLogin(): Promise<string> {
  const response = await request(testServer).post('/api/auth/login').send({ email: 'zhangsan@company.com', password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body.data.token as string;
}

beforeEach(() => {
  process.env.GIT_RUNNER_ENVIRONMENT_ID = RUNNER_ENVIRONMENT_ID;
  process.env.GIT_REPOSITORY_ALLOWLIST = ALLOWED_REPOSITORY;
  reliableOperationsStore.update((state) => {
    state.operations = [];
    state.deliveryRuns = [];
    state.workspaces = [];
    state.applicationEnvironments = [];
    state.environmentVersions = [];
    state.idempotencyRecords = [];
    return undefined;
  });
});

afterEach(() => {
  delete process.env.GIT_RUNNER_ENVIRONMENT_ID;
  delete process.env.GIT_REPOSITORY_ALLOWLIST;
});

describe('git-runner build provider', () => {
  it('builds only an allowed repository at a full forty character commit sha', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      tag: 'v2',
      source: gitSource({ credentialRef: 'team-app-readonly' }),
    });

    expect(created.status).toBe('building');
    // The response names the repository and the commit, never the credential store entry.
    expect(created.source).toEqual({ kind: 'git', repository: ALLOWED_REPOSITORY, commitSha: FULL_COMMIT_SHA });
    expect(created.build).toEqual({ provider: 'git-runner', dockerfile: 'Dockerfile' });

    const operation = orchestrator.getOperation(created.buildOperationId!)!;
    expect(operation.type).toBe(GIT_BUILD_CAPABILITY);
    expect(operation.executionTarget).toBe('agent');
    expect(operation.environmentId).toBe(RUNNER_ENVIRONMENT_ID);
    expect(operation.request).toEqual({
      source: 'git',
      repository: ALLOWED_REPOSITORY,
      commitSha: FULL_COMMIT_SHA,
      sourceRevision: FULL_COMMIT_SHA,
      tag: 'v2',
      dockerfile: 'Dockerfile',
      credentialRef: 'team-app-readonly',
    });

    // The request carries the credential's store name and nothing that could be its value.
    const persisted = reliableOperationsStore.read().deliveryRuns.find((run) => run.id === created.id)!;
    expect(JSON.stringify(persisted)).not.toMatch(/token123|builder@/);
    expect(persisted.source).toEqual({
      kind: 'git',
      repository: ALLOWED_REPOSITORY,
      commitSha: FULL_COMMIT_SHA,
      credentialRef: 'team-app-readonly',
    });
    expect(JSON.stringify(created)).not.toContain('team-app-readonly');

    // A nested Dockerfile and a build stage travel to the runner unchanged.
    const nested = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      source: gitSource({ dockerfile: 'docker/app/Dockerfile', target: 'runtime' }),
    });
    expect(orchestrator.getOperation(nested.buildOperationId!)?.request).toMatchObject({
      dockerfile: 'docker/app/Dockerfile',
      target: 'runtime',
    });
    expect(nested.build).toEqual({ provider: 'git-runner', dockerfile: 'docker/app/Dockerfile', target: 'runtime' });
  });

  it('rejects mutable branches unsupported hosts and repositories outside the allowlist', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const { deliveryService } = harness();
    const workspace = registerWorkspace(p.id, env.id);
    const before = persistedState();

    const cases: Array<{ source: Record<string, unknown>; code: string; statusCode: number }> = [
      { source: gitSource({ commitSha: 'main' }), code: 'git_commit_sha_invalid', statusCode: 400 },
      { source: gitSource({ commitSha: 'v1.2.3' }), code: 'git_commit_sha_invalid', statusCode: 400 },
      { source: gitSource({ commitSha: FULL_COMMIT_SHA.slice(0, 12) }), code: 'git_commit_sha_invalid', statusCode: 400 },
      { source: gitSource({ commitSha: `${FULL_COMMIT_SHA}0` }), code: 'git_commit_sha_invalid', statusCode: 400 },
      { source: gitSource({ commitSha: `${FULL_COMMIT_SHA.slice(0, 39)}g` }), code: 'git_commit_sha_invalid', statusCode: 400 },
      { source: gitSource({ commitSha: FULL_COMMIT_SHA.toUpperCase() }), code: 'git_commit_sha_invalid', statusCode: 400 },
      { source: gitSource({ commitSha: `--output=${FULL_COMMIT_SHA}` }), code: 'git_commit_sha_invalid', statusCode: 400 },
      { source: gitSource({ repository: 'https://git.evil.local/team/app.git' }), code: 'git_repository_not_allowed', statusCode: 403 },
      { source: gitSource({ repository: 'git@github.com:team/app.git' }), code: 'git_repository_not_allowed', statusCode: 403 },
      { source: gitSource({ repository: `file:///srv/git/app.git` }), code: 'git_repository_not_allowed', statusCode: 403 },
      { source: gitSource({ repository: `${ALLOWED_REPOSITORY}/` }), code: 'git_repository_not_allowed', statusCode: 403 },
      { source: gitSource({ repository: ALLOWED_REPOSITORY.toUpperCase() }), code: 'git_repository_not_allowed', statusCode: 403 },
    ];

    for (const item of cases) {
      await expectGitRejection(
        deliveryService.createDelivery({
          workspaceId: workspace.id,
          config: uatConfig(),
          user: admin(),
          idempotencyKey: `rejected-${item.code}-${persistedState().runs}`,
          source: item.source as never,
        }),
        item.code,
        item.statusCode
      );
    }

    // A rejected request leaves no run, no operation, no idempotency record and no notification.
    expect(persistedState()).toEqual(before);
  });

  it('validates credentialRef dockerfile and target before persisting a git delivery', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const { deliveryService } = harness();
    const workspace = registerWorkspace(p.id, env.id);
    const before = persistedState();

    const cases: unknown[] = [
      gitSource({ credentialRef: PASTED_CREDENTIAL }),
      gitSource({ credentialRef: '../secrets' }),
      gitSource({ credentialRef: 'team app' }),
      gitSource({ credentialRef: 42 }),
      gitSource({ dockerfile: '/etc/passwd' }),
      gitSource({ dockerfile: '../Dockerfile' }),
      gitSource({ dockerfile: 'docker/../../Dockerfile' }),
      gitSource({ dockerfile: 'docker\\Dockerfile' }),
      gitSource({ dockerfile: '' }),
      gitSource({ target: '--help' }),
      gitSource({ target: 'builder --no-cache' }),
      gitSource({ target: '' }),
      gitSource({ target: 42 }),
      { kind: 'git' },
      { kind: 'git', repository: '', commitSha: FULL_COMMIT_SHA },
      { kind: 'git', repository: 42, commitSha: FULL_COMMIT_SHA },
      { kind: 'svn', repository: ALLOWED_REPOSITORY, commitSha: FULL_COMMIT_SHA },
      { repository: ALLOWED_REPOSITORY, commitSha: FULL_COMMIT_SHA },
      'https://git.company.local/team/app.git',
    ];

    for (const [index, source] of cases.entries()) {
      const rejection: unknown = await deliveryService.createDelivery({
        workspaceId: workspace.id,
        config: uatConfig(),
        user: admin(),
        idempotencyKey: `malformed-${index}`,
        source: source as never,
      }).catch((error: unknown) => error);
      expect(rejection).toMatchObject({ code: 'git_source_invalid', statusCode: 400, retryable: false });
      // A value rejected here is never repeated in the error.
      expect(String(rejection)).not.toContain('token123');
      expect(JSON.stringify(rejection)).not.toContain('token123');
    }

    expect(persistedState()).toEqual(before);
  });

  it('fails closed when git runner configuration is missing and leaves workspace deliveries untouched', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const { deliveryService, orchestrator, gitBuildProvider } = harness();
    const workspace = registerWorkspace(p.id, env.id);
    const before = persistedState();
    const gitDelivery = () => deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      source: gitSource(),
    });

    delete process.env.GIT_RUNNER_ENVIRONMENT_ID;
    delete process.env.GIT_REPOSITORY_ALLOWLIST;
    await expectGitRejection(gitDelivery(), 'git_runner_unconfigured', 503);

    // An allowlist without a runner, and a runner without an allowlist, are both unconfigured.
    process.env.GIT_REPOSITORY_ALLOWLIST = ALLOWED_REPOSITORY;
    await expectGitRejection(gitDelivery(), 'git_runner_unconfigured', 503);
    delete process.env.GIT_REPOSITORY_ALLOWLIST;
    process.env.GIT_RUNNER_ENVIRONMENT_ID = RUNNER_ENVIRONMENT_ID;
    await expectGitRejection(gitDelivery(), 'git_runner_unconfigured', 503);
    expect(persistedState()).toEqual(before);

    // The provider rejects runs without a git source instead of guessing a build.
    await expect(gitBuildProvider.start(
      { id: 'run-1' } as DeliveryRun,
      workspace as never,
      admin()
    )).rejects.toMatchObject({ code: 'git_source_invalid', statusCode: 400 });

    // Workspace deliveries continue to work without any git runner configuration.
    delete process.env.GIT_RUNNER_ENVIRONMENT_ID;
    const workspaceRun = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    expect(workspaceRun.status).toBe('building');
    expect(workspaceRun.source).toEqual({
      kind: 'workspace',
      workspaceId: workspace.id,
      workspaceName: 'git-delivery-workspace',
    });
    const buildOperation = orchestrator.getOperation(workspaceRun.buildOperationId!);
    expect(buildOperation?.type).toBe('image.build');
    expect(buildOperation?.environmentId).toBe(env.id);
  });

  it('persists a workspace run with its source and build and keeps replays of earlier requests working', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const { deliveryService } = harness();
    const workspace = registerWorkspace(p.id, env.id);
    const config = uatConfig();

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config,
      user: admin(),
      tag: 'v1',
      idempotencyKey: 'workspace-shape',
    });
    expect(created.source).toEqual({ kind: 'workspace', workspaceId: workspace.id, workspaceName: 'git-delivery-workspace' });
    expect(created.build).toEqual({ provider: 'agent-docker', dockerfile: 'Dockerfile' });

    // A run created before runs carried source and build, together with the
    // idempotency record of that era.
    const now = new Date().toISOString();
    const legacyRun: DeliveryRun = {
      id: 'legacy-run',
      workspaceId: workspace.id,
      environmentId: env.id,
      versionId: '',
      projectId: p.id,
      status: 'succeeded',
      stage: 'complete',
      requestHash: legacyWorkspaceRequestHash({ workspaceId: workspace.id, config, tag: 'v2' }),
      createdBy: admin().id,
      createdAt: now,
      updatedAt: now,
      tag: 'v2',
    };
    reliableOperationsStore.update((state) => {
      state.deliveryRuns.push(legacyRun);
      state.idempotencyRecords.push({
        scope: `delivery:${p.id}`,
        key: 'legacy-key',
        requestHash: legacyRun.requestHash,
        deliveryRunId: legacyRun.id,
        createdAt: now,
      });
    });

    // The same request replays against that earlier record instead of colliding.
    const replayed = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config,
      user: admin(),
      tag: 'v2',
      idempotencyKey: 'legacy-key',
    });
    expect(replayed.id).toBe('legacy-run');
    // A run recorded before sources existed is shown without one, not with an invented one.
    expect(replayed.source).toBeUndefined();
    expect(reliableOperationsStore.read().deliveryRuns).toHaveLength(2);
  });

  it('rejects the same idempotency key when the git build inputs differ', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const { deliveryService } = harness();
    const workspace = registerWorkspace(p.id, env.id);
    const create = (source: Record<string, unknown>) => deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'git-build-shape',
      source: source as never,
    });

    const first = await create(gitSource({ dockerfile: 'docker/app/Dockerfile' }));
    const before = persistedState();

    await expect(create(gitSource({ dockerfile: 'Dockerfile' }))).rejects.toMatchObject({ statusCode: 409 });
    await expect(create(gitSource({ dockerfile: 'docker/app/Dockerfile', target: 'runtime' }))).rejects.toMatchObject({ statusCode: 409 });
    await expect(create(gitSource({ dockerfile: 'docker/app/Dockerfile', credentialRef: 'team-app' }))).rejects.toMatchObject({ statusCode: 409 });
    expect(persistedState()).toEqual(before);

    // The identical request is still replayed.
    const replay = await create(gitSource({ dockerfile: 'docker/app/Dockerfile' }));
    expect(replay.id).toBe(first.id);
  });

  it('pushes a git build from the runner environment and a workspace build from the workspace environment', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    // The runner is its own machine: the image it builds exists only there.
    const runner = devEnvironment(admin().id);
    process.env.GIT_RUNNER_ENVIRONMENT_ID = runner.id;
    const created: unknown[] = [];
    const { deliveryService, orchestrator } = harness({ pushService: recordingPushService(created) });
    const workspace = registerWorkspace(p.id, env.id);

    const workspaceRun = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    const gitRun = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      source: gitSource(),
    });
    await completeBuildOperation(orchestrator, workspaceRun.buildOperationId!, { sourceImage: 'app:workspace' });
    await completeBuildOperation(orchestrator, gitRun.buildOperationId!, { sourceImage: 'app:git' });

    await deliveryService.syncDelivery(workspaceRun.id);
    await deliveryService.syncDelivery(gitRun.id);

    expect(created).toEqual([
      expect.objectContaining({ sourceImage: 'app:workspace', environmentId: env.id }),
      expect.objectContaining({ sourceImage: 'app:git', environmentId: runner.id }),
    ]);
  });

  it('retry reports a failed build start without throwing or repeating the failure', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const workspace = registerWorkspace(p.id, env.id);
    let starts = 0;
    const providerThatRefusesTheRetry: BuildProvider = {
      start: async (run, ws, user) => {
        starts += 1;
        if (starts > 1) throw new Error('runner refused the build');
        return new AgentDockerBuildProvider(operationOrchestrator).start(run, ws, user);
      },
    };
    const { deliveryService, orchestrator } = harness({ buildProvider: providerThatRefusesTheRetry });

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    await failBuildOperation(orchestrator, created.buildOperationId!, {
      code: 'build_failed',
      message: 'agent offline',
      retryable: true,
    });
    const failed = await deliveryService.syncDelivery(created.id);
    expect(failed.status).toBe('failed');
    const notificationsBefore = failureNotifications(created.id);

    const retried = await deliveryService.retryDelivery(created.id, admin());

    expect(retried.status).toBe('failed');
    expect(retried.error).toEqual({ code: 'build_start_failed', message: 'runner refused the build', retryable: true });
    expect(starts).toBe(2);
    expect(failureNotifications(created.id)).toBe(notificationsBefore + 1);

    // A later sync of the terminal run neither throws nor notifies again.
    await deliveryService.syncDelivery(created.id);
    expect(failureNotifications(created.id)).toBe(notificationsBefore + 1);
  });

  it('retry re-checks git policy before touching the run', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      source: gitSource(),
    });
    await failBuildOperation(orchestrator, created.buildOperationId!, {
      code: 'git_clone_failed',
      message: 'clone timed out',
      retryable: true,
    });
    const failed = await deliveryService.syncDelivery(created.id);
    expect(failed.status).toBe('failed');

    // The runner is switched off between the failed attempt and its retry.
    delete process.env.GIT_RUNNER_ENVIRONMENT_ID;
    await expectGitRejection(deliveryService.retryDelivery(created.id, admin()), 'git_runner_unconfigured', 503);

    const after = reliableOperationsStore.read().deliveryRuns.find((run) => run.id === created.id)!;
    expect(after.status).toBe('failed');
    expect(after.error).toEqual({ code: 'git_clone_failed', message: 'clone timed out', retryable: true });
    expect(orchestrator.listOperations().filter((op) => op.type === GIT_BUILD_CAPABILITY)).toHaveLength(1);
  });

  it('git and agent builds produce the same BuildResult and downstream delivery state', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);

    const agentRun = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'parity-agent',
    });
    const gitRun = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'parity-git',
      source: gitSource(),
    });

    const buildResult = (sourceRevision: string) => ({
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx',
      sourceRevision,
      dockerfile: '/build/Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });

    const agentOperation = await completeBuildOperation(
      orchestrator, agentRun.buildOperationId!, buildResult('rev1')
    );
    const gitOperation = await completeBuildOperation(
      orchestrator, gitRun.buildOperationId!, buildResult(FULL_COMMIT_SHA)
    );

    expect(Object.keys(gitOperation.result!).sort()).toEqual(Object.keys(agentOperation.result!).sort());
    expect(gitOperation.result?.sourceRevision).toBe(FULL_COMMIT_SHA);

    const agentPushing = await deliveryService.syncDelivery(agentRun.id);
    const gitPushing = await deliveryService.syncDelivery(gitRun.id);
    expect(agentPushing.status).toBe('pushing');
    expect(gitPushing.status).toBe('pushing');
    expect(agentPushing.pushTaskId).toBeTruthy();
    expect(gitPushing.pushTaskId).toBeTruthy();

    await Promise.all([
      waitForPushTask(agentPushing.pushTaskId!, 'succeeded'),
      waitForPushTask(gitPushing.pushTaskId!, 'succeeded'),
    ]);

    let agentFinal = await deliveryService.syncDelivery(agentRun.id);
    let gitFinal = await deliveryService.syncDelivery(gitRun.id);
    if (agentFinal.status === 'pushing') agentFinal = await deliveryService.syncDelivery(agentRun.id);
    if (gitFinal.status === 'pushing') gitFinal = await deliveryService.syncDelivery(gitRun.id);
    expect(agentFinal.status).toBe('succeeded');
    expect(gitFinal.status).toBe('succeeded');

    expect(gitFinal.environmentId).toBe(agentFinal.environmentId);
    expect(gitFinal.url).toBe(agentFinal.url);

    const gitVersion = reliableOperationsStore.read().environmentVersions.find(
      (version) => version.deliveryId === gitRun.id
    );
    expect(gitVersion?.sourceRevision).toBe(FULL_COMMIT_SHA);
  });
});

describe('delivery API git source errors', () => {
  it('answers a rejected git delivery with its code and creates nothing', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const workspace = registerWorkspace(p.id, env.id);
    const token = await adminLogin();
    const before = persistedState();
    const create = (source: Record<string, unknown>) => request(testServer)
      .post('/api/deliveries')
      .set('Authorization', `Bearer ${token}`)
      .send({ workspaceId: workspace.id, config: uatConfig(), source });

    const notAllowed = await create(gitSource({ repository: 'https://git.evil.local/team/app.git' }));
    expect(notAllowed.status).toBe(403);
    expect(notAllowed.body).toMatchObject({ success: false, code: 'git_repository_not_allowed', retryable: false });
    expect(typeof notAllowed.body.error).toBe('string');

    const malformed = await create(gitSource({ credentialRef: PASTED_CREDENTIAL }));
    expect(malformed.status).toBe(400);
    expect(malformed.body).toMatchObject({ success: false, code: 'git_source_invalid', retryable: false });
    expect(JSON.stringify(malformed.body)).not.toContain('token123');

    delete process.env.GIT_RUNNER_ENVIRONMENT_ID;
    const unconfigured = await create(gitSource());
    expect(unconfigured.status).toBe(503);
    expect(unconfigured.body).toMatchObject({ success: false, code: 'git_runner_unconfigured', retryable: false });

    expect(persistedState()).toEqual(before);
  });
});

describe('git build input rules', () => {
  // Server code cannot import the runner agent's ES module, so it keeps a copy
  // of the same rules. One table run over both copies is what keeps them equal.
  it('applies the same commit SHA credentialRef dockerfile and target rules as the runner agent', () => {
    const accepts = (rule: (value: unknown) => boolean) => (value: unknown) => rule(value);
    const credentialRef = (pattern: RegExp) => (value: unknown) => typeof value === 'string' && pattern.test(value);
    const notStrings = [42, null, undefined, {}, [], true];

    const tables: Array<{ name: string; server: (value: unknown) => boolean; agent: (value: unknown) => boolean; values: unknown[] }> = [
      {
        name: 'commit SHA',
        server: accepts((value) => typeof value === 'string' && GIT_COMMIT_SHA_PATTERN.test(value)),
        agent: accepts((value) => typeof value === 'string' && AGENT_COMMIT_SHA_PATTERN.test(value)),
        values: [
          FULL_COMMIT_SHA,
          `${FULL_COMMIT_SHA}0`,
          FULL_COMMIT_SHA.slice(0, 12),
          FULL_COMMIT_SHA.toUpperCase(),
          'main',
          ` ${FULL_COMMIT_SHA}`,
          'g'.repeat(40),
          '',
          ...notStrings,
        ],
      },
      {
        name: 'credentialRef',
        server: accepts(credentialRef(GIT_CREDENTIAL_REF_PATTERN)),
        agent: accepts(credentialRef(AGENT_CREDENTIAL_REF_PATTERN)),
        values: [
          'team-app',
          'team_app.v2',
          'a',
          'A1',
          '-leading',
          '_leading',
          'team app',
          'team/app',
          PASTED_CREDENTIAL,
          '../secrets',
          '',
          'x'.repeat(256),
          ...notStrings,
        ],
      },
      {
        name: 'dockerfile',
        server: accepts(isGitDockerfilePath),
        agent: accepts(agentDockerfilePath),
        values: [
          'Dockerfile',
          'docker/app/Dockerfile',
          'a/b/c/Dockerfile.d',
          'Dockerfile.prod',
          '',
          '/etc/passwd',
          '../Dockerfile',
          'docker/../../Dockerfile',
          'docker\\Dockerfile',
          'C:\\x\\Dockerfile',
          'C:/x/Dockerfile',
          './Dockerfile',
          'docker//Dockerfile',
          'docker/./Dockerfile',
          'x'.repeat(513),
          ...notStrings,
        ],
      },
      {
        name: 'target',
        server: accepts(isGitBuildTarget),
        agent: accepts(agentBuildTarget),
        values: [
          'runtime',
          'builder',
          'stage-1',
          'a.b_c-d',
          'A',
          '--help',
          'builder stage',
          '',
          '-lead',
          '.dot',
          'x'.repeat(128),
          ...notStrings,
        ],
      },
    ];

    for (const table of tables) {
      // The first value of every table is one both sides must accept, so rules
      // that simply reject everything cannot pass.
      expect([table.server(table.values[0]), table.agent(table.values[0])]).toEqual([true, true]);
      for (const value of table.values) {
        expect([table.name, value, table.agent(value)]).toEqual([table.name, value, table.server(value)]);
      }
    }
  });
});
