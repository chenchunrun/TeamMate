import { OperationOrchestrator } from '../services/operations/orchestrator';
import { ReliableOperationsStore } from '../services/operations/store';

function harness() {
  let raw: string | null = null;
  const store = new ReliableOperationsStore({
    load: () => raw,
    save: (value: string) => { raw = value; },
  });
  let now = 1_000_000;
  const orchestrator = new OperationOrchestrator(store, { now: () => now, leaseMs: 1000 });
  return {
    store,
    orchestrator,
    advance: (ms: number) => { now += ms; },
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    type: 'image.push' as const,
    projectId: 'project-1',
    environmentId: 'env-codex',
    executionTarget: 'agent' as const,
    request: { sourceImage: 'app:v1', targetImage: 'harbor/app:v1' },
    createdBy: 'user-1',
    ...overrides,
  };
}

describe('operation orchestrator', () => {
  it('persists before dispatch and deduplicates only identical idempotent requests', async () => {
    const { orchestrator, store } = harness();
    const dispatcher = jest.fn().mockResolvedValue(undefined);
    orchestrator.setDispatcher(dispatcher);

    const created = orchestrator.createOperation(input({ idempotencyKey: 'push-1' }));
    expect(store.read().operations).toHaveLength(1);
    expect(orchestrator.createOperation(input({ idempotencyKey: 'push-1' })).id).toBe(created.id);
    expect(() => orchestrator.createOperation(input({
      idempotencyKey: 'push-1',
      request: { sourceImage: 'app:v2', targetImage: 'harbor/app:v2' },
    }))).toThrow(expect.objectContaining({ statusCode: 409 }));

    await orchestrator.dispatchOperation(created.id);
    expect(dispatcher).toHaveBeenCalledWith(expect.objectContaining({ id: created.id, attempt: 1 }));
  });

  it('follows the valid lifecycle and accepts an identical duplicate result', async () => {
    const { orchestrator } = harness();
    orchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
    const created = orchestrator.createOperation(input());
    const dispatched = await orchestrator.dispatchOperation(created.id);

    await orchestrator.acknowledgeOperation({ id: created.id, commandId: dispatched.commandId, accepted: true });
    await orchestrator.progressOperation({ id: created.id, commandId: dispatched.commandId, detail: 'pushing' });
    await orchestrator.completeOperation({
      id: created.id,
      commandId: dispatched.commandId,
      requestHash: dispatched.requestHash,
      result: { digest: 'sha256:abc' },
    });
    const duplicate = await orchestrator.completeOperation({
      id: created.id,
      commandId: dispatched.commandId,
      requestHash: dispatched.requestHash,
      result: { digest: 'sha256:abc' },
    });

    expect(duplicate.status).toBe('succeeded');
    expect(duplicate.result).toEqual({ digest: 'sha256:abc' });
  });

  it('rejects invalid transitions and conflicting results', async () => {
    const { orchestrator } = harness();
    const created = orchestrator.createOperation(input());
    await expect(orchestrator.acknowledgeOperation({
      id: created.id, commandId: created.commandId, accepted: true,
    })).rejects.toThrow('Invalid operation transition');

    orchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
    const dispatched = await orchestrator.dispatchOperation(created.id);
    await orchestrator.completeOperation({
      id: created.id, commandId: dispatched.commandId, requestHash: dispatched.requestHash, result: { digest: 'sha256:abc' },
    });
    await expect(orchestrator.completeOperation({
      id: created.id, commandId: dispatched.commandId, requestHash: dispatched.requestHash, result: { digest: 'sha256:different' },
    })).rejects.toThrow('Conflicting operation result');
  });

  it('marks a disconnected operation for recovery and reconciles expired leases', async () => {
    const { orchestrator, advance } = harness();
    orchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
    const created = orchestrator.createOperation(input());
    const dispatched = await orchestrator.dispatchOperation(created.id);
    await orchestrator.acknowledgeOperation({ id: created.id, commandId: dispatched.commandId, accepted: true });
    await orchestrator.progressOperation({ id: created.id, commandId: dispatched.commandId, detail: 'pushing' });

    orchestrator.disconnectOperation(created.id);
    expect(orchestrator.getOperation(created.id)?.status).toBe('recovery_pending');
    advance(1001);

    const withoutReconciler = await orchestrator.recoverOperations();
    expect(withoutReconciler[0]).toMatchObject({ id: created.id, status: 'reconciling' });
    expect(withoutReconciler[0].error).toContain('No reconciler');
    expect(orchestrator.getOperation(created.id)?.completedAt).toBeUndefined();

    orchestrator.setReconciler('image.push', async () => ({
      outcome: 'succeeded', result: { digest: 'sha256:verified' },
    }));
    const recovered = await orchestrator.recoverOperations();
    expect(recovered[0].status).toBe('succeeded');
    expect(orchestrator.getOperation(created.id)?.result).toEqual({ digest: 'sha256:verified' });
  });
});
