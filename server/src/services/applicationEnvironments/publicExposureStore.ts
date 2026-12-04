import { v4 as uuidv4 } from 'uuid';
import { loadDocument, saveDocument } from '../persistence/documentStore';

export interface PublicExposure {
  id: string;
  environmentId: string;
  status: 'pending' | 'approved' | 'revoked';
  publicHost: string;
  tls: boolean;
  requestedBy: string;
  requestedAt: string;
  approvedBy?: string;
  approvedAt?: string;
  revokedBy?: string;
  revokedAt?: string;
  expiresAt?: string;
}

export interface PublicCookieCredential {
  jtiHash: string;
  exposureId: string;
  environmentId: string;
  issuedAt: string;
  revokedAt?: string;
}

interface PublicExposureState {
  version: 1;
  exposures: PublicExposure[];
  consumedJtis: string[];
  issuedJtis: string[];
  issuedCookies: PublicCookieCredential[];
}

const DOCUMENT_NAME = 'public-exposure-state';
const LEGACY_FILE_PATH = 'public-exposure-state.json';

let cachedState: PublicExposureState | undefined;

function defaultState(): PublicExposureState {
  return { version: 1, exposures: [], consumedJtis: [], issuedJtis: [], issuedCookies: [] };
}

function readState(): PublicExposureState {
  if (cachedState) {
    return cachedState;
  }
  const raw = loadDocument(DOCUMENT_NAME, LEGACY_FILE_PATH);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as PublicExposureState;
      cachedState = {
        version: 1,
        exposures: Array.isArray(parsed.exposures) ? parsed.exposures : [],
        consumedJtis: Array.isArray(parsed.consumedJtis) ? parsed.consumedJtis : [],
        issuedJtis: Array.isArray(parsed.issuedJtis) ? parsed.issuedJtis : [],
        issuedCookies: Array.isArray(parsed.issuedCookies) ? parsed.issuedCookies : [],
      };
      return cachedState;
    } catch {
      cachedState = defaultState();
      return cachedState;
    }
  }
  cachedState = defaultState();
  return cachedState;
}

function writeState(state: PublicExposureState): void {
  cachedState = state;
  saveDocument(DOCUMENT_NAME, JSON.stringify(state), LEGACY_FILE_PATH);
}

function nowIso(): string {
  return new Date().toISOString();
}

export function listExposures(): PublicExposure[] {
  return [...readState().exposures];
}

export function getExposureById(id: string): PublicExposure | undefined {
  return readState().exposures.find((exposure) => exposure.id === id);
}

export function findExposureForEnvironment(environmentId: string): PublicExposure | undefined {
  return readState().exposures
    .filter((exposure) => exposure.environmentId === environmentId)
    .sort((left, right) => new Date(right.requestedAt).getTime() - new Date(left.requestedAt).getTime())[0];
}

export function findApprovedExposureForEnvironmentAndHost(
  environmentId: string,
  publicHost: string
): PublicExposure | undefined {
  return readState().exposures
    .filter(
      (exposure) =>
        exposure.environmentId === environmentId &&
        exposure.publicHost === publicHost &&
        exposure.status === 'approved'
    )
    .sort((left, right) => new Date(right.approvedAt || right.requestedAt).getTime() - new Date(left.approvedAt || left.requestedAt).getTime())[0];
}

export interface CreateExposureInput {
  environmentId: string;
  publicHost: string;
  requestedBy: string;
}

export function createExposure(input: CreateExposureInput): PublicExposure {
  const state = readState();
  const exposure: PublicExposure = {
    id: uuidv4(),
    environmentId: input.environmentId,
    publicHost: input.publicHost,
    tls: false,
    status: 'pending',
    requestedBy: input.requestedBy,
    requestedAt: nowIso(),
  };
  state.exposures.push(exposure);
  writeState(state);
  return exposure;
}

export function approveExposure(id: string, approvedBy: string, tls: boolean): PublicExposure | undefined {
  const state = readState();
  const index = state.exposures.findIndex((exposure) => exposure.id === id);
  if (index === -1) {
    return undefined;
  }
  state.exposures[index] = {
    ...state.exposures[index],
    status: 'approved',
    tls,
    approvedBy,
    approvedAt: nowIso(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
  writeState(state);
  return state.exposures[index];
}

export function revokeExposure(id: string, revokedBy: string): PublicExposure | undefined {
  const state = readState();
  const index = state.exposures.findIndex((exposure) => exposure.id === id);
  if (index === -1) {
    return undefined;
  }
  state.exposures[index] = {
    ...state.exposures[index],
    status: 'revoked',
    revokedBy,
    revokedAt: nowIso(),
  };
  // Revocation invalidates all issued but unconsumed share tokens for this exposure.
  state.consumedJtis.push(...state.issuedJtis);
  state.issuedJtis = [];
  // Revocation invalidates all cookies issued for this exposure.
  state.issuedCookies.forEach((credential) => {
    if (credential.exposureId === id && !credential.revokedAt) {
      credential.revokedAt = nowIso();
    }
  });
  writeState(state);
  return state.exposures[index];
}

export function supersedeApprovedExposures(
  environmentId: string,
  publicHost: string,
  currentExposureId: string,
  revokedBy: string
): void {
  const state = readState();
  let changed = false;
  state.exposures.forEach((exposure) => {
    if (
      exposure.environmentId === environmentId &&
      exposure.publicHost === publicHost &&
      exposure.status === 'approved' &&
      exposure.id !== currentExposureId
    ) {
      exposure.status = 'revoked';
      exposure.revokedBy = revokedBy;
      exposure.revokedAt = nowIso();
      state.issuedCookies.forEach((credential) => {
        if (credential.exposureId === exposure.id && !credential.revokedAt) {
          credential.revokedAt = nowIso();
        }
      });
      changed = true;
    }
  });
  if (changed) {
    writeState(state);
  }
}

export function markJtiIssued(jtiHash: string): void {
  const state = readState();
  if (!state.issuedJtis.includes(jtiHash)) {
    state.issuedJtis.push(jtiHash);
    writeState(state);
  }
}

export function isJtiConsumed(jtiHash: string): boolean {
  return readState().consumedJtis.includes(jtiHash);
}

export function consumeJti(jtiHash: string): void {
  const state = readState();
  if (!state.consumedJtis.includes(jtiHash)) {
    state.consumedJtis.push(jtiHash);
  }
  state.issuedJtis = state.issuedJtis.filter((item) => item !== jtiHash);
  writeState(state);
}

export function issueCookieCredential(credential: Omit<PublicCookieCredential, 'issuedAt'>): void {
  const state = readState();
  state.issuedCookies.push({ ...credential, issuedAt: nowIso() });
  writeState(state);
}

export function isCookieCredentialValid(jtiHash: string): boolean {
  const credential = readState().issuedCookies.find((item) => item.jtiHash === jtiHash);
  if (!credential) {
    return false;
  }
  return !credential.revokedAt;
}

export function clearExposures(): void {
  cachedState = defaultState();
  writeState(cachedState);
}

export const publicExposureStore = {
  list: listExposures,
  getById: getExposureById,
  findForEnvironment: findExposureForEnvironment,
  findApprovedForEnvironmentAndHost: findApprovedExposureForEnvironmentAndHost,
  create: createExposure,
  approve: approveExposure,
  revoke: revokeExposure,
  supersedeApproved: supersedeApprovedExposures,
  markJtiIssued,
  isJtiConsumed,
  consumeJti,
  issueCookieCredential,
  isCookieCredentialValid,
  clear: clearExposures,
};
