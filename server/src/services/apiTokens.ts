import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { join } from 'path';
import { loadDocument, saveDocument } from './persistence/documentStore';
import { store } from './store';
import type { ApiTokenScope, AuthUser } from '../types';

const ALLOWED_SCOPES: ApiTokenScope[] = [
  'workspace:write',
  'delivery:write',
  'environment:read',
  'environment:operate',
  'access:request',
];

export { ALLOWED_SCOPES as ALLOWED_API_TOKEN_SCOPES };

export interface ApiTokenRecord {
  id: string;
  userId: string;
  name: string;
  tokenHash: string;
  sessionVersion: number;
  expiresAt: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
  scopes?: ApiTokenScope[];
  projectIds?: string[];
  clientType?: string;
}

type ApiTokenState = { version: 1; tokens: ApiTokenRecord[] };

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function matchesHash(token: string, hash: string): boolean {
  const actual = Buffer.from(hashToken(token), 'utf8');
  const expected = Buffer.from(hash, 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export class ApiTokenService {
  private load(): ApiTokenState {
    const raw = loadDocument('api-access-tokens', join(process.cwd(), '.runtime', 'api-access-tokens.json'));
    if (!raw) return { version: 1, tokens: [] };
    const state = JSON.parse(raw) as Partial<ApiTokenState>;
    return { version: 1, tokens: Array.isArray(state.tokens) ? state.tokens : [] };
  }

  private save(state: ApiTokenState): void {
    saveDocument(
      'api-access-tokens',
      JSON.stringify(state, null, 2),
      join(process.cwd(), '.runtime', 'api-access-tokens.json')
    );
  }

  create(input: {
    userId: string;
    name: string;
    expiresInDays?: number;
    scopes?: ApiTokenScope[];
    projectIds?: string[];
    clientType?: string;
  }) {
    const expiresInDays = input.expiresInDays ?? 90;
    if (!input.name.trim()) throw new Error('Token name is required');
    if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 365) {
      throw new Error('Token expiry must be between 1 and 365 days');
    }
    if (input.scopes !== undefined) {
      if (!Array.isArray(input.scopes) || input.scopes.some((scope) => !ALLOWED_SCOPES.includes(scope))) {
        throw new Error('Invalid token scopes');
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
    const user = store.getUserById(input.userId);
    if (!user) throw new Error('User not found');
    const token = `twk_${randomBytes(48).toString('base64url')}`;
    const now = new Date();
    const record: ApiTokenRecord = {
      id: randomBytes(16).toString('hex'),
      userId: user.id,
      name: input.name.trim(),
      tokenHash: hashToken(token),
      sessionVersion: user.sessionVersion,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000).toISOString(),
    };
    if (input.scopes !== undefined) record.scopes = input.scopes;
    if (input.projectIds !== undefined) record.projectIds = input.projectIds;
    if (input.clientType !== undefined) record.clientType = input.clientType;
    const state = this.load();
    state.tokens.unshift(record);
    this.save(state);
    return { token, record: { ...record } };
  }

  verify(token: string): AuthUser | null {
    if (!token.startsWith('twk_')) return null;
    const state = this.load();
    const record = state.tokens.find((item) => matchesHash(token, item.tokenHash));
    if (!record || record.revokedAt || new Date(record.expiresAt).getTime() <= Date.now()) return null;
    const current = store.getUserById(record.userId);
    if (!current || current.sessionVersion !== record.sessionVersion) return null;
    if (!record.lastUsedAt || Date.now() - new Date(record.lastUsedAt).getTime() >= 60_000) {
      record.lastUsedAt = new Date(Date.now()).toISOString();
      this.save(state);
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
    return authUser;
  }

  list(): Array<Omit<ApiTokenRecord, 'tokenHash'>> {
    return this.load().tokens.map((record) => {
      const { tokenHash, ...safe } = record;
      void tokenHash;
      return safe;
    });
  }

  revoke(id: string): boolean {
    const state = this.load();
    const record = state.tokens.find((item) => item.id === id && !item.revokedAt);
    if (!record) return false;
    record.revokedAt = new Date().toISOString();
    this.save(state);
    return true;
  }
}

export const apiTokenService = new ApiTokenService();
