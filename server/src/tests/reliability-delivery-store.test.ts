import {
  ReliableOperationsStore,
} from '../services/operations/store';
import type {
  Workspace,
  ApplicationEnvironment,
  EnvironmentVersion,
  DeliveryRun,
} from '../services/operations/types';

function memoryPersistence(initial: string | null = null) {
  let raw = initial;
  return {
    load: () => raw,
    save: (value: string) => { raw = value; },
    readRaw: () => raw,
  };
}

describe('reliability delivery store', () => {
  it('persists delivery workspaces environments and versions after restart', () => {
    const persistence = memoryPersistence();
    const store = new ReliableOperationsStore(persistence);

    const workspace: Workspace = {
      id: 'ws-1',
      projectId: 'project-1',
      environmentId: 'env-1',
      name: 'Production Workspace',
      rootReference: '/host/workspaces/production',
      defaultDockerfile: 'Dockerfile',
      createdBy: 'user-1',
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z',
    };

    const environment: ApplicationEnvironment = {
      id: 'env-1',
      workspaceId: 'ws-1',
      name: 'Staging',
      kind: 'staging',
      target: { namespace: 'staging-ns' },
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z',
    };

    const version: EnvironmentVersion = {
      id: 'ver-1',
      environmentId: 'env-1',
      workspaceId: 'ws-1',
      image: 'registry.example.com/app',
      tag: 'v1.2.3',
      status: 'active',
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z',
    };

    const deliveryRun: DeliveryRun = {
      id: 'dr-1',
      workspaceId: 'ws-1',
      environmentId: 'env-1',
      versionId: 'ver-1',
      status: 'succeeded',
      requestHash: 'hash-a',
      createdBy: 'user-1',
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z',
      completedAt: '2026-11-29T00:01:00.000Z',
    };

    store.update((state) => {
      state.workspaces.push(workspace);
      state.applicationEnvironments.push(environment);
      state.environmentVersions.push(version);
      state.deliveryRuns.push(deliveryRun);
      return undefined;
    });

    const restored = new ReliableOperationsStore(persistence).read();

    expect(restored.workspaces[0]).toEqual(workspace);
    expect(restored.applicationEnvironments[0]).toEqual(environment);
    expect(restored.environmentVersions[0]).toEqual(version);
    expect(restored.deliveryRuns[0]).toEqual(deliveryRun);
  });

  it('defaults new collections for legacy reliable operation state', () => {
    const legacy = JSON.stringify({
      version: 1,
      agents: [],
      operations: [],
      migrationRuns: [],
      idempotencyRecords: [],
    });

    const restored = new ReliableOperationsStore(memoryPersistence(legacy)).read();

    expect(restored.workspaces).toEqual([]);
    expect(restored.deliveryRuns).toEqual([]);
    expect(restored.applicationEnvironments).toEqual([]);
    expect(restored.environmentVersions).toEqual([]);
  });

  it('replays identical delivery idempotency key and rejects a conflicting request', () => {
    const persistence = memoryPersistence();
    const store = new ReliableOperationsStore(persistence);
    const scope = 'delivery';
    const key = 'deploy-app-v1.2.3';
    const requestHash = 'hash-identical';
    const deliveryRunId = 'dr-1';

    function upsertDelivery(state: { idempotencyRecords: Array<{ scope: string; key: string; requestHash: string; deliveryRunId?: string; createdAt: string }> }, requestHashValue: string): string | undefined {
      const existing = state.idempotencyRecords.find(
        (record) => record.scope === scope && record.key === key
      );
      if (existing) {
        if (existing.requestHash !== requestHashValue) {
          throw Object.assign(new Error('409 Conflict'), { statusCode: 409 });
        }
        return existing.deliveryRunId;
      }
      state.idempotencyRecords.push({
        scope,
        key,
        requestHash: requestHashValue,
        deliveryRunId,
        createdAt: '2026-11-29T00:00:00.000Z',
      });
      return deliveryRunId;
    }

    const first = store.update((state) => upsertDelivery(state, requestHash));
    expect(first).toBe(deliveryRunId);

    const replay = store.update((state) => upsertDelivery(state, requestHash));
    expect(replay).toBe(deliveryRunId);

    expect(() => store.update((state) => upsertDelivery(state, 'hash-conflict'))).toThrow('409 Conflict');
  });
});
