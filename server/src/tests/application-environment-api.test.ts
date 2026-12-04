import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import { reliableOperationsStore } from '../services/operations/store';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { apiTokenService } from '../services/apiTokens';
import { operationOrchestrator } from '../services/operations/orchestrator';
import { k8sService } from '../services/k8s';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

describe('application environment API', () => {
  let adminToken = '';
  let developerToken = '';
  let operateScopedToken = '';
  let readScopedToken = '';

  beforeAll(async () => {
    operationOrchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
    for (const [email, assign] of [
      ['zhangsan@company.com', (value: string) => { adminToken = value; }],
      ['lisi@company.com', (value: string) => { developerToken = value; }],
    ] as const) {
      const login = await request(testServer).post('/api/auth/login').send({ email, password: 'demo123' });
      assign(login.body.data.token);
    }

    operateScopedToken = apiTokenService.create({
      userId: '2',
      name: 'operate-token',
      scopes: ['environment:operate'],
      projectIds: ['1'],
    }).token;

    readScopedToken = apiTokenService.create({
      userId: '2',
      name: 'read-token',
      scopes: ['environment:read'],
      projectIds: ['1'],
    }).token;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    operationOrchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
  });

  async function createUatEnvironment(projectId = '1') {
    const project = store.getTeamProjectById(projectId) || store.createTeamProject({
      name: `uat-project-${Date.now()}`,
      harborProjectId: `harbor-${Date.now()}`,
      members: ['1', '2'],
      namespaces: ['default'],
    });
    const env = await applicationEnvironmentService.getOrCreateUat({
      projectId: project.id,
      user: store.getUserById('1')!,
    });
    // Seed a verified version so restart/start have something to use.
    const version = applicationEnvironmentService.createCandidateVersion({
      environmentId: env.id,
      deliveryId: 'delivery-1',
      image: 'demo',
      tag: 'v1',
      imageDigest: 'sha256:abc',
      sourceRevision: 'main',
    });
    reliableOperationsStore.update((state) => {
      const v = state.environmentVersions.find((item) => item.id === version.id);
      if (v) {
        v.status = 'verified';
        v.target = { config: { appName: 'demo', port: 8080, replicas: 1, healthPath: '/health', protocol: 'http' } };
      }
      const e = state.applicationEnvironments.find((item) => item.id === env.id);
      if (e) {
        e.status = 'ready';
        e.currentVersionId = version.id;
      }
    });
    return env;
  }

  it('developer workstation routes and application environment routes remain distinct', async () => {
    const workstationEnv = store.createDevEnvironment({
      userId: '1', deviceName: `workstation-${Date.now()}`, ipAddress: '10.0.0.40', associatedTools: [],
    });

    const workstation = await request(testServer)
      .get(`/api/environments/${workstationEnv.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(workstation.status).toBe(200);

    const application = await request(testServer)
      .get(`/api/application-environments/${workstationEnv.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(application.status).toBe(404);
  });

  it('enforces project scope and never returns secret values', async () => {
    const isolated = store.createTeamProject({
      name: `uat-isolated-${Date.now()}`,
      harborProjectId: `harbor-${Date.now()}`,
      members: [],
      namespaces: ['default'],
    });
    const env = await applicationEnvironmentService.getOrCreateUat({
      projectId: isolated.id,
      user: store.getUserById('1')!,
    });

    const developer = await request(testServer)
      .get(`/api/application-environments/${env.id}`)
      .set('Authorization', `Bearer ${developerToken}`);
    expect(developer.status).toBe(404);

    const admin = await request(testServer)
      .get(`/api/application-environments/${env.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admin.status).toBe(200);
    expect(JSON.stringify(admin.body.data)).not.toContain('token');
    expect(JSON.stringify(admin.body.data)).not.toContain('password');
    expect(JSON.stringify(admin.body.data)).not.toContain('secret');
  });

  it('keeps a project-scoped token inside its project, even where its user may act', async () => {
    // The developer belongs to this project; the tokens above were not issued for it.
    const other = store.createTeamProject({
      name: `uat-other-${Date.now()}`,
      harborProjectId: `harbor-${Date.now()}`,
      members: ['1', '2'],
      namespaces: ['default'],
    });
    const env = await createUatEnvironment(other.id);
    const requestScopedToken = apiTokenService.create({
      userId: '2',
      name: 'exposure-token',
      scopes: ['access:request'],
      projectIds: ['1'],
    }).token;

    const read = await request(testServer)
      .get(`/api/application-environments/${env.id}`)
      .set('Authorization', `Bearer ${readScopedToken}`);
    const access = await request(testServer)
      .get(`/api/application-environments/${env.id}/access`)
      .set('Authorization', `Bearer ${readScopedToken}`);
    const stop = await request(testServer)
      .post(`/api/application-environments/${env.id}/stop`)
      .set('Authorization', `Bearer ${operateScopedToken}`);
    const exposure = await request(testServer)
      .post(`/api/application-environments/${env.id}/public-exposure/request`)
      .set('Authorization', `Bearer ${requestScopedToken}`)
      .send({ publicHost: `public-${env.name}.example.com` });
    // The exposure request names a refusal; the others answer as if the environment did not exist.
    expect([read.status, access.status, stop.status]).toEqual([404, 404, 404]);
    expect(exposure.status).toBe(403);

    // The same developer, without the limit of a token, still reads it.
    const session = await request(testServer)
      .get(`/api/application-environments/${env.id}`)
      .set('Authorization', `Bearer ${developerToken}`);
    expect(session.status).toBe(200);
  });

  it('redacts secret-like fields from environment status', async () => {
    const env = await createUatEnvironment();
    reliableOperationsStore.update((state) => {
      const e = state.applicationEnvironments.find((item) => item.id === env.id);
      if (e) {
        const record = e as unknown as Record<string, unknown>;
        record.apiKey = 'should-redact';
        record.kubeconfig = 'should-redact';
        record.credential = 'should-redact';
        record.safeField = 'should-remain';
      }
    });

    const status = await request(testServer)
      .get(`/api/application-environments/${env.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(status.status).toBe(200);
    expect(status.body.data.apiKey).toBe('[REDACTED]');
    expect(status.body.data.kubeconfig).toBe('[REDACTED]');
    expect(status.body.data.credential).toBe('[REDACTED]');
    expect(status.body.data.safeField).toBe('should-remain');
  });

  it('allows read access with environment:read scope', async () => {
    const env = await createUatEnvironment();
    const status = await request(testServer)
      .get(`/api/application-environments/${env.id}`)
      .set('Authorization', `Bearer ${readScopedToken}`);
    expect(status.status).toBe(200);
    expect(status.body.data.id).toBe(env.id);

    const logs = await request(testServer)
      .get(`/api/application-environments/${env.id}/logs`)
      .set('Authorization', `Bearer ${readScopedToken}`);
    expect(logs.status).toBe(200);
  });

  it('blocks restart/stop/start without environment:operate scope', async () => {
    const env = await createUatEnvironment();

    const restart = await request(testServer)
      .post(`/api/application-environments/${env.id}/restart`)
      .set('Authorization', `Bearer ${readScopedToken}`);
    expect(restart.status).toBe(403);

    const stop = await request(testServer)
      .post(`/api/application-environments/${env.id}/stop`)
      .set('Authorization', `Bearer ${readScopedToken}`);
    expect(stop.status).toBe(403);

    const start = await request(testServer)
      .post(`/api/application-environments/${env.id}/start`)
      .set('Authorization', `Bearer ${readScopedToken}`);
    expect(start.status).toBe(403);
  });

  it('allows restart/stop/start with environment:operate scope and redacts logs', async () => {
    const env = await createUatEnvironment();
    jest.spyOn(k8sService, 'restartDeployment').mockResolvedValue(undefined);
    jest.spyOn(k8sService, 'stopDeployment').mockResolvedValue(undefined);
    jest.spyOn(k8sService, 'listPods').mockResolvedValue([{
      name: 'demo-pod', namespace: 'default', deployment: env.name, status: 'Running', age: '1m', restarts: 0, node: 'node-1',
    }]);
    jest.spyOn(k8sService, 'getPodLogs').mockResolvedValue({
      podName: 'demo-pod', namespace: 'default', tailLines: 200, content: 'password=super-secret\nnormal log line', fetchedAt: new Date().toISOString(),
    });

    const restart = await request(testServer)
      .post(`/api/application-environments/${env.id}/restart`)
      .set('Authorization', `Bearer ${operateScopedToken}`);
    expect(restart.status).toBe(200);

    const stop = await request(testServer)
      .post(`/api/application-environments/${env.id}/stop`)
      .set('Authorization', `Bearer ${operateScopedToken}`);
    expect(stop.status).toBe(200);
    expect(stop.body.data.status).toBe('stopped');

    const start = await request(testServer)
      .post(`/api/application-environments/${env.id}/start`)
      .set('Authorization', `Bearer ${operateScopedToken}`);
    expect(start.status).toBe(200);

    const logs = await request(testServer)
      .get(`/api/application-environments/${env.id}/logs`)
      .set('Authorization', `Bearer ${readScopedToken}`);
    expect(logs.status).toBe(200);
    expect(JSON.stringify(logs.body.data.lines)).not.toContain('super-secret');
    expect(JSON.stringify(logs.body.data.lines)).toContain('[REDACTED]');
  });

  it('returns 404 for missing application environments', async () => {
    const missing = await request(testServer)
      .get('/api/application-environments/missing-id')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(missing.status).toBe(404);
  });

  it('rejects cross-project restart/stop/start before causing side effects', async () => {
    const restartSpy = jest.spyOn(k8sService, 'restartDeployment').mockResolvedValue(undefined);
    const stopSpy = jest.spyOn(k8sService, 'stopDeployment').mockResolvedValue(undefined);
    const isolated = store.createTeamProject({
      name: `uat-isolated-mutation-${Date.now()}`,
      harborProjectId: `harbor-${Date.now()}`,
      members: [],
      namespaces: ['default'],
    });
    const env = await applicationEnvironmentService.getOrCreateUat({
      projectId: isolated.id,
      user: store.getUserById('1')!,
    });
    reliableOperationsStore.update((state) => {
      const e = state.applicationEnvironments.find((item) => item.id === env.id);
      if (e) e.status = 'ready';
    });

    const restart = await request(testServer)
      .post(`/api/application-environments/${env.id}/restart`)
      .set('Authorization', `Bearer ${operateScopedToken}`);
    expect(restart.status).toBe(404);

    const stop = await request(testServer)
      .post(`/api/application-environments/${env.id}/stop`)
      .set('Authorization', `Bearer ${operateScopedToken}`);
    expect(stop.status).toBe(404);

    const start = await request(testServer)
      .post(`/api/application-environments/${env.id}/start`)
      .set('Authorization', `Bearer ${operateScopedToken}`);
    expect(start.status).toBe(404);

    expect(restartSpy).not.toHaveBeenCalled();
    expect(stopSpy).not.toHaveBeenCalled();
  });
});
