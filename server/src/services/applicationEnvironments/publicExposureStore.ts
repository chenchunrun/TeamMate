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
  issuedShareJtis: Record<string, string[]>;
  issuedCookies: PublicCookieCredential[];
}

const DOCUMENT_NAME = 'public-exposure-state';
const LEGACY_FILE_PATH = 'public-exposure-state.json';

let cachedState: PublicExposureState | undefined;

function defaultState(): PublicExposureState {
  return { version: 1, exposures: [], consumedJtis: [], issuedJtis: [], issuedShareJtis: {}, issuedCookies: [] };
}

function normalizePublicHost(value: string): string {
  return value.toLowerCase();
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
        issuedShareJtis: parsed.issuedShareJtis && typeof parsed.issuedShareJtis === 'object'
          ? parsed.issuedShareJtis
          : {},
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
  const normalized = normalizePublicHost(publicHost);
  return readState().exposures
    .filter(
      (exposure) =>
        exposure.environmentId === environmentId &&
        normalizePublicHost(exposure.publicHost) === normalized &&
        exposure.status === 'approved'
    )
    .sort((left, right) => new Date(right.approvedAt || right.requestedAt).getTime() - new Date(left.approvedAt || left.requestedAt).getTime())[0];
}

/** The approved exposure a public host leads to, whichever environment holds it. */
export function findApprovedExposureForHost(publicHost: string): PublicExposure | undefined {
  const normalized = normalizePublicHost(publicHost);
  return readState().exposures
    .filter((exposure) => exposure.status === 'approved' && normalizePublicHost(exposure.publicHost) === normalized)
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
    publicHost: normalizePublicHost(input.publicHost),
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

function consumeShareJtisForExposure(state: PublicExposureState, exposureId: string): void {
  const hashes = state.issuedShareJtis[exposureId];
  if (!hashes || hashes.length === 0) {
    return;
  }
  hashes.forEach((hash) => {
    if (!state.consumedJtis.includes(hash)) {
      state.consumedJtis.push(hash);
    }
  });
  state.issuedJtis = state.issuedJtis.filter((hash) => !hashes.includes(hash));
  delete state.issuedShareJtis[exposureId];
}

function revokeExposureCookies(state: PublicExposureState, exposureId: string): void {
  state.issuedCookies.forEach((credential) => {
    if (credential.exposureId === exposureId && !credential.revokedAt) {
      credential.revokedAt = nowIso();
    }
  });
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
  // Revocation invalidates all share tokens and cookies issued for this exposure.
  consumeShareJtisForExposure(state, id);
  revokeExposureCookies(state, id);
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
  const normalized = normalizePublicHost(publicHost);
  let changed = false;
  state.exposures.forEach((exposure) => {
    if (
      exposure.environmentId === environmentId &&
      normalizePublicHost(exposure.publicHost) === normalized &&
      exposure.status === 'approved' &&
      exposure.id !== currentExposureId
    ) {
      exposure.status = 'revoked';
      exposure.revokedBy = revokedBy;
      exposure.revokedAt = nowIso();
      consumeShareJtisForExposure(state, exposure.id);
      revokeExposureCookies(state, exposure.id);
      changed = true;
    }
  });
  if (changed) {
    writeState(state);
  }
}

export function markShareJtiIssued(jtiHash: string, exposureId: string): void {
  const state = readState();
  if (!state.issuedJtis.includes(jtiHash)) {
    state.issuedJtis.push(jtiHash);
  }
  const exposureHashes = state.issuedShareJtis[exposureId] || [];
  if (!exposureHashes.includes(jtiHash)) {
    exposureHashes.push(jtiHash);
    state.issuedShareJtis[exposureId] = exposureHashes;
  }
  writeState(state);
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
  Object.keys(state.issuedShareJtis).forEach((exposureId) => {
    state.issuedShareJtis[exposureId] = state.issuedShareJtis[exposureId].filter((item) => item !== jtiHash);
    if (state.issuedShareJtis[exposureId].length === 0) {
      delete state.issuedShareJtis[exposureId];
    }
  });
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
  findApprovedForHost: findApprovedExposureForHost,
  create: createExposure,
  approve: approveExposure,
  revoke: revokeExposure,
  supersedeApproved: supersedeApprovedExposures,
  markShareJtiIssued,
  isJtiConsumed,
  consumeJti,
  issueCookieCredential,
  isCookieCredentialValid,
  clear: clearExposures,
};
