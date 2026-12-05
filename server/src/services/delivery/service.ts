import { createHash } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { ReliableOperationsStore, reliableOperationsStore } from '../operations/store';
import { OperationOrchestrator, operationOrchestrator } from '../operations/orchestrator';
import { applicationEnvironmentService } from '../applicationEnvironments/service';
import { imagePushService } from '../imagePush';
import { store } from '../store';
import { canReachProject } from '../../middleware/auth';
import { runtimeConfig } from '../../config/platform';
import type { DeliveryBuildInfo, DeliveryRun, DeliverySource, Operation } from '../operations/types';
import type { AuthUser, ImagePushPrecheckReport, ImagePushTask } from '../../types';
import type { WorkspaceForDelivery } from '../workspaces';
import type { UatApplicationConfig } from '../applicationEnvironments/manifests';
import { AgentDockerBuildProvider } from './agentDocker';
import { assertGitRunAllowed, GitBuildError, GitBuildProvider, normalizeGitBuild } from './gitRunner';
import { imageView, logGroupsOf, sourceView, stageViews } from './readModel';
import { isTerminalDeliveryStatus } from './types';
import type { BuildProvider, CreateDeliveryInput, DeliveryDetailView, DeliveryResult } from './types';

interface PushService {
  runPushPrecheck(input: {
    sourceImage: string;
    targetProject: string;
    targetName: string;
    targetTag: string;
  }): Promise<ImagePushPrecheckReport>;
  createTask(input: {
    sourceImage: string;
    targetProject: string;
    targetName: string;
    targetTag: string;
    requestedByUserId: string;
    requestedByName: string;
    environmentId?: string;
  }): Promise<ImagePushTask>;
  getTask(id: string): ImagePushTask | undefined;
}

export class DeliveryError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify(value.map(stableStringify));
  if (value && typeof value === 'object') {
    return JSON.stringify(
      Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, stableStringify(v)])
      )
    );
  }
  return JSON.stringify(value);
}

function hashRequest(request: Record<string, unknown>): string {
  return createHash('sha256').update(stableStringify(request)).digest('hex');
}

function readRun(store: ReliableOperationsStore, id: string): DeliveryRun {
  const run = store.read().deliveryRuns.find((item) => item.id === id);
  if (!run) throw new DeliveryError('Delivery not found', 404);
  return run;
}

function readWorkspace(store: ReliableOperationsStore, id: string): WorkspaceForDelivery {
  const ws = store.read().workspaces.find((item) => item.id === id && !item.revokedAt);
  if (!ws) throw new DeliveryError('Workspace not found', 404);
  return ws as WorkspaceForDelivery;
}

/**
 * The workspace a run was built from, even one revoked since: for a rollback it
 * only names the project, because a rollback builds nothing from it.
 */
function readWorkspaceLineage(store: ReliableOperationsStore, id: string): WorkspaceForDelivery | undefined {
  return store.read().workspaces.find((item) => item.id === id) as WorkspaceForDelivery | undefined;
}

/** Why a version's verification did not pass, as the run reports it: the version holds the checks. */
function verificationFailure(version: { target?: Record<string, unknown> }): string {
  const verification = version.target?.verification as { checks?: Array<{ name: string; status: string; detail: string }> } | undefined;
  const refused = (verification?.checks || [])
    .filter((check) => check.status === 'failed')
    .map((check) => `${check.name}: ${check.detail}`)
    .join('; ');
  return refused ? `Version verification failed: ${refused}` : 'Version verification failed';
}

function requireProjectAccess(user: AuthUser, projectId: string, action: 'read' | 'write'): void {
  if (!canReachProject(user, projectId, action)) {
    throw new DeliveryError('Project access denied', 403);
  }
}

