import { createHash, randomBytes } from 'crypto';
import { reliableOperationsStore, ReliableOperationsStore } from './store';
import type {
  Operation,
  OperationStatus,
  OperationType,
} from './types';
import type {
  OperationDispatcher,
  OperationReconciler,
  ReconciliationResult,
} from './reconciliation';

export class OperationError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

export interface CreateOperationInput {
  type: OperationType;
  projectId: string;
  environmentId?: string;
  executionTarget: 'agent' | 'server';
  migrationRunId?: string;
  deliveryRunId?: string;
  request: Record<string, unknown>;
  createdBy: string;
  idempotencyKey?: string;
  maxAttempts?: number;
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, normalize(item)])
    );
  }
  return value;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(normalize(value));
}

export function hashOperationRequest(request: Record<string, unknown>): string {
  return createHash('sha256').update(stableStringify(request)).digest('hex');
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function isTerminal(status: OperationStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

export class OperationOrchestrator {
  private dispatcher?: OperationDispatcher;
  private readonly dispatchers = new Map<OperationType, OperationDispatcher>();
  private readonly reconcilers = new Map<OperationType, OperationReconciler>();
  private readonly now: () => number;
  private readonly leaseMs: number;

  constructor(
    private readonly store: ReliableOperationsStore = reliableOperationsStore,
    options: { now?: () => number; leaseMs?: number } = {}
  ) {
    this.now = options.now || Date.now;
    this.leaseMs = options.leaseMs || 60_000;
  }

  setDispatcher(dispatcher: OperationDispatcher): void {
    this.dispatcher = dispatcher;
  }

  setTypedDispatcher(type: OperationType, dispatcher: OperationDispatcher): void {
    this.dispatchers.set(type, dispatcher);
  }

  hasDispatcher(): boolean {
    return Boolean(this.dispatcher) || this.dispatchers.size > 0;
  }

  setReconciler(type: OperationType, reconciler: OperationReconciler): void {
    this.reconcilers.set(type, reconciler);
  }

  createOperation(input: CreateOperationInput): Operation {
    if (input.executionTarget === 'agent' && !input.environmentId) {
      throw new OperationError('environmentId is required for Agent operations');
    }
    const requestHash = hashOperationRequest(input.request);
    const now = new Date(this.now()).toISOString();
    return this.store.update((state) => {
      if (input.idempotencyKey) {
        const scope = `${input.createdBy}:${input.type}:${input.projectId}`;
        const existing = state.idempotencyRecords.find(
          (item) => item.scope === scope && item.key === input.idempotencyKey
        );
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new OperationError('Idempotency key already used with a different request', 409);
          }
          const operation = state.operations.find((item) => item.id === existing.operationId);
          if (operation) return clone(operation);
        }
      }

      const operation: Operation = {
        id: randomBytes(16).toString('hex'),
        commandId: randomBytes(32).toString('hex'),
        type: input.type,
        projectId: input.projectId,
        environmentId: input.environmentId,
        executionTarget: input.executionTarget,
        migrationRunId: input.migrationRunId,
        deliveryRunId: input.deliveryRunId,
        status: 'queued',
        request: clone(input.request),
        requestHash,
        attempt: 0,
        maxAttempts: input.maxAttempts || 3,
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
      };
      state.operations.push(operation);
      if (input.idempotencyKey) {
        state.idempotencyRecords.push({
          scope: `${input.createdBy}:${input.type}:${input.projectId}`,
          key: input.idempotencyKey,
          requestHash,
          operationId: operation.id,
          createdAt: now,
        });
      }
      return clone(operation);
    });
  }

  getOperation(id: string): Operation | undefined {
    const operation = this.store.read().operations.find((item) => item.id === id);
    return operation ? clone(operation) : undefined;
  }

  listOperations(): Operation[] {
    return clone(this.store.read().operations);
  }

  async dispatchOperation(id: string): Promise<Operation> {
    const initial = this.getOperation(id);
    const dispatcher = initial ? this.dispatchers.get(initial.type) || this.dispatcher : undefined;
    let operation = this.store.update((state) => {
      const current = state.operations.find((item) => item.id === id);
      if (!current) throw new OperationError('Operation not found', 404);
      if (current.status !== 'queued' && current.status !== 'waiting_for_agent') {
        throw new OperationError(`Invalid operation transition: ${current.status} -> dispatched`);
      }
      if (current.attempt >= current.maxAttempts) {
        throw new OperationError('Operation retry limit reached');
      }
      if (current.executionTarget === 'agent' && !dispatcher) {
        current.status = 'waiting_for_agent';
        current.updatedAt = new Date(this.now()).toISOString();
        return current;
      }
      if (current.executionTarget === 'agent' && !current.environmentId) {
        throw new OperationError('environmentId is required for Agent operations');
      }
      current.attempt += 1;
      current.commandId = randomBytes(32).toString('hex');
      current.status = 'dispatched';
      current.leaseExpiresAt = new Date(this.now() + this.leaseMs).toISOString();
      current.error = undefined;
      current.updatedAt = new Date(this.now()).toISOString();
      return current;
    });

    if (operation.status === 'dispatched') {
      if (!dispatcher) throw new OperationError('No operation dispatcher registered');
      try {
        await dispatcher(clone(operation));
      } catch (error) {
        operation = this.store.update((state) => {
          const current = state.operations.find((item) => item.id === id)!;
          current.status = current.executionTarget === 'agent' ? 'waiting_for_agent' : 'recovery_pending';
          current.error = {
            code: 'dispatch_failed',
            message: error instanceof Error ? error.message : 'Operation dispatch failed',
            retryable: true,
          };
          current.updatedAt = new Date(this.now()).toISOString();
          return current;
        });
      }
    }
    return clone(operation);
  }

  async acknowledgeOperation(input: {
    id: string;
    commandId: string;
    accepted: boolean;
    error?: string;
  }): Promise<Operation> {
    return this.store.update((state) => {
      const operation = this.requireOperation(state.operations, input.id);
      this.requireCommand(operation, input.commandId);
      if (operation.status !== 'dispatched') {
        throw new OperationError(`Invalid operation transition: ${operation.status} -> acknowledged`);
      }
      operation.status = input.accepted ? 'acknowledged' : 'waiting_for_agent';
      if (!input.accepted) {
        operation.error = {
          code: 'agent_rejected', message: input.error || 'Agent rejected operation', retryable: true,
        };
      }
      this.touch(operation);
      return clone(operation);
    });
  }

  async progressOperation(input: { id: string; commandId: string; detail?: string }): Promise<Operation> {
    return this.store.update((state) => {
      const operation = this.requireOperation(state.operations, input.id);
      this.requireCommand(operation, input.commandId);
      if (!['dispatched', 'acknowledged', 'running'].includes(operation.status)) {
        throw new OperationError(`Invalid operation transition: ${operation.status} -> running`);
      }
      operation.status = 'running';
      this.touch(operation, true);
      return clone(operation);
    });
  }

  async completeOperation(input: {
    id: string;
    commandId: string;
    requestHash: string;
    result: Record<string, unknown>;
  }): Promise<Operation> {
    return this.store.update((state) => {
      const operation = this.requireOperation(state.operations, input.id);
      this.requireCommand(operation, input.commandId);
      if (operation.requestHash !== input.requestHash) throw new OperationError('Operation request hash mismatch');
      if (operation.status === 'succeeded') {
        if (stableStringify(operation.result) !== stableStringify(input.result)) {
          throw new OperationError('Conflicting operation result', 409);
        }
        return clone(operation);
      }
      if (isTerminal(operation.status) || ['queued', 'waiting_for_agent'].includes(operation.status)) {
        throw new OperationError(`Invalid operation transition: ${operation.status} -> succeeded`);
      }
      operation.result = clone(input.result);
      operation.status = 'succeeded';
      operation.completedAt = new Date(this.now()).toISOString();
      operation.leaseExpiresAt = undefined;
      operation.error = undefined;
      this.touch(operation);
      return clone(operation);
    });
  }

  async failOperation(input: {
    id: string;
    commandId: string;
    error: { code: string; message: string; retryable: boolean };
  }): Promise<Operation> {
    return this.store.update((state) => {
      const operation = this.requireOperation(state.operations, input.id);
      this.requireCommand(operation, input.commandId);
      if (operation.status === 'failed') {
        if (stableStringify(operation.error) !== stableStringify(input.error)) {
          throw new OperationError('Conflicting operation failure', 409);
        }
        return clone(operation);
      }
      if (isTerminal(operation.status) || ['queued', 'waiting_for_agent'].includes(operation.status)) {
        throw new OperationError(`Invalid operation transition: ${operation.status} -> failed`);
      }
      operation.status = 'failed';
      operation.error = clone(input.error);
      operation.completedAt = new Date(this.now()).toISOString();
      operation.leaseExpiresAt = undefined;
      this.touch(operation);
      return clone(operation);
    });
  }

  disconnectOperation(id: string): Operation {
    return this.store.update((state) => {
      const operation = this.requireOperation(state.operations, id);
      if (['dispatched', 'acknowledged', 'running'].includes(operation.status)) {
        operation.status = 'recovery_pending';
        this.touch(operation);
      }
      return clone(operation);
    });
  }

  cancelOperation(id: string): Operation {
    return this.store.update((state) => {
      const operation = this.requireOperation(state.operations, id);
      if (isTerminal(operation.status) || operation.status === 'cancelled') {
        return clone(operation);
      }
      operation.status = 'cancelled';
      operation.completedAt = new Date(this.now()).toISOString();
      operation.leaseExpiresAt = undefined;
      this.touch(operation);
      return clone(operation);
    });
  }

  async recoverOperations(): Promise<Array<{ id: string; status: OperationStatus; error?: string }>> {
    const candidates = this.listOperations().filter((operation) => {
      if (isTerminal(operation.status) || operation.status === 'queued' || operation.status === 'waiting_for_agent') {
        return false;
      }
      if (operation.status === 'recovery_pending' || operation.status === 'reconciling') return true;
      return !operation.leaseExpiresAt || new Date(operation.leaseExpiresAt).getTime() <= this.now();
    });
    const results: Array<{ id: string; status: OperationStatus; error?: string }> = [];

    for (const candidate of candidates) {
      const operation = this.store.update((state) => {
        const current = this.requireOperation(state.operations, candidate.id);
        current.status = 'reconciling';
        this.touch(current);
        return clone(current);
      });
      const reconciler = this.reconcilers.get(operation.type);
      if (!reconciler) {
        const message = `No reconciler registered for ${operation.type}`;
        results.push({ id: operation.id, status: 'reconciling', error: message });
        continue;
      }

      try {
        const reconciled: ReconciliationResult = await reconciler(operation);
        if (reconciled.outcome === 'succeeded') {
          const completed = await this.completeOperation({
            id: operation.id,
            commandId: operation.commandId,
            requestHash: operation.requestHash,
            result: reconciled.result,
          });
          results.push({ id: operation.id, status: completed.status });
        } else if (reconciled.outcome === 'failed') {
          const failed = await this.failOperation({
            id: operation.id, commandId: operation.commandId, error: reconciled.error,
          });
          results.push({ id: operation.id, status: failed.status });
        } else if (reconciled.outcome === 'retry') {
          const retry = this.store.update((state) => {
            const current = this.requireOperation(state.operations, operation.id);
            if (current.attempt >= current.maxAttempts) {
              current.status = 'failed';
              current.error = { code: 'retry_limit', message: 'Operation retry limit reached', retryable: false };
              current.completedAt = new Date(this.now()).toISOString();
            } else {
              current.status = 'queued';
            }
            this.touch(current);
            return current;
          });
          results.push({ id: operation.id, status: retry.status });
        } else {
          const blocked = this.store.update((state) => {
            const current = this.requireOperation(state.operations, operation.id);
            current.status = 'recovery_pending';
            current.error = reconciled.error;
            this.touch(current);
            return current;
          });
          results.push({ id: operation.id, status: blocked.status, error: blocked.error?.message });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Operation reconciliation failed';
        results.push({ id: operation.id, status: 'reconciling', error: message });
      }
    }
    return results;
  }

  private requireOperation(operations: Operation[], id: string): Operation {
    const operation = operations.find((item) => item.id === id);
    if (!operation) throw new OperationError('Operation not found', 404);
    return operation;
  }

  private requireCommand(operation: Operation, commandId: string): void {
    if (operation.commandId !== commandId) throw new OperationError('Operation command mismatch', 409);
  }

  private touch(operation: Operation, renewLease = false): void {
    operation.updatedAt = new Date(this.now()).toISOString();
    if (renewLease) operation.leaseExpiresAt = new Date(this.now() + this.leaseMs).toISOString();
  }
}

export const operationOrchestrator = new OperationOrchestrator();
