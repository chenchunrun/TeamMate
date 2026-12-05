import request from 'supertest';
import bcrypt from 'bcryptjs';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import { reliableOperationsStore } from '../services/operations/store';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { applicationAccessService } from '../services/applicationEnvironments/accessService';
import { accessStore } from '../services/applicationEnvironments/accessStore';
import { publicExposureStore } from '../services/applicationEnvironments/publicExposureStore';
import { apiTokenService } from '../services/apiTokens';
import { k8sService } from '../services/k8s';
import { grantEffectiveStatus, publicExposureState, urlsView } from '../services/applicationEnvironments/readModel';
import type { AuthUser, K8sPodSummary } from '../types';
import type { ApplicationEnvironment, EnvironmentVersion } from '../services/operations/types';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

function admin(): AuthUser {
  return store.getUserById('1')!;
}

async function login(email: string, password = 'demo123'): Promise<string> {
  const response = await request(testServer).post('/api/auth/login').send({ email, password });
  expect(response.status).toBe(200);
  return response.body.data.token as string;
}

let viewer: { id: string; token: string } | undefined;

/** A viewer account; the store assigns the id, so it is kept from the created user. */
async function getViewer(): Promise<{ id: string; token: string }> {
  if (!viewer) {
    const user = store.createUser({
      name: 'Read Model Viewer',
      email: 'read-model-viewer@company.com',
      password: await bcrypt.hash('demo123', 10),
      role: 'viewer',
    });
    viewer = { id: user.id, token: await login('read-model-viewer@company.com') };
  }
  return viewer;
}

function project(members: string[]) {
  return store.createTeamProject({
    name: `ReadModel-${Date.now()}-${Math.random()}`,
    harborProjectId: 'ai-platform',
    members,
    namespaces: ['uat-ns'],
  });
}

/** An environment with a verified version that carries stored config, and a newer candidate. */
async function uatWithVersions(members: string[], options: { withStoredConfig?: boolean } = {}) {
  const p = project(members);
  const environment = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
  const older: EnvironmentVersion = applicationEnvironmentService.createCandidateVersion({
    environmentId: environment.id,
    deliveryId: 'delivery-1',
    image: 'registry.example.com/team/app:v1',
    tag: 'v1',
    imageDigest: 'sha256:v1',
    sourceRevision: 'rev1',
  });
  const newer: EnvironmentVersion = applicationEnvironmentService.createCandidateVersion({
    environmentId: environment.id,
    deliveryId: 'delivery-2',
    image: 'registry.example.com/team/app:v2',
    tag: 'v2',
    imageDigest: 'sha256:v2',
    sourceRevision: 'rev2',
  });
  reliableOperationsStore.update((state) => {
    const current = state.environmentVersions.find((item) => item.id === older.id)!;
    current.status = 'verified';
    current.verifiedAt = '2026-12-01T00:00:00.000Z';
    current.target = {
      // Stored config never leaves the server.
      config: {
        appName: 'app',
        port: 8080,
        replicas: 2,
        healthPath: '/health',
        protocol: 'http',
        env: { API_KEY: 'stored-secret-value', PUBLIC_NAME: 'demo' },
      },
      applied: [{ kind: 'Deployment', namespace: 'uat-ns', name: environment.name, action: 'created' }],
      deployedAt: '2026-12-01T00:00:01.000Z',
    };
    const env = state.applicationEnvironments.find((item) => item.id === environment.id)!;
    env.status = 'ready';
    env.currentVersionId = older.id;
    env.desiredVersionId = newer.id;
  });
  if (options.withStoredConfig === false) {
    reliableOperationsStore.update((state) => {
      state.environmentVersions.find((item) => item.id === older.id)!.target = {};
    });
  }
  return { p, environment, older, newer };
}

function pod(name: string, deployment: string, status: string): K8sPodSummary {
  return { name, namespace: 'uat-ns', deployment, status, restarts: 0, age: '1d', node: 'node-1' };
}

