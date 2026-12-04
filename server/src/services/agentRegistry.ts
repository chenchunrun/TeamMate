import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { reliableOperationsStore, ReliableOperationsStore } from './operations/store';
import type { AgentClientType, AgentRuntimeRecord, BindingSessionRecord } from './operations/types';

export const AGENT_PROTOCOL_VERSION = 'teamwork.agent.v1';

/**
 * Builds from pinned git commits run on a dedicated runner agent. The capability
 * is opt-in: only agent processes started with the git build flag advertise it,
 * and only environments whose record carries it can receive the operations.
 */
export const GIT_BUILD_CAPABILITY = 'image.build.git';

export interface AgentCredentialOptions {
  protocolVersion?: string;
  clientType?: string;
  capabilities?: string[];
}

export interface AgentAuthentication {
  environmentId: string;
  protocolVersion: string;
  clientType: AgentClientType;
  capabilities: string[];
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function matchesHash(token: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashToken(token), 'utf8');
  const expected = Buffer.from(expectedHash, 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function normalizeClientType(value: string | undefined): AgentClientType {
  if (value === 'codex' || value === 'zcode' || value === 'claude-code' || value === 'kimi-code') return value;
  if (value === 'kimi') return 'kimi-code';
  return 'generic';
}

function normalizeCapabilities(values: string[] | undefined): string[] {
  return Array.from(new Set((values || ['image.push']).map((value) => value.trim()).filter(Boolean)));
}

export class AgentRegistry {
  constructor(
    private readonly store: ReliableOperationsStore = reliableOperationsStore,
    private readonly now: () => number = Date.now
  ) {}

  createBindingSession(input: { userId: string; userName: string; deviceName: string }) {
    const token = randomBytes(32).toString('base64url');
    const createdAt = new Date(this.now()).toISOString();
    const session: BindingSessionRecord = {
      id: randomBytes(16).toString('hex'),
      tokenHash: hashToken(token),
      userId: input.userId,
      userName: input.userName,
      deviceName: input.deviceName,
      createdAt,
      expiresAt: new Date(this.now() + 30 * 60 * 1000).toISOString(),
    };
    this.store.update((state) => {
      state.bindingSessions.push(session);
    });
    return { ...session, token };
  }

  consumeBindingSession(token: string): BindingSessionRecord {
    return this.store.update((state) => {
      const session = state.bindingSessions.find((item) => matchesHash(token, item.tokenHash));
      if (!session) throw new Error('Binding token not found');
      if (session.consumedAt) throw new Error('Binding token already used');
      if (new Date(session.expiresAt).getTime() < this.now()) throw new Error('Binding token expired');
      session.consumedAt = new Date(this.now()).toISOString();
      return { ...session };
    });
  }

  issueCredential(environmentId: string, options: AgentCredentialOptions = {}) {
    const token = randomBytes(32).toString('base64url');
    const record: AgentRuntimeRecord = {
      environmentId,
      credentialHash: hashToken(token),
      credentialIssuedAt: new Date(this.now()).toISOString(),
      protocolVersion: options.protocolVersion || AGENT_PROTOCOL_VERSION,
      capabilities: normalizeCapabilities(options.capabilities),
      clientType: normalizeClientType(options.clientType),
    };
    this.store.update((state) => {
      const index = state.agents.findIndex((item) => item.environmentId === environmentId);
      if (index === -1) state.agents.push(record);
      else state.agents[index] = record;
    });
    return { token, record: { ...record } };
  }

  rotateCredential(environmentId: string, options: AgentCredentialOptions = {}) {
    return this.issueCredential(environmentId, options);
  }

  authenticate(input: {
    environmentId: string;
    token: string;
    protocolVersion?: string;
    clientType?: string;
    capabilities?: string[];
  }): AgentAuthentication {
    return this.store.update((state) => {
      const record = state.agents.find((item) => item.environmentId === input.environmentId);
      if (
        !record
        || record.revokedAt
        || (record.credentialExpiresAt && new Date(record.credentialExpiresAt).getTime() < this.now())
        || !matchesHash(input.token, record.credentialHash)
      ) {
        throw new Error('Invalid agent credential');
      }
      const protocolVersion = input.protocolVersion || record.protocolVersion;
      if (protocolVersion !== AGENT_PROTOCOL_VERSION || record.protocolVersion !== AGENT_PROTOCOL_VERSION) {
        throw new Error('Unsupported agent protocol');
      }
      record.lastSeenAt = new Date(this.now()).toISOString();
      if (input.clientType) record.clientType = normalizeClientType(input.clientType);
      if (input.capabilities) record.capabilities = normalizeCapabilities(input.capabilities);
      return {
        environmentId: record.environmentId,
        protocolVersion: record.protocolVersion,
        clientType: record.clientType,
        capabilities: [...record.capabilities],
      };
    });
  }

  heartbeat(input: Parameters<AgentRegistry['authenticate']>[0]): AgentAuthentication {
    return this.authenticate(input);
  }

  capabilities(environmentId: string): string[] {
    const record = this.store.read().agents.find((item) => item.environmentId === environmentId && !item.revokedAt);
    return record ? [...record.capabilities] : [];
  }

  hasActiveCredential(environmentId: string): boolean {
    const record = this.store.read().agents.find((item) => item.environmentId === environmentId);
    return Boolean(
      record
      && !record.revokedAt
      && (!record.credentialExpiresAt || new Date(record.credentialExpiresAt).getTime() >= this.now())
    );
  }

  getOrCreateCredential(environmentId: string): string | null {
    if (this.hasActiveCredential(environmentId)) return null;
    return this.issueCredential(environmentId).token;
  }

  revoke(environmentId: string): void {
    this.store.update((state) => {
      const record = state.agents.find((item) => item.environmentId === environmentId);
      if (record) record.revokedAt = new Date(this.now()).toISOString();
    });
  }
}

export const agentRegistry = new AgentRegistry();
