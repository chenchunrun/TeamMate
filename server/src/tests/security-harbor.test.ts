import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import { harborService } from '../services/harbor';
import { imagePushService } from '../services/imagePush';
import { validateSecurityConfiguration } from '../services/securityConfig';
import { reliableOperationsStore } from '../services/operations/store';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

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
    const login = await request(testServer).post('/api/auth/login').send({ email: 'zhangsan@company.com', password: 'demo123' });

    const response = await request(testServer)
      .put('/api/permissions/users/3/role')
      .set('Authorization', `Bearer ${login.body.data.token}`)
      .send({ role: 'viewer' });

    expect(response.status).toBe(502);
    store.updateUser('3', { role: 'developer' });
  });

  it('derives binding endpoints from PUBLIC_BASE_URL instead of Host', async () => {
    const login = await request(testServer).post('/api/auth/login').send({ email: 'zhangsan@company.com', password: 'demo123' });
    const previous = process.env.PUBLIC_BASE_URL;
    process.env.PUBLIC_BASE_URL = 'https://platform.example.com';
    try {
      const response = await request(testServer)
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

  it('restores an image push task after its operation succeeded before a restart', async () => {
    const taskId = `restored-${Date.now()}`;
    const targetImage = `harbor.example.com/ai-platform/restored-image:v1`;
    reliableOperationsStore.update((state) => {
      state.operations.push({
        id: `operation-${taskId}`,
        commandId: `command-${taskId}`,
        type: 'image.push',
        projectId: '1',
        environmentId: 'env-restore',
        executionTarget: 'agent',
        status: 'succeeded',
        request: {
          taskId,
          sourceImage: 'alpine:3.20',
          targetImage,
          targetProject: '1',
          targetName: 'restored-image',
          targetTag: 'v1',
          requestedByName: '张三',
          taskCreatedAt: '2026-11-26T00:00:00.000Z',
        },
        requestHash: 'restored-request-hash',
        attempt: 1,
        maxAttempts: 3,
        result: { logs: ['recovered agent result'] },
        createdBy: '1',
        createdAt: '2026-11-26T00:00:00.000Z',
        updatedAt: '2026-11-26T00:00:01.000Z',
        completedAt: '2026-11-26T00:00:01.000Z',
      });
    });
    jest.spyOn(harborService, 'verifyPushedImage').mockResolvedValue({ digest: 'sha256:restored', size: 321 });

    await imagePushService.restoreOperations();

    const restored = imagePushService.getTask(taskId);
    expect(restored?.status).toBe('succeeded');
    expect(restored?.logs).toContain('recovered agent result');
    const image = store.getImages().find((item) => item.id === restored?.imageId);
    expect(image).toMatchObject({ fullName: targetImage, digest: 'sha256:restored', size: 321 });
  });
});
