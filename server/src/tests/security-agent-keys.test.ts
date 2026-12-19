import { existsSync, statSync, unlinkSync } from 'fs';
import { join } from 'path';
import { createHash } from 'crypto';
import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import {
  agentKeyService,
  agentKeyStringToSign,
  signAgentKeyStringToSign,
  type AgentKeyVerifyInput,
} from '../services/agentKeys';
import { writeDbDocument, loadDocument } from '../services/persistence/documentStore';

// Agent access keys are the credential kind for machine clients: an access key
// id that can appear anywhere and a secret key that never travels — only its
// HMAC signature does. The secret is returned once and stored encrypted.

const testServer = loopbackServer(app);

const MASTER_KEY_FILE = join(process.cwd(), '.runtime', 'agent-key-master.key');

async function loginToken(email: string): Promise<string> {
  const response = await request(testServer).post('/api/auth/login').send({ email, password: 'demo123' });
  return response.body.data.token;
}

function resetKeys() {
  writeDbDocument('agent-access-keys', JSON.stringify({ version: 1, keys: [] }));
}

interface Signed {
  accessKeyId: string;
  secretKey: string;
}

function hashOf(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function signedInput(key: Signed, overrides: Partial<AgentKeyVerifyInput> = {}): AgentKeyVerifyInput {
  const input: AgentKeyVerifyInput = {
    accessKeyId: key.accessKeyId,
    timestamp: String(Math.floor(Date.now() / 1000)),
    nonce: `nonce-${Math.random().toString(36).slice(2)}`,
    signature: '',
    method: 'GET',
    url: '/api/auth/me',
    bodySha256Hex: hashOf(''),
    ...overrides,
  };
  input.signature = signAgentKeyStringToSign(
    key.secretKey,
    agentKeyStringToSign(input.method, input.url, input.bodySha256Hex, input.timestamp, input.nonce)
  );
  return input;
}

describe('agent access keys (AK/SK)', () => {
  beforeEach(() => {
    resetKeys();
  });

  afterAll(() => {
    resetKeys();
    if (existsSync(MASTER_KEY_FILE)) {
      unlinkSync(MASTER_KEY_FILE);
    }
  });

  it('issues an access key id and a one-time secret key with the documented prefixes', () => {
    const admin = store.getUserById('1')!;
    const created = agentKeyService.create({
      userId: admin.id,
      name: 'zcode runner',
      scopes: ['delivery:write'],
      projectIds: ['p1'],
      clientType: 'zcode',
    });

    expect(created.record.accessKeyId).toMatch(/^tak_[0-9a-f]{24}$/);
    expect(created.secretKey).toMatch(/^tsk_[A-Za-z0-9_-]{40,}$/);
    expect(created.record).not.toHaveProperty('secretKey');
    expect(created.record.scopes).toEqual(['delivery:write']);
    expect(created.record.projectIds).toEqual(['p1']);
    expect(created.record.clientType).toBe('zcode');
  });

  it('stores only ciphertext, never the secret key, and guards the master key file mode', () => {
    const created = createKeySync();

    const persisted = loadDocument('agent-access-keys', join(process.cwd(), '.runtime', 'agent-access-keys.json')) || '';
    expect(persisted).toContain('"secretCiphertext"');
    expect(persisted).not.toContain(created.secretKey);
    expect(persisted).not.toContain('"secretKey"');

    expect(existsSync(MASTER_KEY_FILE)).toBe(true);
    expect(statSync(MASTER_KEY_FILE).mode & 0o777).toBe(0o600);
  });

  it('lists keys without the ciphertext', () => {
    createKeySync();

    const listed = agentKeyService.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty('secretCiphertext');
    expect(listed[0]).not.toHaveProperty('secretKey');
    expect(listed[0].accessKeyId).toMatch(/^tak_/);
  });

  it('accepts a correctly signed request and rejects tampering, replay, stale clocks and unknown keys', () => {
    const key = createKeySync();

    const ok = agentKeyService.verifySignedRequest(signedInput(key));
    expect(ok.user).toBeDefined();
    expect(ok.user!.email).toBe('zhangsan@company.com');
    expect(ok.user!.apiToken).toMatchObject({ scopes: ['environment:read'], clientType: undefined });

    // Wrong secret cannot sign.
    const forged = signedInput({ ...key, secretKey: 'tsk_not_the_secret' });
    expect(agentKeyService.verifySignedRequest(forged).code).toBe('invalid_signature');

    // The same nonce cannot be spent twice.
    const replayInput = signedInput(key);
    expect(agentKeyService.verifySignedRequest(replayInput).user).toBeDefined();
    expect(agentKeyService.verifySignedRequest(replayInput).code).toBe('replayed_nonce');

    // Timestamps outside the five minute window are refused.
    const stale = signedInput(key, { timestamp: String(Math.floor(Date.now() / 1000) - 3600) });
    expect(agentKeyService.verifySignedRequest(stale).code).toBe('expired_timestamp');

    // Unknown access key id.
    expect(agentKeyService.verifySignedRequest(signedInput({ ...key, accessKeyId: 'tak_0000000000000000000000f0' })).code).toBe('unknown_key');
  });

  it('refuses a signature made over different bytes than the request body', () => {
    const key = createKeySync();
    const input = signedInput(key, { method: 'POST', url: '/api/deliveries', bodySha256Hex: hashOf('{"a":1}') });

    const valid = agentKeyService.verifySignedRequest(input);
    expect(valid.user).toBeDefined();

    const tampered = agentKeyService.verifySignedRequest({ ...input, bodySha256Hex: hashOf('{"a":2}') });
    expect(tampered.code).toBe('invalid_signature');
  });

  it('rotating the secret invalidates the old secret immediately and keeps the access key id', () => {
    const key = createKeySync();

    const rotated = agentKeyService.rotateSecret(agentKeyService.list()[0].id);

    expect(rotated.record.accessKeyId).toBe(key.accessKeyId);
    expect(rotated.secretKey).not.toBe(key.secretKey);
    expect(agentKeyService.verifySignedRequest(signedInput(key)).code).toBe('invalid_signature');
    expect(agentKeyService.verifySignedRequest(signedInput({ accessKeyId: key.accessKeyId, secretKey: rotated.secretKey })).user).toBeDefined();
  });

  it('revocation and expiry refuse verification', () => {
    const key = createKeySync();

    agentKeyService.revoke(agentKeyService.list()[0].id);
    expect(agentKeyService.verifySignedRequest(signedInput(key)).code).toBe('key_revoked');
  });

  it('expiry and a changed user session refuse verification', () => {
    const shortLived = createKeySync({ expiresInDays: 1 });
    const now = Date.now();
    const spy = jest.spyOn(Date, 'now').mockReturnValue(now + 2 * 24 * 60 * 60 * 1000);
    try {
      expect(agentKeyService.verifySignedRequest(signedInput(shortLived)).code).toBe('key_expired');
    } finally {
      spy.mockRestore();
    }

    const admin = store.getUserById('1')!;
    const key = createKeySync();
    const bumped = store.updateUser(admin.id, { role: 'viewer' });
    store.updateUser(admin.id, { role: admin.role });
    expect(bumped).toBeDefined();
    expect(agentKeyService.verifySignedRequest(signedInput(key)).code).toBe('user_disabled');
  });

  it('manages keys through the admin routes, returning the secret only once', async () => {
    const adminToken = await loginToken('zhangsan@company.com');

    const created = await request(testServer)
      .post('/api/auth/agent-keys')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'route-made', scopes: ['delivery:write'], clientType: 'codex' });
    expect(created.status).toBe(201);
    expect(created.body.data.accessKeyId).toMatch(/^tak_/);
    expect(created.body.data.secretKey).toMatch(/^tsk_/);

    const listed = await request(testServer)
      .get('/api/auth/agent-keys')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0]).not.toHaveProperty('secretKey');
    expect(listed.body.data[0]).not.toHaveProperty('secretCiphertext');
    const keyId = listed.body.data[0].id;

    const rotated = await request(testServer)
      .post(`/api/auth/agent-keys/${keyId}/rotate-secret`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();
    expect(rotated.status).toBe(200);
    expect(rotated.body.data.secretKey).toMatch(/^tsk_/);
    expect(rotated.body.data.secretKey).not.toBe(created.body.data.secretKey);

    const revoked = await request(testServer)
      .delete(`/api/auth/agent-keys/${keyId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(revoked.status).toBe(200);
    expect(agentKeyService.verifySignedRequest(signedInput({
      accessKeyId: created.body.data.accessKeyId,
      secretKey: rotated.body.data.secretKey,
    })).code).toBe('key_revoked');
  });

  it('refuses key management for non-admins and invalid scopes', async () => {
    const viewerToken = await loginToken('zhaoliu@company.com');

    const forbidden = await request(testServer)
      .post('/api/auth/agent-keys')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ name: 'nope' });
    expect(forbidden.status).toBe(403);

    const adminToken = await loginToken('zhangsan@company.com');
    const badScope = await request(testServer)
      .post('/api/auth/agent-keys')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'bad', scopes: ['not:a:scope'] });
    expect(badScope.status).toBe(400);
  });
});

function createKeySync(overrides: Record<string, unknown> = {}): Signed {
  const admin = store.getUserById('1')!;
  const created = agentKeyService.create({ userId: admin.id, name: 'agent-test', scopes: ['environment:read'], ...overrides });
  return { accessKeyId: created.record.accessKeyId, secretKey: created.secretKey };
}
