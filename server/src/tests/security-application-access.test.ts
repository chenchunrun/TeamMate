import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import { reliableOperationsStore } from '../services/operations/store';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { applicationAccessService } from '../services/applicationEnvironments/accessService';
import { accessStore } from '../services/applicationEnvironments/accessStore';
import { validateManifestDocuments } from '../services/k8s/policy';
import YAML from 'yaml';
import { buildStableManifest } from '../services/applicationEnvironments/manifests';
import { runtimeConfig } from '../config/platform';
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
    name: `Access-${Date.now()}-${Math.random()}`,
    harborProjectId: `access-${Date.now()}`,
    members: ['1'],
    namespaces: ['access-ns'],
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

describe('Application environment access grants', () => {
  beforeEach(() => {
    accessStore.clear();
  });

  it('gives the environment creator an initial active tester grant', async () => {
    const user = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user });

    const grant = applicationAccessService.findActiveGrant(environment.id, user.id);
    expect(grant).toBeDefined();
    expect(grant!.role).toBe('tester');
    expect(grant!.status).toBe('active');
    expect(grant!.createdBy).toBe(user.id);
  });

  it('backfills an initial tester grant for pre-existing environments on first access', async () => {
    const user = authUser('1');
    const p = project();

    // Simulate an environment created before the access service existed by
    // directly inserting it into the store without going through getOrCreateUat.
    const environment = {
      id: `legacy-env-${Date.now()}`,
      projectId: p.id,
      key: 'uat' as const,
      namespace: p.namespaces[0],
      name: `uat-${p.id.slice(0, 8)}`,
      officeHost: `uat-${p.id.slice(0, 8)}.${runtimeConfig.ingressDomain}`,
      status: 'ready',
      createdBy: user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    reliableOperationsStore.update((state) => {
      state.applicationEnvironments.push(environment);
    });

    // Calling authorize should backfill a tester grant for the creator.
    const token = await loginToken('zhangsan@company.com');
    const response = await request(testServer)
      .post('/api/access/authorize')
      .set('Authorization', `Bearer ${token}`)
      .set('Host', environment.officeHost!)
      .send();

    expect(response.status).toBe(200);
    const grant = applicationAccessService.findActiveGrant(environment.id, user.id);
    expect(grant).toBeDefined();
    expect(grant!.role).toBe('tester');
  });

  it('authorizes a valid session with an active grant and rejects missing or invalid sessions', async () => {
    const user = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user });

    const token = await loginToken('zhangsan@company.com');
    const authorized = await request(testServer)
      .post('/api/access/authorize')
      .set('Authorization', `Bearer ${token}`)
      .set('Host', environment.officeHost!)
      .send();
    expect(authorized.status).toBe(200);

    const noAuth = await request(testServer)
      .post('/api/access/authorize')
      .set('Host', environment.officeHost!)
      .send();
    expect(noAuth.status).toBe(401);

    const badToken = await request(testServer)
      .post('/api/access/authorize')
      .set('Authorization', 'Bearer invalid-token')
      .set('Host', environment.officeHost!)
      .send();
    expect(badToken.status).toBe(401);
  });

  it('answers forward-auth GET requests, the method nginx auth_request forwards', async () => {
    const user = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user });

    const token = await loginToken('zhangsan@company.com');
    const authorized = await request(testServer)
      .get('/api/access/authorize')
      .set('Authorization', `Bearer ${token}`)
      .set('Host', environment.officeHost!)
      .send();
    expect(authorized.status).toBe(200);

    const anonymous = await request(testServer)
      .get('/api/access/authorize')
      .set('Host', environment.officeHost!)
      .send();
    expect(anonymous.status).toBe(401);
  });

  it('reads the office host from X-Original-URL, which forward-auth sends when it rewrites Host', async () => {
    const user = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user });

    const token = await loginToken('zhangsan@company.com');
    const response = await request(testServer)
      .get('/api/access/authorize')
      .set('Authorization', `Bearer ${token}`)
      .set('Host', 'auth.internal:3000')
      .set('X-Original-URL', `http://${environment.officeHost}/health`)
      .send();
    expect(response.status).toBe(200);
    expect(response.body.data.environmentId).toBe(environment.id);
  });

  it('denies access when the grant is missing, expired, revoked or belongs to another environment', async () => {
    const admin = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user: admin });

    const otherUser = store.getUserById('2')!;
    const otherToken = await loginToken('lisi@company.com');

    // Missing grant for another user.
    const missing = await request(testServer)
      .post('/api/access/authorize')
      .set('Authorization', `Bearer ${otherToken}`)
      .set('Host', environment.officeHost!)
      .send();
    expect(missing.status).toBe(403);

    // Explicitly grant then expire.
    const grant = applicationAccessService.grant({
      environmentId: environment.id,
      userId: otherUser.id,
      role: 'tester',
      grantedBy: admin.id,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    const expired = await request(testServer)
      .post('/api/access/authorize')
      .set('Authorization', `Bearer ${otherToken}`)
      .set('Host', environment.officeHost!)
      .send();
    expect(expired.status).toBe(403);

    // Renew, then revoke.
    applicationAccessService.revoke(grant.id, admin.id);
    const revoked = await request(testServer)
      .post('/api/access/authorize')
      .set('Authorization', `Bearer ${otherToken}`)
      .set('Host', environment.officeHost!)
      .send();
    expect(revoked.status).toBe(403);

    // Cross-environment: grant for a different environment should not authorize this host.
    const otherProject = project();
    const otherEnv = await createVerifiedUat({ projectId: otherProject.id, user: admin });
    applicationAccessService.grant({
      environmentId: otherEnv.environment.id,
      userId: otherUser.id,
      role: 'tester',
      grantedBy: admin.id,
    });
    const cross = await request(testServer)
      .post('/api/access/authorize')
      .set('Authorization', `Bearer ${otherToken}`)
      .set('Host', environment.officeHost!)
      .send();
    expect(cross.status).toBe(403);
  });

  it('does not leak tokens or cookies in public grant responses', async () => {
    const user = authUser('1');
    const p = project();
    const { environment } = await createVerifiedUat({ projectId: p.id, user });

    const token = await loginToken('zhangsan@company.com');
    const response = await request(testServer)
      .post('/api/access/authorize')
      .set('Authorization', `Bearer ${token}`)
      .set('Host', environment.officeHost!)
      .send();

    expect(response.status).toBe(200);
    const bodyText = JSON.stringify(response.body);
    expect(bodyText).not.toMatch(/auth_token|auth_refresh_token|Bearer|eyJhbG/);
    expect(response.headers['set-cookie']).toBeUndefined();
  });
});

