import request from 'supertest';
import bcrypt from 'bcryptjs';
import { store } from '../services/store';
import { reliableOperationsStore } from '../services/operations/store';
import { ReliableOperationsStore } from '../services/operations/store';
import { OperationOrchestrator, operationOrchestrator } from '../services/operations/orchestrator';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { imagePushService } from '../services/imagePush';
import { apiTokenService } from '../services/apiTokens';
import { DeliveryService, deliveryService } from '../services/delivery/service';
import { AgentDockerBuildProvider } from '../services/delivery/agentDocker';
import { workspaceService } from '../services/workspaces';
import type { BuildProvider } from '../services/delivery/types';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { handedToAgent } from './deliverySupport';
import type { AuthUser, ImagePushPrecheckReport, ImagePushTask } from '../types';
import type { UatApplicationConfig } from '../services/applicationEnvironments/manifests';
import type { Operation, DeliveryRun } from '../services/operations/types';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

function memoryPersistence(initial: string | null = null) {
  let raw = initial;
  return {
    load: () => raw,
    save: (value: string) => { raw = value; },
    readRaw: () => raw,
  };
}

function admin(): AuthUser {
  const user = store.getUserById('1')!;
  return { ...user, sessionVersion: user.sessionVersion };
}

function viewer(): AuthUser {
  const user = store.getUserById('1')!;
  return { ...user, role: 'viewer', sessionVersion: user.sessionVersion };
}

function otherUser(): AuthUser {
  return {
    id: '99',
    name: 'Other',
    email: 'other@company.com',
    role: 'developer',
    sessionVersion: 0,
  };
}

function project() {
  return store.createTeamProject({
    name: `Delivery-${Date.now()}-${Math.random()}`,
    harborProjectId: 'ai-platform',
    members: ['1'],
    namespaces: ['uat-ns'],
  });
}

function agentEnvironment(userId: string) {
  const env = store.createDevEnvironment({
    userId,
    deviceName: 'delivery-agent',
    ipAddress: '127.0.0.1',
  });
  return store.updateDevEnvironment(env.id, {
    status: 'online',
    agentCapabilities: ['image.build', 'image.push'],
  })!;
}

function uatConfig(overrides: Record<string, unknown> = {}): UatApplicationConfig {
  return {
    appName: 'app',
    port: 8080,
    replicas: 1,
    healthPath: '/health',
    protocol: 'http' as const,
    ...overrides,
  };
}

function harness() {
  const opsStore = reliableOperationsStore;
  const orchestrator = operationOrchestrator;
  const buildProvider = new AgentDockerBuildProvider(orchestrator);
  const deliveryService = new DeliveryService(opsStore, orchestrator, buildProvider);
  const dispatcher = jest.fn().mockResolvedValue(undefined);
  orchestrator.setDispatcher(dispatcher);

  return {
    opsStore,
    orchestrator,
    deliveryService,
    dispatcher,
  };
}

