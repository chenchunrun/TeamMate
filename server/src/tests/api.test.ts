import request from 'supertest';
import { app } from '../index';

describe('API Endpoints', () => {
  describe('Health Check', () => {
    it('should return health status', async () => {
      const response = await request(app).get('/health');
      expect(response.status).toBe(200);
      expect(response.body.status).toBe('ok');
    });
  });

  describe('Authentication', () => {
    it('should login with valid credentials', async () => {
      const response = await request(app)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('token');
      expect(response.body.data).toHaveProperty('user');
    });

    it('should reject invalid credentials', async () => {
      const response = await request(app)
        .post('/api/auth/login')
        .send({ email: 'wrong@company.com', password: 'wrong' });

      expect(response.status).toBe(401);
      expect(response.body.success).toBe(false);
    });

    it('should register new user', async () => {
      const response = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Test User',
          email: `test${Date.now()}@test.com`,
          password: 'password123',
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
    });
  });

  describe('Dashboard', () => {
    it('should return dashboard stats', async () => {
      const loginResponse = await request(app)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });

      const token = loginResponse.body.data.token;

      const response = await request(app)
        .get('/api/monitor/dashboard')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('totalImages');
      expect(response.body.data).toHaveProperty('totalDeployments');
      expect(response.body.data).toHaveProperty('runningPods');
      expect(response.body.data).toHaveProperty('totalUsers');
    });
  });

  describe('Images', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(app)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should list images', async () => {
      const response = await request(app)
        .get('/api/images')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should get single image', async () => {
      const response = await request(app)
        .get('/api/images')
        .set('Authorization', `Bearer ${token}`);

      const imageId = response.body.data[0].id;

      const imageResponse = await request(app)
        .get(`/api/images/${imageId}`)
        .set('Authorization', `Bearer ${token}`);

      expect(imageResponse.status).toBe(200);
      expect(imageResponse.body.data.id).toBe(imageId);
    });
  });

  describe('Deployments', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(app)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should list deployments', async () => {
      const response = await request(app)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should create deployment', async () => {
      const response = await request(app)
        .post('/api/deployments')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'test-deployment',
          namespace: 'default',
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

    it('should restart deployment', async () => {
      const listResponse = await request(app)
        .get('/api/deployments')
        .set('Authorization', `Bearer ${token}`);

      const deploymentId = listResponse.body.data[0].id;

      const response = await request(app)
        .post(`/api/deployments/${deploymentId}/restart`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });
  });

  describe('K8s Cluster', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(app)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should return cluster info', async () => {
      const response = await request(app)
        .get('/api/k8s/cluster')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('name');
      expect(response.body.data).toHaveProperty('nodes');
    });

    it('should return namespaces', async () => {
      const response = await request(app)
        .get('/api/k8s/namespaces')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });
  });

  describe('Harbor', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(app)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should return harbor projects', async () => {
      const response = await request(app)
        .get('/api/harbor/projects')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });
  });

  describe('Permissions', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(app)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should return team projects', async () => {
      const response = await request(app)
        .get('/api/permissions/projects')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });

    it('should return role definitions', async () => {
      const response = await request(app)
        .get('/api/permissions/roles')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('admin');
      expect(response.body.data).toHaveProperty('developer');
      expect(response.body.data).toHaveProperty('viewer');
    });
  });

  describe('Activity Logs', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(app)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should return activity logs', async () => {
      const response = await request(app)
        .get('/api/monitor/activities')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });
  });

  describe('Notifications', () => {
    let token: string;

    beforeAll(async () => {
      const loginResponse = await request(app)
        .post('/api/auth/login')
        .send({ email: 'zhangsan@company.com', password: 'demo123' });
      token = loginResponse.body.data.token;
    });

    it('should return notifications', async () => {
      const response = await request(app)
        .get('/api/monitor/notifications')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
    });
  });
});
