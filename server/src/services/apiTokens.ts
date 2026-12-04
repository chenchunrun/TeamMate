import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { join } from 'path';
import { loadDocument, saveDocument } from './persistence/documentStore';
import { store } from './store';
import type { AuthUser } from '../types';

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

  create(input: { userId: string; name: string; expiresInDays?: number }) {
    const expiresInDays = input.expiresInDays ?? 90;
    if (!input.name.trim()) throw new Error('Token name is required');
    if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 365) {
      throw new Error('Token expiry must be between 1 and 365 days');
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
    return {
      id: current.id,
      email: current.email,
      name: current.name,
      role: current.role,
      avatar: current.avatar,
      sessionVersion: current.sessionVersion,
    };
  }

  list(): Array<Omit<ApiTokenRecord, 'tokenHash'>> {
    return this.load().tokens.map(({ tokenHash, ...record }) => ({ ...record }));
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