beforeEach(() => {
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

async function registerWorkspace(projectId: string, environmentId: string, service: DeliveryService) {
  const opsStore = (service as unknown as { operationsStore: ReliableOperationsStore }).operationsStore;
  const workspace = opsStore.update((state) => {
    const ws = {
      id: `ws-${Math.random().toString(36).slice(2)}`,
      projectId,
      environmentId,
      name: 'delivery-workspace',
      rootReference: '/host/workspace',
      defaultDockerfile: 'Dockerfile',
      createdBy: admin().id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    state.workspaces.push(ws);
    return ws;
  });
  return workspace;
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
  return orchestrator.failOperation({
    id: op.id,
    commandId: dispatched.commandId,
    error,
  });
}

async function adminLogin(): Promise<string> {
  const response = await request(testServer).post('/api/auth/login').send({ email: 'zhangsan@company.com', password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body.data.token as string;
}

async function viewerLogin(): Promise<string> {
  // Ensure a viewer user exists with a properly hashed password.
  if (!store.getUserById('viewer-1')) {
    store.createUser({
      id: 'viewer-1',
      name: 'Viewer',
      email: 'viewer@company.com',
      password: await bcrypt.hash('demo123', 10),
      role: 'viewer',
    });
  }
  const response = await request(testServer).post('/api/auth/login').send({ email: 'viewer@company.com', password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body.data.token as string;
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

describe('delivery service', () => {
  it('runs build push deploy verify and returns the stable uat URL', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    expect(created.status).toBe('building');

    await completeBuildOperation(orchestrator, created.buildOperationId!, {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });

    const afterBuild = await deliveryService.syncDelivery(created.id);
    expect(afterBuild.status).toBe('pushing');

    await waitForPushTask(afterBuild.pushTaskId!, 'succeeded');

    let afterPush = await deliveryService.syncDelivery(created.id);
    if (afterPush.status === 'pushing') {
      afterPush = await deliveryService.syncDelivery(created.id);
    }
    expect(['verifying', 'succeeded']).toContain(afterPush.status);
    expect(afterPush.versionId).toBeTruthy();

    let afterVerify = afterPush;
    if (afterVerify.status !== 'succeeded') {
      afterVerify = await deliveryService.syncDelivery(created.id);
    }
    expect(afterVerify.status).toBe('succeeded');
    expect(afterVerify.url).toMatch(/^https?:\/\//);

    const final = await deliveryService.getDelivery(created.id);
    expect(final?.status).toBe('succeeded');
    expect(final?.url).toBe(afterVerify.url);
  });

  it('replays an identical create request and rejects a conflicting idempotency key', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const first = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'deploy-v1',
    });

    const replay = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'deploy-v1',
    });
    expect(replay.id).toBe(first.id);

    await expect(deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig({ appName: 'different' }),
      user: admin(),
      idempotencyKey: 'deploy-v1',
    })).rejects.toMatchObject({ statusCode: 409 });
  });

  it('does not touch the environment when build or push fails', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });

    await failBuildOperation(orchestrator, created.buildOperationId!, {
      code: 'build_failed',
      message: 'docker build failed',
      retryable: false,
    });

    const afterBuild = await deliveryService.syncDelivery(created.id);
    expect(afterBuild.status).toBe('failed');

    const uatEnv = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
    expect(uatEnv.status).toBe('ready');
    expect(uatEnv.currentVersionId).toBeFalsy();

    const versions = reliableOperationsStore.read().environmentVersions.filter(
      (version) => version.environmentId === uatEnv.id
    );
    expect(versions).toHaveLength(0);
  });

  it('resumes from the last safe stage after backend restart without duplicate operations', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });

    await completeBuildOperation(orchestrator, created.buildOperationId!, {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });

    // Simulate a new service process reading the same persisted state.
    const restartedService = new DeliveryService();

    const beforeResume = restartedService.getDelivery(created.id)!;
    expect(beforeResume.status).toBe('building');

    const afterResume = await restartedService.syncDelivery(created.id);
    expect(afterResume.status).toBe('pushing');
    expect(afterResume.pushTaskId).toBeTruthy();

    await waitForPushTask(afterResume.pushTaskId!, 'succeeded');
    let afterPush = await restartedService.syncDelivery(created.id);
    if (afterPush.status === 'pushing') afterPush = await restartedService.syncDelivery(created.id);
    if (afterPush.status === 'verifying') afterPush = await restartedService.syncDelivery(created.id);
    expect(afterPush.status).toBe('succeeded');
  });

  it('cancel prevents later stages and retry resumes only retryable failures', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });

    const cancelled = await deliveryService.cancelDelivery(created.id, admin());
    expect(cancelled.status).toBe('cancelled');

    const buildOp = orchestrator.getOperation(created.buildOperationId!);
    expect(buildOp?.status).toBe('cancelled');

    await expect(deliveryService.retryDelivery(created.id, admin())).rejects.toMatchObject({ statusCode: 409 });

    const retryable = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'retryable-delivery',
    });

    await failBuildOperation(orchestrator, retryable.buildOperationId!, {
      code: 'agent_unreachable',
      message: 'agent unreachable',
      retryable: true,
    });

    await deliveryService.syncDelivery(retryable.id);
    const retried = await deliveryService.retryDelivery(retryable.id, admin());
    expect(retried.status).toBe('building');
    expect(retried.buildOperationId).not.toBe(retryable.buildOperationId);
  });

  // Found by the first real run: the run said only "Push precheck failed", and
  // finding which check had failed meant reading the code.
  it('a failed push precheck names the checks that failed', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const refusing = {
      runPushPrecheck: async (): Promise<ImagePushPrecheckReport> => ({
        provider: 'docker-cli',
        checkedAt: new Date().toISOString(),
        passed: false,
        checks: [
          { id: 'source-image', name: '源镜像格式', status: 'passed', detail: '源镜像: v1' },
          { id: 'target-project', name: 'Harbor 目标项目', status: 'failed', detail: '目标 Harbor 项目不存在' },
        ],
      } as ImagePushPrecheckReport),
      createTask: async (): Promise<ImagePushTask> => {
        throw new Error('no push after a failed precheck');
      },
      getTask: () => undefined,
    };
    const deliveryService = new DeliveryService(
      reliableOperationsStore,
      operationOrchestrator,
      new AgentDockerBuildProvider(operationOrchestrator),
      undefined,
      refusing as never
    );
    operationOrchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(operationOrchestrator, created.buildOperationId!, {
      sourceImage: 'v1',
      contextDigest: 'sha256:ctx',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });

    const result = await deliveryService.syncDelivery(created.id);

    expect(result.status).toBe('failed');
    expect(result.error).toMatchObject({ code: 'push_precheck_failed', retryable: false });
    expect(result.error?.message).toBe('Push precheck failed: Harbor 目标项目: 目标 Harbor 项目不存在');
  });

  // Found by the first real run: the run said only "Version verification failed",
  // while the version held the checks that had refused.
  it('a failed verification names the checks that failed', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const refusingHealth = {
      ...applicationEnvironmentService,
      applyAndVerifyVersion: async (input: Parameters<typeof applicationEnvironmentService.applyAndVerifyVersion>[0]) => {
        const result = await applicationEnvironmentService.applyAndVerifyVersion(input);
        return {
          ...result,
          version: {
            ...result.version,
            status: 'failed' as const,
            target: {
              ...result.version.target,
              verification: {
                passed: false,
                checks: [
                  { type: 'deployment' as const, name: 'uat-1a2b3c4d', status: 'passed' as const, detail: '状态 running，就绪副本 1/1' },
                  { type: 'http' as const, name: 'uat-1a2b3c4d', status: 'failed' as const, detail: 'HTTP 探测失败：connect ECONNREFUSED' },
                ],
              },
            },
          },
        };
      },
    };
    const deliveryService = new DeliveryService(
      reliableOperationsStore,
      operationOrchestrator,
      new AgentDockerBuildProvider(operationOrchestrator),
      refusingHealth as never
    );
    operationOrchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(operationOrchestrator, created.buildOperationId!, {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });
    let result = await deliveryService.syncDelivery(created.id);
    if (result.pushTaskId) await waitForPushTask(result.pushTaskId, 'succeeded');
    for (let step = 0; step < 3 && result.status !== 'succeeded' && result.status !== 'failed'; step += 1) {
      result = await deliveryService.syncDelivery(created.id);
    }

    expect(result.status).toBe('failed');
    expect(result.error).toMatchObject({ code: 'verification_failed', retryable: false });
    expect(result.error?.message).toBe('Version verification failed: uat-1a2b3c4d: HTTP 探测失败：connect ECONNREFUSED');
  });

  it('retry after a failed push starts a new push instead of stopping at the old task', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);

    // A registry that refuses the first push and accepts the next one.
    const tasks = new Map<string, ImagePushTask>();
    let pushes = 0;
    const flakyRegistry = {
      runPushPrecheck: async (): Promise<ImagePushPrecheckReport> => ({ passed: true, checks: [] } as unknown as ImagePushPrecheckReport),
      createTask: async (input: { sourceImage: string; targetProject: string; targetName: string; targetTag: string }) => {
        pushes += 1;
        const task: ImagePushTask = {
          id: `push-${pushes}`,
          provider: 'mock',
          status: pushes === 1 ? 'failed' : 'succeeded',
          sourceImage: input.sourceImage,
          targetProject: input.targetProject,
          targetName: input.targetName,
          targetTag: input.targetTag,
          targetImage: `${input.targetProject}/${input.targetName}:${input.targetTag}`,
          logs: [],
          createdBy: admin().id,
          createdAt: new Date().toISOString(),
          ...(pushes === 1 ? { error: 'registry unreachable' } : {}),
        };
        tasks.set(task.id, task);
        return task;
      },
      getTask: (id: string) => tasks.get(id),
    };
    const opsStore = reliableOperationsStore;
    const orchestrator = operationOrchestrator;
    const deliveryService = new DeliveryService(
      opsStore,
      orchestrator,
      new AgentDockerBuildProvider(orchestrator),
      undefined,
      flakyRegistry as never
    );
    orchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    const buildResult = {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    };
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult);
    expect((await deliveryService.syncDelivery(created.id)).status).toBe('pushing');
    const failed = await deliveryService.syncDelivery(created.id);
    expect(failed.status).toBe('failed');
    expect(failed.error).toEqual({ code: 'push_failed', message: 'registry unreachable', retryable: true });

    const retried = await deliveryService.retryDelivery(created.id, admin());
    expect(retried.status).toBe('building');
    await completeBuildOperation(orchestrator, retried.buildOperationId!, buildResult);

    // The new build is pushed again; nothing of the failed push is left to stop it.
    const pushing = await deliveryService.syncDelivery(created.id);
    expect(pushing.status).toBe('pushing');
    expect(pushing.pushTaskId).not.toBe(failed.pushTaskId);
    expect(pushes).toBe(2);

    let afterPush = await deliveryService.syncDelivery(created.id);
    if (afterPush.status === 'pushing') afterPush = await deliveryService.syncDelivery(created.id);
    if (afterPush.status === 'verifying') afterPush = await deliveryService.syncDelivery(created.id);
    expect(afterPush.status).toBe('succeeded');
  });

  it('rollback creates a new delivery for an already verified digest and never rolls back PVC data', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const first = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig({ persistence: { enabled: true, pvcName: 'app-data', size: '1Gi', mountPath: '/data' } }),
      user: admin(),
    });

    await completeBuildOperation(orchestrator, first.buildOperationId!, {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx1',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });
    let firstSync = await deliveryService.syncDelivery(first.id);
    expect(firstSync.status).toBe('pushing');
    await waitForPushTask(firstSync.pushTaskId!, 'succeeded');
    firstSync = await deliveryService.syncDelivery(first.id);
    if (firstSync.status === 'pushing') firstSync = await deliveryService.syncDelivery(first.id);
    if (firstSync.status === 'verifying') firstSync = await deliveryService.syncDelivery(first.id);
    expect(firstSync.status).toBe('succeeded');

    const second = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig({ persistence: { enabled: true, pvcName: 'app-data', size: '1Gi', mountPath: '/data' } }),
      user: admin(),
      idempotencyKey: 'second',
    });

    await completeBuildOperation(orchestrator, second.buildOperationId!, {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx2',
      sourceRevision: 'rev2',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });
    let secondSync = await deliveryService.syncDelivery(second.id);
    expect(secondSync.status).toBe('pushing');
    await waitForPushTask(secondSync.pushTaskId!, 'succeeded');
    secondSync = await deliveryService.syncDelivery(second.id);
    if (secondSync.status === 'pushing') secondSync = await deliveryService.syncDelivery(second.id);
    if (secondSync.status === 'verifying') secondSync = await deliveryService.syncDelivery(second.id);
    expect(secondSync.status).toBe('succeeded');

    const uatEnv = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
    expect(uatEnv.currentVersionId).toBe(secondSync.versionId);

    const rollback = await deliveryService.rollbackDelivery(first.id, admin());
    expect(rollback.status).toBe('succeeded');
    expect(rollback.versionId).toBe(firstSync.versionId);

    const rollbackEnv = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
    expect(rollbackEnv.currentVersionId).toBe(firstSync.versionId);

    // PVC should not be deleted during rollback.
    const deployments = store.getDeployments().filter((d) => d.namespace === uatEnv.namespace);
    const pvcDeployments = deployments.filter((d) => d.name === uatEnv.name);
    expect(pvcDeployments.length).toBeGreaterThan(0);
  });

  it('emits project scoped notifications and audit records for delivery success failure and rollback', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const successDelivery = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'success-delivery',
    });

    await completeBuildOperation(orchestrator, successDelivery.buildOperationId!, {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });
    let successSync = await deliveryService.syncDelivery(successDelivery.id);
    expect(successSync.status).toBe('pushing');
    await waitForPushTask(successSync.pushTaskId!, 'succeeded');
    successSync = await deliveryService.syncDelivery(successDelivery.id);
    if (successSync.status === 'pushing') successSync = await deliveryService.syncDelivery(successDelivery.id);
    if (successSync.status === 'verifying') successSync = await deliveryService.syncDelivery(successDelivery.id);
    expect(successSync.status).toBe('succeeded');

    const successNotification = store
      .getNotifications()
      .find((n) => n.projectId === p.id && n.title.includes('交付成功'));
    expect(successNotification).toBeDefined();
    expect(JSON.stringify(successNotification)).not.toContain('secret');

    const failureDelivery = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'failure-delivery',
    });

    await failBuildOperation(orchestrator, failureDelivery.buildOperationId!, {
      code: 'build_failed',
      message: 'docker build failed',
      retryable: false,
    });
    await deliveryService.syncDelivery(failureDelivery.id);

    const failureNotification = store
      .getNotifications()
      .find((n) => n.projectId === p.id && n.title.includes('交付失败'));
    expect(failureNotification).toBeDefined();

    const rollback = await deliveryService.rollbackDelivery(successDelivery.id, admin());
    expect(rollback.status).toBe('succeeded');

    const rollbackNotification = store
      .getNotifications()
      .find((n) => n.projectId === p.id && n.title.includes('回滚'));
    expect(rollbackNotification).toBeDefined();
  });

  it('prevents overlapping syncs from creating duplicate push tasks', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'overlap-delivery',
    });

    await completeBuildOperation(orchestrator, created.buildOperationId!, {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });

    const [first, second] = await Promise.all([
      deliveryService.syncDelivery(created.id),
      deliveryService.syncDelivery(created.id),
    ]);

    expect(first.status).toBe('pushing');
    expect(second.status).toBe('pushing');
    expect(first.pushTaskId).toBe(second.pushTaskId);

    const runs = reliableOperationsStore.read().deliveryRuns.filter((r) => r.id === created.id);
    expect(runs).toHaveLength(1);
  });

  it('marks blocked when push task is lost and rejects retry without side effects', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'lost-task-delivery',
    });

    await completeBuildOperation(orchestrator, created.buildOperationId!, {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });

    const pushing = await deliveryService.syncDelivery(created.id);
    expect(pushing.status).toBe('pushing');
    expect(pushing.pushTaskId).toBeTruthy();

    // Simulate a non-durable provider losing the in-memory task after restart.
    reliableOperationsStore.update((state) => {
      const run = state.deliveryRuns.find((r) => r.id === created.id)!;
      run.pushTaskId = 'missing-task-id';
      return undefined;
    });

    const blocked = await deliveryService.syncDelivery(created.id);
    expect(blocked.status).toBe('blocked');
    expect(blocked.error?.code).toBe('push_task_lost');
    expect(blocked.error?.retryable).toBe(false);

    await expect(deliveryService.retryDelivery(created.id, admin())).rejects.toMatchObject({ statusCode: 409 });

    const final = deliveryService.getDelivery(created.id)!;
    expect(final.status).toBe('blocked');
    expect(final.pushTaskId).toBe('missing-task-id');
  });

  it('marks run failed when buildProvider.start throws after persistence', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const opsStore = reliableOperationsStore;
    const orchestrator = operationOrchestrator;
    const failingProvider: BuildProvider = {
      start: async () => {
        throw new Error('provider refused to start');
      },
    };
    const deliveryService = new DeliveryService(opsStore, orchestrator, failingProvider);
    orchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));

    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'failing-provider-delivery',
    });

    expect(created.status).toBe('failed');
    expect(created.error?.code).toBe('build_start_failed');
    expect(created.error?.retryable).toBe(true);

    const persisted = reliableOperationsStore.read().deliveryRuns.find((r) => r.id === created.id);
    expect(persisted?.status).toBe('failed');
  });

  it('uses OperationOrchestrator.cancelOperation and ignores late build results', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'cancel-transition-delivery',
    });

    const cancelled = await deliveryService.cancelDelivery(created.id, admin());
    expect(cancelled.status).toBe('cancelled');

    const buildOp = orchestrator.getOperation(created.buildOperationId!);
    expect(buildOp?.status).toBe('cancelled');

    // Simulate a late agent build result arriving after cancel.
    reliableOperationsStore.update((state) => {
      const op = state.operations.find((item) => item.id === created.buildOperationId!);
      if (op) op.status = 'succeeded';
      return undefined;
    });

    const afterLateBuild = await deliveryService.syncDelivery(created.id);
    expect(afterLateBuild.status).toBe('cancelled');
  });

  it('enforces project scoping on list, get and sync', async () => {
    const p = project();
    const otherP = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'scoped-delivery',
    });

    expect(deliveryService.listDeliveries(undefined, admin())).toHaveLength(1);
    expect(deliveryService.listDeliveries(undefined, viewer())).toHaveLength(1);
    expect(deliveryService.listDeliveries(undefined, otherUser())).toHaveLength(0);

    expect(deliveryService.getDelivery(created.id, admin())).toBeDefined();
    expect(() => deliveryService.getDelivery(created.id, otherUser())).toThrow(expect.objectContaining({ statusCode: 403 }));

    await expect(deliveryService.syncDelivery(created.id, otherUser())).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('delivery routes', () => {
  it('GET /api/deliveries requires environment:read scope and filters by project', async () => {
    const adminToken = await adminLogin();
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'route-list-delivery',
    });

    const listResponse = await request(testServer)
      .get('/api/deliveries')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listResponse.status).toBe(200);
    expect(listResponse.body.data).toHaveLength(1);

    const viewerToken = await viewerLogin();
    const viewerListResponse = await request(testServer)
      .get('/api/deliveries')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(viewerListResponse.status).toBe(200);
    expect(viewerListResponse.body.data).toHaveLength(0);
  });

  it('GET /api/deliveries/:id hides cross-project IDs as 404', async () => {
    const adminToken = await adminLogin();
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'route-get-delivery',
    });

    const getResponse = await request(testServer)
      .get(`/api/deliveries/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(getResponse.status).toBe(200);
    expect(getResponse.body.data.id).toBe(created.id);

    // Admin member of a different project should not see this ID (404 not 403).
    const otherP = project();
    const scopedToken = apiTokenService.create({
      userId: admin().id,
      name: 'other-project-token',
      scopes: ['environment:read'],
      projectIds: [otherP.id],
    });
    const crossProjectResponse = await request(testServer)
      .get(`/api/deliveries/${created.id}`)
      .set('Authorization', `Bearer ${scopedToken.token}`);
    expect(crossProjectResponse.status).toBe(404);
  });

  it('does not present the code of an internal error as a refusal code', async () => {
    const adminToken = await adminLogin();
    const failure = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
    const createDelivery = jest.spyOn(deliveryService, 'createDelivery').mockRejectedValue(failure);
    try {
      const response = await request(testServer)
        .post('/api/deliveries')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ workspaceId: 'ws-any', config: uatConfig() });
      expect(response.status).toBe(500);
      expect(response.body).toEqual({ success: false, error: 'database is locked' });
    } finally {
      createDelivery.mockRestore();
    }
  });

  it('POST /api/deliveries/:id/sync requires delivery:write and project access', async () => {
    const adminToken = await adminLogin();
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
      idempotencyKey: 'route-sync-delivery',
    });

    const syncResponse = await request(testServer)
      .post(`/api/deliveries/${created.id}/sync`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(syncResponse.status).toBe(200);

    const viewerToken = await viewerLogin();
    const viewerSyncResponse = await request(testServer)
      .post(`/api/deliveries/${created.id}/sync`)
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(viewerSyncResponse.status).toBe(403);
  });
});

// Found by the real-environment smoke, on its second run over one environment: a
// return to a version that had been deployed as a candidate applied nothing. The
// record of what that version had applied still listed the candidate resources
// that were removed when it was promoted, so the whole manifest was skipped.
describe('rollback', () => {
  // Found by the real-environment smoke, when a second run tried to give the
  // project's version back: the version had been built from a workspace that was
  // revoked since, and the rollback answered "Workspace not found".
  it('returns to a version after the workspace that built it was revoked', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const first = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, first.buildOperationId!, {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });
    let delivered = await deliveryService.syncDelivery(first.id);
    if (delivered.pushTaskId) await waitForPushTask(delivered.pushTaskId, 'succeeded');
    for (let step = 0; step < 4 && delivered.status !== 'succeeded' && delivered.status !== 'failed'; step += 1) {
      delivered = await deliveryService.syncDelivery(first.id);
    }
    expect(delivered.status).toBe('succeeded');

    workspaceService.revoke(workspace.id, admin());
    // A new delivery must not start from the revoked workspace; a rollback builds nothing from it.
    await expect(deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() }))
      .rejects.toMatchObject({ statusCode: 404 });
    const rollback = await deliveryService.rollbackDelivery(first.id, admin());

    expect(rollback.status).toBe('succeeded');
    expect(rollback.rollbackOfDeliveryId).toBe(first.id);
    const uatEnv = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
    expect(uatEnv.currentVersionId).toBe(delivered.versionId);
    expect(uatEnv.status).toBe('ready');
  });

  it('returns to a version that had reached the environment as a candidate', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const deliver = async (label: string) => {
      const run = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin(), idempotencyKey: label });
      await completeBuildOperation(orchestrator, run.buildOperationId!, {
        sourceImage: 'localhost/app',
        contextDigest: `sha256:${label}`,
        sourceRevision: label,
        dockerfile: 'Dockerfile',
        builtAt: new Date().toISOString(),
        logs: ['build ok'],
      });
      let result = await deliveryService.syncDelivery(run.id);
      if (result.pushTaskId) await waitForPushTask(result.pushTaskId, 'succeeded');
      for (let step = 0; step < 4 && result.status !== 'succeeded' && result.status !== 'failed'; step += 1) {
        result = await deliveryService.syncDelivery(run.id);
      }
      expect(result.status).toBe('succeeded');
      return result;
    };

    await deliver('first');
    const second = await deliver('second');
    await deliver('third');

    const rollback = await deliveryService.rollbackDelivery(second.id, admin());

    expect(rollback.status).toBe('succeeded');
    expect(rollback.error).toBeUndefined();
    const uatEnv = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
    expect(uatEnv.currentVersionId).toBe(second.versionId);
    expect(uatEnv.status).toBe('ready');
  });
});

// Found by the real-environment smoke: the smoke delivers as a developer, and the
// first delivery failed at deploy because the manifest imported a Namespace.
describe('delivery by a developer', () => {
  it('reaches succeeded in the namespace the project already holds', async () => {
    const developer = store.getUserById('2')!;
    expect(developer.role).toBe('developer');
    const p = store.createTeamProject({
      name: `Delivery-dev-${Date.now()}-${Math.random()}`,
      harborProjectId: 'ai-platform',
      members: ['1', '2'],
      namespaces: ['uat-ns'],
    });
    const env = agentEnvironment(developer.id);
    const { deliveryService, orchestrator } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: developer });
    await completeBuildOperation(orchestrator, created.buildOperationId!, {
      sourceImage: 'localhost/app',
      contextDigest: 'sha256:ctx',
      sourceRevision: 'rev1',
      dockerfile: 'Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['build ok'],
    });

    let result = await deliveryService.syncDelivery(created.id);
    if (result.pushTaskId) await waitForPushTask(result.pushTaskId, 'succeeded');
    for (let step = 0; step < 4 && result.status !== 'succeeded' && result.status !== 'failed'; step += 1) {
      result = await deliveryService.syncDelivery(created.id);
    }

    expect(result.status).toBe('succeeded');
    expect(result.error).toBeUndefined();
  });
});

// Found by the real-environment smoke: a run created through the API stayed
// `building` forever, because nothing ever handed its build to the agent. The
// tests above could not see it: their helper dispatched the build themselves.
describe('delivery hands its build to the agent', () => {
  it('offers the build to the workspace agent as the run starts', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator, dispatcher } = harness();
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });

    const op = await handedToAgent(orchestrator, created.buildOperationId!);
    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(dispatcher.mock.calls[0][0]).toMatchObject({ id: op.id, type: 'image.build', environmentId: env.id, status: 'dispatched' });
    expect(op.status).toBe('dispatched');
    expect(created.status).toBe('building');
  });

  it('fails the run in a retryable way when the workspace agent never takes the build', async () => {
    const p = project();
    const env = agentEnvironment(admin().id);
    const { deliveryService, dispatcher } = harness();
    dispatcher.mockRejectedValue(new Error('Agent environment is offline'));
    const workspace = await registerWorkspace(p.id, env.id, deliveryService);

    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    // Every progression offers the build again; the operation allows three attempts.
    let result = await deliveryService.syncDelivery(created.id);
    for (let attempt = 0; attempt < 6 && result.status !== 'failed'; attempt += 1) {
      result = await deliveryService.syncDelivery(created.id);
    }

    expect(result.status).toBe('failed');
    expect(result.error).toMatchObject({ code: 'build_start_failed', retryable: true });
    expect(result.error?.message).toContain('Agent environment is offline');
    // A retry starts over with a new build operation.
    dispatcher.mockResolvedValue(undefined);
    const retried = await deliveryService.retryDelivery(created.id, admin());
    expect(retried.status).toBe('building');
    expect(retried.buildOperationId).not.toBe(created.buildOperationId);
  });
});
