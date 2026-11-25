import request from 'supertest';
import { app } from '../index';
import { store } from '../services/store';
import { harborService } from '../services/harbor';
import { imagePushService } from '../services/imagePush';
import { validateSecurityConfiguration } from '../services/securityConfig';

const validProduction = {
  NODE_ENV: 'production',
  JWT_SECRET: 'a'.repeat(64),
  PUBLIC_BASE_URL: 'https://platform.example.com',
  HARBOR_API_BASE_URL: 'https://harbor.example.com/api/v2.0',
  HARBOR_UI_BASE_URL: 'https://harbor.example.com',
  HARBOR_FAIL_OPEN: 'false',
  ENABLE_DEMO_USERS: 'false',
};

describe('Harbor and transport security', () => {
  afterEach(() => jest.restoreAllMocks());

  it('rejects insecure production transport and fail-open configuration', () => {
    expect(() => validateSecurityConfiguration(validProduction)).not.toThrow();
    expect(() => validateSecurityConfiguration({ ...validProduction, JWT_SECRET: 'change-me' })).toThrow(/32/);
    expect(() => validateSecurityConfiguration({ ...validProduction, PUBLIC_BASE_URL: 'http://platform.example.com' })).toThrow(/HTTPS/);
    expect(() => validateSecurityConfiguration({ ...validProduction, HARBOR_API_BASE_URL: 'http://harbor.example.com' })).toThrow(/HTTPS/);
    expect(() => validateSecurityConfiguration({ ...validProduction, HARBOR_FAIL_OPEN: 'true' })).toThrow(/HARBOR_FAIL_OPEN/);
  });

  it('returns 502 when Harbor permission synchronization fails', async () => {
    jest.spyOn(harborService, 'ensureProjectMember').mockRejectedValue(new Error('Harbor unavailable'));
    const login = await request(app).post('/api/auth/login').send({ email: 'zhangsan@company.com', password: 'demo123' });

    const response = await request(app)
      .put('/api/permissions/users/3/role')
      .set('Authorization', `Bearer ${login.body.data.token}`)
      .send({ role: 'viewer' });

    expect(response.status).toBe(502);
    store.updateUser('3', { role: 'developer' });
  });

  it('derives binding endpoints from PUBLIC_BASE_URL instead of Host', async () => {
    const login = await request(app).post('/api/auth/login').send({ email: 'zhangsan@company.com', password: 'demo123' });
    const previous = process.env.PUBLIC_BASE_URL;
    process.env.PUBLIC_BASE_URL = 'https://platform.example.com';
    try {
      const response = await request(app)
        .post('/api/environments/binding-package')
        .set('Authorization', `Bearer ${login.body.data.token}`)
        .set('Host', 'attacker.example.com')
        .send({ deviceName: 'secure-device' });

      expect(response.status).toBe(201);
      expect(response.body.data.heartbeatEndpoint).toBe('https://platform.example.com/api/environments/heartbeat');
      expect(response.body.data.heartbeatWsEndpoint).toBe('wss://platform.example.com');
    } finally {
      if (previous === undefined) delete process.env.PUBLIC_BASE_URL;
      else process.env.PUBLIC_BASE_URL = previous;
    }
  });

  it('stores the registry digest only after Harbor verifies a real push', async () => {
    const internals = imagePushService as unknown as {
      provider: string;
      kindImageLoadEnabled: boolean;
      runDockerPush: (task: { id: string }) => Promise<void>;
    };
    const previousProvider = internals.provider;
    const harborInternals = harborService as unknown as { mode: string };
    const previousHarborMode = harborInternals.mode;
    internals.provider = 'docker-cli';
    internals.kindImageLoadEnabled = false;
    harborInternals.mode = 'real';
    jest.spyOn(internals, 'runDockerPush').mockResolvedValue(undefined);
    jest.spyOn(harborService, 'verifyPushedImage').mockResolvedValue({ digest: 'sha256:verified', size: 12345 });

    try {
      const task = await imagePushService.createTask({
        sourceImage: 'alpine:3.20',
        targetProject: '1',
        targetProjectName: 'ai-platform',
        targetName: 'verified-image',
        targetTag: 'v1',
        requestedByUserId: '1',
        requestedByName: '张三',
      });

      let current = imagePushService.getTask(task.id);
      for (let attempt = 0; attempt < 30 && current?.status !== 'succeeded'; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        current = imagePushService.getTask(task.id);
      }

      expect(current?.status).toBe('succeeded');
      expect(harborService.verifyPushedImage).toHaveBeenCalledWith(task.targetImage);
      const image = store.getImages().find((item) => item.id === current?.imageId);
      expect(image?.digest).toBe('sha256:verified');
      expect(image?.size).toBe(12345);
    } finally {
      internals.provider = previousProvider;
      harborInternals.mode = previousHarborMode;
    }
  });
});