export class DeliveryService {
  private readonly buildProvider: BuildProvider;
  private readonly gitBuildProvider: BuildProvider;
  private readonly pushLocks = new Map<string, Promise<DeliveryResult>>();
  private readonly verifyLocks = new Map<string, Promise<DeliveryResult>>();
  /** One apply at a time per environment. */
  private readonly environmentApplies = new Map<string, Promise<DeliveryResult>>();
  private readonly progressionInFlight = new Set<string>();
  private scheduleProgression: (id: string) => void = (id) => {
    void this.progressDelivery(id).catch((error) => {
      console.error(`[delivery] progression of ${id} failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  constructor(
    private readonly operationsStore: ReliableOperationsStore = reliableOperationsStore,
    private readonly orchestrator: OperationOrchestrator = operationOrchestrator,
    buildProvider?: BuildProvider,
    private readonly envService = applicationEnvironmentService,
    private readonly pushService: PushService = imagePushService,
    gitBuildProvider?: BuildProvider
  ) {
    this.buildProvider = buildProvider || new AgentDockerBuildProvider(this.orchestrator);
    this.gitBuildProvider = gitBuildProvider || new GitBuildProvider(this.orchestrator);
  }

  private buildProviderFor(run: Pick<DeliveryRun, 'source'>): BuildProvider {
    return run.source?.kind === 'git' ? this.gitBuildProvider : this.buildProvider;
  }

  async createDelivery(input: CreateDeliveryInput): Promise<DeliveryResult> {
    const workspace = readWorkspace(this.operationsStore, input.workspaceId);
    requireProjectAccess(input.user, workspace.projectId, 'write');
    // Shape and policy come first: a refused request never leaves a run behind.
    const git = normalizeGitBuild(input.source);
    const source: DeliverySource = git?.source || {
      kind: 'workspace',
      workspaceId: workspace.id,
      environmentId: workspace.environmentId,
    };
    const build: DeliveryBuildInfo = git?.build || {
      provider: 'agent-docker',
      dockerfile: workspace.defaultDockerfile,
    };
    // A workspace request hashes exactly as it did before git sources existed,
    // so an idempotency key recorded back then still replays. A git request
    // also covers the build options, since they change the image.
    const request = {
      workspaceId: workspace.id,
      config: this.redactedConfig(input.config),
      tag: input.tag,
      ...(git ? { source: git.source, build: git.build } : {}),
    };
    const requestHash = hashRequest(request);
    const scope = `delivery:${workspace.projectId}`;

    if (input.idempotencyKey) {
      const existing = this.findIdempotencyRecord(scope, input.idempotencyKey);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new DeliveryError('Idempotency key already used with a different request', 409);
        }
        const run = readRun(this.operationsStore, existing.deliveryRunId || '');
        if (run) return this.toResult(run);
      }
    }

    const run: DeliveryRun = {
      id: uuidv4(),
      workspaceId: workspace.id,
      environmentId: workspace.environmentId,
      versionId: '',
      projectId: workspace.projectId,
      status: 'building',
      stage: 'build',
      requestHash,
      createdBy: input.user.id,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      tag: input.tag,
      config: this.redactedConfig(input.config) as unknown as Record<string, unknown>,
      source,
      build,
    };

    this.operationsStore.update((state) => {
      state.deliveryRuns.push(run);
    });

    const started = await this.startBuild(run, workspace, input.user);
    if (started.status === 'failed') return started;

    if (input.idempotencyKey) {
      this.operationsStore.update((state) => {
        state.idempotencyRecords.push({
          scope,
          key: input.idempotencyKey!,
          requestHash,
          deliveryRunId: run.id,
          createdAt: nowIso(),
        });
      });
    }

    return started;
  }

  /**
   * Starts the build operation of a persisted run and records its id. A build
   * that cannot be started fails the run with a structured error instead of
   * throwing, so no run is left `building` with no operation behind it.
   */
  private async startBuild(
    run: DeliveryRun,
    workspace: WorkspaceForDelivery,
    user: AuthUser
  ): Promise<DeliveryResult> {
    try {
      const buildOperation = await this.buildProviderFor(run).start(run, workspace, user);
      const started = this.updateRun(run.id, { buildOperationId: buildOperation.id });
      // The run and its operation are persisted; moving it along is not the caller's wait.
      this.scheduleProgression(run.id);
      return this.toResult(started);
    } catch (error) {
      const policyRejected = error instanceof GitBuildError;
      const message = error instanceof Error ? error.message : 'Build provider failed to start';
      const failed = this.updateRun(run.id, {
        status: 'failed',
        stage: 'complete',
        completedAt: nowIso(),
        error: {
          code: policyRejected ? error.code : 'build_start_failed',
          message,
          retryable: !policyRejected,
        },
      });
      this.emitNotification(failed, 'deliveries', '交付失败', message, 'error');
      return this.toResult(failed);
    }
  }

  async syncDelivery(id: string, user?: AuthUser): Promise<DeliveryResult> {
    const run = readRun(this.operationsStore, id);
    if (user) {
      requireProjectAccess(user, run.projectId || '', 'write');
    }
    if (isTerminalDeliveryStatus(run.status)) return this.toResult(run);

    if (run.status === 'building' || run.stage === 'build') {
      return this.handleBuildStage(run);
    }
    if (run.status === 'pushing' || run.stage === 'push') {
      return this.handlePushStage(run);
    }
    if (run.status === 'verifying' || run.stage === 'verify') {
      return this.handleVerifyStage(run);
    }

    return this.toResult(run);
  }

  /** Replaces what happens after a run is persisted; tests pass their own scheduler. */
  setProgressionScheduler(scheduler: (id: string) => void): void {
    this.scheduleProgression = scheduler;
  }

  /**
   * Moves one delivery along by its current stage. While a progression of the
   * run is under way another one is skipped, never queued, so the same run is
   * never advanced twice at once.
   */
  async progressDelivery(id: string): Promise<DeliveryResult | undefined> {
    if (this.progressionInFlight.has(id)) return undefined;
    const run = readRun(this.operationsStore, id);
    if (isTerminalDeliveryStatus(run.status)) return this.toResult(run);
    this.progressionInFlight.add(id);
    try {
      return await this.syncDelivery(id);
    } finally {
      this.progressionInFlight.delete(id);
    }
  }

  /** Moves every delivery that is not finished along, one after another. */
  async progressPending(): Promise<void> {
    const pending = this.operationsStore.read().deliveryRuns.filter((run) => !isTerminalDeliveryStatus(run.status));
    for (const run of pending) {
      try {
        await this.progressDelivery(run.id);
      } catch (error) {
        // One delivery that cannot be advanced must not hold back the others.
        console.error(
          `[delivery] progression of ${run.id} failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  }

  getDelivery(id: string, user?: AuthUser): DeliveryResult | undefined {
    const run = this.operationsStore.read().deliveryRuns.find((item) => item.id === id);
    if (!run) return undefined;
    if (user) {
      requireProjectAccess(user, run.projectId || '', 'read');
    }
    return this.toResult(run);
  }

  /** The delivery with its stage timeline and redacted logs. Reading never advances it. */
  getDeliveryDetail(id: string, user?: AuthUser): DeliveryDetailView | undefined {
    const run = this.operationsStore.read().deliveryRuns.find((item) => item.id === id);
    if (!run) return undefined;
    if (user) {
      requireProjectAccess(user, run.projectId || '', 'read');
    }
    const records = this.recordsOf(run);
    return {
      ...this.toResult(run),
      stages: stageViews({ run, ...records }),
      logs: logGroupsOf({ build: records.build, pushTask: records.pushTask, pushOperationId: run.pushOperationId }),
    };
  }

  listDeliveries(workspaceId?: string, user?: AuthUser): DeliveryResult[] {
    return this.operationsStore
      .read()
      .deliveryRuns.filter((item) => {
        if (workspaceId && item.workspaceId !== workspaceId) return false;
        if (user && item.projectId) return canReachProject(user, item.projectId, 'read');
        return true;
      })
      .map((item) => this.toResult(item));
  }

  cancelDelivery(id: string, user: AuthUser): DeliveryResult {
    const run = readRun(this.operationsStore, id);
    requireProjectAccess(user, run.projectId || '', 'write');
    if (isTerminalDeliveryStatus(run.status)) {
      throw new DeliveryError('Delivery is already terminal', 409);
    }

    if (run.buildOperationId) {
      this.orchestrator.cancelOperation(run.buildOperationId);
    }
    if (run.pushOperationId) {
      this.orchestrator.cancelOperation(run.pushOperationId);
    }

    const updated = this.updateRun(run.id, { status: 'cancelled', stage: 'complete', completedAt: nowIso() });
    this.emitNotification(updated, 'delivery_cancelled', '交付已取消', `交付 ${run.id.slice(0, 8)} 已取消`, 'warning');
    return this.toResult(updated);
  }

  async retryDelivery(id: string, user: AuthUser): Promise<DeliveryResult> {
    const run = readRun(this.operationsStore, id);
    requireProjectAccess(user, run.projectId || '', 'write');
    if (run.status !== 'failed' || !run.error?.retryable) {
      throw new DeliveryError('Delivery cannot be retried', 409);
    }
    // The policy that allowed a git build may have changed since. It is checked
    // before the run leaves its failed state, so a refusal leaves it as it was.
    if (run.source?.kind === 'git') assertGitRunAllowed(run);

    const workspace = readWorkspace(this.operationsStore, run.workspaceId);
    // Nothing of the failed attempt speaks for this run any more. A push task
    // left behind would stop the next push before it starts.
    const reset = this.updateRun(run.id, {
      status: 'building',
      stage: 'build',
      completedAt: undefined,
      error: undefined,
      buildOperationId: undefined,
      pushTaskId: undefined,
      pushOperationId: undefined,
    });
    return this.startBuild(reset, workspace, user);
  }

  async rollbackDelivery(id: string, user: AuthUser): Promise<DeliveryResult> {
    const run = readRun(this.operationsStore, id);
    requireProjectAccess(user, run.projectId || '', 'write');

    if (!run.versionId) {
      throw new DeliveryError('Delivery has no version to rollback to', 400);
    }

    const version = this.operationsStore.read().environmentVersions.find((item) => item.id === run.versionId);
    if (!version || version.status !== 'verified') {
      throw new DeliveryError('Target version is not verified', 400);
    }

    // A rollback builds nothing from the workspace, so one revoked since the run
    // still names the project; only a new build is refused a revoked workspace.
    const workspace = readWorkspaceLineage(this.operationsStore, run.workspaceId);
    const projectId = run.projectId || workspace?.projectId;
    if (!projectId) {
      throw new DeliveryError('Project not found', 404);
    }
    const env = await this.envService.getOrCreateUat({ projectId, user });

    const config = (version.target?.config as UatApplicationConfig) || { appName: 'app', port: 8080, replicas: 1, healthPath: '/health', protocol: 'http' as const };

    const rollbackRun: DeliveryRun = {
      id: uuidv4(),
      workspaceId: run.workspaceId,
      environmentId: env.id,
      versionId: version.id,
      projectId,
      status: 'verifying',
      stage: 'verify',
      requestHash: run.requestHash,
      rollbackOfDeliveryId: run.id,
      createdBy: user.id,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      config: this.redactedConfig(config) as unknown as Record<string, unknown>,
    };

    this.operationsStore.update((state) => {
      state.deliveryRuns.push(rollbackRun);
    });

    // Under the run's verification lock, so that a progression which finds the
    // run while the apply is under way joins it instead of ending the run on the
    // version's status alone, and one which finds it after a restart resumes it.
    return this.verifyOneAtATime(rollbackRun, () => this.applyAndVerify(rollbackRun, env.id, version.id, user));
  }

  private async handleBuildStage(run: DeliveryRun): Promise<DeliveryResult> {
    const op = run.buildOperationId ? this.orchestrator.getOperation(run.buildOperationId) : undefined;
    if (!op) return this.toResult(run);
    // The build exists; it still has to be handed to the agent, now or again.
    if (op.status === 'queued' || op.status === 'waiting_for_agent') {
      return this.dispatchBuild(run, op);
    }

    if (op.status === 'succeeded') {
      const workspace = readWorkspace(this.operationsStore, run.workspaceId);
      // The image exists on the machine that built it: the workspace agent, or
      // the git runner when the build came from a repository.
      return await this.startPush(run, workspace, op.result || {}, op.environmentId);
    }
    if (op.status === 'failed' || op.status === 'cancelled') {
      const status = op.status === 'cancelled' ? 'cancelled' : 'failed';
      const retryable = status === 'cancelled' ? false : (op.error?.retryable ?? true);
      const updated = this.updateRun(run.id, {
        status,
        stage: 'complete',
        completedAt: nowIso(),
        error: op.error || { code: 'build_failed', message: 'Build failed', retryable },
      });
      if (status === 'failed') {
        this.emitNotification(updated, 'deliveries', '交付失败', op.error?.message || '构建失败', 'error');
      }
      return this.toResult(updated);
    }
    return this.toResult(run);
  }

  /**
   * Offers the build to the workspace's agent. An agent that is offline, lacks
   * the capability or is not connected leaves the operation waiting for the next
   * progression; once its attempts run out the run fails in a way a later retry
   * can pick up, and the reason stays in the error.
   */
  private async dispatchBuild(run: DeliveryRun, op: Operation): Promise<DeliveryResult> {
    try {
      await this.orchestrator.dispatchOperation(op.id);
      return this.toResult(run);
    } catch (error) {
      const message = op.error?.message
        || (error instanceof Error ? error.message : 'The workspace agent did not take the build');
      const failed = this.updateRun(run.id, {
        status: 'failed',
        stage: 'complete',
        completedAt: nowIso(),
        error: { code: 'build_start_failed', message, retryable: true },
      });
      this.emitNotification(failed, 'deliveries', '交付失败', message, 'error');
      return this.toResult(failed);
    }
  }

  private async startPush(
    run: DeliveryRun,
    workspace: WorkspaceForDelivery,
    buildResult: Record<string, unknown>,
    buildEnvironmentId?: string
  ): Promise<DeliveryResult> {
    const existingLock = this.pushLocks.get(run.id);
    if (existingLock) return existingLock;

    const promise = (async (): Promise<DeliveryResult> => {
      try {
        // Atomic compare-and-set: only the first concurrent caller moves the run to pushing.
        const fresh = this.operationsStore.update((state) => {
          const current = state.deliveryRuns.find((item) => item.id === run.id);
          if (!current) throw new DeliveryError('Delivery not found', 404);
          if (current.pushTaskId || current.status !== 'building') {
            return current;
          }
          current.status = 'pushing';
          current.updatedAt = nowIso();
          return current;
        });

        if (fresh.pushTaskId || fresh.status !== 'pushing') {
          return this.toResult(fresh);
        }

        const project = store.getTeamProjectById(workspace.projectId);
        if (!project) {
          return this.failRun(fresh.id, 'project_not_found', 'Project not found', false);
        }

        const tag = fresh.tag || String(buildResult.sourceRevision || 'latest');
        const sourceImage = String(buildResult.sourceImage || '');
        const targetProject = project.harborProjectId || workspace.projectId;
        const targetName = sanitizeName(workspace.name);
        const targetTag = tag;

        const precheck = await this.pushService.runPushPrecheck({
          sourceImage,
          targetProject,
          targetName,
          targetTag,
        });

        // A cancel that arrived during the precheck stands, whatever the precheck
        // found: the image is not pushed and no failure is reported.
        const cancelled = this.currentIfFinished(fresh.id);
        if (cancelled) return cancelled;

        if (!precheck.passed) {
          // Which check refused: the run is where whoever asked for the delivery looks.
          const refused = precheck.checks
            .filter((item) => item.status === 'failed')
            .map((item) => `${item.name}: ${item.detail}`)
            .join('; ');
          return this.failRun(fresh.id, 'push_precheck_failed', refused ? `Push precheck failed: ${refused}` : 'Push precheck failed', false);
        }

        const task = await this.pushService.createTask({
          sourceImage,
          targetProject,
          targetName,
          targetTag,
          requestedByUserId: fresh.createdBy,
          requestedByName: this.userName(fresh.createdBy),
          environmentId: buildEnvironmentId || workspace.environmentId,
        });

        const pushOperationId = task.operationId;
        const updated = this.updateRun(fresh.id, {
          status: 'pushing',
          stage: 'push',
          pushTaskId: task.id,
          pushOperationId,
          updatedAt: nowIso(),
        });
        return this.toResult(updated);
      } catch (error) {
        const finished = this.currentIfFinished(run.id);
        if (finished) return finished;
        const message = error instanceof Error ? error.message : 'Push start failed';
        return this.failRun(run.id, 'push_start_failed', message, true);
      } finally {
        this.pushLocks.delete(run.id);
      }
    })();

    this.pushLocks.set(run.id, promise);
    return promise;
  }

  private async handlePushStage(run: DeliveryRun): Promise<DeliveryResult> {
    if (!run.pushTaskId) return this.toResult(run);
    const task = this.pushService.getTask(run.pushTaskId);
    if (!task) {
      // Push task was lost (e.g. backend restart with in-memory provider). Unknown external
      // effects may have occurred, so block the run and forbid retry to avoid duplicating a push.
      const updated = this.updateRun(run.id, {
        status: 'blocked',
        stage: 'complete',
        completedAt: nowIso(),
        error: {
          code: 'push_task_lost',
          message: 'Push task is not durable and was lost after restart; manual investigation required',
          retryable: false,
        },
        updatedAt: nowIso(),
      });
      return this.toResult(updated);
    }

    if (task.status === 'succeeded') {
      return this.startVerify(run);
    }
    if (task.status === 'failed') {
      return this.failRun(run.id, 'push_failed', task.error || 'Image push failed', true);
    }
    return this.toResult(run);
  }

  private startVerify(run: DeliveryRun): Promise<DeliveryResult> {
    return this.verifyOneAtATime(run, () => this.createVersionAndVerify(run));
  }

  /**
   * Runs the verify step of one run at a time. A second caller, such as the
   * public sync while a background progression is busy, joins the one under
   * way instead of creating a second candidate version or applying twice.
   */
  private verifyOneAtATime(run: DeliveryRun, step: () => Promise<DeliveryResult>): Promise<DeliveryResult> {
    const existing = this.verifyLocks.get(run.id);
    if (existing) return existing;
    const progression = step().finally(() => this.verifyLocks.delete(run.id));
    this.verifyLocks.set(run.id, progression);
    return progression;
  }

  private async createVersionAndVerify(run: DeliveryRun): Promise<DeliveryResult> {
    const workspace = readWorkspace(this.operationsStore, run.workspaceId);
    const project = store.getTeamProjectById(workspace.projectId);
    if (!project) {
      return this.failRun(run.id, 'project_not_found', 'Project not found', false);
    }

    const task = run.pushTaskId ? this.pushService.getTask(run.pushTaskId) : undefined;
    const imageRecord = task?.imageId ? store.getImageById(task.imageId) : undefined;
    const image = imageRecord?.fullName || `${runtimeConfig.harborEndpoint}/${project.harborProjectId || workspace.projectId}/${sanitizeName(workspace.name)}:${run.tag || 'latest'}`;
    const imageDigest = imageRecord?.digest;
    const sourceRevision = run.source?.kind === 'git' ? run.source.commitSha : (run.tag || 'latest');
    const tag = run.tag || sourceRevision;

    const env = await this.envService.getOrCreateUat({ projectId: workspace.projectId, user: this.systemUser(run.createdBy) });
    const cancelled = this.currentIfFinished(run.id);
    if (cancelled) return cancelled;

    const version = this.envService.createCandidateVersion({
      environmentId: env.id,
      deliveryId: run.id,
      image,
      tag,
      imageDigest: imageDigest || '',
      sourceRevision,
    });

    const updated = this.updateRun(run.id, {
      status: 'verifying',
      stage: 'verify',
      versionId: version.id,
      environmentId: env.id,
      updatedAt: nowIso(),
    });

    return this.applyAndVerify(updated, env.id, version.id);
  }

  private async handleVerifyStage(run: DeliveryRun): Promise<DeliveryResult> {
    if (!run.versionId) return this.toResult(run);
    const version = this.operationsStore.read().environmentVersions.find((item) => item.id === run.versionId);
    if (!version) return this.toResult(run);

    // A rollback targets a version that is verified already: its status says
    // nothing about whether the apply happened, so such a run is always resumed.
    if (version.status === 'verified' && !run.rollbackOfDeliveryId) {
      const succeeded = this.updateRun(run.id, { status: 'succeeded', stage: 'complete', completedAt: nowIso() });
      this.emitNotification(succeeded, 'deliveries', '交付成功', `版本 ${version.tag} 已验证`, 'success');
      return this.toResult(succeeded);
    }
    if (version.status === 'failed') {
      return this.failRun(run.id, 'verification_failed', verificationFailure(version), false);
    }

    // Verification was interrupted before completion; resume apply and verify.
    return this.verifyOneAtATime(run, () => this.applyAndVerify(run, run.environmentId, run.versionId));
  }

  private applyAndVerify(
    run: DeliveryRun,
    environmentId: string,
    versionId: string,
    user: AuthUser = this.systemUser(run.createdBy)
  ): Promise<DeliveryResult> {
    // Two deliveries to one environment verify with a candidate of the same
    // name. Applied at once, the later overwrites the earlier, and the earlier
    // may verify an image that is not its own. So each apply waits for the last.
    const apply = (this.environmentApplies.get(environmentId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.applyAndVerifyNow(run, environmentId, versionId, user));
    this.environmentApplies.set(environmentId, apply);
    const release = () => {
      if (this.environmentApplies.get(environmentId) === apply) this.environmentApplies.delete(environmentId);
    };
    apply.then(release, release);
    return apply;
  }

  private async applyAndVerifyNow(
    run: DeliveryRun,
    environmentId: string,
    versionId: string,
    user: AuthUser
  ): Promise<DeliveryResult> {
    // A cancel that arrived while the apply waited for its turn stands, and nothing is applied.
    const finished = this.currentIfFinished(run.id);
    if (finished) return finished;
    const config = (run.config as UatApplicationConfig | undefined)
      || { appName: 'app', port: 8080, replicas: 1, healthPath: '/health', protocol: 'http' as const };
    // A rollback applies and verifies the same way; only what it reports differs.
    const rollback = Boolean(run.rollbackOfDeliveryId);

    try {
      const result = await this.envService.applyAndVerifyVersion({
        environmentId,
        versionId,
        config,
        user,
      });
      // A cancel that arrived while the environment was being applied stands.
      const cancelled = this.currentIfFinished(run.id);
      if (cancelled) return cancelled;
      if (result.version.status === 'verified') {
        const succeeded = this.updateRun(run.id, { status: 'succeeded', stage: 'complete', completedAt: nowIso() });
        if (rollback) {
          this.emitNotification(succeeded, 'delivery_rollback', '交付已回滚', `已回滚到已验证版本 ${result.version.tag}`, 'warning');
        } else {
          this.emitNotification(succeeded, 'deliveries', '交付成功', `版本 ${result.version.tag} 已验证`, 'success');
        }
        return this.toResult(succeeded);
      }
      return rollback
        ? this.failRollbackRun(run.id, 'Rollback failed')
        : this.failRun(run.id, 'verification_failed', verificationFailure(result.version), false);
    } catch (error) {
      const cancelled = this.currentIfFinished(run.id);
      if (cancelled) return cancelled;
      if (rollback) {
        return this.failRollbackRun(run.id, error instanceof Error ? error.message : 'Rollback failed');
      }
      return this.failRun(run.id, 'verification_failed', error instanceof Error ? error.message : 'Verification failed', false);
    }
  }

  /** A rollback that fails is final: its target is a version that was verified. */
  private failRollbackRun(id: string, message: string): DeliveryResult {
    const failed = this.updateRun(id, {
      status: 'failed',
      stage: 'complete',
      completedAt: nowIso(),
      error: { code: 'rollback_failed', message, retryable: false },
    });
    this.emitNotification(failed, 'delivery_rollback_failed', '回滚失败', message, 'error');
    return this.toResult(failed);
  }

  /**
   * The run as it is stored now, when something else finished it (a cancel)
   * while a stage was waiting. Such a run is left exactly as it is.
   */
  private currentIfFinished(id: string): DeliveryResult | undefined {
    const current = this.operationsStore.read().deliveryRuns.find((item) => item.id === id);
    return current && isTerminalDeliveryStatus(current.status) ? this.toResult(current) : undefined;
  }

  private failRun(id: string, code: string, message: string, retryable: boolean): DeliveryResult {
    const updated = this.updateRun(id, {
      status: 'failed',
      stage: 'complete',
      completedAt: nowIso(),
      error: { code, message, retryable },
    });
    this.emitNotification(updated, 'delivery_failed', '交付失败', message, 'error');
    return this.toResult(updated);
  }

  private updateRun(id: string, patch: Partial<DeliveryRun>): DeliveryRun {
    return this.operationsStore.update((state) => {
      const index = state.deliveryRuns.findIndex((item) => item.id === id);
      if (index === -1) throw new DeliveryError('Delivery not found', 404);
      state.deliveryRuns[index] = { ...state.deliveryRuns[index], ...patch, updatedAt: nowIso() };
      return state.deliveryRuns[index];
    });
  }

  private toResult(run: DeliveryRun): DeliveryResult {
    const state = this.operationsStore.read();
    const fields = { ...run };
    const version = run.versionId
      ? state.environmentVersions.find((item) => item.id === run.versionId)
      : undefined;
    const env = state.applicationEnvironments.find(
      (item) => item.id === run.environmentId || item.projectId === run.projectId
    );
    const duration = Date.parse(run.completedAt || nowIso()) - Date.parse(run.createdAt);
    return {
      ...fields,
      // After the spread on purpose: the public view replaces the persisted
      // source, which names a credential store.
      source: sourceView(run, state),
      url: env?.officeHost ? `http://${env.officeHost}` : undefined,
      buildProvider: run.build?.provider,
      image: version ? imageView(version) : undefined,
      durationMs: Number.isFinite(duration) ? Math.max(0, duration) : undefined,
    };
  }

  private recordsOf(run: DeliveryRun) {
    return {
      build: run.buildOperationId ? this.orchestrator.getOperation(run.buildOperationId) : undefined,
      pushTask: run.pushTaskId ? this.pushService.getTask(run.pushTaskId) : undefined,
      version: run.versionId
        ? this.operationsStore.read().environmentVersions.find((item) => item.id === run.versionId)
        : undefined,
    };
  }

  private findIdempotencyRecord(scope: string, key: string) {
    return this.operationsStore.read().idempotencyRecords.find((item) => item.scope === scope && item.key === key);
  }

  private emitNotification(
    run: DeliveryRun,
    targetModule: string,
    title: string,
    message: string,
    type: 'success' | 'error' | 'warning'
  ): void {
    const projectId = run.projectId;
    if (!projectId) return;
    store.addNotification({
      title,
      message,
      type,
      projectId,
      targetModule,
      targetResourceId: run.id,
    });
    store.addActivityLog({
      userId: run.createdBy,
      userName: this.userName(run.createdBy),
      action: title,
      resource: '项目',
      resourceId: projectId,
      details: message,
      type,
    });
  }

  private userName(userId: string): string {
    return store.getUserById(userId)?.name || '系统';
  }

  private systemUser(userId: string): AuthUser {
    const user = store.getUserById(userId);
    if (user) return { ...user, sessionVersion: user.sessionVersion };
    return {
      id: '1',
      name: '系统',
      email: 'system@teamwork.local',
      role: 'admin',
      sessionVersion: 0,
    };
  }

  private redactedConfig(config: UatApplicationConfig): UatApplicationConfig {
    const secretEnvNames = new Set((config.envSecrets || []).map((ref) => ref.envName));
    return {
      ...config,
      env: config.env
        ? Object.fromEntries(Object.entries(config.env).filter(([key]) => !secretEnvNames.has(key)))
        : config.env,
    };
  }
}

function sanitizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export const deliveryService = new DeliveryService();
