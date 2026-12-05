import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import { imagePushService } from '../services/imagePush';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

async function login(email: string) {
  const response = await request(testServer).post('/api/auth/login').send({ email, password: 'demo123' });
  return response.body.data.token as string;
}

describe('remaining resource authorization boundaries', () => {
  let developerToken = '';
  let viewerToken = '';

  beforeAll(async () => {
    developerToken = await login('lisi@company.com');
    viewerToken = await login('zhaoliu@company.com');
    store.addUserToTeamProject('1', '4');
  });

  it('limits Harbor access reports to visible projects', async () => {
    store.createTeamProject({ name: 'hidden-members', harborProjectId: 'hidden-members', members: ['2'] });
    const response = await request(testServer)
      .get('/api/permissions/harbor-access')
      .set('Authorization', `Bearer ${viewerToken}`);

    expect(response.status).toBe(200);
    expect(response.body.data.projects.every((project: { projectId: string }) => project.projectId === '1')).toBe(true);
    expect(response.body.data.projects.some((project: { projectName: string }) => project.projectName === 'hidden-members')).toBe(false);
  });

  it('rejects cross-project audit export creation and downloads', async () => {
    const isolated = store.createTeamProject({
      name: 'audit-isolated', harborProjectId: 'audit-isolated', members: ['3'], namespaces: ['audit-isolated'],
    });
    const deployment = store.createDeployment({
      name: 'audit-isolated-app', namespace: 'audit-isolated', projectId: isolated.id,
      image: 'harbor.example.com/audit-isolated/app:v1', env: {}, createdBy: '3',
    });

    const response = await request(testServer)
      .post(`/api/deployments/${deployment.id}/audit-export-tasks`)
      .set('Authorization', `Bearer ${developerToken}`)
      .send({ range: 'all', template: 'detailed' });

    expect(response.status).toBe(403);
  });

  it('filters image push tasks by project', async () => {
    const task = await imagePushService.createTask({
      sourceImage: 'alpine:3.20', targetProject: '2', targetProjectName: 'data-science',
      targetName: 'hidden-task', targetTag: 'v1', requestedByUserId: '1', requestedByName: '张三',
    });

    const response = await request(testServer)
      .get('/api/images/push-tasks')
      .set('Authorization', `Bearer ${viewerToken}`);

    expect(response.status).toBe(200);
    expect(response.body.data.some((item: { id: string }) => item.id === task.id)).toBe(false);
    expect(response.body.data.every((item: { targetProject: string }) => item.targetProject === '1')).toBe(true);

    const detail = await request(testServer)
      .get(`/api/images/push-tasks/${task.id}`)
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(detail.status).toBe(403);
  });

  it('rejects namespace access outside visible projects', async () => {
    const forbidden = await request(testServer)
      .get('/api/k8s/namespaces/kube-system/pods')
      .set('Authorization', `Bearer ${developerToken}`);
    const allowed = await request(testServer)
      .get('/api/k8s/namespaces/ai-platform/pods')
      .set('Authorization', `Bearer ${developerToken}`);

    expect(forbidden.status).toBe(403);
    expect(allowed.status).toBe(200);
  });

  it('scopes notifications and audit records to visible projects', async () => {
    const hiddenProject = store.createTeamProject({
      name: 'notification-isolated', harborProjectId: 'notification-isolated', members: ['3'], namespaces: ['notification-isolated'],
    });
    const hiddenDeployment = store.createDeployment({
      name: 'notification-isolated-app', namespace: 'notification-isolated', projectId: hiddenProject.id,
      image: 'harbor.example.com/notification-isolated/app:v1', env: {}, createdBy: '2',
    });
    const visibleDeployment = store.getDeploymentById('1')!;
    store.addNotification({ title: 'visible', message: 'visible', projectId: '1' });
    store.addNotification({ title: 'global-secret', message: 'global-secret' });
    store.addNotification({ title: 'hidden', message: 'hidden', projectId: hiddenProject.id });
    store.addActivityLog({
      userId: '3', userName: '王五', action: '重启部署', resource: '部署', resourceId: hiddenDeployment.id,
      details: 'hidden restart', type: 'warning',
    });
    store.addActivityLog({
      userId: '2', userName: '李四', action: '重启部署', resource: '部署', resourceId: visibleDeployment.id,
      details: 'visible restart', type: 'warning',
    });

    const notifications = await request(testServer)
      .get('/api/monitor/notifications')
      .set('Authorization', `Bearer ${developerToken}`);
    const audits = await request(testServer)
      .get('/api/monitor/ops-audits?limit=100')
      .set('Authorization', `Bearer ${developerToken}`);

    expect(JSON.stringify(notifications.body.data)).toContain('visible');
    expect(JSON.stringify(notifications.body.data)).not.toContain('global-secret');
    expect(JSON.stringify(notifications.body.data)).not.toContain('hidden');
    expect(audits.body.data.items.every((item: { deploymentId: string }) => item.deploymentId === visibleDeployment.id)).toBe(true);
  });

  it('prevents developers from clearing global notifications', async () => {
    const response = await request(testServer)
      .post('/api/monitor/notifications/clear')
      .set('Authorization', `Bearer ${developerToken}`)
      .send({});
    expect(response.status).toBe(403);
  });

  it('requires authentication for platform routes', async () => {
    const runtime = await request(testServer).get('/api/platform/runtime');
    const network = await request(testServer).get('/api/platform/network-closure');
    expect(runtime.status).toBe(401);
    expect(network.status).toBe(401);
  });
});
