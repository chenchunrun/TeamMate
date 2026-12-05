import request from 'supertest';
import { store } from '../services/store';
import { reliableOperationsStore, ReliableOperationsStore } from '../services/operations/store';
import { OperationOrchestrator, operationOrchestrator } from '../services/operations/orchestrator';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { imagePushService } from '../services/imagePush';
import { apiTokenService } from '../services/apiTokens';
import { DeliveryService } from '../services/delivery/service';
import { AgentDockerBuildProvider } from '../services/delivery/agentDocker';
import { workspaceService } from '../services/workspaces';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { handedToAgent } from './deliverySupport';
import type { BuildProvider } from '../services/delivery/types';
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

function developer(id: string): AuthUser {
  return { id, name: `Developer ${id}`, email: `dev-${id}@company.com`, role: 'developer', sessionVersion: 0 };
}

function project(members: string[]) {
  return store.createTeamProject({
    name: `Progression-${Date.now()}-${Math.random()}`,
    harborProjectId: 'ai-platform',
    members,
    namespaces: ['uat-ns'],
  });
}

function agentEnvironment(userId: string) {
  const env = store.createDevEnvironment({
    userId,
    deviceName: 'progression-agent',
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

function buildResult(logs: string[] = ['build ok']) {
  return {
    sourceImage: 'localhost/app',
    contextDigest: 'sha256:ctx',
    sourceRevision: 'rev1',
    dockerfile: 'Dockerfile',
    builtAt: new Date().toISOString(),
    logs,
  };
}

interface HarnessOptions {
  buildProvider?: BuildProvider;
  envService?: unknown;
  pushService?: unknown;
  operationsStore?: ReliableOperationsStore;
  schedule?: (id: string) => void;
}

function harness(options: HarnessOptions = {}) {
  const orchestrator = operationOrchestrator;
  orchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
  const deliveryService = new DeliveryService(
    options.operationsStore || reliableOperationsStore,
    orchestrator,
    options.buildProvider || new AgentDockerBuildProvider(orchestrator),
    options.envService as never,
    options.pushService as never
  );
  if (options.schedule) deliveryService.setProgressionScheduler(options.schedule);
  return { deliveryService, orchestrator };
}

function registerWorkspace(projectId: string, environmentId: string, target: ReliableOperationsStore = reliableOperationsStore) {
  return target.update((state) => {
    const workspace = {
      id: `ws-${Math.random().toString(36).slice(2)}`,
      projectId,
      environmentId,
      name: 'progression-workspace',
      rootReference: '/host/workspace',
      defaultDockerfile: 'Dockerfile',
      createdBy: admin().id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    state.workspaces.push(workspace);
    return workspace;
  });
}

function readRun(id: string, target: ReliableOperationsStore = reliableOperationsStore): DeliveryRun {
  return target.read().deliveryRuns.find((run) => run.id === id)!;
}

function versionsOf(deliveryId: string) {
  return reliableOperationsStore.read().environmentVersions.filter((version) => version.deliveryId === deliveryId);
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
    if (imagePushService.getTask(taskId)?.status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Push task ${taskId} did not reach ${status}`);
}

/** Runs sweeps, as the periodic timer would, until the run is terminal or the budget is spent. */
async function settle(service: DeliveryService, id: string, target: ReliableOperationsStore = reliableOperationsStore, sweeps = 6) {
  for (let i = 0; i < sweeps; i += 1) {
    await service.progressPending();
    const run = readRun(id, target);
    if (run.status === 'succeeded' || run.status === 'failed') return run;
  }
  return readRun(id, target);
}

async function until(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition was not met in time');
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

async function adminLogin(): Promise<string> {
  const response = await request(testServer).post('/api/auth/login').send({ email: 'zhangsan@company.com', password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body.data.token as string;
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

describe('delivery progression', () => {
  it('progresses from build to succeeded without an external sync call', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    expect(created.status).toBe('building');

    // A sweep while the agent is still building changes nothing.
    await deliveryService.progressPending();
    expect(readRun(created.id).status).toBe('building');

    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());
    await deliveryService.progressPending();
    const pushing = readRun(created.id);
    expect(pushing.status).toBe('pushing');

    await waitForPushTask(pushing.pushTaskId!, 'succeeded');
    const final = await settle(deliveryService, created.id);
    expect(final.status).toBe('succeeded');
    expect(deliveryService.getDelivery(created.id)?.url).toMatch(/^https?:\/\//);
  });

  it('schedules progression after a run is persisted without awaiting it', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const schedule = jest.fn();
    const { deliveryService, orchestrator } = harness({ schedule });
    const workspace = registerWorkspace(p.id, env.id);

    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledWith(created.id);
    // The response does not wait for the build.
    expect(created.status).toBe('building');

    // The scheduled progression is what hands the build to the agent; with the
    // scheduler held back, the test moves the run itself.
    await deliveryService.syncDelivery(created.id);
    await failBuildOperation(orchestrator, created.buildOperationId!, {
      code: 'agent_unreachable',
      message: 'agent unreachable',
      retryable: true,
    });
    await deliveryService.syncDelivery(created.id);
    expect((await deliveryService.getDelivery(created.id))?.status).toBe('failed');
    await deliveryService.retryDelivery(created.id, admin());
    expect(schedule).toHaveBeenCalledTimes(2);
    expect(schedule).toHaveBeenLastCalledWith(created.id);
  });

  it('never runs overlapping progression for one delivery and never duplicates a push task', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const gate = deferred();
    const pushes: unknown[] = [];
    const slowPrecheck = {
      runPushPrecheck: async (input: Parameters<typeof imagePushService.runPushPrecheck>[0]) => {
        await gate.promise;
        return imagePushService.runPushPrecheck(input);
      },
      createTask: (input: Parameters<typeof imagePushService.createTask>[0]) => {
        pushes.push(input);
        return imagePushService.createTask(input);
      },
      getTask: (id: string) => imagePushService.getTask(id),
    };
    const { deliveryService, orchestrator } = harness({ pushService: slowPrecheck });
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());

    // The first progression is held inside the push precheck.
    const inFlight = deliveryService.progressDelivery(created.id);
    await until(() => readRun(created.id).status === 'pushing');

    // A second progression of the same run is skipped instead of queued behind it.
    expect(await deliveryService.progressDelivery(created.id)).toBeUndefined();
    await deliveryService.progressPending();

    // The public sync call takes part in the same push instead of starting another.
    const synced = deliveryService.syncDelivery(created.id);
    gate.release();

    const [progressed, viaSync] = await Promise.all([inFlight, synced]);
    expect(pushes).toHaveLength(1);
    expect(viaSync!.pushTaskId).toBe(progressed!.pushTaskId);
    expect(readRun(created.id).status).toBe('pushing');
  });

  it('does not create two versions when a sync and a progression reach verify together', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const gate = deferred();
    let applies = 0;
    const slowEnv = {
      ...applicationEnvironmentService,
      // The environment lookup is the step before a candidate version is created.
      getOrCreateUat: async (input: Parameters<typeof applicationEnvironmentService.getOrCreateUat>[0]) => {
        await gate.promise;
        return applicationEnvironmentService.getOrCreateUat(input);
      },
      applyAndVerifyVersion: async (input: Parameters<typeof applicationEnvironmentService.applyAndVerifyVersion>[0]) => {
        applies += 1;
        return applicationEnvironmentService.applyAndVerifyVersion(input);
      },
    };
    const { deliveryService, orchestrator } = harness({ envService: slowEnv });
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());
    await deliveryService.progressPending();
    await waitForPushTask(readRun(created.id).pushTaskId!, 'succeeded');

    // The progression is held just before the candidate version is created.
    const inFlight = deliveryService.progressDelivery(created.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The public sync call sees the same finished push a moment later.
    const viaSync = deliveryService.syncDelivery(created.id);
    await new Promise((resolve) => setTimeout(resolve, 20));

    gate.release();
    const [progressed, synced] = await Promise.all([inFlight, viaSync]);
    expect(progressed!.versionId).toBe(synced!.versionId);
    expect(versionsOf(created.id)).toHaveLength(1);
    expect(applies).toBe(1);

    const final = await settle(deliveryService, created.id);
    expect(final.status).toBe('succeeded');
    expect(versionsOf(created.id)).toHaveLength(1);
  });

  it('a cancel during verify is not overwritten by the progression that was running', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const gate = deferred();
    const slowApply = {
      ...applicationEnvironmentService,
      applyAndVerifyVersion: async (input: Parameters<typeof applicationEnvironmentService.applyAndVerifyVersion>[0]) => {
        await gate.promise;
        return applicationEnvironmentService.applyAndVerifyVersion(input);
      },
    };
    const { deliveryService, orchestrator } = harness({ envService: slowApply });
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());
    await deliveryService.progressPending();
    await waitForPushTask(readRun(created.id).pushTaskId!, 'succeeded');

    // The progression is inside apply and verify when the delivery is cancelled.
    const inFlight = deliveryService.progressDelivery(created.id);
    await until(() => readRun(created.id).status === 'verifying');
    await deliveryService.cancelDelivery(created.id, admin());
    expect(readRun(created.id).status).toBe('cancelled');

    gate.release();
    const outcome = await inFlight;
    expect(outcome!.status).toBe('cancelled');
    expect(readRun(created.id).status).toBe('cancelled');
    // Nothing later turns it into a success.
    expect((await settle(deliveryService, created.id)).status).toBe('cancelled');
  });

  it('a cancel before the candidate version exists leaves the environment alone', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const gate = deferred();
    const applies: unknown[] = [];
    const slowLookup = {
      ...applicationEnvironmentService,
      getOrCreateUat: async (input: Parameters<typeof applicationEnvironmentService.getOrCreateUat>[0]) => {
        await gate.promise;
        return applicationEnvironmentService.getOrCreateUat(input);
      },
      applyAndVerifyVersion: async (input: Parameters<typeof applicationEnvironmentService.applyAndVerifyVersion>[0]) => {
        applies.push(input);
        return applicationEnvironmentService.applyAndVerifyVersion(input);
      },
    };
    const { deliveryService, orchestrator } = harness({ envService: slowLookup });
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());
    await deliveryService.progressPending();
    await waitForPushTask(readRun(created.id).pushTaskId!, 'succeeded');

    const inFlight = deliveryService.progressDelivery(created.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await deliveryService.cancelDelivery(created.id, admin());

    gate.release();
    const outcome = await inFlight;
    expect(outcome!.status).toBe('cancelled');
    // The cancel came before the version existed, so nothing was applied.
    expect(versionsOf(created.id)).toHaveLength(0);
    expect(applies).toHaveLength(0);
  });

  it('a cancel during the push precheck does not push the image', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const gate = deferred();
    const pushes: unknown[] = [];
    const slowPrecheck = {
      runPushPrecheck: async (input: Parameters<typeof imagePushService.runPushPrecheck>[0]) => {
        await gate.promise;
        return imagePushService.runPushPrecheck(input);
      },
      createTask: (input: Parameters<typeof imagePushService.createTask>[0]) => {
        pushes.push(input);
        return imagePushService.createTask(input);
      },
      getTask: (id: string) => imagePushService.getTask(id),
    };
    const { deliveryService, orchestrator } = harness({ pushService: slowPrecheck });
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());

    const inFlight = deliveryService.progressDelivery(created.id);
    await until(() => readRun(created.id).status === 'pushing');
    await deliveryService.cancelDelivery(created.id, admin());

    gate.release();
    expect((await inFlight)!.status).toBe('cancelled');
    expect(pushes).toHaveLength(0);
    expect(readRun(created.id).pushTaskId).toBeUndefined();
  });

  it('a cancel during a precheck that then refuses or throws is kept', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const pushes: unknown[] = [];
    // One precheck for each of two deliveries: the first answers with a refusal,
    // the second throws after the wait.
    const answers: Array<() => Promise<ImagePushPrecheckReport>> = [];
    const slowPrecheck = {
      runPushPrecheck: async (input: Parameters<typeof imagePushService.runPushPrecheck>[0]) => {
        const answer = answers.shift()!;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return answer();
      },
      createTask: (input: Parameters<typeof imagePushService.createTask>[0]) => {
        pushes.push(input);
        return imagePushService.createTask(input);
      },
      getTask: (id: string) => imagePushService.getTask(id),
    };
    const { deliveryService, orchestrator } = harness({ pushService: slowPrecheck });
    const workspace = registerWorkspace(p.id, env.id);
    const refusals = [
      async () => ({ provider: 'mock' as const, checkedAt: new Date().toISOString(), passed: false, checks: [] }),
      async () => { throw new Error('docker is not installed'); },
    ];

    for (const [index, refuse] of refusals.entries()) {
      const created = await deliveryService.createDelivery({
        workspaceId: workspace.id,
        config: uatConfig({ replicas: index + 1 }),
        user: admin(),
      });
      await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());

      answers.push(refuse);
      const inFlight = deliveryService.progressDelivery(created.id);
      await until(() => readRun(created.id).status === 'pushing');
      await deliveryService.cancelDelivery(created.id, admin());

      // The precheck's outcome arrives after the cancel and does not replace it.
      expect((await inFlight)!.status).toBe('cancelled');
      expect(readRun(created.id)).toMatchObject({ status: 'cancelled', stage: 'complete' });
      expect(readRun(created.id).error).toBeUndefined();
      expect(readRun(created.id).pushTaskId).toBeUndefined();
      expect(store.getNotifications().filter((item) => item.targetResourceId === created.id).map((item) => item.title))
        .toEqual(['交付已取消']);
    }
    expect(pushes).toHaveLength(0);
  });

  it('a cancel during a rollback apply is kept', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    // Nothing holds the first delivery; a rollback is held only once a wait is set.
    let hold: Promise<void> | undefined;
    let failApply = false;
    const armed = {
      ...applicationEnvironmentService,
      applyAndVerifyVersion: async (input: Parameters<typeof applicationEnvironmentService.applyAndVerifyVersion>[0]) => {
        if (hold) await hold;
        if (failApply) throw new Error('the cluster refused the deployment');
        return applicationEnvironmentService.applyAndVerifyVersion(input);
      },
    };
    const { deliveryService, orchestrator } = harness({ envService: armed });
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());
    await deliveryService.progressPending();
    await waitForPushTask(readRun(created.id).pushTaskId!, 'succeeded');
    expect((await settle(deliveryService, created.id)).status).toBe('succeeded');

    // The newest rollback run of the delivery; none exists before a rollback starts.
    const rollbackOf = () => reliableOperationsStore.read().deliveryRuns
      .filter((run) => run.rollbackOfDeliveryId === created.id).at(-1);

    for (const outcome of ['applies', 'fails'] as const) {
      const gate = deferred();
      hold = gate.promise;
      failApply = outcome === 'fails';

      const inFlight = deliveryService.rollbackDelivery(created.id, admin());
      await until(() => rollbackOf()?.status === 'verifying');
      const rollbackId = rollbackOf()!.id;
      await deliveryService.cancelDelivery(rollbackId, admin());

      hold = undefined;
      gate.release();
      // The apply's outcome arrives after the cancel and does not replace it.
      expect((await inFlight).status).toBe('cancelled');
      expect(readRun(rollbackId)).toMatchObject({ status: 'cancelled', rollbackOfDeliveryId: created.id });
      expect(readRun(rollbackId).error).toBeUndefined();
      expect(store.getNotifications().filter((item) => item.targetResourceId === rollbackId).map((item) => item.title))
        .toEqual(['交付已取消']);
    }
  });

  // A rollback's target is verified already, so the version's status says
  // nothing about whether the apply happened.
  it('a rollback is not finished by a progression that finds it while its apply is under way', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const gate = deferred();
    let hold: Promise<void> | undefined;
    const armed = {
      ...applicationEnvironmentService,
      applyAndVerifyVersion: async (input: Parameters<typeof applicationEnvironmentService.applyAndVerifyVersion>[0]) => {
        if (hold) await hold;
        return applicationEnvironmentService.applyAndVerifyVersion(input);
      },
    };
    const { deliveryService, orchestrator } = harness({ envService: armed });
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());
    await deliveryService.progressPending();
    await waitForPushTask(readRun(created.id).pushTaskId!, 'succeeded');
    expect((await settle(deliveryService, created.id)).status).toBe('succeeded');

    const rollbackOf = () => reliableOperationsStore.read().deliveryRuns
      .filter((run) => run.rollbackOfDeliveryId === created.id).at(-1);

    hold = gate.promise;
    const inFlight = deliveryService.rollbackDelivery(created.id, admin());
    await until(() => rollbackOf()?.status === 'verifying');
    const rollbackId = rollbackOf()!.id;

    // The background progression comes across the run while the apply is held.
    const joining = deliveryService.progressDelivery(rollbackId);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readRun(rollbackId).status).toBe('verifying');

    hold = undefined;
    gate.release();
    expect((await inFlight).status).toBe('succeeded');
    expect((await joining)?.status).toBe('succeeded');
    expect(store.getNotifications().filter((item) => item.targetResourceId === rollbackId).map((item) => item.title))
      .toEqual(['交付已回滚']);
  });

  it('resumes a rollback that was interrupted while its apply was under way', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);

    const deliver = async (tag: string) => {
      const run = await deliveryService.createDelivery({ workspaceId: workspace.id, tag, config: uatConfig(), user: admin() });
      await completeBuildOperation(orchestrator, run.buildOperationId!, buildResult());
      await deliveryService.progressPending();
      await waitForPushTask(readRun(run.id).pushTaskId!, 'succeeded');
      expect((await settle(deliveryService, run.id)).status).toBe('succeeded');
      return readRun(run.id);
    };

    const first = await deliver('first');
    const second = await deliver('second');
    const uat = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
    expect(uat.currentVersionId).toBe(second.versionId);

    // The process persisted the rollback and went down before the apply finished.
    const interrupted: DeliveryRun = {
      id: `rollback-${Math.random().toString(36).slice(2)}`,
      workspaceId: workspace.id,
      environmentId: uat.id,
      versionId: first.versionId!,
      projectId: p.id,
      status: 'verifying',
      stage: 'verify',
      requestHash: first.requestHash,
      rollbackOfDeliveryId: first.id,
      createdBy: admin().id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      config: uatConfig() as unknown as DeliveryRun['config'],
    };
    reliableOperationsStore.update((state) => {
      state.deliveryRuns.push(interrupted);
    });

    const resumed = await settle(deliveryService, interrupted.id);
    expect(resumed.status).toBe('succeeded');
    expect(resumed.error).toBeUndefined();

    const after = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
    expect(after.currentVersionId).toBe(first.versionId);
    expect(after.status).toBe('ready');
  });

  it('a rollback whose apply fails ends as a failed rollback, not as a delivery', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    let refuse = false;
    const armed = {
      ...applicationEnvironmentService,
      applyAndVerifyVersion: async (input: Parameters<typeof applicationEnvironmentService.applyAndVerifyVersion>[0]) => {
        if (refuse) throw new Error('the cluster refused the deployment');
        return applicationEnvironmentService.applyAndVerifyVersion(input);
      },
    };
    const { deliveryService, orchestrator } = harness({ envService: armed });
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());
    await deliveryService.progressPending();
    await waitForPushTask(readRun(created.id).pushTaskId!, 'succeeded');
    expect((await settle(deliveryService, created.id)).status).toBe('succeeded');

    refuse = true;
    const rollback = await deliveryService.rollbackDelivery(created.id, admin());

    expect(rollback.status).toBe('failed');
    expect(rollback.error).toEqual({ code: 'rollback_failed', message: 'the cluster refused the deployment', retryable: false });
    expect(store.getNotifications().filter((item) => item.targetResourceId === rollback.id).map((item) => item.title))
      .toEqual(['回滚失败']);
  });

  // Two deliveries verify on one environment with a candidate of the same name.
  it('applies one delivery at a time on an environment', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const gate = deferred();
    let hold: Promise<void> | undefined;
    const enters: string[] = [];
    const armed = {
      ...applicationEnvironmentService,
      applyAndVerifyVersion: async (input: Parameters<typeof applicationEnvironmentService.applyAndVerifyVersion>[0]) => {
        enters.push(input.versionId);
        if (hold) {
          const waiting = hold;
          hold = undefined;
          await waiting;
        }
        return applicationEnvironmentService.applyAndVerifyVersion(input);
      },
    };
    const { deliveryService, orchestrator } = harness({ envService: armed });
    const workspace = registerWorkspace(p.id, env.id);
    const created = [];
    for (const tag of ['first', 'second']) {
      const run = await deliveryService.createDelivery({ workspaceId: workspace.id, tag, config: uatConfig(), user: admin() });
      await completeBuildOperation(orchestrator, run.buildOperationId!, buildResult());
      created.push(run);
    }
    await deliveryService.progressPending();
    for (const run of created) await waitForPushTask(readRun(run.id).pushTaskId!, 'succeeded');
    const [first, second] = created.map((run) => run.id);

    hold = gate.promise;
    const firstApply = deliveryService.progressDelivery(first);
    await until(() => enters.length === 1);
    const secondApply = deliveryService.progressDelivery(second);
    await new Promise((resolve) => setTimeout(resolve, 30));

    // The second delivery reached its verification, but its apply waits for the first.
    expect(enters).toEqual([readRun(first).versionId]);
    expect(readRun(second).status).toBe('verifying');

    gate.release();
    expect((await firstApply)?.status).toBe('succeeded');
    expect((await secondApply)?.status).toBe('succeeded');
    expect(enters).toEqual([readRun(first).versionId, readRun(second).versionId]);

    const uat = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
    expect(uat.currentVersionId).toBe(readRun(second).versionId);
    expect(uat.status).toBe('ready');
    // Both deliveries found the same environment, whichever looked first.
    expect(reliableOperationsStore.read().applicationEnvironments.filter((item) => item.projectId === p.id && item.key === 'uat'))
      .toHaveLength(1);
  });

  it('applies nothing for a delivery cancelled while it waited for its turn', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const gate = deferred();
    let hold: Promise<void> | undefined;
    const enters: string[] = [];
    const armed = {
      ...applicationEnvironmentService,
      applyAndVerifyVersion: async (input: Parameters<typeof applicationEnvironmentService.applyAndVerifyVersion>[0]) => {
        enters.push(input.versionId);
        if (hold) {
          const waiting = hold;
          hold = undefined;
          await waiting;
        }
        return applicationEnvironmentService.applyAndVerifyVersion(input);
      },
    };
    const { deliveryService, orchestrator } = harness({ envService: armed });
    const workspace = registerWorkspace(p.id, env.id);
    const created = [];
    for (const tag of ['first', 'second']) {
      const run = await deliveryService.createDelivery({ workspaceId: workspace.id, tag, config: uatConfig(), user: admin() });
      await completeBuildOperation(orchestrator, run.buildOperationId!, buildResult());
      created.push(run.id);
    }
    await deliveryService.progressPending();
    for (const id of created) await waitForPushTask(readRun(id).pushTaskId!, 'succeeded');
    const [first, second] = created;

    hold = gate.promise;
    const firstApply = deliveryService.progressDelivery(first);
    await until(() => enters.length === 1);
    const waiting = deliveryService.progressDelivery(second);
    await until(() => readRun(second).status === 'verifying');
    await deliveryService.cancelDelivery(second, admin());

    gate.release();
    expect((await firstApply)?.status).toBe('succeeded');
    expect((await waiting)?.status).toBe('cancelled');
    expect(enters).toEqual([readRun(first).versionId]);

    const uat = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
    expect(uat.currentVersionId).toBe(readRun(first).versionId);
    expect(uat.status).toBe('ready');
  });

  it('resumes non terminal deliveries after a restart without duplicate operations', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const orchestrator = operationOrchestrator;
    orchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));

    // The first process goes down after the push finished but before it looked.
    const persistence = memoryPersistence();
    const firstStore = new ReliableOperationsStore(persistence);
    const first = new DeliveryService(firstStore, orchestrator, new AgentDockerBuildProvider(orchestrator));
    const workspace = registerWorkspace(p.id, env.id, firstStore);
    const created = await first.createDelivery({
      workspaceId: workspace.id,
      config: uatConfig(),
      user: admin(),
    });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());
    const pushing = await first.progressDelivery(created.id);
    await waitForPushTask(pushing!.pushTaskId!, 'succeeded');

    const builds = orchestrator.listOperations().filter((op) => op.deliveryRunId === created.id).length;
    const pushes = imagePushService.listTasks().length;

    // A new store over the same persisted state, and a new service over it.
    const secondStore = new ReliableOperationsStore(persistence);
    const second = new DeliveryService(secondStore, orchestrator, new AgentDockerBuildProvider(orchestrator));
    expect(readRun(created.id, secondStore).status).toBe('pushing');

    // Two sweeps at once: the push is not repeated and the run continues from verify.
    await Promise.all([second.progressPending(), second.progressPending()]);
    const final = await settle(second, created.id, secondStore);

    expect(final.status).toBe('succeeded');
    expect(orchestrator.listOperations().filter((op) => op.deliveryRunId === created.id)).toHaveLength(builds);
    expect(imagePushService.listTasks()).toHaveLength(pushes);
    expect(versionsOf(created.id)).toHaveLength(1);
  });

  it('keeps progressing other deliveries when one progression throws', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const healthyWorkspace = registerWorkspace(p.id, env.id);
    const brokenWorkspace = registerWorkspace(p.id, env.id);

    const healthy = await deliveryService.createDelivery({ workspaceId: healthyWorkspace.id, config: uatConfig(), user: admin() });
    const broken = await deliveryService.createDelivery({ workspaceId: brokenWorkspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, healthy.buildOperationId!, buildResult());
    await completeBuildOperation(orchestrator, broken.buildOperationId!, buildResult());

    // The workspace goes away between the build and its push: progressing this
    // run throws instead of returning.
    workspaceService.revoke(brokenWorkspace.id, admin());

    // The failure is reported for the one run and holds back nothing else.
    // (Checked before the spy is restored: restoring clears its record.)
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(deliveryService.progressPending()).resolves.toBeUndefined();
      expect(errorLog).toHaveBeenCalledTimes(1);
      expect(String(errorLog.mock.calls[0][0])).toContain(`progression of ${broken.id} failed`);
    } finally {
      errorLog.mockRestore();
    }
    expect(readRun(healthy.id).status).toBe('pushing');
    expect(readRun(broken.id).status).toBe('building');
  });
});

describe('delivery detail read model', () => {
  it('exposes stage timeline image digest and redacted logs without secret values', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);
    const config = uatConfig({
      env: { PUBLIC_NAME: 'demo', API_TOKEN: 'sk-live-abc123' },
      envSecrets: [{ envName: 'API_TOKEN', secretName: 'app-secrets', secretKey: 'api-token' }],
    });

    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config, user: admin() });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult([
      'step 1/3: ok',
      'DB_PASSWORD=hunter2',
      'clone https://builder:ghp_secret123@github.com/team/app.git',
    ]));

    // The build is done but no sweep has looked yet: nothing else is claimed to have started.
    const beforeSweep = deliveryService.getDeliveryDetail(created.id, admin())!;
    expect(beforeSweep.stages.map((stage) => [stage.name, stage.status])).toEqual([
      ['build', 'succeeded'],
      ['push', 'pending'],
      ['deploy', 'pending'],
      ['verify', 'pending'],
    ]);

    // Mid-flight: the push task exists and is running.
    await deliveryService.progressPending();
    const midFlight = deliveryService.getDeliveryDetail(created.id, admin())!;
    expect(midFlight.stages).toEqual([
      { name: 'build', status: 'succeeded', startedAt: expect.any(String), completedAt: expect.any(String) },
      { name: 'push', status: 'running', startedAt: expect.any(String) },
      { name: 'deploy', status: 'pending' },
      { name: 'verify', status: 'pending' },
    ]);
    expect(midFlight.image).toBeUndefined();

    await waitForPushTask(readRun(created.id).pushTaskId!, 'succeeded');
    expect((await settle(deliveryService, created.id)).status).toBe('succeeded');

    const detail = deliveryService.getDeliveryDetail(created.id, admin())!;
    expect(detail.stages.map((stage) => [stage.name, stage.status])).toEqual([
      ['build', 'succeeded'],
      ['push', 'succeeded'],
      ['deploy', 'succeeded'],
      ['verify', 'succeeded'],
    ]);
    // Every finished stage carries the times the persisted records have.
    for (const stage of detail.stages) {
      expect(stage.startedAt).toEqual(expect.any(String));
      expect(stage.completedAt).toEqual(expect.any(String));
    }

    expect(detail.source).toEqual({ kind: 'workspace', workspaceId: workspace.id, workspaceName: 'progression-workspace' });
    expect(detail.buildProvider).toBe('agent-docker');
    expect(detail.image).toEqual({ repository: expect.any(String), tag: expect.any(String), digest: expect.stringMatching(/^mock:/) });

    expect(detail.logs).toEqual([
      { stage: 'build', operationId: created.buildOperationId, lines: ['step 1/3: ok', 'DB_PASSWORD=[REDACTED]', 'clone https://[REDACTED]@github.com/team/app.git'] },
      { stage: 'push', operationId: readRun(created.id).pushOperationId, lines: expect.arrayContaining([expect.stringContaining('push')]) },
    ]);

    // Nothing that looks like a credential, and no value the config keeps as a secret.
    const text = JSON.stringify(detail);
    expect(text).not.toMatch(/hunter2|ghp_secret123|sk-live-abc123/);
    expect(text).toContain('demo');
  });

  it('bounds the logs it returns', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult(
      Array.from({ length: 5000 }, (_, index) => `line ${index} ${'x'.repeat(400)}`)
    ));

    const detail = deliveryService.getDeliveryDetail(created.id, admin())!;
    const build = detail.logs!.find((group) => group.stage === 'build')!;
    expect(build.lines.length).toBeLessThanOrEqual(200);
    expect(build.lines.join('\n').length).toBeLessThan(64 * 1024);
    // The end of the output is what explains a failure, so that is what is kept.
    expect(build.lines.at(-1)).toContain('line 4999');
  });

  it('reports a failed build and the stages that never ran', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });

    await failBuildOperation(orchestrator, created.buildOperationId!, {
      code: 'build_failed',
      message: 'docker build failed',
      retryable: false,
    });
    await deliveryService.progressPending();

    const detail = deliveryService.getDeliveryDetail(created.id, admin())!;
    expect(detail.status).toBe('failed');
    expect(detail.stages).toEqual([
      {
        name: 'build',
        status: 'failed',
        startedAt: expect.any(String),
        completedAt: expect.any(String),
        error: { code: 'build_failed', message: 'docker build failed', retryable: false },
      },
      { name: 'push', status: 'skipped' },
      { name: 'deploy', status: 'skipped' },
      { name: 'verify', status: 'skipped' },
    ]);
    expect(detail.image).toBeUndefined();
  });

  it('reports a build that could not start from the run itself', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const refusingBuild: BuildProvider = {
      start: async () => { throw new Error('agent registry unavailable'); },
    };
    const { deliveryService } = harness({ buildProvider: refusingBuild });
    const workspace = registerWorkspace(p.id, env.id);

    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    expect(created.status).toBe('failed');

    const detail = deliveryService.getDeliveryDetail(created.id, admin())!;
    expect(detail.stages).toEqual([
      {
        name: 'build',
        status: 'failed',
        startedAt: expect.any(String),
        completedAt: expect.any(String),
        error: { code: 'build_start_failed', message: 'agent registry unavailable', retryable: true },
      },
      { name: 'push', status: 'skipped' },
      { name: 'deploy', status: 'skipped' },
      { name: 'verify', status: 'skipped' },
    ]);
  });

  it('keeps build and push skipped on a rollback run', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());
    await deliveryService.progressPending();
    await waitForPushTask(readRun(created.id).pushTaskId!, 'succeeded');
    expect((await settle(deliveryService, created.id)).status).toBe('succeeded');

    const rollback = await deliveryService.rollbackDelivery(created.id, admin());
    expect(rollback.status).toBe('succeeded');
    expect(rollback.rollbackOfDeliveryId).toBe(created.id);

    const detail = deliveryService.getDeliveryDetail(rollback.id, admin())!;
    expect(detail.stages.map((stage) => [stage.name, stage.status])).toEqual([
      ['build', 'skipped'],
      ['push', 'skipped'],
      ['deploy', 'succeeded'],
      ['verify', 'succeeded'],
    ]);
  });

  it('stays read only on detail and list', async () => {
    const p = project(['1']);
    const env = agentEnvironment(admin().id);
    const { deliveryService, orchestrator } = harness();
    const workspace = registerWorkspace(p.id, env.id);
    const created = await deliveryService.createDelivery({ workspaceId: workspace.id, config: uatConfig(), user: admin() });
    await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult());

    const before = JSON.stringify(reliableOperationsStore.read());
    deliveryService.getDeliveryDetail(created.id, admin());
    deliveryService.getDelivery(created.id, admin());
    deliveryService.listDeliveries(workspace.id, admin());
    expect(JSON.stringify(reliableOperationsStore.read())).toBe(before);

    const token = await adminLogin();
    const response = await request(testServer).get(`/api/deliveries/${created.id}`).set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.data.stages.map((stage: { name: string }) => stage.name)).toEqual(['build', 'push', 'deploy', 'verify']);
    expect(response.body.data.logs[0].lines).toEqual(['build ok']);
  });

  it('gives list rows the summary without logs or the credential store name', async () => {
    process.env.GIT_RUNNER_ENVIRONMENT_ID = 'git-runner-env-1';
    process.env.GIT_REPOSITORY_ALLOWLIST = 'https://git.company.local/team/app.git';
    try {
      const p = project(['1']);
      const env = agentEnvironment(admin().id);
      const { deliveryService, orchestrator } = harness();
      const workspace = registerWorkspace(p.id, env.id);
      const created = await deliveryService.createDelivery({
        workspaceId: workspace.id,
        config: uatConfig(),
        user: admin(),
        source: {
          kind: 'git',
          repository: 'https://git.company.local/team/app.git',
          commitSha: 'abcdef0123456789abcdef0123456789abcdef01',
          credentialRef: 'team-app-readonly',
        },
      });
      await completeBuildOperation(orchestrator, created.buildOperationId!, buildResult(['build ok']));

      const rows = deliveryService.listDeliveries(workspace.id, admin());
      expect(rows).toHaveLength(1);
      // Reading the list does not advance the run; the build is done but not yet observed.
      expect(rows[0]).toMatchObject({
        id: created.id,
        status: 'building',
        stage: 'build',
        source: { kind: 'git', repository: 'https://git.company.local/team/app.git', commitSha: 'abcdef0123456789abcdef0123456789abcdef01' },
        buildProvider: 'git-runner',
        durationMs: expect.any(Number),
      });
      expect(rows[0]).not.toHaveProperty('logs');
      expect(rows[0]).not.toHaveProperty('stages');
      expect(JSON.stringify(rows)).not.toContain('team-app-readonly');
    } finally {
      delete process.env.GIT_RUNNER_ENVIRONMENT_ID;
      delete process.env.GIT_REPOSITORY_ALLOWLIST;
    }
  });
});

describe('workspace list', () => {
  it('lists only the callers visible active workspaces without root references', async () => {
    const adminToken = await adminLogin();
    const mine = project(['1', 'dev-1']);
    const theirs = project(['someone-else']);
    const env = agentEnvironment(admin().id);
    const revokedEnv = agentEnvironment(admin().id);

    const visible = workspaceService.register(
      { projectId: mine.id, environmentId: env.id, name: 'api', rootReference: '/host/api' },
      admin()
    );
    workspaceService.register(
      { projectId: mine.id, environmentId: revokedEnv.id, name: 'old', rootReference: '/host/old' },
      admin()
    );
    const old = reliableOperationsStore.read().workspaces.find((workspace) => workspace.name === 'old')!;
    workspaceService.revoke(old.id, admin());
    const hidden = workspaceService.register(
      { projectId: theirs.id, environmentId: env.id, name: 'private', rootReference: '/host/private' },
      admin()
    );

    // A developer sees the workspaces of the projects they belong to.
    const developerRows = workspaceService.list(developer('dev-1'));
    expect(developerRows.map((workspace) => workspace.id)).toEqual([visible.id]);

    // An administrator sees every active workspace; the project filter narrows it.
    const allRows = workspaceService.list(admin());
    expect(allRows.map((workspace) => workspace.id).sort()).toEqual([visible.id, hidden.id].sort());
    expect(workspaceService.list(admin(), theirs.id).map((workspace) => workspace.id)).toEqual([hidden.id]);
    expect(workspaceService.list(admin(), mine.id).map((workspace) => workspace.id)).toEqual([visible.id]);

    const response = await request(testServer).get('/api/workspaces').set('Authorization', `Bearer ${adminToken}`);
    expect(response.status).toBe(200);
    expect(response.body.data.map((workspace: { id: string }) => workspace.id).sort()).toEqual([visible.id, hidden.id].sort());
    expect(JSON.stringify(response.body)).not.toContain('rootReference');
    expect(JSON.stringify(response.body)).not.toContain('/host/');

    // A token scoped to one project only lists that project's workspaces.
    const scoped = apiTokenService.create({
      userId: admin().id,
      name: 'progression-scoped-token',
      scopes: ['environment:read'],
      projectIds: [theirs.id],
    });
    const scopedResponse = await request(testServer).get('/api/workspaces').set('Authorization', `Bearer ${scoped.token}`);
    expect(scopedResponse.body.data.map((workspace: { id: string }) => workspace.id)).toEqual([hidden.id]);

    // The project filter reaches the route.
    const filtered = await request(testServer).get('/api/workspaces').query({ projectId: mine.id }).set('Authorization', `Bearer ${adminToken}`);
    expect(filtered.body.data.map((workspace: { id: string }) => workspace.id)).toEqual([visible.id]);
  });
});
