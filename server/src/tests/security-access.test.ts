import { writeFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { spawnSync } from 'child_process';
import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import type { AuthUser, Deployment, Image } from '../types';
import {
  canAccessEnvironment,
  canAccessProject,
  getVisibleProjects,
  resolveDeploymentProject,
  resolveImageProject,
} from '../services/accessControl';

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

describe('central access control', () => {
  it('limits project visibility and writes by role and membership', () => {
    const isolated = store.createTeamProject({
      name: 'Isolated',
      harborProjectId: 'isolated',
      members: ['2'],
      namespaces: ['isolated'],
    });

    expect(canAccessProject(authUser('1'), isolated.id, 'write')).toBe(true);
    expect(canAccessProject(authUser('2'), isolated.id, 'write')).toBe(true);
    expect(canAccessProject(authUser('4'), isolated.id, 'read')).toBe(false);
    store.addUserToTeamProject('1', '4');
    expect(canAccessProject(authUser('4'), '1', 'read')).toBe(true);
    expect(canAccessProject(authUser('4'), '1', 'write')).toBe(false);
    expect(getVisibleProjects(authUser('4')).some((project) => project.id === isolated.id)).toBe(false);
  });

  it('defaults a new project namespace allowlist to empty', () => {
    const project = store.createTeamProject({ name: 'No namespaces', harborProjectId: 'no-namespaces' });
    expect(project.namespaces).toEqual([]);
  });

  it('resolves deployments by project, namespace and unique Harbor project', () => {
    const byImage = store.getDeploymentById('1')!;
    expect(resolveDeploymentProject(byImage)?.harborProjectId).toBe('ai-platform');

    const byProject = { ...byImage, projectId: '2', image: 'ignored', namespace: 'ignored' } as Deployment;
    expect(resolveDeploymentProject(byProject)?.id).toBe('2');

    const unresolved = store.createDeployment({
      name: 'unresolved',
      namespace: 'unassigned',
      image: 'registry.example.com/unknown/app:v1',
      env: {},
      createdBy: '2',
    });
    expect(resolveDeploymentProject(unresolved)).toBeUndefined();
  });

  it('resolves images through current Harbor metadata', () => {
    const image = store.getImages().find((item) => item.id === '2') as Image;
    const resolved = resolveImageProject(image, store.getHarborProjects());
    expect(resolved?.harborProjectId).toBe('data-science');
  });

  it('allows only owners or admins to read environments and only owners/admins with write roles to write', () => {
    const environment = store.createDevEnvironment({
      userId: '2',
      deviceName: 'owner-device',
      ipAddress: '10.0.0.8',
      associatedTools: [],
    });

    expect(canAccessEnvironment(authUser('2'), environment, 'write')).toBe(true);
    expect(canAccessEnvironment(authUser('3'), environment, 'read')).toBe(false);
    expect(canAccessEnvironment(authUser('1'), environment, 'write')).toBe(true);

    const ownViewerEnvironment = store.createDevEnvironment({
      userId: '4',
      deviceName: 'viewer-device',
      ipAddress: '10.0.0.9',
      associatedTools: [],
    });
    expect(canAccessEnvironment(authUser('4'), ownViewerEnvironment, 'read')).toBe(true);
    expect(canAccessEnvironment(authUser('4'), ownViewerEnvironment, 'write')).toBe(false);
  });

  it('migrates legacy users and projects without dropping their existing fields', () => {
    const file = join(process.cwd(), '.runtime', `legacy-access-${process.pid}.json`);
    const legacyUser = {
      id: 'legacy-user', name: 'Legacy', email: 'legacy@example.com', role: 'viewer',
      createdAt: '2024-01-01T00:00:00Z', updatedAt: '2024-01-01T00:00:00Z',
    };
    const legacyProject = {
      id: 'legacy-project', name: 'Legacy project', description: 'old', members: ['legacy-user'],
      harborProjectId: 'legacy', createdAt: '2024-01-01T00:00:00Z',
    };
    writeFileSync(file, JSON.stringify({
      version: 1,
      users: [legacyUser],
      teamProjects: [legacyProject],
      devEnvironments: [], images: [], deployments: [], activityLogs: [], notifications: [],
      harborProjects: [], auditDigestAlertStates: [],
    }));

    const result = spawnSync(
      process.execPath,
      [
        '-r', 'ts-node/register/transpile-only',
        '-e',
        "const { store } = require('./src/services/store.ts'); console.log(JSON.stringify({ user: store.getUserById('legacy-user'), project: store.getTeamProjectById('legacy-project') }));",
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: 'development',
          STORE_PERSISTENCE: 'true',
          STORE_BACKEND: 'json',
          STORE_STATE_FILE: file,
        },
        encoding: 'utf8',
      }
    );
    try {
      expect(result.status).toBe(0);
      const migrated = JSON.parse(result.stdout.trim());
      expect(migrated.user.sessionVersion).toBe(0);
      expect(migrated.project).toMatchObject({ name: 'Legacy project', namespaces: [] });
    } finally {
      unlinkSync(file);
    }
  });
});

