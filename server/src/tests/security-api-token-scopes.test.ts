import request from 'supertest';
import express from 'express';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { apiTokenService } from '../services/apiTokens';
import { store } from '../services/store';
import { authMiddleware, requireScope, AuthRequest, assertApiTokenProject } from '../middleware/auth';
import { writeDbDocument } from '../services/persistence/documentStore';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

const testApp = express();
testApp.use(express.json());
testApp.get(
  '/test/require-workspace',
  authMiddleware,
  requireScope('workspace:write'),
  (_req, res) => res.json({ ok: true })
);
testApp.get(
  '/test/project/:projectId',
  authMiddleware,
  (req, res) => {
    if (!assertApiTokenProject((req as AuthRequest).user!, req.params.projectId)) {
      return res.status(403).json({ success: false, error: 'Project access denied' });
    }
    return res.json({ ok: true });
  }
);

function resetTokens() {
  writeDbDocument('api-access-tokens', JSON.stringify({ version: 1, tokens: [] }));
}

async function adminLogin() {
  const response = await request(testServer)
    .post('/api/auth/login')
    .send({ email: 'zhangsan@company.com', password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body.data.token as string;
}

// One server for the routes under test, bound to the loopback address only.
const testAppServer = loopbackServer(testApp);

describe('scoped API token authorization', () => {
  beforeAll(resetTokens);
  afterAll(resetTokens);
  afterEach(() => jest.restoreAllMocks());

  it('enforces explicit scopes and project ids for agent tokens', async () => {
    const wrongScopeToken = apiTokenService.create({
      userId: '1',
      name: 'wrong-scope',
      scopes: ['environment:read'],
      projectIds: ['1'],
    });
    const outOfProjectToken = apiTokenService.create({
      userId: '1',
      name: 'out-of-project',
      scopes: ['workspace:write'],
      projectIds: ['1'],
    });

    const missingScope = await request(testAppServer)
      .get('/test/require-workspace')
      .set('Authorization', `Bearer ${wrongScopeToken.token}`);
    expect(missingScope.status).toBe(403);

    const outOfProject = await request(testAppServer)
      .get('/test/project/2')
      .set('Authorization', `Bearer ${outOfProjectToken.token}`);
    expect(outOfProject.status).toBe(403);
  });

  it('recomputes current project membership on every verification', async () => {
    const scopedToken = apiTokenService.create({
      userId: '2',
      name: 'membership-check',
      scopes: ['workspace:write'],
      projectIds: ['1'],
    });

    const before = await request(testAppServer)
      .get('/test/project/1')
      .set('Authorization', `Bearer ${scopedToken.token}`);
    expect(before.status).toBe(200);

    store.removeUserFromTeamProject('1', '2');

    const after = await request(testAppServer)
      .get('/test/project/1')
      .set('Authorization', `Bearer ${scopedToken.token}`);
    expect(after.status).toBe(403);

    store.addUserToTeamProject('1', '2');
  });

  it('keeps legacy unscoped admin tokens compatible', async () => {
    const legacyToken = apiTokenService.create({
      userId: '1',
      name: 'legacy-admin',
    });

    const scopedRoute = await request(testAppServer)
      .get('/test/require-workspace')
      .set('Authorization', `Bearer ${legacyToken.token}`);
    expect(scopedRoute.status).toBe(200);

    const projectRoute = await request(testAppServer)
      .get('/test/project/1')
      .set('Authorization', `Bearer ${legacyToken.token}`);
    expect(projectRoute.status).toBe(200);

    const adminList = await request(testServer)
      .get('/api/auth/api-tokens')
      .set('Authorization', `Bearer ${legacyToken.token}`);
    expect(adminList.status).toBe(200);
  });

  it('lists only the projects of a project-scoped token', async () => {
    const scopedToken = apiTokenService.create({
      userId: '1',
      name: 'project-list',
      scopes: ['environment:read'],
      projectIds: ['1'],
    });

    const projects = await request(testServer)
      .get('/api/permissions/projects')
      .set('Authorization', `Bearer ${scopedToken.token}`);

    expect(projects.status).toBe(200);
    expect(projects.body.data.map((project: { id: string }) => project.id)).toEqual(['1']);
  });

  it('lists tokens without returning tokenHash, raw token or secrets', async () => {
    const adminToken = await adminLogin();
    const created = await request(testServer)
      .post('/api/auth/api-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'list-secrets-check', scopes: ['workspace:write'], projectIds: ['1'] });
    expect(created.status).toBe(201);

    const listed = await request(testServer)
      .get('/api/auth/api-tokens')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listed.status).toBe(200);

    const payload = JSON.stringify(listed.body.data);
    expect(payload).not.toContain('tokenHash');
    expect(payload).not.toContain(created.body.data.token);
  });
});
