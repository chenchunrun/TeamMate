import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

async function adminLogin() {
  const response = await request(testServer)
    .post('/api/auth/login')
    .send({ email: 'zhangsan@company.com', password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body.data.token as string;
}

async function createToken(adminToken: string, name: string) {
  const response = await request(testServer)
    .post('/api/auth/api-tokens')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name, expiresInDays: 90 });
  expect(response.status).toBe(201);
  expect(response.body.data.token).toMatch(/^twk_/);
  return response.body.data;
}

describe('persistent API tokens', () => {
  afterEach(() => jest.restoreAllMocks());

  it('creates a hashed token that authenticates as the current user', async () => {
    const adminToken = await adminLogin();
    const created = await createToken(adminToken, 'codex-integration');

    const me = await request(testServer)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${created.token}`);
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe('zhangsan@company.com');

    const listed = await request(testServer)
      .get('/api/auth/api-tokens')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listed.status).toBe(200);
    expect(listed.body.data.some((item: { id: string; name: string }) => item.id === created.id && item.name === 'codex-integration')).toBe(true);
    expect(JSON.stringify(listed.body.data)).not.toContain(created.token);
    expect(JSON.stringify(listed.body.data)).not.toContain('tokenHash');

    await request(testServer)
      .delete(`/api/auth/api-tokens/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
  });

  it('rejects the token immediately after revocation', async () => {
    const adminToken = await adminLogin();
    const created = await createToken(adminToken, 'revoked-codex');

    const revoked = await request(testServer)
      .delete(`/api/auth/api-tokens/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(revoked.status).toBe(200);

    const me = await request(testServer)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${created.token}`);
    expect(me.status).toBe(401);
  });

  it('rejects expired API tokens', async () => {
    const adminToken = await adminLogin();
    const created = await createToken(adminToken, 'expired-codex');
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 91 * 24 * 60 * 60 * 1000);
    const me = await request(testServer)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${created.token}`);
    expect(me.status).toBe(401);
    jest.restoreAllMocks();
    await request(testServer)
      .delete(`/api/auth/api-tokens/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
  });
});
