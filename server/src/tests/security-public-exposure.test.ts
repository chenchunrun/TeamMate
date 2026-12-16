import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import { accessStore } from '../services/applicationEnvironments/accessStore';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { publicExposureStore } from '../services/applicationEnvironments/publicExposureStore';
import { JWT_SECRET } from '../middleware/auth';
import type { AuthUser } from '../types';
import type { UatApplicationConfig } from '../services/applicationEnvironments/manifests';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

function authUser(id: string): AuthUser {
  const user = store.getUserById(id)!;
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    avatar: user.avatar,
    sessionVersion: user.sessionVersion,
  };
}

async function loginToken(email: string): Promise<string> {
  const response = await request(testServer).post('/api/auth/login').send({ email, password: 'demo123' });
  return response.body.data.token;
}

function project() {
  return store.createTeamProject({
    name: `Exposure-${Date.now()}-${Math.random()}`,
    harborProjectId: `exposure-${Date.now()}`,
    members: ['1'],
    namespaces: ['exposure-ns'],
  });
}

function uatConfig(overrides: Record<string, unknown> = {}): UatApplicationConfig {
  return {
    appName: 'app',
    port: 8080,
    replicas: 1,
    healthPath: '/health',
    protocol: 'http' as const,
    ...overrides,
  };
}

async function createVerifiedUat(input: { projectId: string; user: AuthUser }) {
  const environment = await applicationEnvironmentService.getOrCreateUat(input);
  const version = applicationEnvironmentService.createCandidateVersion({
    environmentId: environment.id,
    deliveryId: 'delivery-1',
    image: 'registry.example.com/app',
    tag: 'v1.0.0',
    imageDigest: 'sha256:v1',
    sourceRevision: 'rev1',
  });
  const result = await applicationEnvironmentService.applyAndVerifyVersion({
    environmentId: environment.id,
    versionId: version.id,
    config: uatConfig(),
    user: input.user,
  });
  return { environment, version: result.version };
}

