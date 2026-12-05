import request from 'supertest';
import { app, shutdownServer } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

function getCookieValue(cookies: string[] | string | undefined, name: string) {
  const prefix = `${name}=`;
  const values = Array.isArray(cookies) ? cookies : cookies ? [cookies] : undefined;
  return values
    ?.map((entry) => entry.split(';')[0])
    .find((entry) => entry.startsWith(prefix))
    ?.slice(prefix.length);
}

describe('API Endpoints', () => {
  afterAll(async () => {
    await shutdownServer();
  });

  describe('Health Check', () => {
    it('should return health status', async () => {
      const response = await request(testServer).get('/health');
      expect(response.status).toBe(200);
      expect(response.body.status).toBe('ok');
    });
  });

  describe('Authentication', () => {
    it('should login with valid credentials', async () => {
      const response = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('token');
      expect(response.body.data).toHaveProperty('user');
    });

    it('should reject invalid credentials', async () => {
      const response = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'wrong@company.com', password: 'wrong' });

      expect(response.status).toBe(401);
      expect(response.body.success).toBe(false);
    });

    it('should register new user', async () => {
      const response = await request(testServer)
        .post('/api/auth/register')
        .send({
          name: 'Test User',
          email: `test${Date.now()}@test.com`,
          password: 'Password123!',
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
    });

    it('should return current user by token', async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });

      const response = await request(testServer)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${loginResponse.body.data.token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.email).toBe('zhangsan@company.com');
    });

    it('should update current user profile', async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      const token = loginResponse.body.data.token;

      const nextName = `张三-${Date.now()}`;
      const nextAvatar = `https://api.dicebear.com/7.x/avataaars/svg?seed=${Date.now()}`;
      const updateResponse = await request(testServer)
        .put('/api/users/me')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: nextName,
          avatar: nextAvatar,
        });

      expect(updateResponse.status).toBe(200);
      expect(updateResponse.body.success).toBe(true);
      expect(updateResponse.body.data.name).toBe(nextName);
      expect(updateResponse.body.data.avatar).toBe(nextAvatar);
      expect(updateResponse.body.data).not.toHaveProperty('password');

      const meResponse = await request(testServer)
        .get('/api/users/me')
        .set('Authorization', `Bearer ${token}`);
      expect(meResponse.status).toBe(200);
      expect(meResponse.body.success).toBe(true);
      expect(meResponse.body.data.name).toBe(nextName);
      expect(meResponse.body.data.avatar).toBe(nextAvatar);
    });

    it('should refresh access token with valid refresh token and rotate refresh token', async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });

      const initialRefreshToken = getCookieValue(loginResponse.headers['set-cookie'], 'auth_refresh_token');
      expect(typeof initialRefreshToken).toBe('string');

      const refreshResponse = await request(testServer)
        .post('/api/auth/refresh')
        .set('Cookie', [`auth_refresh_token=${initialRefreshToken}`])
        .send({});

      expect(refreshResponse.status).toBe(200);
      expect(refreshResponse.body.success).toBe(true);
      expect(typeof refreshResponse.body.data.token).toBe('string');
      const rotatedRefreshToken = getCookieValue(refreshResponse.headers['set-cookie'], 'auth_refresh_token');
      expect(typeof rotatedRefreshToken).toBe('string');
      expect(rotatedRefreshToken).not.toBe(initialRefreshToken);
    });
  });

  describe('Dashboard', () => {
    it('should return dashboard stats', async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });

      const token = loginResponse.body.data.token;

      const response = await request(testServer)
        .get('/api/monitor/dashboard')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('totalImages');
      expect(response.body.data).toHaveProperty('totalDeployments');
      expect(response.body.data).toHaveProperty('runningPods');
      expect(response.body.data).toHaveProperty('totalUsers');
      expect(response.body.data).toHaveProperty('alerts');
      expect(response.body.data.alerts).toHaveProperty('pendingDeployments');
      expect(response.body.data.alerts).toHaveProperty('failedDeployments');
      expect(response.body.data.alerts).toHaveProperty('warningEvents');
      expect(response.body.data).toHaveProperty('governance');
      expect(response.body.data.governance).toHaveProperty('digestVerificationTotal24h');
      expect(response.body.data.governance).toHaveProperty('digestVerificationFailed24h');
      expect(response.body.data.governance).toHaveProperty('digestConsecutiveFailureThreshold');
      expect(response.body.data.governance).toHaveProperty('digestConsecutiveFailureAlerts');
      expect(response.body.data.governance).toHaveProperty('digestConsecutiveFailureOpenAlerts');
      expect(response.body.data.governance).toHaveProperty('digestConsecutiveFailureHandledAlerts');
      expect(response.body.data.governance).toHaveProperty('maxDigestConsecutiveFailure');
    });
  });

  describe('Images', () => {
    let token: string;
    let developerToken: string;

    beforeAll(async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;

      const developerLoginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'lisi@company.com', password: 'demo123' });
      developerToken = developerLoginResponse.body.data.token;
    });

    it('should list images', async () => {
      const response = await request(testServer)
        .get('/api/images')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should get single image', async () => {
      const response = await request(testServer)
        .get('/api/images')
        .set('Authorization', `Bearer ${token}`);

      const imageId = response.body.data[0].id;

      const imageResponse = await request(testServer)
        .get(`/api/images/${imageId}`)
        .set('Authorization', `Bearer ${token}`);

      expect(imageResponse.status).toBe(200);
      expect(imageResponse.body.data.id).toBe(imageId);
    });

    it('should create and fetch image push task', async () => {
      const createResponse = await request(testServer)
        .post('/api/images/push')
        .set('Authorization', `Bearer ${token}`)
        .send({
          sourceImage: 'local/ai-model-server:latest',
          targetProject: '1',
          targetName: 'ai-model-server',
          targetTag: 'v9.9.9',
        });

      expect(createResponse.status).toBe(202);
      expect(createResponse.body.success).toBe(true);
      expect(createResponse.body.data).toHaveProperty('id');
      expect(createResponse.body.data).toHaveProperty('status');

      const taskId = createResponse.body.data.id;

      let taskResponse = await request(testServer)
        .get(`/api/images/push-tasks/${taskId}`)
        .set('Authorization', `Bearer ${token}`);

      for (let attempt = 0; attempt < 10 && ['queued', 'running'].includes(taskResponse.body.data.status); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        taskResponse = await request(testServer)
          .get(`/api/images/push-tasks/${taskId}`)
          .set('Authorization', `Bearer ${token}`);
      }

      expect(taskResponse.status).toBe(200);
      expect(taskResponse.body.success).toBe(true);
      expect(taskResponse.body.data.status).toBe('succeeded');
      expect(Array.isArray(taskResponse.body.data.logs)).toBe(true);
    });

    it('should list image push tasks', async () => {
      const response = await request(testServer)
        .get('/api/images/push-tasks')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should run image push precheck', async () => {
      const response = await request(testServer)
        .post('/api/images/push/precheck')
        .set('Authorization', `Bearer ${token}`)
        .send({
          sourceImage: 'local/ai-model-server:latest',
          targetProject: '1',
          targetName: 'ai-model-server',
          targetTag: 'v9.9.11',
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('provider');
      expect(response.body.data).toHaveProperty('passed');
      expect(Array.isArray(response.body.data.checks)).toBe(true);
    });

    it('should replay image push creation with same idempotency key', async () => {
      const idempotencyKey = `img-push-${Date.now()}`;
      const payload = {
        sourceImage: 'local/ai-model-server:latest',
        targetProject: '1',
        targetName: 'ai-model-server',
        targetTag: 'v9.9.10',
      };

      const firstResponse = await request(testServer)
        .post('/api/images/push')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', idempotencyKey)
        .send(payload);

      const secondResponse = await request(testServer)
        .post('/api/images/push')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', idempotencyKey)
        .send(payload);

      expect(firstResponse.status).toBe(202);
      expect(secondResponse.status).toBe(202);
      expect(secondResponse.headers['x-idempotent-replay']).toBe('true');
      expect(firstResponse.body.data.id).toBe(secondResponse.body.data.id);
    });

    it('should complete image push approval workflow from developer request to admin approve', async () => {
      const createRequestResponse = await request(testServer)
        .post('/api/images/push-requests')
        .set('Authorization', `Bearer ${developerToken}`)
        .send({
          sourceImage: 'local/ai-model-server:latest',
          targetProject: '1',
          targetName: `approval-test-${Date.now()}`,
          targetTag: 'v1.0.0',
          reason: 'approval workflow test',
        });

      expect(createRequestResponse.status).toBe(201);
      expect(createRequestResponse.body.success).toBe(true);
      expect(createRequestResponse.body.data.status).toBe('pending');

      const requestId = createRequestResponse.body.data.id;
      const approveResponse = await request(testServer)
        .post(`/api/images/push-requests/${requestId}/approve`)
        .set('Authorization', `Bearer ${token}`)
        .send({ comment: 'ok' });

      expect(approveResponse.status).toBe(200);
      expect(approveResponse.body.success).toBe(true);
      expect(approveResponse.body.data.request.status).toBe('executed');
      expect(approveResponse.body.data.task).toHaveProperty('id');
    });
  });

  describe('Deployments', () => {
    let token: string;
    let developerToken: string;

    beforeAll(async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;

      const developerLoginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'lisi@company.com', password: 'demo123' });
      developerToken = developerLoginResponse.body.data.token;
    });

    it('should list deployments', async () => {
      const response = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should create deployment', async () => {
      const response = await request(testServer)
        .post('/api/deployments')
        .set('Authorization', `Bearer ${token}`)
        .send({
          projectId: '1',
          name: 'test-deployment',
          namespace: 'ai-platform',
          image: 'harbor.company.com/test/image:latest',
          replicas: 1,
          ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
          ingressEnabled: false,
          env: {},
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data.name).toBe('test-deployment');
    });

    it('should auto-generate office ingress host when ingress is enabled without host', async () => {
      const response = await request(testServer)
        .post('/api/deployments')
        .set('Authorization', `Bearer ${token}`)
        .send({
          projectId: '1',
          name: `office-ingress-auto-${Date.now()}`,
          namespace: 'ai-platform',
          image: 'harbor.company.com/test/image:latest',
          replicas: 1,
          ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
          ingressEnabled: true,
          env: {},
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data.ingressEnabled).toBe(true);
      expect(typeof response.body.data.ingressHost).toBe('string');
      expect(response.body.data.ingressHost).toContain('.ai-platform.office.local');
    });

    it('should reject non-office ingress host', async () => {
      const response = await request(testServer)
        .post('/api/deployments')
        .set('Authorization', `Bearer ${token}`)
        .send({
          projectId: '1',
          name: `office-ingress-reject-${Date.now()}`,
          namespace: 'ai-platform',
          image: 'harbor.company.com/test/image:latest',
          replicas: 1,
          ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
          ingressEnabled: true,
          ingressHost: 'public.example.com',
          env: {},
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.error).toContain('办公网域');
    });

    it('should replay deployment creation with same idempotency key', async () => {
      const idempotencyKey = `deploy-create-${Date.now()}`;
      const payload = {
        projectId: '1',
        name: `test-deployment-${Date.now()}`,
        namespace: 'ai-platform',
        image: 'harbor.company.com/test/image:latest',
        replicas: 1,
        ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
        ingressEnabled: false,
        env: {},
      };

      const firstResponse = await request(testServer)
        .post('/api/deployments')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', idempotencyKey)
        .send(payload);

      const secondResponse = await request(testServer)
        .post('/api/deployments')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', idempotencyKey)
        .send(payload);

      expect(firstResponse.status).toBe(201);
      expect(secondResponse.status).toBe(201);
      expect(secondResponse.headers['x-idempotent-replay']).toBe('true');
      expect(firstResponse.body.data.id).toBe(secondResponse.body.data.id);
    });

    it('should restart deployment', async () => {
      const listResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;

      const response = await request(testServer)
        .post(`/api/deployments/${deploymentId}/restart`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });

    it('should return deployment events', async () => {
      const listResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;
      const response = await request(testServer)
        .get(`/api/deployments/${deploymentId}/events`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
      if (response.body.data.length > 0) {
        expect(response.body.data[0]).toHaveProperty('hint');
      }
    });

    it('should run deployment release precheck', async () => {
      const deploymentList = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);
      const deploymentId = deploymentList.body.data[0].id;
      const currentImage = deploymentList.body.data[0].image;

      const imagesResponse = await request(testServer)
        .get('/api/images')
        .set('Authorization', `Bearer ${token}`);
      const candidateImage =
        imagesResponse.body.data.find((item: { fullName: string }) => item.fullName !== currentImage)?.fullName
        || `${currentImage}-missing`;

      const response = await request(testServer)
        .post(`/api/deployments/${deploymentId}/release-precheck`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          targetImage: candidateImage,
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('passed');
      expect(Array.isArray(response.body.data.checks)).toBe(true);
    });

    it('should evaluate deployment anomalies with suggested actions', async () => {
      const listResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;
      const response = await request(testServer)
        .get(`/api/monitor/anomalies/${deploymentId}`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('level');
      expect(response.body.data).toHaveProperty('score');
      expect(Array.isArray(response.body.data.checks)).toBe(true);
      expect(Array.isArray(response.body.data.suggestedActions)).toBe(true);
    });

    it('should complete deployment governance flow (request, approve, changelog, rollback)', async () => {
      const listResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;
      const currentImage = listResponse.body.data[0].image;
      const imagesResponse = await request(testServer)
        .get('/api/images')
        .set('Authorization', `Bearer ${token}`);
      const targetImage =
        imagesResponse.body.data.find((item: { fullName: string }) => item.fullName !== currentImage)?.fullName;

      expect(targetImage).toBeTruthy();

      const requestResponse = await request(testServer)
        .post(`/api/deployments/${deploymentId}/release-requests`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          targetImage,
          reason: 'governance test',
        });

      expect(requestResponse.status).toBe(201);
      expect(requestResponse.body.success).toBe(true);
      expect(requestResponse.body.data.status).toBe('pending');

      const releaseRequestId = requestResponse.body.data.id;

      const approveResponse = await request(testServer)
        .post(`/api/deployments/release-requests/${releaseRequestId}/approve`)
        .set('Authorization', `Bearer ${token}`)
        .send({ comment: 'ok' });

      expect(approveResponse.status).toBe(200);
      expect(approveResponse.body.success).toBe(true);
      expect(approveResponse.body.data.request.status).toBe('approved');
      expect(approveResponse.body.data.deployment.image).toBe(targetImage);

      const observationResponse = await request(testServer)
        .get(`/api/deployments/${deploymentId}/release-observation`)
        .set('Authorization', `Bearer ${token}`);

      expect(observationResponse.status).toBe(200);
      expect(observationResponse.body.success).toBe(true);
      expect(observationResponse.body.data).toHaveProperty('status');
      expect(['in_progress', 'stable', 'unstable', 'rolled_back']).toContain(observationResponse.body.data.status);

      const changeLogResponse = await request(testServer)
        .get(`/api/deployments/${deploymentId}/change-log`)
        .set('Authorization', `Bearer ${token}`);

      expect(changeLogResponse.status).toBe(200);
      expect(changeLogResponse.body.success).toBe(true);
      expect(changeLogResponse.body.data).toHaveProperty('items');
      expect(changeLogResponse.body.data).toHaveProperty('page');
      expect(changeLogResponse.body.data).toHaveProperty('limit');
      expect(changeLogResponse.body.data).toHaveProperty('total');
      expect(changeLogResponse.body.data).toHaveProperty('totalPages');
      expect(Array.isArray(changeLogResponse.body.data.items)).toBe(true);
      expect(changeLogResponse.body.data.items.length).toBeGreaterThan(0);

      const rollbackCandidatesResponse = await request(testServer)
        .get(`/api/deployments/${deploymentId}/rollback-candidates`)
        .set('Authorization', `Bearer ${token}`);

      expect(rollbackCandidatesResponse.status).toBe(200);
      expect(rollbackCandidatesResponse.body.success).toBe(true);
      expect(Array.isArray(rollbackCandidatesResponse.body.data)).toBe(true);

      const rollbackResponse = await request(testServer)
        .post(`/api/deployments/${deploymentId}/rollback`)
        .set('Authorization', `Bearer ${token}`)
        .send({});

      expect(rollbackResponse.status).toBe(200);
      expect(rollbackResponse.body.success).toBe(true);
      expect(rollbackResponse.body.data.image).not.toBe(targetImage);
    });

    it('should reject release request with same target image as current image', async () => {
      const listResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;
      const currentImage = listResponse.body.data[0].image;

      const response = await request(testServer)
        .post(`/api/deployments/${deploymentId}/release-requests`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          targetImage: currentImage,
          reason: 'same image',
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.error).toContain('Target image must be different');
    });

    it('should forbid non-admin to approve release request', async () => {
      const listResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;
      const currentImage = listResponse.body.data[0].image;
      const imagesResponse = await request(testServer)
        .get('/api/images')
        .set('Authorization', `Bearer ${token}`);
      const targetImage =
        imagesResponse.body.data.find((item: { fullName: string }) => item.fullName !== currentImage)?.fullName;
      expect(targetImage).toBeTruthy();

      const requestResponse = await request(testServer)
        .post(`/api/deployments/${deploymentId}/release-requests`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          targetImage,
          reason: 'permission test',
        });

      expect(requestResponse.status).toBe(201);

      const releaseRequestId = requestResponse.body.data.id;
      const approveResponse = await request(testServer)
        .post(`/api/deployments/release-requests/${releaseRequestId}/approve`)
        .set('Authorization', `Bearer ${developerToken}`)
        .send({ comment: 'attempt by developer' });

      expect(approveResponse.status).toBe(403);
      expect(approveResponse.body.success).toBe(false);
    });

    it('should forbid non-admin to rollback deployment', async () => {
      const listResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;
      const rollbackResponse = await request(testServer)
        .post(`/api/deployments/${deploymentId}/rollback`)
        .set('Authorization', `Bearer ${developerToken}`)
        .send({});

      expect(rollbackResponse.status).toBe(403);
      expect(rollbackResponse.body.success).toBe(false);
    });

    it('should support change-log filtering and pagination from server side', async () => {
      const listResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;
      const response = await request(testServer)
        .get(`/api/deployments/${deploymentId}/change-log`)
        .query({
          operator: '张三',
          range: '30d',
          page: 1,
          limit: 2,
        })
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data.items)).toBe(true);
      expect(response.body.data.items.length).toBeLessThanOrEqual(2);
      expect(response.body.data.page).toBe(1);
      expect(response.body.data.limit).toBe(2);
      if (response.body.data.items.length > 0) {
        expect(response.body.data.items[0].operator.name).toContain('张');
      }
    });

    it('should support release request filtering and pagination from server side', async () => {
      const listResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;
      const response = await request(testServer)
        .get('/api/deployments/release-requests')
        .query({
          deploymentId,
          status: 'reviewed',
          reviewer: '张三',
          range: '30d',
          page: 1,
          limit: 2,
        })
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data.items)).toBe(true);
      expect(response.body.data.items.length).toBeLessThanOrEqual(2);
      expect(response.body.data.page).toBe(1);
      expect(response.body.data.limit).toBe(2);
    });

    it('should create deployment audit export task and download artifact', async () => {
      const listResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;
      const createResponse = await request(testServer)
        .post(`/api/deployments/${deploymentId}/audit-export-tasks`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          range: '30d',
          template: 'summary',
        });

      expect(createResponse.status).toBe(202);
      expect(createResponse.body.success).toBe(true);
      expect(createResponse.body.data).toHaveProperty('id');
      expect(createResponse.body.data.filters.template).toBe('summary');

      const taskId = createResponse.body.data.id;
      let taskResponse = await request(testServer)
        .get(`/api/deployments/audit-export-tasks/${taskId}`)
        .set('Authorization', `Bearer ${token}`);

      for (let attempt = 0; attempt < 10 && ['queued', 'running'].includes(taskResponse.body.data.status); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        taskResponse = await request(testServer)
          .get(`/api/deployments/audit-export-tasks/${taskId}`)
          .set('Authorization', `Bearer ${token}`);
      }

      expect(taskResponse.status).toBe(200);
      expect(taskResponse.body.success).toBe(true);
      expect(taskResponse.body.data.status).toBe('succeeded');
      expect(taskResponse.body.data.summary).toHaveProperty('opsAuditCount');
      expect(typeof taskResponse.body.data.artifactDigest).toBe('string');
      expect(taskResponse.body.data.artifactDigest).toHaveLength(64);
      expect(typeof taskResponse.body.data.artifactSizeBytes).toBe('number');

      const downloadResponse = await request(testServer)
        .get(`/api/deployments/audit-export-tasks/${taskId}/download`)
        .set('Authorization', `Bearer ${token}`);

      expect(downloadResponse.status).toBe(200);
      expect(downloadResponse.text).toContain('# deployment-change-log');
      expect(downloadResponse.text).toContain('# deployment-release-requests');
      expect(downloadResponse.text).toContain('# deployment-ops-audits');
      expect(downloadResponse.headers['x-audit-artifact-sha256']).toBe(taskResponse.body.data.artifactDigest);

      const taskListResponse = await request(testServer)
        .get('/api/deployments/audit-export-tasks')
        .query({
          deploymentId,
          status: 'succeeded',
          page: 1,
          limit: 5,
        })
        .set('Authorization', `Bearer ${token}`);

      expect(taskListResponse.status).toBe(200);
      expect(taskListResponse.body.success).toBe(true);
      expect(Array.isArray(taskListResponse.body.data.items)).toBe(true);
      expect(taskListResponse.body.data.items.length).toBeGreaterThan(0);
      expect(taskListResponse.body.data.items[0].status).toBe('succeeded');
    });
  });

  describe('K8s Cluster', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should return cluster info', async () => {
      const response = await request(testServer)
        .get('/api/k8s/cluster')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('name');
      expect(response.body.data).toHaveProperty('nodes');
    });

    it('should return namespaces', async () => {
      const response = await request(testServer)
        .get('/api/k8s/namespaces')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should return pods for a namespace', async () => {
      const response = await request(testServer)
        .get('/api/k8s/namespaces/production/pods')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should return pod logs for a namespace pod', async () => {
      const podsResponse = await request(testServer)
        .get('/api/k8s/namespaces/production/pods')
        .set('Authorization', `Bearer ${token}`);

      const podName = podsResponse.body.data[0].name;
      const response = await request(testServer)
        .get(`/api/k8s/namespaces/production/pods/${podName}/logs`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('content');
      expect(response.body.data.podName).toBe(podName);
    });

    it('should return k8s diagnostics', async () => {
      const response = await request(testServer)
        .get('/api/k8s/diagnostics')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('runtime');
      expect(response.body.data).toHaveProperty('summary');
      expect(Array.isArray(response.body.data.namespaces)).toBe(true);
    });
  });

  describe('Environments', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should create environment binding package', async () => {
      const response = await request(testServer)
        .post('/api/environments/binding-package')
        .set('Authorization', `Bearer ${token}`)
        .send({ deviceName: 'MacBook-Pro-zhangsan' });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('token');
      expect(response.body.data).toHaveProperty('installScript');
      expect(response.body.data).toHaveProperty('agentCommandTemplate');
    });

    it('should bind environment with token', async () => {
      const packageResponse = await request(testServer)
        .post('/api/environments/binding-package')
        .set('Authorization', `Bearer ${token}`)
        .send({ deviceName: 'DESKTOP-LISI' });

      const response = await request(testServer)
        .post('/api/environments/bind-with-token')
        .send({
          token: packageResponse.body.data.token,
          deviceName: 'DESKTOP-LISI',
          ipAddress: '192.168.1.188',
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data.environment.deviceName).toBe('DESKTOP-LISI');
      expect(response.body.data.environment.dockerConfigured).toBe(true);
      expect(response.body.data.environment.harborTrusted).toBe(true);
      expect(response.body.data.heartbeat.environmentId).toBe(response.body.data.environment.id);
      expect(response.body.data.heartbeat).toHaveProperty('token');
      expect(response.body.data.heartbeat).toHaveProperty('agentCommand');
    });

    it('should accept environment heartbeat', async () => {
      const packageResponse = await request(testServer)
        .post('/api/environments/binding-package')
        .set('Authorization', `Bearer ${token}`)
        .send({ deviceName: 'WORKSTATION-01' });

      const bindResponse = await request(testServer)
        .post('/api/environments/bind-with-token')
        .send({
          token: packageResponse.body.data.token,
          deviceName: 'WORKSTATION-01',
          ipAddress: '192.168.1.189',
        });

      const response = await request(testServer)
        .post('/api/environments/heartbeat')
        .send({
          environmentId: bindResponse.body.data.environment.id,
          token: bindResponse.body.data.heartbeat.token,
          ipAddress: '192.168.1.189',
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.status).toBe('online');
    });

    it('should mark stale environments as offline in status sweep', async () => {
      const environment = store.createDevEnvironment({
        userId: '1',
        deviceName: `stale-env-${Date.now()}`,
        ipAddress: '192.168.1.222',
        dockerConfigured: true,
        harborTrusted: true,
        associatedTools: [],
      });

      const staleTimestamp = new Date(Date.now() - 1000 * 60 * 10).toISOString();
      store.updateDevEnvironment(environment.id, {
        lastConnected: staleTimestamp,
        status: 'online',
      });

      const transitions = store.sweepDevEnvironmentStatuses(1000 * 60 * 5);
      const transition = transitions.find((item) => item.id === environment.id);

      expect(transition).toBeDefined();
      expect(transition?.previousStatus).toBe('online');
      expect(transition?.status).toBe('offline');

      const refreshed = store.getDevEnvironmentById(environment.id);
      expect(refreshed?.status).toBe('offline');
    });

    it('should redact existing heartbeat credentials and rotate them explicitly', async () => {
      const packageResponse = await request(testServer)
        .post('/api/environments/binding-package')
        .set('Authorization', `Bearer ${token}`)
        .send({ deviceName: 'GUIDE-ENV-01' });

      const bindResponse = await request(testServer)
        .post('/api/environments/bind-with-token')
        .send({
          token: packageResponse.body.data.token,
          deviceName: 'GUIDE-ENV-01',
          ipAddress: '192.168.1.211',
        });

      const environmentId = bindResponse.body.data.environment.id;
      const response = await request(testServer)
        .get(`/api/environments/${environmentId}/heartbeat-guide`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.environmentId).toBe(environmentId);
      expect(response.body.data).toHaveProperty('token');
      expect(response.body.data).toHaveProperty('agentCommand');
      expect(response.body.data).toHaveProperty('commandProfiles');
      expect(response.body.data.commandProfiles).toHaveProperty('linux');
      expect(response.body.data.commandProfiles).toHaveProperty('macos');
      expect(response.body.data.commandProfiles).toHaveProperty('windowsPowerShell');
      expect(response.body.data.commandProfiles).toHaveProperty('windowsCmd');
      expect(response.body.data.token).toBe('');
      expect(response.body.data.agentCommand).toBe('');
      expect(JSON.stringify(response.body.data)).not.toContain(bindResponse.body.data.heartbeat.token);

      const rotated = await request(testServer)
        .post(`/api/environments/${environmentId}/agent-token/rotate`)
        .set('Authorization', `Bearer ${token}`);

      expect(rotated.status).toBe(200);
      expect(rotated.body.data.token).not.toBe('');
      expect(rotated.body.data.agentCommand).toContain(environmentId);
    });

    it('should run heartbeat diagnostics for environment', async () => {
      const packageResponse = await request(testServer)
        .post('/api/environments/binding-package')
        .set('Authorization', `Bearer ${token}`)
        .send({ deviceName: 'DIAG-ENV-01' });

      const bindResponse = await request(testServer)
        .post('/api/environments/bind-with-token')
        .send({
          token: packageResponse.body.data.token,
          deviceName: 'DIAG-ENV-01',
          ipAddress: '192.168.1.212',
        });

      const environmentId = bindResponse.body.data.environment.id;
      const response = await request(testServer)
        .post(`/api/environments/${environmentId}/heartbeat-diagnostics`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.environmentId).toBe(environmentId);
      expect(response.body.data).toHaveProperty('summary');
      expect(response.body.data).toHaveProperty('checks');
      expect(Array.isArray(response.body.data.checks)).toBe(true);
      expect(response.body.data.checks.length).toBeGreaterThan(0);
    });
  });

  describe('Harbor', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should return harbor projects', async () => {
      const response = await request(testServer)
        .get('/api/harbor/projects')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should return repositories for a harbor project', async () => {
      const projectsResponse = await request(testServer)
        .get('/api/harbor/projects')
        .set('Authorization', `Bearer ${token}`);

      const projectId = projectsResponse.body.data[0].id;
      const response = await request(testServer)
        .get(`/api/harbor/projects/${projectId}/repositories`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should return harbor diagnostics', async () => {
      const response = await request(testServer)
        .get('/api/harbor/diagnostics')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('runtime');
      expect(response.body.data).toHaveProperty('summary');
      expect(Array.isArray(response.body.data.projects)).toBe(true);
    });
  });

  describe('Platform Runtime', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should return runtime provider status', async () => {
      const response = await request(testServer)
        .get('/api/platform/runtime')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('providers');
      expect(response.body.data.providers).toHaveProperty('harbor');
      expect(response.body.data.providers).toHaveProperty('k8s');
      expect(response.body.data.providers).toHaveProperty('monitor');
      expect(response.body.data.providers).toHaveProperty('imagePush');
    });

    it('should run provider self-check', async () => {
      const response = await request(testServer)
        .post('/api/platform/self-check')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('checkedAt');
      expect(response.body.data).toHaveProperty('summary');
      expect(Array.isArray(response.body.data.results)).toBe(true);
    });

    it('should run platform preflight', async () => {
      const response = await request(testServer)
        .post('/api/platform/preflight')
        .set('Authorization', `Bearer ${token}`)
        .send({ enableWrite: false });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('checkedAt');
      expect(response.body.data).toHaveProperty('providers');
      expect(response.body.data).toHaveProperty('summary');
      expect(Array.isArray(response.body.data.results)).toBe(true);
    });

    it('should list and download platform preflight history', async () => {
      await request(testServer)
        .post('/api/platform/preflight')
        .set('Authorization', `Bearer ${token}`)
        .send({ enableWrite: false });

      const listResponse = await request(testServer)
        .get('/api/platform/preflight-history?limit=5&status=passed&requestedBy=%E5%BC%A0%E4%B8%89')
        .set('Authorization', `Bearer ${token}`);

      expect(listResponse.status).toBe(200);
      expect(listResponse.body.success).toBe(true);
      expect(Array.isArray(listResponse.body.data)).toBe(true);
      expect(listResponse.body.data.length).toBeGreaterThan(0);

      const recordId = listResponse.body.data[0].id;
      const downloadResponse = await request(testServer)
        .get(`/api/platform/preflight-history/${recordId}/download`)
        .set('Authorization', `Bearer ${token}`);

      expect(downloadResponse.status).toBe(200);
      expect(downloadResponse.headers['content-type']).toContain('application/json');
      expect(downloadResponse.text).toContain(recordId);
    });

    it('should compare two platform preflight history records', async () => {
      await request(testServer)
        .post('/api/platform/preflight')
        .set('Authorization', `Bearer ${token}`)
        .send({ enableWrite: false });
      await request(testServer)
        .post('/api/platform/preflight')
        .set('Authorization', `Bearer ${token}`)
        .send({ enableWrite: false });

      const listResponse = await request(testServer)
        .get('/api/platform/preflight-history?limit=2')
        .set('Authorization', `Bearer ${token}`);
      expect(listResponse.status).toBe(200);
      expect(listResponse.body.data.length).toBeGreaterThanOrEqual(2);

      const leftId = listResponse.body.data[1].id;
      const rightId = listResponse.body.data[0].id;
      const compareResponse = await request(testServer)
        .get(`/api/platform/preflight-history/compare?leftId=${leftId}&rightId=${rightId}`)
        .set('Authorization', `Bearer ${token}`);

      expect(compareResponse.status).toBe(200);
      expect(compareResponse.body.success).toBe(true);
      expect(compareResponse.body.data).toHaveProperty('left');
      expect(compareResponse.body.data).toHaveProperty('right');
      expect(compareResponse.body.data).toHaveProperty('delta');
      expect(Array.isArray(compareResponse.body.data.changedSteps)).toBe(true);
    });

    it('should create and update preflight remediation ticket', async () => {
      await request(testServer)
        .post('/api/platform/preflight')
        .set('Authorization', `Bearer ${token}`)
        .send({ enableWrite: false });

      const historyResponse = await request(testServer)
        .get('/api/platform/preflight-history?limit=1')
        .set('Authorization', `Bearer ${token}`);
      expect(historyResponse.status).toBe(200);
      const preflightRecordId = historyResponse.body.data[0].id;

      const createResponse = await request(testServer)
        .post('/api/platform/preflight-tickets')
        .set('Authorization', `Bearer ${token}`)
        .send({
          preflightRecordId,
          stepName: 'Provider 自检-Kubernetes',
          summary: 'K8s 配置修复',
          assignee: '平台运维',
          dueDate: '2026-03-25',
        });

      expect(createResponse.status).toBe(201);
      expect(createResponse.body.success).toBe(true);
      expect(createResponse.body.data.status).toBe('open');
      const ticketId = createResponse.body.data.id;

      const listResponse = await request(testServer)
        .get('/api/platform/preflight-tickets?status=open')
        .set('Authorization', `Bearer ${token}`);
      expect(listResponse.status).toBe(200);
      expect(Array.isArray(listResponse.body.data)).toBe(true);
      expect(listResponse.body.data.some((item: { id: string }) => item.id === ticketId)).toBe(true);

      const updateResponse = await request(testServer)
        .patch(`/api/platform/preflight-tickets/${ticketId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'done' });
      expect(updateResponse.status).toBe(200);
      expect(updateResponse.body.data.status).toBe('done');
      expect(Array.isArray(updateResponse.body.data.activities)).toBe(true);

      const commentResponse = await request(testServer)
        .post(`/api/platform/preflight-tickets/${ticketId}/comments`)
        .set('Authorization', `Bearer ${token}`)
        .send({ comment: '已完成验证，待复测' });
      expect(commentResponse.status).toBe(201);
      expect(commentResponse.body.data.activities[0].action).toBe('commented');
      expect(commentResponse.body.data.activities[0].comment).toContain('待复测');

      const slaResponse = await request(testServer)
        .get('/api/platform/preflight-tickets/sla')
        .set('Authorization', `Bearer ${token}`);
      expect(slaResponse.status).toBe(200);
      expect(slaResponse.body.success).toBe(true);
      expect(slaResponse.body.data).toHaveProperty('summary');
      expect(slaResponse.body.data).toHaveProperty('byAssignee');
      expect(Array.isArray(slaResponse.body.data.topOverdue)).toBe(true);
    });

    it('should return network closure report', async () => {
      const response = await request(testServer)
        .get('/api/platform/network-closure')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('policy');
      expect(Array.isArray(response.body.data.allowedDestinations)).toBe(true);
      expect(Array.isArray(response.body.data.controls)).toBe(true);
    });

    it('should return network audit report', async () => {
      const response = await request(testServer)
        .get('/api/platform/network-audit')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('summary');
      expect(Array.isArray(response.body.data.entries)).toBe(true);
    });

    it('should download office-only platform ingress manifest', async () => {
      const response = await request(testServer)
        .get('/api/platform/office-ingress-manifest/download')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('application/yaml');
      expect(response.text).toContain('kind: Ingress');
      expect(response.text).toContain('teamwork/office-network-only');
      expect(response.text).toContain('nginx.ingress.kubernetes.io/whitelist-source-range');
    });

    it('should apply office-only platform ingress resources', async () => {
      const response = await request(testServer)
        .post('/api/platform/office-ingress/deploy')
        .set('Authorization', `Bearer ${token}`)
        .send({});

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('mode');
      expect(response.body.data).toHaveProperty('namespace');
      expect(response.body.data).toHaveProperty('resources');
      expect(response.body.data.resources).toHaveProperty('ingress');
      expect(response.body.data).toHaveProperty('verification');
      expect(response.body.data.verification).toHaveProperty('deployment');
    });

    it('should verify office-only platform ingress resources', async () => {
      const response = await request(testServer)
        .get('/api/platform/office-ingress/verify')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('mode');
      expect(response.body.data).toHaveProperty('verification');
      expect(response.body.data.verification).toHaveProperty('ingress');
    });
  });

  describe('Permissions', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should return team projects', async () => {
      const response = await request(testServer)
        .get('/api/permissions/projects')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });

    it('should create and delete a team project', async () => {
      const suffix = Date.now();
      const createResponse = await request(testServer)
        .post('/api/permissions/projects')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: `测试项目-${suffix}`,
          description: '权限模块创建项目测试',
          harborProjectId: `perm-proj-${suffix}`,
        });

      expect(createResponse.status).toBe(201);
      expect(createResponse.body.success).toBe(true);
      expect(createResponse.body.data.name).toBe(`测试项目-${suffix}`);
      expect(createResponse.body.data.harborProjectId).toBe(`perm-proj-${suffix}`);

      const deleteResponse = await request(testServer)
        .delete(`/api/permissions/projects/${createResponse.body.data.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(deleteResponse.status).toBe(200);
      expect(deleteResponse.body.success).toBe(true);
    });

    it('should return role definitions', async () => {
      const response = await request(testServer)
        .get('/api/permissions/roles')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('admin');
      expect(response.body.data).toHaveProperty('developer');
      expect(response.body.data).toHaveProperty('viewer');
    });

    it('should return harbor access report', async () => {
      const response = await request(testServer)
        .get('/api/permissions/harbor-access')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('generatedAt');
      expect(response.body.data).toHaveProperty('roleMapping');
      expect(Array.isArray(response.body.data.projects)).toBe(true);
    });

    it('should evaluate harbor access by user/project/action', async () => {
      const projectsResponse = await request(testServer)
        .get('/api/permissions/projects')
        .set('Authorization', `Bearer ${token}`);

      const targetProject = projectsResponse.body.data[0];
      const targetUserId = targetProject.members[0];

      const response = await request(testServer)
        .post('/api/permissions/harbor-access/check')
        .set('Authorization', `Bearer ${token}`)
        .send({
          userId: targetUserId,
          projectId: targetProject.id,
          action: 'deployment:create',
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('allowed');
      expect(response.body.data).toHaveProperty('reason');
      expect(response.body.data).toHaveProperty('expectedHarborRole');
    });

    it('should invite user and add to project with invite mail workflow', async () => {
      const projectsResponse = await request(testServer)
        .get('/api/permissions/projects')
        .set('Authorization', `Bearer ${token}`);
      const targetProject = projectsResponse.body.data[0];

      const inviteResponse = await request(testServer)
        .post('/api/permissions/users')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: `受邀成员-${Date.now()}`,
          email: `invite-${Date.now()}@company.com`,
          role: 'developer',
          projectId: targetProject.id,
        });

      expect(inviteResponse.status).toBe(201);
      expect(inviteResponse.body.success).toBe(true);
      expect(inviteResponse.body.data).toHaveProperty('id');
      expect(inviteResponse.body.data.role).toBe('developer');
      expect(typeof inviteResponse.body.data.inviteToken).toBe('string');
      expect(typeof inviteResponse.body.data.inviteAcceptUrl).toBe('string');
      expect(['smtp', 'mock']).toContain(inviteResponse.body.data.mailMode);
      expect(typeof inviteResponse.body.message).toBe('string');

      const projectDetailResponse = await request(testServer)
        .get(`/api/permissions/projects/${targetProject.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(projectDetailResponse.status).toBe(200);
      expect(projectDetailResponse.body.success).toBe(true);
      expect(projectDetailResponse.body.data.members.includes(inviteResponse.body.data.id)).toBe(true);

      const invitationDetailResponse = await request(testServer)
        .get(`/api/auth/invitations/${inviteResponse.body.data.inviteToken}`);
      expect(invitationDetailResponse.status).toBe(200);
      expect(invitationDetailResponse.body.success).toBe(true);
      expect(invitationDetailResponse.body.data.email).toBe(inviteResponse.body.data.email);

      const acceptResponse = await request(testServer)
        .post(`/api/auth/invitations/${inviteResponse.body.data.inviteToken}/accept`)
        .send({
          name: inviteResponse.body.data.name,
          password: 'Invite1234!!',
        });
      expect(acceptResponse.status).toBe(200);
      expect(acceptResponse.body.success).toBe(true);
      expect(acceptResponse.body.data).toHaveProperty('token');

      const loginWithInvitePasswordResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: inviteResponse.body.data.email, password: 'Invite1234!!' });
      expect(loginWithInvitePasswordResponse.status).toBe(200);
      expect(loginWithInvitePasswordResponse.body.success).toBe(true);
    });

    it('should add and remove project member', async () => {
      const [projectsResponse, usersResponse] = await Promise.all([
        request(testServer)
          .get('/api/permissions/projects')
          .set('Authorization', `Bearer ${token}`),
        request(testServer)
          .get('/api/users')
          .set('Authorization', `Bearer ${token}`),
      ]);
      expect(projectsResponse.status).toBe(200);
      expect(usersResponse.status).toBe(200);

      const targetProject = projectsResponse.body.data[0];
      const nonMember = usersResponse.body.data.find(
        (user: { id: string }) => !targetProject.members.includes(user.id)
      );
      expect(nonMember).toBeDefined();

      const addResponse = await request(testServer)
        .post(`/api/permissions/projects/${targetProject.id}/members`)
        .set('Authorization', `Bearer ${token}`)
        .send({ userId: nonMember.id });
      expect(addResponse.status).toBe(200);
      expect(addResponse.body.success).toBe(true);
      expect(addResponse.body.data.members.includes(nonMember.id)).toBe(true);

      const removeResponse = await request(testServer)
        .delete(`/api/permissions/projects/${targetProject.id}/members/${nonMember.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(removeResponse.status).toBe(200);
      expect(removeResponse.body.success).toBe(true);
      expect(removeResponse.body.data.members.includes(nonMember.id)).toBe(false);
    });
  });

  describe('Activity Logs', () => {
    let token: string;
    let deploymentId: string;

    beforeAll(async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;

      const deploymentsResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);
      deploymentId = deploymentsResponse.body.data[0].id;
    });

    function addActivity(input: {
      action: string;
      resource: string;
      resourceId: string;
      details: string;
      type: 'info' | 'success' | 'warning' | 'error';
    }) {
      return store.addActivityLog({ ...input, userId: '1', userName: '张三' });
    }

    it('should return activity logs', async () => {
      const response = await request(testServer)
        .get('/api/monitor/activities')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should reject client-created activity logs', async () => {
      const response = await request(testServer)
        .post('/api/monitor/activities')
        .set('Authorization', `Bearer ${token}`)
        .send({
          action: '入口排障跳转',
          resource: 'platform-ingress',
          resourceId: 'teamwork-system/teamwork-platform',
          details: '平台入口校验超时，跳转运维监控',
          type: 'warning',
        });

      expect(response.status).toBe(404);
    });

    it('should filter activity logs by resource and type', async () => {
      addActivity({
        action: '入口排障跳转',
        resource: 'platform-ingress',
        resourceId: 'teamwork-system/teamwork-platform',
        details: '平台入口校验超时，跳转运维监控',
        type: 'warning',
      });

      const response = await request(testServer)
        .get('/api/monitor/activities?limit=10&resource=platform-ingress&type=warning')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
      expect(response.body.data.length).toBeGreaterThan(0);
      expect(response.body.data.every((item: { resource: string; type: string }) =>
        item.resource === 'platform-ingress' && item.type === 'warning'
      )).toBe(true);
    });

    it('should list and export ops audits with filters', async () => {
      addActivity({
        action: '重启部署',
        resource: '部署',
        resourceId: deploymentId,
        details: '监控异常联动触发重启',
        type: 'warning',
      });

      const listResponse = await request(testServer)
        .get('/api/monitor/ops-audits')
        .query({
          deploymentId,
          actionType: 'restart',
          operator: '张三',
          page: 1,
          limit: 5,
        })
        .set('Authorization', `Bearer ${token}`);

      expect(listResponse.status).toBe(200);
      expect(listResponse.body.success).toBe(true);
      expect(Array.isArray(listResponse.body.data.items)).toBe(true);
      expect(listResponse.body.data.items.length).toBeGreaterThan(0);
      expect(listResponse.body.data.items[0].actionType).toBe('restart');

      const exportResponse = await request(testServer)
        .get('/api/monitor/ops-audits/export')
        .query({
          deploymentId,
          actionType: 'restart',
        })
        .set('Authorization', `Bearer ${token}`);

      expect(exportResponse.status).toBe(200);
      expect(exportResponse.headers['content-type']).toContain('text/csv');
      expect(exportResponse.text).toContain('actionType');
      expect(exportResponse.text).toContain('restart');
    });

    it('should list and export audit digest verifications with filters', async () => {
      const taskId = `task-${Date.now()}`;
      addActivity({
        action: '校验审计摘要',
        resource: '部署',
        resourceId: deploymentId,
        details: `审计任务 ${taskId} 摘要不一致: abc123def456，期望 ff77ee66dd55...`,
        type: 'warning',
      });

      const listResponse = await request(testServer)
        .get('/api/monitor/audit-digest-verifications')
        .query({
          deploymentId,
          result: 'failed',
          taskId,
          operator: '张三',
          page: 1,
          limit: 5,
        })
        .set('Authorization', `Bearer ${token}`);

      expect(listResponse.status).toBe(200);
      expect(listResponse.body.success).toBe(true);
      expect(Array.isArray(listResponse.body.data.items)).toBe(true);
      expect(listResponse.body.data.items.length).toBeGreaterThan(0);
      expect(listResponse.body.data.items[0].result).toBe('failed');
      expect(listResponse.body.data.items[0].taskId).toBe(taskId);

      const exportResponse = await request(testServer)
        .get('/api/monitor/audit-digest-verifications/export')
        .query({
          deploymentId,
          result: 'failed',
        })
        .set('Authorization', `Bearer ${token}`);

      expect(exportResponse.status).toBe(200);
      expect(exportResponse.headers['content-type']).toContain('text/csv');
      expect(exportResponse.text).toContain('taskId');
      expect(exportResponse.text).toContain('failed');
    });

    it('should aggregate digest consecutive failure alerts into dashboard governance', async () => {
      addActivity({
        action: '校验审计摘要',
        resource: '部署',
        resourceId: deploymentId,
        details: '审计任务 task-a 摘要不一致: aaa111，期望 bbb222...',
        type: 'warning',
      });
      addActivity({
        action: '校验审计摘要',
        resource: '部署',
        resourceId: deploymentId,
        details: '审计任务 task-b 摘要不一致: ccc333，期望 ddd444...',
        type: 'warning',
      });
      addActivity({
        action: '校验审计摘要',
        resource: '部署',
        resourceId: deploymentId,
        details: '审计任务 task-c 校验失败: 网络超时',
        type: 'warning',
      });

      const dashboardResponse = await request(testServer)
        .get('/api/monitor/dashboard')
        .set('Authorization', `Bearer ${token}`);

      expect(dashboardResponse.status).toBe(200);
      expect(dashboardResponse.body.success).toBe(true);
      expect(dashboardResponse.body.data.governance.digestConsecutiveFailureAlerts).toBeGreaterThan(0);
      expect(dashboardResponse.body.data.governance.maxDigestConsecutiveFailure).toBeGreaterThanOrEqual(3);
    });

    it('should handle and reopen digest governance alert', async () => {
      addActivity({
        action: '校验审计摘要',
        resource: '部署',
        resourceId: deploymentId,
        details: '审计任务 task-d 摘要不一致: aaa111，期望 bbb222...',
        type: 'warning',
      });
      addActivity({
        action: '校验审计摘要',
        resource: '部署',
        resourceId: deploymentId,
        details: '审计任务 task-e 摘要不一致: ccc333，期望 ddd444...',
        type: 'warning',
      });
      addActivity({
        action: '校验审计摘要',
        resource: '部署',
        resourceId: deploymentId,
        details: '审计任务 task-f 校验失败: 网络超时',
        type: 'warning',
      });

      const listResponse = await request(testServer)
        .get('/api/monitor/audit-digest-alerts?status=open&limit=10')
        .set('Authorization', `Bearer ${token}`);

      expect(listResponse.status).toBe(200);
      expect(listResponse.body.success).toBe(true);
      expect(Array.isArray(listResponse.body.data)).toBe(true);
      expect(listResponse.body.data.length).toBeGreaterThan(0);
      const alertId = listResponse.body.data[0].id;

      const handleResponse = await request(testServer)
        .post(`/api/monitor/audit-digest-alerts/${alertId}/handle`)
        .set('Authorization', `Bearer ${token}`);
      expect(handleResponse.status).toBe(200);
      expect(handleResponse.body.success).toBe(true);
      expect(handleResponse.body.data.status).toBe('handled');

      const handledListResponse = await request(testServer)
        .get('/api/monitor/audit-digest-alerts?status=handled&limit=10')
        .set('Authorization', `Bearer ${token}`);
      expect(handledListResponse.status).toBe(200);
      expect(handledListResponse.body.success).toBe(true);
      expect(handledListResponse.body.data.some((item: { id: string; status: string }) =>
        item.id === alertId && item.status === 'handled'
      )).toBe(true);

      const reopenResponse = await request(testServer)
        .post(`/api/monitor/audit-digest-alerts/${alertId}/reopen`)
        .set('Authorization', `Bearer ${token}`);
      expect(reopenResponse.status).toBe(200);
      expect(reopenResponse.body.success).toBe(true);
      expect(reopenResponse.body.data.status).toBe('open');
    });
  });

  describe('Notifications', () => {
    let token: string;
    let deploymentId: string;

    beforeAll(async () => {
      const loginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;

      const deploymentsResponse = await request(testServer)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);
      deploymentId = deploymentsResponse.body.data[0].id;
    });

    it('should return notifications', async () => {
      const response = await request(testServer)
        .get('/api/monitor/notifications')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
      expect(response.body.data.some((notification: { hint?: string }) => typeof notification.hint === 'string')).toBe(true);
    });

    it('should aggregate release rollback alerts by deployment', async () => {
      await request(testServer)
        .post('/api/monitor/activities')
        .set('Authorization', `Bearer ${token}`)
        .send({
          action: '发布后判稳失败自动回滚',
          resource: '部署',
          resourceId: deploymentId,
          details: '部署发布后观测失败，已自动回滚到上一镜像',
          type: 'warning',
        });

      await request(testServer)
        .post('/api/monitor/activities')
        .set('Authorization', `Bearer ${token}`)
        .send({
          action: '发布后判稳失败',
          resource: '部署',
          resourceId: deploymentId,
          details: '观测窗口检测到副本不稳定',
          type: 'warning',
        });

      const response = await request(testServer)
        .get('/api/monitor/release-alerts?limit=5')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
      expect(response.body.data.length).toBeGreaterThan(0);
      expect(response.body.data[0]).toHaveProperty('deploymentId');
      expect(response.body.data[0]).toHaveProperty('totalCount');
      expect(response.body.data[0]).toHaveProperty('severity');
    });
  });

  describe('Access Control', () => {
    let viewerToken: string;
    let developerToken: string;

    beforeAll(async () => {
      const viewerLoginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'zhaoliu@company.com', password: 'demo123' });
      viewerToken = viewerLoginResponse.body.data.token;

      const developerLoginResponse = await request(testServer)
        .post('/api/auth/login')
        .send({ email: 'lisi@company.com', password: 'demo123' });
      developerToken = developerLoginResponse.body.data.token;
    });

    it('should forbid viewer from triggering platform self-check', async () => {
      const response = await request(testServer)
        .post('/api/platform/self-check')
        .set('Authorization', `Bearer ${viewerToken}`);

      expect(response.status).toBe(403);
      expect(response.body.success).toBe(false);
    });

    it('should forbid viewer from creating image push task', async () => {
      const response = await request(testServer)
        .post('/api/images/push')
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({
          sourceImage: 'local/ai-model-server:latest',
          targetProject: '1',
          targetName: 'ai-model-server',
          targetTag: 'viewer-denied',
        });

      expect(response.status).toBe(403);
      expect(response.body.success).toBe(false);
    });

    it('should allow developer to trigger platform self-check', async () => {
      const response = await request(testServer)
        .post('/api/platform/self-check')
        .set('Authorization', `Bearer ${developerToken}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });

    it('should forbid developer from applying office ingress resources', async () => {
      const response = await request(testServer)
        .post('/api/platform/office-ingress/deploy')
        .set('Authorization', `Bearer ${developerToken}`)
        .send({});

      expect(response.status).toBe(403);
      expect(response.body.success).toBe(false);
    });
  });
});
