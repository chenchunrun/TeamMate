import { randomBytes } from 'crypto';
import YAML from 'yaml';
import { canAccessEnvironment, canAccessProject } from '../accessControl';
import { store } from '../store';
import { validateDeploymentManifestBundle } from '../k8s/manifests';
import { validateManifestDocuments } from '../k8s/policy';
import { K8sContext } from '../k8s/context';
import { cleanupMigrationResources } from './kubernetes';
import { hashOperationRequest, OperationError, OperationOrchestrator, operationOrchestrator } from '../operations/orchestrator';
import { reliableOperationsStore, ReliableOperationsStore } from '../operations/store';
import type { MigrationRun, MigrationStage } from '../operations/types';
import type { AuthUser } from '../../types';
import { buildMigrationPlan } from './plan';
import type { DockerInventoryResult, MigrationPlanData } from './types';
import './kubernetes';
import './verification';

const STAGES: MigrationStage[] = [
  'inventory', 'plan', 'validate', 'image_push', 'data_prepare', 'resource_apply', 'verify', 'awaiting_cutover', 'completed',
];

export interface CreateMigrationInput {
  name: string;
  projectId: string;
  environmentId: string;
  namespace: string;
  sourceReference: string;
  idempotencyKey?: string;
  user: AuthUser;
}

export class MigrationService {
  constructor(
    private readonly store: ReliableOperationsStore = reliableOperationsStore,
    private readonly orchestrator: OperationOrchestrator = operationOrchestrator
  ) {}