describe('Public exposure approval and one-time share credentials', () => {
  beforeEach(() => {
    accessStore.clear();
    publicExposureStore.clear();
  });

  async function requestAndApprove(environmentId: string, publicHost: string, token: string) {
    await request(testServer)
      .post(`/api/application-environments/${environmentId}/public-exposure/request`)
      .set('Authorization', `Bearer ${token}`)
      .send({ publicHost });
    const approveResponse = await request(testServer)
      .post(`/api/application-environments/${environmentId}/public-exposure/approve`)
      .set('Authorization', `Bearer ${token}`)
      .send({ tls: true });
    expect(approveResponse.status).toBe(200);
  }

  it('public exposure is inactive until an admin approves it with TLS', async () => {
    const admin = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user: admin });
    const publicHost = `public-${environment.name}.example.com`;
    const adminToken = await loginToken('zhangsan@company.com');

    const requestResponse = await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicHost });
    expect(requestResponse.status).toBe(202);
    expect(requestResponse.body.data.status).toBe('pending');

    const beforeApproval = await request(testServer)
      .post('/api/access/public/authorize')
      .set('Host', publicHost)
      .send();
    expect(beforeApproval.status).toBe(403);

    const approveResponse = await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });
    expect(approveResponse.status).toBe(200);
    expect(approveResponse.body.data.status).toBe('approved');
    expect(approveResponse.body.data.tls).toBe(true);

    const linkResponse = await request(testServer)
      .post('/api/access/public-share/links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ environmentId: environment.id, host: publicHost });
    expect(linkResponse.status).toBe(201);
    const token = new URL(linkResponse.body.data.url).searchParams.get('token');
    expect(token).toBeTruthy();

    const exchangeResponse = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost)
      .query({ token })
      .send();
    expect(exchangeResponse.status).toBe(302);
    expect(exchangeResponse.headers['set-cookie']).toBeDefined();

    const cookieHeader = (exchangeResponse.headers['set-cookie'] as unknown as string[])[0];
    expect(cookieHeader.startsWith(`twk_pe_${environment.id}=`)).toBe(true);
    const authorizedResponse = await request(testServer)
      .post('/api/access/public/authorize')
      .set('Host', publicHost)
      .set('Cookie', cookieHeader)
      .send();
    expect(authorizedResponse.status).toBe(200);
    expect(authorizedResponse.body.data.environmentId).toBe(environment.id);
    expect(authorizedResponse.body.data.access).toBe('granted');

    // The public ingress forwards the browser's method, which is GET, and
    // rewrites Host to its own auth target while carrying the visitor's
    // address in X-Original-URL.
    const authorizedGet = await request(testServer)
      .get('/api/access/public/authorize')
      .set('Host', publicHost)
      .set('Cookie', cookieHeader)
      .send();
    expect(authorizedGet.status).toBe(200);

    const rewrittenHost = await request(testServer)
      .get('/api/access/public/authorize')
      .set('Host', 'auth.internal:3000')
      .set('X-Original-URL', `http://${publicHost}/`)
      .set('Cookie', cookieHeader)
      .send();
    expect(rewrittenHost.status).toBe(200);

    const wrongHostResponse = await request(testServer)
      .post('/api/access/public/authorize')
      .set('Host', 'other-host.example.com')
      .set('Cookie', cookieHeader)
      .send();
    expect(wrongHostResponse.status).toBe(403);
  });

  it('a 10 minute link is single use and sets a four hour environment scoped HttpOnly cookie', async () => {
    const admin = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user: admin });
    const publicHost = `public-${environment.name}.example.com`;
    const adminToken = await loginToken('zhangsan@company.com');

    await requestAndApprove(environment.id, publicHost, adminToken);

    const linkResponse = await request(testServer)
      .post('/api/access/public-share/links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ environmentId: environment.id, host: publicHost });
    expect(linkResponse.status).toBe(201);
    const url = new URL(linkResponse.body.data.url);
    const token = url.searchParams.get('token')!;

    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    expect(decoded.aud).toBe('teamwork-uat-share');
    expect(decoded.iss).toBe('teamwork-api');
    expect(decoded.exp! - decoded.iat!).toBeLessThanOrEqual(600);

    const exchangeResponse = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost)
      .query({ token })
      .send();
    expect(exchangeResponse.status).toBe(302);
    expect(exchangeResponse.headers.location).toBe('/');

    const cookies = exchangeResponse.headers['set-cookie'] as unknown as string[];
    expect(cookies.length).toBeGreaterThan(0);
    const cookieHeader = cookies[0];
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('SameSite=Strict');
    expect(cookieHeader.startsWith(`twk_pe_${environment.id}=`)).toBe(true);
    const maxAgeMatch = cookieHeader.match(/Max-Age=(\d+)/);
    expect(maxAgeMatch).toBeTruthy();
    const maxAgeSeconds = Number(maxAgeMatch![1]);
    expect(maxAgeSeconds).toBeLessThanOrEqual(4 * 60 * 60);
    expect(maxAgeSeconds).toBeGreaterThanOrEqual(4 * 60 * 60 - 10);

    const replayResponse = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost)
      .query({ token })
      .send();
    expect(replayResponse.status).toBe(403);

    const secondToken = url.searchParams.get('token')!;
    const decodedSecond = jwt.decode(secondToken) as jwt.JwtPayload;
    expect(decodedSecond.jti).toBe(decoded.jti);
  });

  it('replayed expired wrong-host and revoked tokens are rejected', async () => {
    const admin = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user: admin });
    const publicHost = `public-${environment.name}.example.com`;
    const adminToken = await loginToken('zhangsan@company.com');

    await requestAndApprove(environment.id, publicHost, adminToken);

    const issuedAt = Math.floor(Date.now() / 1000) - 601;
    const expiredToken = jwt.sign(
      {
        type: 'share',
        env: environment.id,
        host: publicHost,
        jti: `expired-jti-${Date.now()}`,
        iat: issuedAt,
      },
      JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '10m', issuer: 'teamwork-api', audience: 'teamwork-uat-share' }
    );

    const expiredResponse = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost)
      .query({ token: expiredToken })
      .send();
    expect(expiredResponse.status).toBe(403);

    const linkResponse = await request(testServer)
      .post('/api/access/public-share/links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ environmentId: environment.id, host: publicHost });
    const url = new URL(linkResponse.body.data.url);
    const token = url.searchParams.get('token')!;

    const wrongHostResponse = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', 'evil.example.com')
      .query({ token })
      .send();
    expect(wrongHostResponse.status).toBe(403);

    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/revoke`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();

    const revokedResponse = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost)
      .query({ token })
      .send();
    expect(revokedResponse.status).toBe(403);
  });

  it('cookie cannot access another environment or any platform management API', async () => {
    const admin = authUser('1');
    const p1 = project();
    const p2 = project();
    const { environment: env1 } = await createVerifiedUat({ projectId: p1.id, user: admin });
    const { environment: env2 } = await createVerifiedUat({ projectId: p2.id, user: admin });
    const publicHost1 = `public-${env1.name}.example.com`;
    const publicHost2 = `public-${env2.name}.example.com`;
    const adminToken = await loginToken('zhangsan@company.com');

    await requestAndApprove(env1.id, publicHost1, adminToken);

    const linkResponse = await request(testServer)
      .post('/api/access/public-share/links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ environmentId: env1.id, host: publicHost1 });
    const url = new URL(linkResponse.body.data.url);
    const token = url.searchParams.get('token')!;

    const exchangeResponse = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost1)
      .query({ token })
      .send();
    const cookieHeader = (exchangeResponse.headers['set-cookie'] as unknown as string[])[0];

    const crossEnvResponse = await request(testServer)
      .post('/api/access/public/authorize')
      .set('Host', publicHost2)
      .set('Cookie', cookieHeader)
      .send();
    expect(crossEnvResponse.status).toBe(403);

    const managementResponse = await request(testServer)
      .get('/api/users/me')
      .set('Cookie', cookieHeader)
      .send();
    expect(managementResponse.status).toBe(401);
  });

  it('environment_access_request requires access request scope and public changes emit audit records', async () => {
    const admin = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user: admin });
    const publicHost = `public-${environment.name}.example.com`;
    const adminToken = await loginToken('zhangsan@company.com');

    const beforeLogs = store.getActivityLogs(1000, { resource: 'public-exposure', resourceId: environment.id });

    const noScopeToken = await loginToken('lisi@company.com');
    const noScopeResponse = await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${noScopeToken}`)
      .send({ publicHost });
    expect(noScopeResponse.status).toBe(403);

    const requestResponse = await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicHost });
    expect(requestResponse.status).toBe(202);

    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });

    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/revoke`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();

    const afterLogs = store.getActivityLogs(1000, { resource: 'public-exposure', resourceId: environment.id });
    expect(afterLogs.length).toBeGreaterThan(beforeLogs.length);
    expect(afterLogs.some((log) => log.action.includes('request'))).toBe(true);
    expect(afterLogs.some((log) => log.action.includes('approve'))).toBe(true);
    expect(afterLogs.some((log) => log.action.includes('revoke'))).toBe(true);
  });

  it('revoke invalidates existing cookies and re-approval does not resurrect them', async () => {
    const admin = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user: admin });
    const publicHost = `public-${environment.name}.example.com`;
    const adminToken = await loginToken('zhangsan@company.com');

    await requestAndApprove(environment.id, publicHost, adminToken);

    const linkResponse = await request(testServer)
      .post('/api/access/public-share/links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ environmentId: environment.id, host: publicHost });
    const url = new URL(linkResponse.body.data.url);
    const token = url.searchParams.get('token')!;

    const exchangeResponse = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost)
      .query({ token })
      .send();
    const cookieHeader = (exchangeResponse.headers['set-cookie'] as unknown as string[])[0];

    const authorizedBefore = await request(testServer)
      .post('/api/access/public/authorize')
      .set('Host', publicHost)
      .set('Cookie', cookieHeader)
      .send();
    expect(authorizedBefore.status).toBe(200);

    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/revoke`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();

    const revokedCookie = await request(testServer)
      .post('/api/access/public/authorize')
      .set('Host', publicHost)
      .set('Cookie', cookieHeader)
      .send();
    expect(revokedCookie.status).toBe(403);

    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });

    const stillRevoked = await request(testServer)
      .post('/api/access/public/authorize')
      .set('Host', publicHost)
      .set('Cookie', cookieHeader)
      .send();
    expect(stillRevoked.status).toBe(403);
  });

  it('only one approved exposure per environment/host and newer approval supersedes older', async () => {
    const admin = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user: admin });
    const publicHost = `public-${environment.name}.example.com`;
    const adminToken = await loginToken('zhangsan@company.com');

    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicHost });
    const firstApprove = await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });
    const firstExposureId = firstApprove.body.data.id;

    const linkResponse = await request(testServer)
      .post('/api/access/public-share/links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ environmentId: environment.id, host: publicHost });
    const firstToken = new URL(linkResponse.body.data.url).searchParams.get('token')!;

    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicHost });
    const secondApprove = await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });
    const secondExposureId = secondApprove.body.data.id;
    expect(secondExposureId).not.toBe(firstExposureId);

    const firstExposure = publicExposureStore.getById(firstExposureId);
    expect(firstExposure?.status).toBe('revoked');

    const replayFirstToken = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost)
      .query({ token: firstToken })
      .send();
    expect(replayFirstToken.status).toBe(403);
  });

  it('rejects approve/revoke when exposureId does not belong to the URL environment', async () => {
    const admin = authUser('1');
    const p1 = project();
    const p2 = project();
    const { environment: env1 } = await createVerifiedUat({ projectId: p1.id, user: admin });
    const { environment: env2 } = await createVerifiedUat({ projectId: p2.id, user: admin });
    const adminToken = await loginToken('zhangsan@company.com');

    await request(testServer)
      .post(`/api/application-environments/${env1.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicHost: `public-${env1.name}.example.com` });
    const approve1 = await request(testServer)
      .post(`/api/application-environments/${env1.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });
    const foreignExposureId = approve1.body.data.id;

    const mismatchedApprove = await request(testServer)
      .post(`/api/application-environments/${env2.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ exposureId: foreignExposureId, tls: true });
    expect(mismatchedApprove.status).toBe(403);

    const mismatchedRevoke = await request(testServer)
      .post(`/api/application-environments/${env2.id}/public-exposure/revoke`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ exposureId: foreignExposureId });
    expect(mismatchedRevoke.status).toBe(403);
  });

  it('enforces exact public host including explicit port', async () => {
    const admin = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user: admin });
    const publicHost = `public-${environment.name}.example.com`;
    const adminToken = await loginToken('zhangsan@company.com');

    await requestAndApprove(environment.id, publicHost, adminToken);

    const linkResponse = await request(testServer)
      .post('/api/access/public-share/links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ environmentId: environment.id, host: publicHost });
    const token = new URL(linkResponse.body.data.url).searchParams.get('token')!;

    const portMismatch = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', `${publicHost}:8080`)
      .query({ token })
      .send();
    expect(portMismatch.status).toBe(403);

    const exchangeResponse = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost)
      .query({ token })
      .send();
    expect(exchangeResponse.status).toBe(302);
    const cookieHeader = (exchangeResponse.headers['set-cookie'] as unknown as string[])[0];

    const authorizePortMismatch = await request(testServer)
      .post('/api/access/public/authorize')
      .set('Host', `${publicHost}:8080`)
      .set('Cookie', cookieHeader)
      .send();
    expect(authorizePortMismatch.status).toBe(403);
  });

  it('normalizes public host case so mixed-case requests do not create duplicate approved exposures', async () => {
    const admin = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user: admin });
    const adminToken = await loginToken('zhangsan@company.com');

    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicHost: 'Example.com' });
    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });

    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicHost: 'example.com' });
    await request(testServer)
      .post(`/api/application-environments/${environment.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });

    const approved = publicExposureStore.list()
      .filter((exposure) => exposure.environmentId === environment.id && exposure.status === 'approved');
    expect(approved.length).toBe(1);
    expect(approved[0].publicHost).toBe('example.com');
  });

  it('superseded share tokens stay invalid while other active exposures remain usable', async () => {
    const admin = authUser('1');
    const p1 = project();
    const p2 = project();
    const { environment: env1 } = await createVerifiedUat({ projectId: p1.id, user: admin });
    const { environment: env2 } = await createVerifiedUat({ projectId: p2.id, user: admin });
    const publicHost1 = `public-${env1.name}.example.com`;
    const publicHost2 = `public-${env2.name}.example.com`;
    const adminToken = await loginToken('zhangsan@company.com');

    await requestAndApprove(env1.id, publicHost1, adminToken);
    await requestAndApprove(env2.id, publicHost2, adminToken);

    const link1First = await request(testServer)
      .post('/api/access/public-share/links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ environmentId: env1.id, host: publicHost1 });
    const token1First = new URL(link1First.body.data.url).searchParams.get('token')!;

    const link2 = await request(testServer)
      .post('/api/access/public-share/links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ environmentId: env2.id, host: publicHost2 });
    const token2 = new URL(link2.body.data.url).searchParams.get('token')!;

    await request(testServer)
      .post(`/api/application-environments/${env1.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicHost: publicHost1 });
    await request(testServer)
      .post(`/api/application-environments/${env1.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });

    const supersededToken = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost1)
      .query({ token: token1First })
      .send();
    expect(supersededToken.status).toBe(403);

    const otherStillUsable = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost2)
      .query({ token: token2 })
      .send();
    expect(otherStillUsable.status).toBe(302);

    await request(testServer)
      .post(`/api/application-environments/${env1.id}/public-exposure/revoke`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();
    await request(testServer)
      .post(`/api/application-environments/${env1.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });

    const stillInvalidAfterReapproval = await request(testServer)
      .get('/api/access/public-share/exchange')
      .set('Host', publicHost1)
      .query({ token: token1First })
      .send();
    expect(stillInvalidAfterReapproval.status).toBe(403);
  });

  it('refuses a public host that another environment already holds', async () => {
    const admin = authUser('1');
    const adminToken = await loginToken('zhangsan@company.com');
    const first = (await createVerifiedUat({ projectId: project().id, user: admin })).environment;
    const second = (await createVerifiedUat({ projectId: project().id, user: admin })).environment;
    const host = 'public-shared.example.com';
    await requestAndApprove(first.id, host, adminToken);

    const requested = await request(testServer)
      .post(`/api/application-environments/${second.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicHost: host });
    const approved = await request(testServer)
      .post(`/api/application-environments/${second.id}/public-exposure/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tls: true });

    // One public host leads to one environment; the holder keeps it and the other request stays pending.
    expect(requested.status).toBe(202);
    expect(approved.status).toBe(409);
    expect(publicExposureStore.findForEnvironment(first.id)?.status).toBe('approved');
    expect(publicExposureStore.findForEnvironment(second.id)?.status).toBe('pending');
  });

  // Last: it uses up the share limiter's minute for this address, which every test before it shares.
  it('rate limiter returns 429 after 60 requests from one IP in one minute', async () => {
    const admin = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user: admin });
    const publicHost = `public-${environment.name}.example.com`;
    const adminToken = await loginToken('zhangsan@company.com');

    await requestAndApprove(environment.id, publicHost, adminToken);

    const linkResponse = await request(testServer)
      .post('/api/access/public-share/links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ environmentId: environment.id, host: publicHost });
    const url = new URL(linkResponse.body.data.url);
    const token = url.searchParams.get('token')!;

    let lastStatus = 200;
    for (let i = 0; i < 65; i += 1) {
      const response = await request(testServer)
        .get('/api/access/public-share/exchange')
        .set('Host', publicHost)
        .query({ token: `${token}-invalid` })
        .send();
      lastStatus = response.status;
      if (lastStatus === 429) break;
    }
    expect(lastStatus).toBe(429);
  });

});