async function detail(id: string, token: string) {
  const response = await request(testServer).get(`/api/application-environments/${id}`).set('Authorization', `Bearer ${token}`);
  expect(response.status).toBe(200);
  return response;
}

beforeEach(() => {
  accessStore.clear();
  publicExposureStore.clear();
  reliableOperationsStore.update((state) => {
    state.applicationEnvironments = [];
    state.environmentVersions = [];
    return undefined;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('application environment read model', () => {
  it('detail projects current and desired versions runtime and urls without stored config', async () => {
    const token = await login('zhangsan@company.com');
    const { environment, older, newer } = await uatWithVersions(['1']);
    jest.spyOn(k8sService, 'listPods').mockResolvedValue([
      pod(`${environment.name}-1`, environment.name, 'Running'),
      pod(`${environment.name}-2`, environment.name, 'Pending'),
      pod('another-app-1', 'another-app', 'Running'),
    ]);

    const response = await detail(environment.id, token);
    const data = response.body.data;

    // The existing record is unchanged.
    expect(data).toMatchObject({ id: environment.id, status: 'ready', currentVersionId: older.id, desiredVersionId: newer.id });

    expect(data.currentVersion).toEqual({
      id: older.id,
      tag: 'v1',
      image: 'registry.example.com/team/app:v1',
      imageDigest: 'sha256:v1',
      sourceRevision: 'rev1',
      status: 'verified',
      deliveryId: 'delivery-1',
      createdAt: expect.any(String),
      verifiedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(data.desiredVersion).toEqual({
      id: newer.id,
      tag: 'v2',
      image: 'registry.example.com/team/app:v2',
      imageDigest: 'sha256:v2',
      sourceRevision: 'rev2',
      status: 'candidate',
      deliveryId: 'delivery-2',
      createdAt: expect.any(String),
    });

    // Only this environment's pods count; readiness is what the provider reports.
    expect(data.runtime).toEqual({
      expectedReplicas: 2,
      readyReplicas: 1,
      pods: [
        { name: `${environment.name}-1`, status: 'Running', restarts: 0 },
        { name: `${environment.name}-2`, status: 'Pending', restarts: 0 },
      ],
    });

    // The stable office address has the form the delivery result already uses.
    expect(data.urls).toEqual({ office: `http://${environment.officeHost}` });

    // Nothing a version stores for its deployment is shown.
    const text = JSON.stringify(response.body);
    expect(text).not.toContain('stored-secret-value');
    expect(text).not.toContain('API_KEY');
    expect(text).not.toContain('PUBLIC_NAME');
    expect(text).not.toContain('"target"');
    expect(text).not.toContain('applied');
    expect(text).not.toContain('deployedAt');
  });

  it('omits what no record holds instead of inventing it', async () => {
    const token = await login('zhangsan@company.com');
    const { environment, older } = await uatWithVersions(['1'], { withStoredConfig: false });
    // The environment points at a version that is no longer its desired one.
    reliableOperationsStore.update((state) => {
      state.applicationEnvironments.find((item) => item.id === environment.id)!.desiredVersionId = undefined;
    });
    jest.spyOn(k8sService, 'listPods').mockResolvedValue([]);

    const { data } = (await detail(environment.id, token)).body;
    expect(data.desiredVersion).toBeUndefined();
    expect(data.runtime).toEqual({ readyReplicas: 0, pods: [] });
    expect(reliableOperationsStore.read().environmentVersions.find((item) => item.id === older.id)!.target).toEqual({});
  });

  it('runtime is reported unavailable instead of failing the detail when the provider errors', async () => {
    const token = await login('zhangsan@company.com');
    const { environment } = await uatWithVersions(['1']);
    const failure = Object.assign(new Error('upstream refused the connection'), { code: 'ECONNREFUSED' });
    jest.spyOn(k8sService, 'listPods').mockRejectedValue(failure);

    const { data } = (await detail(environment.id, token)).body;
    expect(data.runtime).toEqual({ unavailable: true, reason: 'upstream refused the connection' });
    // The rest of the detail is still there.
    expect(data.currentVersion.id).toBeDefined();
    expect(data.urls.office).toBe(`http://${environment.officeHost}`);
  });

  it('versions lists newest first without stored config', async () => {
    const token = await login('zhangsan@company.com');
    const { environment, older, newer } = await uatWithVersions(['1']);
    reliableOperationsStore.update((state) => {
      const versions = state.environmentVersions;
      // The two share a creation time, so their order of creation decides.
      versions.find((item) => item.id === older.id)!.createdAt = '2026-12-02T00:00:00.000Z';
      versions.find((item) => item.id === newer.id)!.createdAt = '2026-12-02T00:00:00.000Z';
      const oldest = versions.find((item) => item.id === older.id)!;
      versions.push({ ...oldest, id: 'v0', tag: 'v0', createdAt: '2026-11-01T00:00:00.000Z' });
    });

    const response = await request(testServer)
      .get(`/api/application-environments/${environment.id}/versions`)
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);

    const tags = response.body.data.versions.map((version: { tag: string }) => version.tag);
    expect(tags).toEqual(['v2', 'v1', 'v0']);
    expect(response.body.data.versions[1]).toEqual({
      id: older.id,
      tag: 'v1',
      image: 'registry.example.com/team/app:v1',
      imageDigest: 'sha256:v1',
      sourceRevision: 'rev1',
      status: 'verified',
      deliveryId: 'delivery-1',
      createdAt: expect.any(String),
      verifiedAt: '2026-12-01T00:00:00.000Z',
    });
    const text = JSON.stringify(response.body);
    expect(text).not.toContain('stored-secret-value');
    expect(text).not.toContain('"target"');
  });

  it('versions of an environment that has none is an empty list', async () => {
    const token = await login('zhangsan@company.com');
    const p = project(['1']);
    const environment = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });

    const response = await request(testServer)
      .get(`/api/application-environments/${environment.id}/versions`)
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: { versions: [] } });
  });

  it('access lists grants with effective status and the caller management flag', async () => {
    const developer = store.getUserById('2')!;
    const expiredUser = store.createUser({ name: 'Expired Grant', email: 'rm-expired@company.com', role: 'viewer' });
    const revokedUser = store.createUser({ name: 'Revoked Grant', email: 'rm-revoked@company.com', role: 'viewer' });
    const neverUser = store.createUser({ name: 'No Grant', email: 'rm-never@company.com', role: 'viewer' });
    const { environment } = await uatWithVersions(['1', '2']);

    applicationAccessService.grant({ environmentId: environment.id, userId: '2', role: 'tester', grantedBy: '1' });
    applicationAccessService.grant({
      environmentId: environment.id, userId: expiredUser.id, role: 'viewer', grantedBy: '1',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const revoked = applicationAccessService.grant({
      environmentId: environment.id, userId: revokedUser.id, role: 'tester', grantedBy: '1',
    })!;
    applicationAccessService.revoke(revoked.id, '1');

    const asAdmin = await request(testServer)
      .get(`/api/application-environments/${environment.id}/access`)
      .set('Authorization', `Bearer ${await login('zhangsan@company.com')}`);
    expect(asAdmin.status).toBe(200);
    // The creator's initial tester grant is the admin's own access.
    expect(asAdmin.body.data.canManage).toBe(true);
    expect(asAdmin.body.data.callerAccess).toEqual({ access: 'granted', role: 'tester' });

    const grants = asAdmin.body.data.grants as Array<Record<string, unknown>>;
    const byUser = Object.fromEntries(grants.map((grant) => [grant.userId, grant]));
    expect(byUser['2']).toMatchObject({
      userId: '2',
      userName: developer.name,
      userEmail: developer.email,
      role: 'tester',
      status: 'active',
      effectiveStatus: 'active',
    });
    // A grant that is still `active` on record but past its time reads as expired.
    expect(byUser[expiredUser.id]).toMatchObject({
      userName: 'Expired Grant',
      userEmail: 'rm-expired@company.com',
      role: 'viewer',
      status: 'active',
      effectiveStatus: 'expired',
    });
    expect(byUser[revokedUser.id]).toMatchObject({ status: 'revoked', effectiveStatus: 'revoked', revokedAt: expect.any(String) });
    expect(byUser[neverUser.id]).toBeUndefined();
    // Newest first.
    expect(grants.map((grant) => grant.userId)).toEqual([revokedUser.id, expiredUser.id, '2', '1']);

    // A developer of the project may manage and holds a tester grant.
    const asDeveloper = await request(testServer)
      .get(`/api/application-environments/${environment.id}/access`)
      .set('Authorization', `Bearer ${await login('lisi@company.com')}`);
    expect(asDeveloper.body.data.canManage).toBe(true);
    expect(asDeveloper.body.data.callerAccess).toEqual({ access: 'granted', role: 'tester' });

    // A viewer of the project may read but not manage, and has no grant.
    const member = await getViewer();
    store.addUserToTeamProject(environment.projectId!, member.id);
    const asViewer = await request(testServer)
      .get(`/api/application-environments/${environment.id}/access`)
      .set('Authorization', `Bearer ${(await getViewer()).token}`);
    expect(asViewer.status).toBe(200);
    expect(asViewer.body.data.canManage).toBe(false);
    expect(asViewer.body.data.callerAccess).toEqual({ access: 'denied' });
  });

  it('caller access follows the grant that is effective now', async () => {
    const { environment } = await uatWithVersions(['1']);
    const member = store.createUser({
      name: 'Granted Member', email: 'rm-granted-member@company.com',
      password: await bcrypt.hash('demo123', 10), role: 'developer',
    });
    store.addUserToTeamProject(environment.projectId!, member.id);
    const accessPath = `/api/application-environments/${environment.id}/access`;
    const asMember = async () => (await request(testServer).get(accessPath)
      .set('Authorization', `Bearer ${await login('rm-granted-member@company.com')}`)).body.data.callerAccess;

    expect(await asMember()).toEqual({ access: 'denied' });

    // A grant past its time grants nothing, whatever its recorded status says.
    applicationAccessService.grant({
      environmentId: environment.id, userId: member.id, role: 'viewer', grantedBy: '1',
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
    });
    expect(await asMember()).toEqual({ access: 'denied' });

    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    applicationAccessService.grant({
      environmentId: environment.id, userId: member.id, role: 'tester', grantedBy: '1', expiresAt,
    });
    expect(await asMember()).toEqual({ access: 'granted', role: 'tester', expiresAt });
  });

  it('the management flag matches what the write routes enforce', async () => {
    const { environment } = await uatWithVersions(['1', '2']);
    const target = store.createUser({ name: 'Grant Target', email: 'rm-target@company.com', role: 'viewer' });

    // The viewer reads canManage false and is refused by the write route.
    const viewer = await getViewer();
    store.addUserToTeamProject(environment.projectId!, viewer.id);
    const asViewer = await request(testServer)
      .get(`/api/application-environments/${environment.id}/access`)
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(asViewer.body.data.canManage).toBe(false);
    const refused = await request(testServer)
      .post('/api/access/grants')
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ environmentId: environment.id, userId: target.id, role: 'tester' });
    expect(refused.status).toBe(403);

    // The developer reads canManage true and the same request is accepted.
    const developer = await login('lisi@company.com');
    const asDeveloper = await request(testServer)
      .get(`/api/application-environments/${environment.id}/access`)
      .set('Authorization', `Bearer ${developer}`);
    expect(asDeveloper.body.data.canManage).toBe(true);
    const accepted = await request(testServer)
      .post('/api/access/grants')
      .set('Authorization', `Bearer ${developer}`)
      .send({ environmentId: environment.id, userId: target.id, role: 'tester' });
    expect(accepted.status).toBe(201);

    // The role gate already refuses the viewer, so the shared decision is shown
    // by a developer outside the project: both write routes refuse them.
    store.createUser({
      name: 'Outside Developer', email: 'rm-outside@company.com',
      password: await bcrypt.hash('demo123', 10), role: 'developer',
    });
    const outside = await login('rm-outside@company.com');
    const held = applicationAccessService.grant({ environmentId: environment.id, userId: '2', role: 'viewer', grantedBy: '1' })!;
    const grantsBefore = accessStore.listForEnvironment(environment.id).length;
    const body = { environmentId: environment.id, userId: target.id, role: 'tester' };
    const created = await request(testServer).post('/api/access/grants').set('Authorization', `Bearer ${outside}`).send(body);
    expect(created.status).toBe(403);
    const revoked = await request(testServer)
      .post(`/api/access/grants/${held.id}/revoke`)
      .set('Authorization', `Bearer ${outside}`)
      .send(body);
    expect(revoked.status).toBe(403);
    expect(accessStore.listForEnvironment(environment.id).map((grant) => grant.id)).toHaveLength(grantsBefore);
    expect(accessStore.getById(held.id)!.status).toBe('active');
  });

  it('access read endpoints are limited to project readers and stay read only', async () => {
    const { environment } = await uatWithVersions(['1', '2']);
    applicationAccessService.grant({ environmentId: environment.id, userId: '2', role: 'viewer', grantedBy: '1' });
    applicationAccessService.requestPublicExposure({
      environmentId: environment.id,
      publicHost: `public-${environment.id}.example.com`,
      requestedBy: '1',
    });

    // A developer who is not a member of the project gets the same answer from
    // all three read endpoints as from the detail they are modelled on.
    store.createUser({
      name: 'Outsider', email: 'rm-outsider@company.com',
      password: await bcrypt.hash('demo123', 10), role: 'developer',
    });
    const outsider = await login('rm-outsider@company.com');
    const reference = await request(testServer)
      .get(`/api/application-environments/${environment.id}`)
      .set('Authorization', `Bearer ${outsider}`);
    expect(reference.status).toBe(404);

    for (const path of ['versions', 'access']) {
      const response = await request(testServer)
        .get(`/api/application-environments/${environment.id}/${path}`)
        .set('Authorization', `Bearer ${outsider}`);
      expect(response.status).toBe(404);
      expect(response.body).toEqual(reference.body);
    }

    // Without an unauthenticated or under-scoped caller nothing is served.
    const operateOnly = apiTokenService.create({
      userId: '1', name: 'read-model-operate-only', scopes: ['environment:operate'], projectIds: [environment.projectId!],
    }).token;
    for (const path of ['', '/versions', '/access']) {
      const response = await request(testServer)
        .get(`/api/application-environments/${environment.id}${path}`)
        .set('Authorization', `Bearer ${operateOnly}`);
      expect(response.status).toBe(403);
      const anonymous = await request(testServer).get(`/api/application-environments/${environment.id}${path}`);
      expect(anonymous.status).toBe(401);
    }

    // Reading changes nothing.
    const token = await login('zhangsan@company.com');
    const before = JSON.stringify({
      operations: reliableOperationsStore.read(),
      grants: accessStore.list(),
      exposures: publicExposureStore.list(),
    });
    for (const path of ['', '/versions', '/access']) {
      const response = await request(testServer)
        .get(`/api/application-environments/${environment.id}${path}`)
        .set('Authorization', `Bearer ${token}`);
      expect(response.status).toBe(200);
    }
    expect(JSON.stringify({
      operations: reliableOperationsStore.read(),
      grants: accessStore.list(),
      exposures: publicExposureStore.list(),
    })).toBe(before);
  });

  it('public exposure view covers none pending active expired and revoked', async () => {
    const token = await login('zhangsan@company.com');
    const { environment } = await uatWithVersions(['1']);
    const accessPath = `/api/application-environments/${environment.id}/access`;
    const exposureOf = async () => (await request(testServer).get(accessPath).set('Authorization', `Bearer ${token}`)).body.data.publicExposure;
    const adminName = store.getUserById('1')!.name;

    // No request has been made.
    expect(await exposureOf()).toBeNull();
    expect((await detail(environment.id, token)).body.data.urls).toEqual({ office: `http://${environment.officeHost}` });

    const requested = applicationAccessService.requestPublicExposure({
      environmentId: environment.id,
      publicHost: `public-${environment.id.slice(0, 8)}.example.com`,
      requestedBy: '1',
    });
    expect(await exposureOf()).toEqual({
      id: requested.id,
      state: 'pending',
      publicHost: requested.publicHost,
      tls: false,
      requestedAt: requested.requestedAt,
      requestedByName: adminName,
    });
    expect((await detail(environment.id, token)).body.data.urls.public).toBeUndefined();

    // Approval grants a day; a share link is created so the view has material it must not show.
    applicationAccessService.approvePublicExposure({ exposureId: requested.id, approvedBy: '1', tls: true });
    applicationAccessService.createShareLink({ exposureId: requested.id, host: requested.publicHost });
    const active = await exposureOf();
    expect(active).toMatchObject({
      id: requested.id,
      state: 'active',
      publicHost: requested.publicHost,
      tls: true,
      requestedByName: adminName,
      approvedByName: adminName,
      approvedAt: expect.any(String),
      expiresAt: expect.any(String),
    });
    expect(active).not.toHaveProperty('revokedAt');
    // The view is a list of named fields: nothing else on the record, and no token material.
    expect(Object.keys(active).sort()).toEqual([
      'id', 'state', 'publicHost', 'tls', 'requestedAt', 'requestedByName', 'approvedAt', 'approvedByName', 'expiresAt',
    ].sort());
    expect(JSON.stringify(active)).not.toMatch(/token|jti|cookie/i);
    const withPublic = (await detail(environment.id, token)).body.data.urls;
    expect(withPublic).toEqual({ office: `http://${environment.officeHost}`, public: `https://${requested.publicHost}` });

    // A day later the approval has run out. The clock moves ahead, so the
    // requests use an API token, which outlives the fifteen-minute access token.
    const later = apiTokenService.create({
      userId: '1', name: 'read-model-later', scopes: ['environment:read'],
    }).token;
    const realNow = Date.now;
    const spy = jest.spyOn(Date, 'now').mockReturnValue(realNow.call(Date) + 2 * 24 * 60 * 60 * 1000);
    const expiredView = await request(testServer).get(accessPath).set('Authorization', `Bearer ${later}`);
    expect(expiredView.body.data.publicExposure).toMatchObject({ state: 'expired' });
    const expiredDetail = await detail(environment.id, later);
    expect(expiredDetail.body.data.urls).toEqual({ office: `http://${environment.officeHost}` });
    spy.mockRestore();

    applicationAccessService.revokePublicExposure({ exposureId: requested.id, revokedBy: '1' });
    expect(await exposureOf()).toMatchObject({
      state: 'revoked',
      revokedAt: expect.any(String),
      revokedByName: adminName,
    });
  });

  it('an expiry that cannot be read as a time counts as expired', () => {
    const exposure = {
      id: 'x1', environmentId: 'e1', status: 'approved' as const, publicHost: 'public.example.com', tls: true,
      requestedBy: '1', requestedAt: '2026-12-01T00:00:00.000Z',
    };
    // No expiry is an open-ended approval; a future one is active.
    expect(publicExposureState(exposure)).toBe('active');
    expect(publicExposureState({ ...exposure, expiresAt: new Date(Date.now() + 60_000).toISOString() })).toBe('active');
    expect(publicExposureState({ ...exposure, expiresAt: 'later today' })).toBe('expired');
    expect(urlsView({ officeHost: 'uat.example.com' } as ApplicationEnvironment, { ...exposure, expiresAt: 'later today' }))
      .toEqual({ office: 'http://uat.example.com' });

    const grant = {
      id: 'g1', environmentId: 'e1', userId: '2', role: 'tester' as const, status: 'active' as const,
      createdBy: '1', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    };
    expect(grantEffectiveStatus(grant)).toBe('active');
    expect(grantEffectiveStatus({ ...grant, expiresAt: 'later today' })).toBe('expired');
  });

  it('grant creation rejects unknown users invalid roles and malformed expiry', async () => {
    const token = await login('zhangsan@company.com');
    const { environment } = await uatWithVersions(['1']);
    const target = store.createUser({ name: 'Grant Target', email: 'rm-grant-target@company.com', role: 'viewer' });
    const deleted = store.createUser({ name: 'Deleted Target', email: 'rm-deleted-target@company.com', role: 'viewer' });
    store.deleteUser(deleted.id);
    const create = (body: Record<string, unknown>) => request(testServer)
      .post('/api/access/grants')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

    const rejected: Array<[string, Record<string, unknown>, string]> = [
      ['unknown user', { environmentId: environment.id, userId: 'rm-nobody', role: 'tester' }, 'userId must name an existing user'],
      ['deleted user', { environmentId: environment.id, userId: deleted.id, role: 'tester' }, 'userId must name an existing user'],
      ['role admin', { environmentId: environment.id, userId: target.id, role: 'admin' }, 'role must be tester or viewer'],
      ['role developer', { environmentId: environment.id, userId: target.id, role: 'developer' }, 'role must be tester or viewer'],
      ['empty role', { environmentId: environment.id, userId: target.id, role: '' }, 'role must be tester or viewer'],
      ['unparsable expiry', { environmentId: environment.id, userId: target.id, role: 'tester', expiresAt: 'tomorrow evening' }, 'expiresAt must be a valid date and time'],
      ['past expiry', { environmentId: environment.id, userId: target.id, role: 'tester', expiresAt: '2020-01-01T00:00:00.000Z' }, 'expiresAt must be in the future'],
      ['empty expiry string', { environmentId: environment.id, userId: target.id, role: 'tester', expiresAt: '' }, 'expiresAt must be a valid date and time'],
    ];
    for (const [label, body, message] of rejected) {
      const response = await create(body);
      expect([label, response.status, response.body]).toEqual([label, 400, { success: false, error: message }]);
    }
    // Nothing rejected left a grant behind.
    expect(accessStore.listForEnvironment(environment.id).map((grant) => grant.userId)).toEqual(['1']);

    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const accepted = await create({ environmentId: environment.id, userId: target.id, role: 'viewer', expiresAt });
    expect(accepted.status).toBe(201);
    expect(accepted.body).toEqual({
      success: true,
      data: {
        id: expect.any(String),
        environmentId: environment.id,
        userId: target.id,
        role: 'viewer',
        status: 'active',
        expiresAt,
        createdAt: expect.any(String),
      },
    });

    // The role is optional and defaults to tester; so is the expiry.
    const defaulted = await create({ environmentId: environment.id, userId: '2' });
    expect(defaulted.status).toBe(201);
    expect(defaulted.body.data).toMatchObject({ userId: '2', role: 'tester' });
    expect(defaulted.body.data.expiresAt).toBeUndefined();

    // An environment that does not exist is still reported as not found.
    const missing = await create({ environmentId: 'rm-no-such-environment', userId: target.id });
    expect(missing.status).toBe(404);
  });
});
