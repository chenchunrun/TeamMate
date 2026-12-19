import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { join } from 'path';
import { loadDocument, saveDocument } from './persistence/documentStore';
import { sealSecret, openSecret } from './secretBox';
import { store } from './store';
import { ALLOWED_API_TOKEN_SCOPES } from './apiTokens';
import type { ApiTokenScope, AuthUser } from '../types';

/**
 * Agent access keys (AK/SK): the credential kind for machine clients. The
 * access key id identifies the credential and may appear anywhere; the secret
 * key never travels — only its HMAC signature does. The secret is returned
 * once at creation/rotation and is stored sealed (see secretBox).
 *
 * Signature scheme v1, over the four request headers X-TAK-Key,
 * X-TAK-Timestamp (epoch seconds), X-TAK-Nonce and X-TAK-Signature:
 *
 *   stringToSign = [METHOD, path-with-query, sha256hex(rawBody or ''),
 *                   timestamp, nonce].join('\n')
 *   signature    = hex(HMAC-SHA256(secretKey, stringToSign))
 *
 * Single-process replay memory: a nonce is refused within twice the timestamp
 * window and the memory does not survive a restart (documented).
 */

const TIMESTAMP_WINDOW_SECONDS = 300;
const NONCE_TTL_MS = TIMESTAMP_WINDOW_SECONDS * 2 * 1000;

export type AgentKeyFailureCode =
  | 'unknown_key'
  | 'key_revoked'
  | 'key_expired'
  | 'expired_timestamp'
  | 'replayed_nonce'
  | 'invalid_signature'
  | 'user_disabled';

export interface AgentKeyRecord {
  id: string;
  userId: string;
  name: string;
  accessKeyId: string;
  secretCiphertext: string;
  secretRotatedAt: string;
  sessionVersion: number;
  expiresAt: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
  scopes?: ApiTokenScope[];
  projectIds?: string[];
  clientType?: string;
}

export interface AgentKeyVerifyInput {
  accessKeyId: string;
  timestamp: string;
  nonce: string;
  signature: string;
  method: string;
  url: string;
  bodySha256Hex: string;
}

export type AgentKeyVerifyResult =
  | { user: AuthUser; code?: undefined }
  | { user?: undefined; code: AgentKeyFailureCode };

type AgentKeyState = { version: 1; keys: AgentKeyRecord[] };

export function agentKeyStringToSign(
  method: string,
  url: string,
  bodySha256Hex: string,
  timestamp: string,
  nonce: string
): string {
  return [method.toUpperCase(), url, bodySha256Hex, timestamp, nonce].join('\n');
}

export function signAgentKeyStringToSign(secretKey: string, stringToSign: string): string {
  return createHmac('sha256', secretKey).update(stringToSign).digest('hex');
}

const seenNonces = new Map<string, number>();

function sweepNonces(now: number): void {
  if (seenNonces.size < 4096) {
    return;
  }
  for (const [nonce, expiresAt] of seenNonces) {
    if (expiresAt <= now) {
      seenNonces.delete(nonce);
    }
  }
}

function nonceWasSeen(nonce: string): boolean {
  const now = Date.now();
  sweepNonces(now);
  const seen = seenNonces.has(nonce);
  if (!seen) {
    seenNonces.set(nonce, now + NONCE_TTL_MS);
  }
  return seen;
}

