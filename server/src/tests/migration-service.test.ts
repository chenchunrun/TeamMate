import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import { operationOrchestrator } from '../services/operations/orchestrator';
import { migrationService } from '../services/migrations/service';
import { k8sService } from '../services/k8s';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

describe('migration service and API', () => {
  let adminToken = '';
  let developerToken = '';
  let viewerToken = '';

  beforeAll(async () => {
    operationOrchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
    for (const [email, assign] of [
      ['zhangsan@company.com', (value: string) => { adminToken = value; }],
      ['lisi@company.com', (value: string) => { developerToken = value; }],
      ['zhaoliu@company.com', (value: string) => { viewerToken = value; }],
    ] as const) {
      const login = await request(testServer).post('/api/auth/login').send({ email, password: 'demo123' });
      assign(login.body.data.token);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
    operationOrchestrator.setDispatcher(jest.fn().mockResolvedValue(undefined));
  });

  async function createMigration(environmentId: string, idempotencyKey?: string) {
    return request(testServer)
      .post('/api/migrations')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', idempotencyKey || `migration-${Date.now()}-${Math.random()}`)
      .send({
        name: 'Docker demo migration',
        projectId: '1',
        environmentId,
        namespace: 'production',
        sourceReference: 'demo-compose',
      });
  }

  async function completeInventory(runId: string) {
    const operation = operationOrchestrator.listOperations().find(
      (item) => item.migrationRunId === runId && item.type === 'docker.inventory'
    );
    if (!operation) throw new Error('Inventory operation not found');
    await operationOrchestrator.completeOperation({
      id: operation.id,
      commandId: operation.commandId,
      requestHash: operation.requestHash,
      result: {
        inventory: {
          containers: [{
            name: 'demo', image: 'nginx:1.27', status: 'running', ports: { '80/tcp': {} },
            envKeys: ['NORMAL'], mounts: [], secretValue: 'must-not-persist',
          }],
          composeProjects: [],
          warnings: [],
        },
      },
    });
    return operation;
  }

  it('runs inventory, builds a redacted plan and requires confirmation', async () => {
    const environment = store.createDevEnvironment({
      userId: '1', deviceName: `migration-${Date.now()}`, ipAddress: '10.0.0.30', associatedTools: [],
    });
    const created = await createMigration(environment.id, `migration-idempotent-${environment.id}`);
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('running');
    expect(created.body.data.currentStage).toBe('inventory');
    const runId = created.body.data.id;

    await completeInventory(runId);
    const detail = await request(testServer)
      .get(`/api/migrations/${runId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe('draft');
    expect(detail.body.data.currentStage).toBe('plan');
    expect(detail.body.data.plan.manifest).toContain('kind: Deployment');
    expect(JSON.stringify(detail.body.data)).not.toContain('must-not-persist');

    const admin = store.getUserById('1')!;
    await expect(migrationService.startMigration(runId, admin)).rejects.toThrow('not ready');
    const confirmed = await request(testServer)
      .post(`/api/migrations/${runId}/plan/confirm`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data.status).toBe('ready');

    jest.spyOn(k8sService, 'listDeployments').mockResolvedValue([{
      id: 'production:demo', name: 'demo', namespace: 'production', image: 'nginx:1.27',
      replicas: 1, availableReplicas: 1, status: 'running', ports: [], labels: {}, env: {}, createdBy: '1',
      ingressEnabled: false,
      createdAt: '', updatedAt: '',
    }]);
    jest.spyOn(k8sService, 'listServices').mockResolvedValue([{
      name: 'demo', namespace: 'production', type: 'ClusterIP', clusterIP: '10.96.0.10',
      ports: [{ containerPort: 80, servicePort: 80, protocol: 'TCP' }], age: '1m',
    }]);
    jest.spyOn(k8sService, 'listIngresses').mockResolvedValue([]);
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const started = await request(testServer)
      .post(`/api/migrations/${runId}/start`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(started.status).toBe(200);
    expect(started.body.data.status).toBe('awaiting_cutover');

    const rolledBack = await request(testServer)
      .post(`/api/migrations/${runId}/rollback`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(rolledBack.status).toBe(200);
    expect(rolledBack.body.data.status).toBe('cancelled');

    const duplicate = await createMigration(environment.id, `migration-idempotent-${environment.id}`);
    expect(duplicate.status).toBe(201);
    expect(duplicate.body.data.id).toBe(runId);
  });

  it('rejects idempotency conflicts and invalid repeated cancellation', async () => {
    const environment = store.createDevEnvironment({
      userId: '1', deviceName: `migration-conflict-${Date.now()}`, ipAddress: '10.0.0.31', associatedTools: [],
    });
    const created = await createMigration(environment.id, `migration-conflict-${environment.id}`);
    expect(created.status).toBe(201);

    const conflict = await request(testServer)
      .post('/api/migrations')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', `migration-conflict-${environment.id}`)
      .send({
        name: 'Different migration', projectId: '1', environmentId: environment.id,
        namespace: 'production', sourceReference: 'other-compose',
      });
    expect(conflict.status).toBe(409);

    const cancelled = await request(testServer)
      .post(`/api/migrations/${created.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(cancelled.status).toBe(200);
    const repeated = await request(testServer)
      .post(`/api/migrations/${created.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(repeated.status).toBe(400);
  });

  it('rejects viewers, non-project members and non-owner environments', async () => {
    const isolated = store.createTeamProject({
      name: `migration-isolated-${Date.now()}`,
      harborProjectId: `migration-${Date.now()}`,
      members: [],
      namespaces: ['production'],
    });
    const adminEnvironment = store.createDevEnvironment({
      userId: '1', deviceName: `admin-env-${Date.now()}`, ipAddress: '10.0.0.32', associatedTools: [],
    });
    const viewerEnvironment = store.createDevEnvironment({
      userId: '4', deviceName: `viewer-env-${Date.now()}`, ipAddress: '10.0.0.33', associatedTools: [],
    });

    const nonOwner = await request(testServer)
      .post('/api/migrations')
      .set('Authorization', `Bearer ${developerToken}`)
      .send({
        name: 'non-owner', projectId: '1', environmentId: adminEnvironment.id,
        namespace: 'production', sourceReference: 'demo',
      });
    const viewer = await request(testServer)
      .post('/api/migrations')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({
        name: 'viewer', projectId: isolated.id, environmentId: viewerEnvironment.id,
        namespace: 'production', sourceReference: 'demo',
      });

    expect(nonOwner.status).toBe(403);
    expect(viewer.status).toBe(403);
  });
});