describe('HTTP resource authorization', () => {
  let adminToken = '';
  let developerToken = '';
  let otherDeveloperToken = '';
  let viewerToken = '';

  beforeAll(async () => {
    const credentials = [
      ['zhangsan@company.com', (value: string) => { adminToken = value; }],
      ['lisi@company.com', (value: string) => { developerToken = value; }],
      ['wangwu@company.com', (value: string) => { otherDeveloperToken = value; }],
      ['zhaoliu@company.com', (value: string) => { viewerToken = value; }],
    ] as const;
    for (const [email, assign] of credentials) {
      const login = await request(testServer).post('/api/auth/login').send({ email, password: 'demo123' });
      assign(login.body.data.token);
    }
  });

  it('hides a non-member project from list and detail APIs', async () => {
    const project = store.createTeamProject({
      name: 'HTTP isolated', harborProjectId: 'http-isolated', members: ['2'], namespaces: ['http-isolated'],
    });

    const list = await request(testServer)
      .get('/api/permissions/projects')
      .set('Authorization', `Bearer ${viewerToken}`);
    const detail = await request(testServer)
      .get(`/api/permissions/projects/${project.id}`)
      .set('Authorization', `Bearer ${viewerToken}`);

    expect(list.body.data.some((item: { id: string }) => item.id === project.id)).toBe(false);
    expect(detail.status).toBe(403);
  });

  it('filters images to projects visible to the viewer', async () => {
    const response = await request(testServer)
      .get('/api/images')
      .set('Authorization', `Bearer ${viewerToken}`);

    expect(response.status).toBe(200);
    expect(response.body.data.length).toBeGreaterThan(0);
    expect(response.body.data.every((image: Image) => resolveImageProject(image, store.getHarborProjects())?.id === '1')).toBe(true);
  });

  it('rejects viewer audit, notification and arbitrary activity writes', async () => {
    const responses = await Promise.all([
      request(testServer).get('/api/deployments/audit-export-tasks').set('Authorization', `Bearer ${viewerToken}`),
      request(testServer).post('/api/monitor/notifications/clear').set('Authorization', `Bearer ${viewerToken}`).send({}),
      request(testServer).post('/api/monitor/activities').set('Authorization', `Bearer ${viewerToken}`).send({
        action: '删除部署', resource: '部署', resourceId: 'forged', details: 'forged', type: 'warning',
      }),
    ]);

    expect(responses.map((response) => response.status)).toEqual([403, 403, 404]);
  });

  it('rejects environment token theft and cross-owner modification', async () => {
    const environment = store.createDevEnvironment({
      userId: '2', deviceName: 'http-owner', ipAddress: '10.0.0.10', associatedTools: [],
    });

    const guide = await request(testServer)
      .get(`/api/environments/${environment.id}/heartbeat-guide`)
      .set('Authorization', `Bearer ${viewerToken}`);
    const updated = await request(testServer)
      .put(`/api/environments/${environment.id}`)
      .set('Authorization', `Bearer ${otherDeveloperToken}`)
      .send({ deviceName: 'stolen' });

    expect(guide.status).toBe(403);
    expect(updated.status).toBe(403);
  });

  it('redacts heartbeat tokens from owner diagnostics', async () => {
    const environment = store.createDevEnvironment({
      userId: '2', deviceName: 'diagnostic-owner', ipAddress: '10.0.0.11', associatedTools: [],
    });
    const guide = await request(testServer)
      .get(`/api/environments/${environment.id}/heartbeat-guide`)
      .set('Authorization', `Bearer ${developerToken}`);
    const secret = guide.body.data.token;

    const diagnostics = await request(testServer)
      .post(`/api/environments/${environment.id}/heartbeat-diagnostics`)
      .set('Authorization', `Bearer ${developerToken}`);

    expect(diagnostics.status).toBe(200);
    expect(diagnostics.body.data.token).toBeUndefined();
    expect(diagnostics.body.data.commandProfiles).toBeUndefined();
    expect(JSON.stringify(diagnostics.body.data)).not.toContain(secret);
  });

  it('keeps unmapped legacy deployments admin-only', async () => {
    const deployment = store.createDeployment({
      name: 'legacy-unmapped', namespace: 'legacy-unmapped',
      image: 'registry.example.com/legacy/app:v1', env: {}, createdBy: '1',
    });

    const adminList = await request(testServer).get('/api/deployments').set('Authorization', `Bearer ${adminToken}`);
    const developerList = await request(testServer).get('/api/deployments').set('Authorization', `Bearer ${developerToken}`);

    expect(adminList.body.data.some((item: Deployment) => item.id === deployment.id)).toBe(true);
    expect(developerList.body.data.some((item: Deployment) => item.id === deployment.id)).toBe(false);
  });

  it('never returns password hashes from role management', async () => {
    const response = await request(testServer)
      .put('/api/permissions/users/4/role')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'viewer' });

    expect(response.status).toBe(200);
    expect(response.body.data.password).toBeUndefined();
  });
});
