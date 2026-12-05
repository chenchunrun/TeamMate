import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { WorkspaceService, workspaceService } from '../services/workspaces';
import { ReliableOperationsStore } from '../services/operations/store';
import { store } from '../services/store';
import { apiTokenService } from '../services/apiTokens';
import type { Workspace } from '../services/operations/types';
import type { AuthUser } from '../types';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

function memoryPersistence(initial: string | null = null) {
  let raw = initial;
  return {
    load: () => raw,
    save: (value: string) => { raw = value; },
    readRaw: () => raw,
  };
}

function adminUser(): AuthUser {
  return {
    id: '1',
    name: '张三',
    email: 'zhangsan@company.com',
    role: 'admin',
    sessionVersion: 0,
  };
}

function developerUser(): AuthUser {
  return {
    id: '2',
    name: '李四',
    email: 'lisi@company.com',
    role: 'developer',
    sessionVersion: 0,
  };
}

function otherDeveloperUser(): AuthUser {
  return {
    id: '3',
    name: '王五',
    email: 'wangwu@company.com',
    role: 'developer',
    sessionVersion: 0,
  };
}

describe('workspace service', () => {
  let service: WorkspaceService;

  beforeEach(() => {
    service = new WorkspaceService(new ReliableOperationsStore(memoryPersistence()));
  });

  it('registers a workspace bound to project agent and owner', () => {
    const environment = store.createDevEnvironment({
      userId: developerUser().id,
      deviceName: 'dev-macbook',
      ipAddress: '127.0.0.1',
    });

    const workspace = service.register({
      projectId: '1',
      environmentId: environment.id,
      name: 'ai-platform-workspace',
      rootReference: '/host/path/to/workspace',
    }, developerUser());

    expect(workspace.name).toBe('ai-platform-workspace');
    expect(workspace.projectId).toBe('1');
    expect(workspace.environmentId).toBe(environment.id);
    expect(workspace.createdBy).toBe(developerUser().id);
    expect(workspace.defaultDockerfile).toBe('Dockerfile');
    expect(workspace).not.toHaveProperty('rootReference');
  });

  it('rejects a workspace for another users agent or outside the token project', () => {
    const environment = store.createDevEnvironment({
      userId: developerUser().id,
      deviceName: 'dev-macbook',
      ipAddress: '127.0.0.1',
    });

    expect(() => service.register({
      projectId: '1',
      environmentId: environment.id,
      name: 'stolen-agent-workspace',
      rootReference: '/host/path/to/workspace',
    }, otherDeveloperUser())).toThrow('Agent environment access denied');

    const scopedTokenUser: AuthUser = {
      ...developerUser(),
      apiToken: { scopes: ['workspace:write'], projectIds: ['2'] },
    };

    expect(() => service.register({
      projectId: '1',
      environmentId: environment.id,
      name: 'out-of-project-workspace',
      rootReference: '/host/path/to/workspace',
    }, scopedTokenUser)).toThrow('Project access denied');
  });

  it('revoked workspace cannot create a delivery', () => {
    const environment = store.createDevEnvironment({
      userId: developerUser().id,
      deviceName: 'dev-macbook',
      ipAddress: '127.0.0.1',
    });

    const workspace = service.register({
      projectId: '1',
      environmentId: environment.id,
      name: 'revoked-workspace',
      rootReference: '/host/path/to/workspace',
    }, developerUser());

    service.revoke(workspace.id, developerUser());

    const forDelivery = service.getForDelivery(workspace.id, developerUser());
    expect(forDelivery).toBeNull();
  });

  it('public workspace response does not expose the full host path', () => {
    const environment = store.createDevEnvironment({
      userId: developerUser().id,
      deviceName: 'dev-macbook',
      ipAddress: '127.0.0.1',
    });

    const workspace = service.register({
      projectId: '1',
      environmentId: environment.id,
      name: 'public-workspace',
      rootReference: '/host/sensitive/path',
    }, developerUser());

    const publicView = service.get(workspace.id, developerUser());
    expect(publicView).not.toHaveProperty('rootReference');
    expect(JSON.stringify(publicView)).not.toContain('/host/sensitive/path');

    const forDelivery = service.getForDelivery(workspace.id, developerUser());
    expect(forDelivery).toHaveProperty('rootReference', '/host/sensitive/path');
  });

  it('persists a Workspace matching the shared spec model', () => {
    const environment = store.createDevEnvironment({
      userId: developerUser().id,
      deviceName: 'dev-macbook',
      ipAddress: '127.0.0.1',
    });

    const registered = service.register({
      projectId: '1',
      environmentId: environment.id,
      name: 'spec-workspace',
      rootReference: '/host/spec/path',
      defaultDockerfile: 'Dockerfile.prod',
    }, developerUser());

    const persisted = (service as unknown as { operationsStore: ReliableOperationsStore }).operationsStore
      .read().workspaces.find((w) => w.id === registered.id) as Workspace;

    expect(persisted).toMatchObject<Workspace>({
      id: registered.id,
      projectId: '1',
      environmentId: environment.id,
      name: 'spec-workspace',
      rootReference: '/host/spec/path',
      defaultDockerfile: 'Dockerfile.prod',
      createdBy: developerUser().id,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(persisted.revokedAt).toBeUndefined();
  });

  it('distinguishes not-found, already-revoked, and successful revocation', () => {
    const environment = store.createDevEnvironment({
      userId: developerUser().id,
      deviceName: 'dev-macbook',
      ipAddress: '127.0.0.1',
    });

    expect(service.revoke('non-existent-id', developerUser())).toEqual({ kind: 'not_found' });

    const workspace = service.register({
      projectId: '1',
      environmentId: environment.id,
      name: 'revoke-workspace',
      rootReference: '/host/path',
    }, developerUser());

    expect(service.revoke(workspace.id, developerUser())).toEqual({ kind: 'revoked' });
    expect(service.revoke(workspace.id, developerUser())).toEqual({ kind: 'already_revoked' });
  });
});

describe('workspace routes', () => {
  async function adminLogin(): Promise<string> {
    const response = await request(testServer)
      .post('/api/auth/login')
      .send({ email: 'zhangsan@company.com', password: 'demo123' });
    expect(response.status).toBe(200);
    return response.body.data.token as string;
  }

  it('registers and returns a workspace via HTTP', async () => {
    const token = await adminLogin();
    const environment = store.createDevEnvironment({
      userId: '1',
      deviceName: 'admin-macbook',
      ipAddress: '127.0.0.1',
    });

    const registerResponse = await request(testServer)
      .post('/api/workspaces/register')
      .set('Authorization', `Bearer ${token}`)
      .send({
        projectId: '1',
        environmentId: environment.id,
        name: 'http-workspace',
        rootReference: '/host/http/path',
      });

    expect(registerResponse.status).toBe(201);
    expect(registerResponse.body.data).not.toHaveProperty('rootReference');
    expect(registerResponse.body.data.name).toBe('http-workspace');

    const workspaceId = registerResponse.body.data.id;
    const getResponse = await request(testServer)
      .get(`/api/workspaces/${workspaceId}`)
      .set('Authorization', `Bearer ${token}`);

    expect(getResponse.status).toBe(200);
    expect(getResponse.body.data).not.toHaveProperty('rootReference');

    const deleteResponse = await request(testServer)
      .delete(`/api/workspaces/${workspaceId}`)
      .set('Authorization', `Bearer ${token}`);

    expect(deleteResponse.status).toBe(200);
  });

  it('rejects registration without workspace:write scope', async () => {
    const scopedToken = apiTokenService.create({
      userId: '1',
      name: 'no-scope',
      scopes: ['environment:read'],
      projectIds: ['1'],
    });
    const environment = store.createDevEnvironment({
      userId: '1',
      deviceName: 'scoped-macbook',
      ipAddress: '127.0.0.1',
    });

    const response = await request(testServer)
      .post('/api/workspaces/register')
      .set('Authorization', `Bearer ${scopedToken.token}`)
      .send({
        projectId: '1',
        environmentId: environment.id,
        name: 'scoped-workspace',
        rootReference: '/host/scoped/path',
      });

    expect(response.status).toBe(403);
  });

  it('returns idempotent success when deleting an already revoked workspace', async () => {
    const token = await adminLogin();
    const environment = store.createDevEnvironment({
      userId: '1',
      deviceName: 'revoke-macbook',
      ipAddress: '127.0.0.1',
    });

    const registerResponse = await request(testServer)
      .post('/api/workspaces/register')
      .set('Authorization', `Bearer ${token}`)
      .send({
        projectId: '1',
        environmentId: environment.id,
        name: 'idempotent-revoke-workspace',
        rootReference: '/host/idempotent/path',
      });

    const workspaceId = registerResponse.body.data.id;

    const firstRevoke = await request(testServer)
      .delete(`/api/workspaces/${workspaceId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(firstRevoke.status).toBe(200);
    expect(firstRevoke.body.message).toBe('Workspace revoked');

    const secondRevoke = await request(testServer)
      .delete(`/api/workspaces/${workspaceId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(secondRevoke.status).toBe(200);
    expect(secondRevoke.body.message).toBe('Workspace already revoked');
  });
});