function matchesHexSignature(actual: string, expected: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(actual) || !/^[0-9a-f]{64}$/.test(expected)) {
    return false;
  }
  const left = Buffer.from(actual, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

export class AgentKeyService {
  private load(): AgentKeyState {
    const raw = loadDocument('agent-access-keys', join(process.cwd(), '.runtime', 'agent-access-keys.json'));
    if (!raw) return { version: 1, keys: [] };
    const state = JSON.parse(raw) as Partial<AgentKeyState>;
    return { version: 1, keys: Array.isArray(state.keys) ? state.keys : [] };
  }

  private save(state: AgentKeyState): void {
    saveDocument(
      'agent-access-keys',
      JSON.stringify(state, null, 2),
      join(process.cwd(), '.runtime', 'agent-access-keys.json')
    );
  }

  private validateInput(input: {
    name: string;
    expiresInDays?: number;
    scopes?: ApiTokenScope[];
    projectIds?: string[];
    clientType?: string;
  }): void {
    const expiresInDays = input.expiresInDays ?? 90;
    if (!input.name.trim()) throw new Error('Key name is required');
    if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 365) {
      throw new Error('Key expiry must be between 1 and 365 days');
    }
    if (input.scopes !== undefined) {
      if (!Array.isArray(input.scopes) || input.scopes.some((scope) => !ALLOWED_API_TOKEN_SCOPES.includes(scope))) {
        throw new Error('Invalid key scopes');
      }
    }
    if (input.projectIds !== undefined) {
      if (
        !Array.isArray(input.projectIds)
        || input.projectIds.some((id) => typeof id !== 'string' || !id.trim())
      ) {
        throw new Error('Invalid project ids');
      }
    }
    if (input.clientType !== undefined) {
      if (
        typeof input.clientType !== 'string'
        || input.clientType.length > 64
        || !/^[a-zA-Z0-9_-]+$/.test(input.clientType)
      ) {
        throw new Error('Invalid client type');
      }
    }
  }

  create(input: {
    userId: string;
    name: string;
    expiresInDays?: number;
    scopes?: ApiTokenScope[];
    projectIds?: string[];
    clientType?: string;
  }): { secretKey: string; record: Omit<AgentKeyRecord, 'secretCiphertext'> } {
    this.validateInput(input);
    const user = store.getUserById(input.userId);
    if (!user) throw new Error('User not found');
    const secretKey = `tsk_${randomBytes(32).toString('base64url')}`;
    const now = new Date();
    const expiresInDays = input.expiresInDays ?? 90;
    const record: AgentKeyRecord = {
      id: randomBytes(16).toString('hex'),
      userId: user.id,
      name: input.name.trim(),
      accessKeyId: `tak_${randomBytes(12).toString('hex')}`,
      secretCiphertext: sealSecret(secretKey),
      secretRotatedAt: now.toISOString(),
      sessionVersion: user.sessionVersion,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000).toISOString(),
    };
    if (input.scopes !== undefined) record.scopes = input.scopes;
    if (input.projectIds !== undefined) record.projectIds = input.projectIds;
    if (input.clientType !== undefined) record.clientType = input.clientType;
    const state = this.load();
    state.keys.unshift(record);
    this.save(state);
    const { secretCiphertext, ...safeRecord } = record;
    void secretCiphertext;
    return { secretKey, record: safeRecord };
  }

  list(): Array<Omit<AgentKeyRecord, 'secretCiphertext'>> {
    return this.load().keys.map((record) => {
      const { secretCiphertext, ...safe } = record;
      void secretCiphertext;
      return safe;
    });
  }

  revoke(id: string): boolean {
    const state = this.load();
    const record = state.keys.find((item) => item.id === id && !item.revokedAt);
    if (!record) return false;
    record.revokedAt = new Date().toISOString();
    this.save(state);
    return true;
  }

  rotateSecret(id: string): { secretKey: string; record: Omit<AgentKeyRecord, 'secretCiphertext'> } {
    const state = this.load();
    const record = state.keys.find((item) => item.id === id && !item.revokedAt);
    if (!record) throw new Error('Key not found');
    const secretKey = `tsk_${randomBytes(32).toString('base64url')}`;
    record.secretCiphertext = sealSecret(secretKey);
    record.secretRotatedAt = new Date().toISOString();
    this.save(state);
    const { secretCiphertext, ...safeRecord } = record;
    void secretCiphertext;
    return { secretKey, record: safeRecord };
  }

  verifySignedRequest(input: AgentKeyVerifyInput): AgentKeyVerifyResult {
    const record = this.load().keys.find((item) => item.accessKeyId === input.accessKeyId);
    if (!record) return { code: 'unknown_key' };
    if (record.revokedAt) return { code: 'key_revoked' };
    if (new Date(record.expiresAt).getTime() <= Date.now()) return { code: 'key_expired' };

    const timestamp = Number(input.timestamp);
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > TIMESTAMP_WINDOW_SECONDS) {
      return { code: 'expired_timestamp' };
    }
    if (typeof input.nonce !== 'string' || input.nonce.length < 8 || input.nonce.length > 64) {
      return { code: 'invalid_signature' };
    }

    const stringToSign = agentKeyStringToSign(
      input.method,
      input.url,
      input.bodySha256Hex,
      input.timestamp,
      input.nonce
    );
    const expected = signAgentKeyStringToSign(openSecret(record.secretCiphertext), stringToSign);
    if (!matchesHexSignature(input.signature, expected)) {
      return { code: 'invalid_signature' };
    }
    if (nonceWasSeen(input.nonce)) {
      return { code: 'replayed_nonce' };
    }

    const current = store.getUserById(record.userId);
    if (!current || current.sessionVersion !== record.sessionVersion) {
      return { code: 'user_disabled' };
    }

    if (!record.lastUsedAt || Date.now() - new Date(record.lastUsedAt).getTime() >= 60_000) {
      const state = this.load();
      const fresh = state.keys.find((item) => item.id === record.id);
      if (fresh) {
        fresh.lastUsedAt = new Date(Date.now()).toISOString();
        this.save(state);
      }
    }

    const authUser: AuthUser = {
      id: current.id,
      email: current.email,
      name: current.name,
      role: current.role,
      avatar: current.avatar,
      sessionVersion: current.sessionVersion,
    };
    if (record.scopes !== undefined || record.projectIds !== undefined || record.clientType !== undefined) {
      authUser.apiToken = {
        scopes: record.scopes,
        projectIds: record.projectIds,
        clientType: record.clientType,
      };
    }
    return { user: authUser };
  }
}

export const agentKeyService = new AgentKeyService();