  async createMigration(input: CreateMigrationInput): Promise<MigrationRun> {
    this.assertAccess(input.user, input.projectId, input.environmentId, 'write');
    const project = store.getTeamProjectById(input.projectId);
    if (!project) throw new OperationError('Project not found', 404);
    if (!project.namespaces.includes(input.namespace)) throw new OperationError('Target namespace is not allowed', 400);
    const requestHash = hashOperationRequest({
      name: input.name,
      projectId: input.projectId,
      environmentId: input.environmentId,
      namespace: input.namespace,
      sourceReference: input.sourceReference,
    });
    const scope = `migration:${input.user.id}:${input.projectId}`;
    const now = new Date().toISOString();
    const run = this.store.update((state) => {
      if (input.idempotencyKey) {
        const existing = state.idempotencyRecords.find(
          (item) => item.scope === scope && item.key === input.idempotencyKey
        );
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new OperationError('Idempotency key already used with a different request', 409);
          }
          const migration = state.migrationRuns.find((item) => item.id === existing.migrationRunId);
          if (migration) return migration;
        }
      }
      const created: MigrationRun = {
        id: randomBytes(16).toString('hex'),
        projectId: input.projectId,
        environmentId: input.environmentId,
        name: input.name.trim() || 'Docker migration',
        source: { kind: 'docker-desktop', reference: input.sourceReference },
        target: { namespace: input.namespace },
        status: 'running',
        currentStage: 'inventory',
        plan: {},
        stages: STAGES.map((stage) => ({ stage, status: stage === 'inventory' ? 'running' : 'pending', operationIds: [] })),
        createdBy: input.user.id,
        createdAt: now,
        updatedAt: now,
      };
      state.migrationRuns.push(created);
      if (input.idempotencyKey) {
        state.idempotencyRecords.push({
          scope,
          key: input.idempotencyKey,
          requestHash,
          migrationRunId: created.id,
          createdAt: now,
        });
      }
      return created;
    });
    if (run.currentStage !== 'inventory' || run.stages[0]?.operationIds.length) return structuredClone(run);

    const operation = this.orchestrator.createOperation({
      type: 'docker.inventory',
      projectId: input.projectId,
      environmentId: input.environmentId,
      executionTarget: 'agent',
      migrationRunId: run.id,
      request: { reference: input.sourceReference },
      createdBy: input.user.id,
      idempotencyKey: `${run.id}:inventory`,
    });
    this.store.update((state) => {
      const current = this.requireRun(state.migrationRuns, run.id);
      current.stages[0].operationIds.push(operation.id);
      current.updatedAt = new Date().toISOString();
    });
    await this.orchestrator.dispatchOperation(operation.id);
    return this.requireRun(this.store.read().migrationRuns, run.id);
  }

  async getMigration(id: string, user: AuthUser): Promise<MigrationRun> {
    const existing = this.requireRun(this.store.read().migrationRuns, id);
    this.assertAccess(user, existing.projectId, existing.environmentId, 'read');
    await this.syncMigration(id);
    return this.requireRun(this.store.read().migrationRuns, id);
  }

  listMigrations(user: AuthUser): MigrationRun[] {
    return this.store.read().migrationRuns.filter((run) => {
      try {
        this.assertAccess(user, run.projectId, run.environmentId, 'read');
        return true;
      } catch {
        return false;
      }
    });
  }

  async confirmMigrationPlan(id: string, user: AuthUser): Promise<MigrationRun> {
    const run = await this.getMigration(id, user);
    this.assertAccess(user, run.projectId, run.environmentId, 'write');
    if (run.status !== 'draft' || run.currentStage !== 'plan') {
      throw new OperationError(`Migration cannot be confirmed from ${run.status}/${run.currentStage}`);
    }
    const plan = run.plan as unknown as MigrationPlanData;
    const blocking = plan.risks?.filter((risk) => risk.blocking) || [];
    if (blocking.length) {
      throw new OperationError(`Migration plan has blocking risks: ${blocking.map((risk) => risk.code).join(', ')}`);
    }
    const project = store.getTeamProjectById(run.projectId)!;
    const validation = validateDeploymentManifestBundle({ mode: 'mock', missingConfig: [] }, plan.manifest, project.id, user);
    if (!validation.valid) {
      throw new OperationError(`Migration manifest validation failed: ${validation.skipped.map((item) => item.reason).join(' | ')}`);
    }
    return this.store.update((state) => {
      const current = this.requireRun(state.migrationRuns, id);
      current.status = 'ready';
      current.currentStage = 'validate';
      this.setStage(current, 'plan', 'passed');
      current.updatedAt = new Date().toISOString();
      return structuredClone(current);
    });
  }

  async startMigration(id: string, user: AuthUser): Promise<MigrationRun> {
    const run = await this.getMigration(id, user);
    this.assertAccess(user, run.projectId, run.environmentId, 'write');
    if (run.status !== 'ready') throw new OperationError('Migration is not ready to start');
    const operation = this.orchestrator.createOperation({
      type: 'migration.apply',
      projectId: run.projectId,
      environmentId: run.environmentId,
      executionTarget: 'server',
      migrationRunId: run.id,
      request: { manifest: (run.plan as unknown as MigrationPlanData).manifest },
      createdBy: user.id,
      idempotencyKey: `${run.id}:resource-apply`,
    });
    this.store.update((state) => {
      const current = this.requireRun(state.migrationRuns, id);
      current.status = 'running';
      current.currentStage = 'resource_apply';
      this.setStage(current, 'validate', 'passed');
      this.setStage(current, 'resource_apply', 'running');
      current.stages.find((stage) => stage.stage === 'resource_apply')!.operationIds.push(operation.id);
      current.updatedAt = new Date().toISOString();
    });
    await this.orchestrator.dispatchOperation(operation.id);
    return this.syncMigration(id);
  }

  async retryMigration(id: string, user: AuthUser): Promise<MigrationRun> {
    const run = await this.getMigration(id, user);
    this.assertAccess(user, run.projectId, run.environmentId, 'write');
    if (run.status !== 'failed' && run.status !== 'blocked') {
      throw new OperationError(`Migration cannot be retried from ${run.status}`);
    }
    return this.store.update((state) => {
      const current = this.requireRun(state.migrationRuns, id);
      current.status = 'ready';
      current.currentStage = 'validate';
      this.setStage(current, 'validate', 'pending');
      current.updatedAt = new Date().toISOString();
      return structuredClone(current);
    });
  }

  async rollbackMigration(id: string, user: AuthUser): Promise<MigrationRun> {
    const run = await this.getMigration(id, user);
    this.assertAccess(user, run.projectId, run.environmentId, 'write');
    if (user.role !== 'admin') throw new OperationError('Migration rollback requires admin', 403);
    if (!['awaiting_cutover', 'blocked', 'failed'].includes(run.status)) {
      throw new OperationError(`Migration cannot be rolled back from ${run.status}`);
    }
    try {
      const documents = YAML.parseAllDocuments((run.plan as unknown as MigrationPlanData).manifest)
        .map((document) => document.toJSON() as Record<string, unknown> | null)
        .filter((document): document is Record<string, unknown> => Boolean(document));
      const project = store.getTeamProjectById(run.projectId)!;
      const policy = validateManifestDocuments(documents, project, user, { migrationRunId: id, managed: true });
      if (!policy.valid) throw new OperationError('Migration rollback ownership validation failed', 400);
      await cleanupMigrationResources(new K8sContext(), policy.documents, run.projectId, id);
      return this.store.update((state) => {
        const current = this.requireRun(state.migrationRuns, id);
        current.status = 'cancelled';
        current.updatedAt = new Date().toISOString();
        return structuredClone(current);
      });
    } catch (error) {
      this.store.update((state) => {
        const current = this.requireRun(state.migrationRuns, id);
        current.status = 'blocked';
        current.updatedAt = new Date().toISOString();
      });
      if (error instanceof OperationError) throw error;
      throw new OperationError(error instanceof Error ? error.message : 'Migration rollback failed', 502);
    }
  }

  async cancelMigration(id: string, user: AuthUser): Promise<MigrationRun> {
    const run = await this.getMigration(id, user);
    this.assertAccess(user, run.projectId, run.environmentId, 'write');
    if (['completed', 'cancelled'].includes(run.status)) {
      throw new OperationError(`Migration cannot be cancelled from ${run.status}`);
    }
    return this.store.update((state) => {
      const current = this.requireRun(state.migrationRuns, id);
      current.status = 'cancelled';
      current.updatedAt = new Date().toISOString();
      return structuredClone(current);
    });
  }

  async syncMigration(id: string): Promise<MigrationRun> {
    let run = this.requireRun(this.store.read().migrationRuns, id);
    const operations = this.orchestrator.listOperations();
    const operationFor = (stage: MigrationStage) => {
      const operationIds = run.stages.find((item) => item.stage === stage)?.operationIds || [];
      return operations.find((item) => operationIds.includes(item.id));
    };
    const updateStatus = (
      status: MigrationRun['status'],
      stage: MigrationStage,
      stageStatus: MigrationRun['stages'][number]['status'],
      detail?: string
    ) => this.store.update((state) => {
      const current = this.requireRun(state.migrationRuns, id);
      current.status = status;
      this.setStage(current, stage, stageStatus, detail);
      current.updatedAt = new Date().toISOString();
      return structuredClone(current);
    });

    if (run.currentStage === 'inventory') {
      const operation = operationFor('inventory');
      if (!operation) return run;
      if (operation.status === 'failed') {
        return updateStatus('failed', 'inventory', 'failed', operation.error?.message);
      }
      if (operation.status === 'recovery_pending' || operation.status === 'reconciling') {
        return updateStatus('blocked', 'inventory', 'blocked', operation.error?.message);
      }
      if (operation.status !== 'succeeded') return run;
      const inventory = operation.result?.inventory as unknown as DockerInventoryResult | undefined;
      if (!inventory) throw new OperationError('Inventory operation result is missing inventory');
      const plan = buildMigrationPlan(inventory, run.target.namespace);
      return this.store.update((state) => {
        const current = this.requireRun(state.migrationRuns, id);
        current.status = 'draft';
        current.currentStage = 'plan';
        current.plan = plan as unknown as Record<string, unknown>;
        this.setStage(current, 'inventory', 'passed');
        this.setStage(current, 'plan', 'pending');
        current.updatedAt = new Date().toISOString();
        return structuredClone(current);
      });
    }

    if (run.currentStage === 'resource_apply') {
      const operation = operationFor('resource_apply');
      if (!operation) return run;
      if (operation.status === 'failed') {
        return updateStatus('failed', 'resource_apply', 'failed', operation.error?.message);
      }
      if (operation.status === 'recovery_pending' || operation.status === 'reconciling') {
        return updateStatus('blocked', 'resource_apply', 'blocked', operation.error?.message);
      }
      if (operation.status !== 'succeeded') return run;
      run = this.store.update((state) => {
        const current = this.requireRun(state.migrationRuns, id);
        current.status = 'running';
        current.currentStage = 'verify';
        this.setStage(current, 'resource_apply', 'passed');
        this.setStage(current, 'verify', 'running');
        current.updatedAt = new Date().toISOString();
        return structuredClone(current);
      });

      if (!operationFor('verify')) {
        const verification = this.orchestrator.createOperation({
          type: 'migration.verify',
          projectId: run.projectId,
          environmentId: run.environmentId,
          executionTarget: 'server',
          migrationRunId: run.id,
          request: {},
          createdBy: run.createdBy,
          idempotencyKey: `${run.id}:verify`,
        });
        this.store.update((state) => {
          const current = this.requireRun(state.migrationRuns, id);
          current.stages.find((stage) => stage.stage === 'verify')!.operationIds.push(verification.id);
          current.updatedAt = new Date().toISOString();
        });
        await this.orchestrator.dispatchOperation(verification.id);
        operations.push(this.orchestrator.getOperation(verification.id)!);
      }
      run = this.requireRun(this.store.read().migrationRuns, id);
    }

    if (run.currentStage === 'verify') {
      const operation = operationFor('verify');
      if (!operation) return run;
      if (operation.status === 'failed') {
        return updateStatus('failed', 'verify', 'failed', operation.error?.message);
      }
      if (operation.status === 'recovery_pending' || operation.status === 'reconciling') {
        return updateStatus('blocked', 'verify', 'blocked', operation.error?.message);
      }
      if (operation.status !== 'succeeded') return run;
      return this.store.update((state) => {
        const current = this.requireRun(state.migrationRuns, id);
        current.status = 'awaiting_cutover';
        current.currentStage = 'awaiting_cutover';
        this.setStage(current, 'verify', 'passed');
        current.updatedAt = new Date().toISOString();
        return structuredClone(current);
      });
    }
    return run;
  }

  private assertAccess(user: AuthUser, projectId: string, environmentId: string, action: 'read' | 'write'): void {
    const environment = store.getDevEnvironmentById(environmentId);
    if (!environment) throw new OperationError('Environment not found', 404);
    if (!canAccessProject(user, projectId, action) || !canAccessEnvironment(user, environment, action)) {
      throw new OperationError('Migration access denied', 403);
    }
  }

  private requireRun(runs: MigrationRun[], id: string): MigrationRun {
    const run = runs.find((item) => item.id === id);
    if (!run) throw new OperationError('Migration not found', 404);
    return run;
  }

  private setStage(run: MigrationRun, stage: MigrationStage, status: MigrationRun['stages'][number]['status'], detail?: string): void {
    const current = run.stages.find((item) => item.stage === stage)!;
    current.status = status;
    current.detail = detail;
    if (status === 'running' && !current.startedAt) current.startedAt = new Date().toISOString();
    if (['passed', 'failed', 'blocked'].includes(status)) current.completedAt = new Date().toISOString();
  }
}

export const migrationService = new MigrationService();