describe('Ingress forward-auth configuration', () => {
  const fixedAuthorizeUrl = 'https://access.internal.local/api/access/authorize';

  beforeAll(() => {
    process.env.PLATFORM_ACCESS_AUTHORIZE_URL = fixedAuthorizeUrl;
  });

  afterAll(() => {
    delete process.env.PLATFORM_ACCESS_AUTHORIZE_URL;
  });

  it('rejects user-supplied or external authorize URLs in Ingress manifests', () => {
    const user = authUser('1');
    const p = project();
    const docs = [
      {
        kind: 'Ingress',
        metadata: {
          name: 'app',
          namespace: p.namespaces[0],
          annotations: { 'nginx.ingress.kubernetes.io/auth-url': 'https://evil.example.com/auth' },
        },
        spec: { rules: [{ host: `app.${runtimeConfig.ingressDomain}` }] },
      },
    ];
    const result = validateManifestDocuments(docs, p, user);
    expect(result.valid).toBe(false);
    expect(result.errors.some((error) => error.reason.includes('auth-url'))).toBe(true);
  });

  it('uses the administrator-controlled authorize URL in generated UAT Ingress', () => {
    const user = authUser('1');
    const p = project();
    const environment = {
      id: 'env-ingress',
      projectId: p.id,
      key: 'uat' as const,
      namespace: p.namespaces[0],
      name: 'uat-ingress',
      officeHost: `uat-ingress.${runtimeConfig.ingressDomain}`,
      status: 'ready',
      createdBy: user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const manifest = buildStableManifest(
      environment,
      { image: 'registry.example.com/app', tag: 'v1' },
      uatConfig()
    );
    expect(manifest).toContain('nginx.ingress.kubernetes.io/auth-url');
    expect(manifest).toContain(fixedAuthorizeUrl);
    expect(manifest).not.toContain('evil.example.com');
    // The signin annotation must point to the sibling signin endpoint, not
    // a non-existent path under /authorize.
    expect(manifest).toContain('nginx.ingress.kubernetes.io/auth-signin');
    expect(manifest).toContain(`${fixedAuthorizeUrl.replace(/\/authorize$/, '/signin')}`);
    expect(manifest).not.toContain('/authorize/signin');
  });

  // Found by the real-environment smoke: the first delivery of a developer failed at
  // deploy, because the manifest carried a Namespace and only admins may import one.
  it('applies into a namespace the project already holds instead of importing one', () => {
    const p = project();
    const environment = {
      id: 'env-namespace',
      projectId: p.id,
      key: 'uat' as const,
      namespace: p.namespaces[0],
      name: 'uat-namespace',
      officeHost: `uat-namespace.${runtimeConfig.ingressDomain}`,
      status: 'ready',
      createdBy: '1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const manifest = buildStableManifest(environment, { image: 'registry.example.com/app', tag: 'v1' }, uatConfig());
    const kinds = YAML.parseAllDocuments(manifest).map((document) => document.getIn(['kind']));
    expect(kinds).toEqual(expect.arrayContaining(['Deployment', 'Service', 'Ingress']));
    expect(kinds).not.toContain('Namespace');
  });

  it('redirects unauthenticated browser traffic to the platform login UI safely', async () => {
    const signin = await request(testServer).get('/api/access/signin');
    expect(signin.status).toBe(302);
    expect(signin.headers.location).toMatch(/\/login$/);

    const withInternalReturn = await request(testServer).get('/api/access/signin?rd=/uat/app/path');
    expect(withInternalReturn.status).toBe(302);
    expect(withInternalReturn.headers.location).toContain('/login');
    expect(withInternalReturn.headers.location).toContain('rd=%2Fuat%2Fapp%2Fpath');

    const withExternalReturn = await request(testServer).get('/api/access/signin?rd=https://evil.example.com/');
    expect(withExternalReturn.status).toBe(302);
    expect(withExternalReturn.headers.location).toMatch(/\/login$/);
    expect(withExternalReturn.headers.location).not.toContain('evil.example.com');
  });
});
