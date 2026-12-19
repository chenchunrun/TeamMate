import request from 'supertest';
import { createHash, createHmac, randomUUID } from 'crypto';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import { agentKeyService } from '../services/agentKeys';
import { writeDbDocument } from '../services/persistence/documentStore';

// The HTTP side of agent access keys: a request carrying the four X-TAK
// headers authenticates through the signature, and every way to cheat — a
// forged signature, a stale clock, a replayed nonce, a rotated-away secret —
// is refused before any route logic runs.

const testServer = loopbackServer(app);

function resetKeys() {
  writeDbDocument('agent-access-keys', JSON.stringify({ version: 1, keys: [] }));
}

interface Pair {
  accessKeyId: string;
  secretKey: string;
}

function createPair(overrides: Record<string, unknown> = {}): Pair {
  const admin = store.getUserById('1')!;
  const created = agentKeyService.create({
    userId: admin.id,
    name: 'signing-test',
    scopes: ['environment:read'],
    ...overrides,
  });
  return { accessKeyId: created.record.accessKeyId, secretKey: created.secretKey };
}

function signedHeaders(pair: Pair, method: string, path: string, body: unknown, overrides: Record<string, string> = {}): Record<string, string> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID();
  const bodyBytes = body === undefined ? '' : JSON.stringify(body);
  const bodySha256Hex = createHash('sha256').update(bodyBytes).digest('hex');
  const stringToSign = [method.toUpperCase(), path, bodySha256Hex, timestamp, nonce].join('\n');
  const signature = createHmac('sha256', pair.secretKey).update(stringToSign).digest('hex');
  return {
    'X-TAK-Key': pair.accessKeyId,
    'X-TAK-Timestamp': timestamp,
    'X-TAK-Nonce': nonce,
    'X-TAK-Signature': signature,
    ...overrides,
  };
}

describe('agent key request signing', () => {
  beforeEach(() => {
    resetKeys();
  });

  afterAll(() => {
    resetKeys();
  });

  it('authenticates a signed GET without any bearer or cookie', async () => {
    const pair = createPair();

    const response = await request(testServer)
      .get('/api/auth/me')
      .set(signedHeaders(pair, 'GET', '/api/auth/me', undefined))
      .send();

    expect(response.status).toBe(200);
    expect(response.body.data.email).toBe('zhangsan@company.com');
  });

  it('authenticates a signed POST with a JSON body hashed over its raw bytes', async () => {
    const pair = createPair();
    const body = { name: 'issued-by-agent', expiresInDays: 7 };

    const response = await request(testServer)
      .post('/api/auth/api-tokens')
      .set(signedHeaders(pair, 'POST', '/api/auth/api-tokens', body))
      .send(body);

    expect(response.status).toBe(201);
    expect(response.body.data.token).toMatch(/^twk_/);
  });

  it('refuses a forged signature with the invalid_signature code', async () => {
    const pair = createPair();

    const response = await request(testServer)
      .get('/api/auth/me')
      .set(signedHeaders(pair, 'GET', '/api/auth/me', undefined, { 'X-TAK-Signature': 'f'.repeat(64) }))
      .send();

    expect(response.status).toBe(401);
    expect(response.body.code).toBe('invalid_signature');
  });

  it('refuses a request signed with a stale clock', async () => {
    const pair = createPair();
    const staleTimestamp = String(Math.floor(Date.now() / 1000) - 3600);
    const headers = signedHeaders(pair, 'GET', '/api/auth/me', undefined, { 'X-TAK-Timestamp': staleTimestamp });
    // Re-sign over the stale timestamp, like a client with a wrong clock would.
    const nonce = headers['X-TAK-Nonce'];
    const stringToSign = ['GET', '/api/auth/me', createHash('sha256').update('').digest('hex'), staleTimestamp, nonce].join('\n');
    headers['X-TAK-Signature'] = createHmac('sha256', pair.secretKey).update(stringToSign).digest('hex');

    const response = await request(testServer)
      .get('/api/auth/me')
      .set(headers)
      .send();

    expect(response.status).toBe(401);
    expect(response.body.code).toBe('expired_timestamp');
  });

  it('refuses the same signed request twice (nonce replay)', async () => {
    const pair = createPair();
    const headers = signedHeaders(pair, 'GET', '/api/auth/me', undefined);

    const first = await request(testServer).get('/api/auth/me').set(headers).send();
    expect(first.status).toBe(200);

    const second = await request(testServer).get('/api/auth/me').set(headers).send();
    expect(second.status).toBe(401);
    expect(second.body.code).toBe('replayed_nonce');
  });

  it('applies the same scope fence as bearer tokens', async () => {
    const pair = createPair({ scopes: ['environment:read'] });

    const response = await request(testServer)
      .post('/api/deliveries')
      .set(signedHeaders(pair, 'POST', '/api/deliveries', {}))
      .send({});

    expect(response.status).toBe(403);
    expect(response.body.error).toBe('Insufficient API token scope');
  });

  it('refuses the key after the owning user session changed', async () => {
    const pair = createPair();
    const admin = store.getUserById('1')!;
    const originalRole = admin.role;

    store.updateUser(admin.id, { role: 'viewer' });
    store.updateUser(admin.id, { role: originalRole });

    const response = await request(testServer)
      .get('/api/auth/me')
      .set(signedHeaders(pair, 'GET', '/api/auth/me', undefined))
      .send();

    expect(response.status).toBe(401);
    expect(response.body.code).toBe('user_disabled');
  });
});
