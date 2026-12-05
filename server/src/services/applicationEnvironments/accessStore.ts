import { v4 as uuidv4 } from 'uuid';
import { loadDocument, saveDocument } from '../persistence/documentStore';

export interface AccessGrant {
  id: string;
  environmentId: string;
  userId: string;
  role: 'tester' | 'viewer';
  status: 'active' | 'revoked' | 'expired';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
  revokedAt?: string;
  revokedBy?: string;
}

interface AccessState {
  version: 1;
  grants: AccessGrant[];
}

const DOCUMENT_NAME = 'application-access-state';
const LEGACY_FILE_PATH = 'application-access-state.json';

let cachedState: AccessState | undefined;

function defaultState(): AccessState {
  return { version: 1, grants: [] };
}

function readState(): AccessState {
  if (cachedState) {
    return cachedState;
  }
  const raw = loadDocument(DOCUMENT_NAME, LEGACY_FILE_PATH);
  if (raw) {
    try {
      cachedState = JSON.parse(raw) as AccessState;
      return cachedState;
    } catch {
      cachedState = defaultState();
      return cachedState;
    }
  }
  cachedState = defaultState();
  return cachedState;
}

function writeState(state: AccessState): void {
  cachedState = state;
  saveDocument(DOCUMENT_NAME, JSON.stringify(state), LEGACY_FILE_PATH);
}

function nowIso(): string {
  return new Date().toISOString();
}

export function listGrants(): AccessGrant[] {
  return [...readState().grants];
}

export function listGrantsForEnvironment(environmentId: string): AccessGrant[] {
  return readState().grants.filter((grant) => grant.environmentId === environmentId);
}

export function listGrantsForUser(userId: string): AccessGrant[] {
  return readState().grants.filter((grant) => grant.userId === userId);
}

export function getGrantById(id: string): AccessGrant | undefined {
  return readState().grants.find((grant) => grant.id === id);
}

export function findActiveGrant(environmentId: string, userId: string): AccessGrant | undefined {
  const now = Date.now();
  return readState().grants.find((grant) => {
    if (grant.environmentId !== environmentId || grant.userId !== userId) {
      return false;
    }
    if (grant.status === 'revoked') {
      return false;
    }
    if (grant.status === 'expired') {
      return false;
    }
    if (grant.expiresAt && new Date(grant.expiresAt).getTime() <= now) {
      return false;
    }
    return true;
  });
}

export interface CreateGrantInput {
  environmentId: string;
  userId: string;
  role?: 'tester' | 'viewer';
  grantedBy: string;
  expiresAt?: string;
}

export function createGrant(input: CreateGrantInput): AccessGrant {
  const state = readState();
  const now = nowIso();
  const grant: AccessGrant = {
    id: uuidv4(),
    environmentId: input.environmentId,
    userId: input.userId,
    role: input.role || 'tester',
    status: 'active',
    createdBy: input.grantedBy,
    createdAt: now,
    updatedAt: now,
    expiresAt: input.expiresAt,
  };
  state.grants.push(grant);
  writeState(state);
  return grant;
}

export function revokeGrant(id: string, revokedBy: string): AccessGrant | undefined {
  const state = readState();
  const index = state.grants.findIndex((grant) => grant.id === id);
  if (index === -1) {
    return undefined;
  }
  state.grants[index] = {
    ...state.grants[index],
    status: 'revoked',
    revokedAt: nowIso(),
    revokedBy,
    updatedAt: nowIso(),
  };
  writeState(state);
  return state.grants[index];
}

export function clearGrants(): void {
  cachedState = defaultState();
  writeState(cachedState);
}

export const accessStore = {
  list: listGrants,
  listForEnvironment: listGrantsForEnvironment,
  listForUser: listGrantsForUser,
  getById: getGrantById,
  findActive: findActiveGrant,
  create: createGrant,
  revoke: revokeGrant,
  clear: clearGrants,
};
