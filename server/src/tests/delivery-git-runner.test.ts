import { store } from '../services/store';
import { reliableOperationsStore } from '../services/operations/store';
import { OperationOrchestrator, operationOrchestrator } from '../services/operations/orchestrator';
import { imagePushService } from '../services/imagePush';
import { DeliveryService } from '../services/delivery/service';
import { AgentDockerBuildProvider } from '../services/delivery/agentDocker';
import { GitBuildProvider } from '../services/delivery/gitRunner';
import { GIT_BUILD_CAPABILITY } from '../services/agentRegistry';
import type { DeliveryResult } from '../services/delivery/types';
import type { AuthUser } from '../types';
import type { UatApplicationConfig } from '../services/applicationEnvironments/manifests';
import type { Operation, DeliveryRun } from '../services/operations/types';

const RUNNER_ENVIRONMENT_ID = 'git-runner-env-1';
const ALLOWED_REPOSITORY = 'https://git.company.local/team/app.git';
const FULL_COMMIT_SHA = 'abcdef0123456789abcdef0123456789abcdef01';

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

function harness() {
  const opsStore = reliableOperationsStore;
  const orchestrator = operationOrchestrator;
  const buildProvider = new AgentDockerBuildProvider(orchestrator);
  const gitBuildProvider = new GitBuildProvider(orchestrator);
  const deliveryService = new DeliveryService(
    opsStore,
    orchestrator,
    buildProvider,
    undefined,
    undefined,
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

async function completeBuildOperation(
  orchestrator: OperationOrchestrator,
  operationId: string,
  result: Record<string, unknown>
): Promise<Operation> {
  const op = orchestrator.getOperation(operationId)!;
  const dispatched = await orchestrator.dispatchOperation(op.id);
  await orchestrator.acknowledgeOperation({ id: op.id, commandId: dispatched.commandId, accepted: true });
  await orchestrator.progressOperation({ id: op.id, commandId: dispatched.commandId });
  return orchestrator.completeOperation({
    id: op.id,
    commandId: dispatched.commandId,
    requestHash: op.requestHash,
    result,
  });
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

function expectGitFailure(run: DeliveryResult, code: string) {
  expect(run.status).toBe('failed');
  expect(run.error?.code).toBe(code);
  expect(run.error?.retryable).toBe(false);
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
    expect(created.source).toEqual({
      kind: 'git',
      repository: ALLOWED_REPOSITORY,
      commitSha: FULL_COMMIT_SHA,
      credentialRef: 'team-app-readonly',
    });
    expect(created.build).toEqual({ provider: 'git-runner', dockerfile: 'Dockerfile' });

    const operation = orchestrator.getOperation(created.buildOperationId!)!;
    expect(operation.type).toBe(GIT_BUILD_CAPABILITY);
    expect(operation.executionTarget).toBe('agent');
    expect(operation.environmentId).toBe(RUNNER_ENVIRONMENT_ID);
    expect(operation.request).toMatchObject({
      source: 'git',
      repository: ALLOWED_REPOSITORY,
      commitSha: FULL_COMMIT_SHA,
      sourceRevision: FULL_COMMIT_SHA,
      tag: 'v2',
      dockerfile: 'Dockerfile',
      credentialRef: 'team-app-readonly',
    });

    // A second allowed repository entry stays accepted; the request never carries a credential value.
    const persisted = reliableOperationsStore.read().deliveryRuns.find((run) => run.id === created.id)!;
    expect(JSON.stringify(persisted)).not.toContain('git-credential-');
    expect(persisted.source).toEqual(created.source);
  });

  it('rejects mutable branches unsupported hosts and repositories outside the allowlist', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);

    const cases: Array<{ source: Record<string, unknown>; code: string }> = [
      { source: gitSource({ commitSha: 'main' }), code: 'git_commit_sha_invalid' },
      { source: gitSource({ commitSha: 'v1.2.3' }), code: 'git_commit_sha_invalid' },
      { source: gitSource({ commitSha: FULL_COMMIT_SHA.slice(0, 12) }), code: 'git_commit_sha_invalid' },
      { source: gitSource({ commitSha: FULL_COMMIT_SHA.slice(0, 39) }), code: 'git_commit_sha_invalid' },
      { source: gitSource({ commitSha: FULL_COMMIT_SHA.toUpperCase() }), code: 'git_commit_sha_invalid' },
      { source: gitSource({ repository: 'https://git.evil.local/team/app.git' }), code: 'git_repository_not_allowed' },
      { source: gitSource({ repository: 'git@github.com:team/app.git' }), code: 'git_repository_not_allowed' },
      { source: gitSource({ repository: `${ALLOWED_REPOSITORY}/` }), code: 'git_repository_not_allowed' },
    ];

    for (const item of cases) {
      const run = await deliveryService.createDelivery({
        workspaceId: workspace.id,
        config: uatConfig(),
        user: admin(),
        source: item.source as never,
      });
      expectGitFailure(run, item.code);
    }

    // Non-retryable failures must refuse retry.
    const failed = reliableOperationsStore.read().deliveryRuns.find((run) => run.status === 'failed');
    expect(failed).toBeDefined();
    await expect(deliveryService.retryDelivery(failed!.id, admin())).rejects.toMatchObject({ statusCode: 409 });
    expect(orchestrator.listOperations().filter((op) => op.type === GIT_BUILD_CAPABILITY)).toHaveLength(0);
  });

  it('fails closed when git runner configuration is missing and leaves workspace deliveries untouched', async () => {
    const p = project();
    const env = devEnvironment(admin().id);
    const { deliveryService, orchestrator, gitBuildProvider } = harness();
    const workspace = registerWorkspace(p.id, env.id);

    delete process.env.GIT_RUNNER_ENVIRONMENT_ID;
    const noRunner = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      source: gitSource(),
    });
    expectGitFailure(noRunner, 'git_runner_unconfigured');

    process.env.GIT_RUNNER_ENVIRONMENT_ID = RUNNER_ENVIRONMENT_ID;
    delete process.env.GIT_REPOSITORY_ALLOWLIST;
    const noAllowlist = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      source: gitSource(),
    });
    expectGitFailure(noAllowlist, 'git_runner_unconfigured');

    // Provider rejects runs without a git source instead of guessing a build.
    await expect(gitBuildProvider.start(
      { id: 'run-1' } as DeliveryRun,
      workspace as never,
      admin()
    )).rejects.toMatchObject({ code: 'git_source_invalid' });

    // Workspace deliveries continue to work without any git runner configuration.
    process.env.GIT_REPOSITORY_ALLOWLIST = ALLOWED_REPOSITORY;
    const workspaceRun = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    expect(workspaceRun.status).toBe('building');
    expect(workspaceRun.source).toBeUndefined();
    expect(orchestrator.getOperation(workspaceRun.buildOperationId!)?.type).toBe('image.build');
    expect(orchestrator.getOperation(workspaceRun.buildOperationId!)?.environmentId).toBe(env.id);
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
