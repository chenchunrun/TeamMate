import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

function cookieValue(response: request.Response, name: string): string {
  const cookies = response.headers['set-cookie'] || [];
  for (const cookie of cookies) {
    const match = cookie.match(new RegExp(`^${name}=([^;]+)`));
    if (match) return match[1];
  }
  throw new Error(`Missing cookie ${name}`);
}

async function register(email: string, password = 'Original!23456A') {
  return request(testServer).post('/api/auth/register').send({ name: 'Security Test', email, password });
}

describe('authentication security boundaries', () => {
  it('rejects a refresh token as an access token', async () => {
    const registration = await register('refresh-boundary@example.com');
    const refreshToken = cookieValue(registration, 'auth_refresh_token');

    const response = await request(testServer)
      .get('/api/images')
      .set('Authorization', `Bearer ${refreshToken}`);

    expect(response.status).toBe(401);
  });

  it('rejects an access token after the user role changes', async () => {
    const login = await request(testServer)
      .post('/api/auth/login')
      .send({ email: 'zhangsan@company.com', password: 'demo123' });
    const accessToken = login.body.data.token;

    store.updateUser('1', { role: 'viewer' });
    const response = await request(testServer)
      .get('/api/users')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(response.status).toBe(401);
    store.updateUser('1', { role: 'admin' });
  });

  it('rejects an access token after the user is deleted', async () => {
    const registration = await register('deleted-session@example.com');
    const accessToken = registration.body.data.token;
    const userId = registration.body.data.user.id;

    store.deleteUser(userId);
    const response = await request(testServer)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(response.status).toBe(401);
  });

  it('rejects a six-character password change', async () => {
    const registration = await register('weak-change@example.com');
    const accessToken = registration.body.data.token;

    const response = await request(testServer)
      .put('/api/users/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: 'Original!23456A', newPassword: 'Aa1!xy' });

    expect(response.status).toBe(400);
  });

  it('rejects a common default password during registration', async () => {
    const response = await register('default-password@example.com', 'change-me');
    expect(response.status).toBe(400);
  });

  it('accepts a compliant password during registration', async () => {
    const response = await register('valid-password@example.com');
    expect(response.status).toBe(201);
  });

  it('revokes the current access cookie and refresh token after password change', async () => {
    const registration = await register('password-revocation@example.com');
    const accessToken = registration.body.data.token;
    const refreshToken = cookieValue(registration, 'auth_refresh_token');

    const changed = await request(testServer)
      .put('/api/users/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: 'Original!23456A', newPassword: 'Changed!23456A' });
    expect(changed.status).toBe(200);

    const oldAccess = await request(testServer)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    const oldRefresh = await request(testServer)
      .post('/api/auth/refresh')
      .send({ refreshToken });
    const newLogin = await request(testServer)
      .post('/api/auth/login')
      .send({ email: 'password-revocation@example.com', password: 'Changed!23456A' });

    expect(oldAccess.status).toBe(401);
    expect(oldRefresh.status).toBe(401);
    expect(newLogin.status).toBe(200);
  });
});
