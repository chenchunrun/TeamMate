import { join } from 'path';
import { loadDocument, saveDocument } from '../persistence/documentStore';
import type { ReliableOperationsState } from './types';

export interface OperationsPersistence {
  load: () => string | null;
  save: (data: string) => void;
}

function emptyState(): ReliableOperationsState {
  return {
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
  };
}

function parseState(raw: string): ReliableOperationsState {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('Invalid reliable operations state JSON');
  }
  const state = value as Partial<ReliableOperationsState> | null;
  if (
    state?.version !== 1
    || !Array.isArray(state.agents)
    || !Array.isArray(state.operations)
    || !Array.isArray(state.migrationRuns)
    || !Array.isArray(state.idempotencyRecords)
  ) {
    throw new Error('Invalid reliable operations state schema');
  }
  return {
    ...state,
    bindingSessions: Array.isArray(state.bindingSessions) ? state.bindingSessions : [],
    workspaces: Array.isArray(state.workspaces) ? state.workspaces : [],
    applicationEnvironments: Array.isArray(state.applicationEnvironments) ? state.applicationEnvironments : [],
    environmentVersions: Array.isArray(state.environmentVersions) ? state.environmentVersions : [],
    deliveryRuns: Array.isArray(state.deliveryRuns) ? state.deliveryRuns : [],
  } as ReliableOperationsState;
}

const defaultPersistence: OperationsPersistence = {
  load: () => loadDocument(
    'reliable-operations-state',
    join(process.cwd(), '.runtime', 'reliable-operations-state.json')
  ),
  save: (data) => saveDocument(
    'reliable-operations-state',
    data,
    join(process.cwd(), '.runtime', 'reliable-operations-state.json')
  ),
};

export class ReliableOperationsStore {
  constructor(private readonly persistence: OperationsPersistence = defaultPersistence) {}

  read(): ReliableOperationsState {
    const raw = this.persistence.load();
    return raw === null ? emptyState() : parseState(raw);
  }

  update<T>(mutate: (state: ReliableOperationsState) => T): T {
    const state = structuredClone(this.read());
    const result = mutate(state);
    this.persistence.save(JSON.stringify(state, null, 2));
    return result;
  }
}

export const reliableOperationsStore = new ReliableOperationsStore();
