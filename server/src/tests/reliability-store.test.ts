import { ReliableOperationsStore } from '../services/operations/store';

function memoryPersistence(initial: string | null = null) {
  let raw = initial;
  return {
    load: () => raw,
    save: (value: string) => { raw = value; },
    readRaw: () => raw,
  };
}

describe('reliable operations store', () => {
  it('returns an empty versioned state', () => {
    const store = new ReliableOperationsStore(memoryPersistence());

    expect(store.read()).toEqual({
      version: 1,
      agents: [],
      bindingSessions: [],
      operations: [],
      migrationRuns: [],
      idempotencyRecords: [],
      workspaces: [],
      applicationEnvironments: [],
      environmentVersions: [],
      deliveryRuns: [],
    });
  });

  it('persists updates for a new store instance without raw credentials', () => {
    const persistence = memoryPersistence();
    const store = new ReliableOperationsStore(persistence);

    store.update((state) => {
      state.agents.push({
        environmentId: 'env-codex',
        credentialHash: 'a'.repeat(64),
        credentialIssuedAt: '2026-11-26T00:00:00.000Z',
        protocolVersion: 'teamwork.agent.v1',
        capabilities: ['docker.inventory'],
        clientType: 'codex',
      });
    });
    const restored = new ReliableOperationsStore(persistence).read();

    expect(restored.agents[0]).toMatchObject({
      environmentId: 'env-codex',
      clientType: 'codex',
      capabilities: ['docker.inventory'],
    });
    expect(persistence.readRaw()).toContain('"credentialHash"');
    expect(persistence.readRaw()).not.toContain('"token"');
    expect(persistence.readRaw()).not.toContain('"plainTextToken"');
  });

  it('rejects corrupt persisted JSON', () => {
    const store = new ReliableOperationsStore(memoryPersistence('{not-json'));

    expect(() => store.read()).toThrow('Invalid reliable operations state JSON');
  });
});
