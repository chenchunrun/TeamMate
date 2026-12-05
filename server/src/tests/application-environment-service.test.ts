import { store } from '../services/store';
import { reliableOperationsStore } from '../services/operations/store';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import { runtimeConfig } from '../config/platform';
import type { AuthUser } from '../types';

function admin(): AuthUser {
  const user = store.getUserById('1')!;
  return { ...user, sessionVersion: user.sessionVersion };
}

function project() {
  return store.createTeamProject({
    name: `Env-${Date.now()}-${Math.random()}`,
    harborProjectId: `env-${Date.now()}`,
    members: ['1'],
    namespaces: ['uat-ns'],
  });
}

function uatConfig(overrides: Record<string, unknown> = {}) {
  return {
    appName: 'app',
    port: 8080,
    replicas: 1,
    healthPath: '/health',
    protocol: 'http' as const,
    ...overrides,
  };
}

function passingVerify() {
  return async () => ({ passed: true, checks: [] });
}

function failingVerify() {
  return async () => ({ passed: false, checks: [{ type: 'http' as const, name: 'candidate', status: 'failed' as const, detail: 'probe refused' }] });
}

describe('application environment service', () => {
  it('creates one stable uat environment per project', async () => {
    const p = project();

    const first = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });
    const second = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });

    expect(second.id).toBe(first.id);
    expect(first.namespace).toBe(p.namespaces[0]);
    expect(first.key).toBe('uat');
    expect(first.officeHost).toMatch(new RegExp(`\\.${runtimeConfig.ingressDomain.replace(/\./g, '\\.')}$`));
    expect(first.status).toBe('ready');
  });

  it('keeps the previous verified version when candidate verification fails', async () => {
    const p = project();
    const env = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });

    const v1 = applicationEnvironmentService.createCandidateVersion({
      environmentId: env.id,
      deliveryId: 'delivery-1',
      image: 'registry.example.com/app',
      tag: 'v1.0.0',
      imageDigest: 'sha256:v1',
      sourceRevision: 'rev1',
    });
    const verified = await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v1.id,
      config: uatConfig(),
      user: admin(),
    });
    expect(verified.version.status).toBe('verified');
    expect(verified.environment.currentVersionId).toBe(v1.id);

    const v2 = applicationEnvironmentService.createCandidateVersion({
      environmentId: env.id,
      deliveryId: 'delivery-2',
      image: 'registry.example.com/app',
      tag: 'v2.0.0',
      imageDigest: 'sha256:v2',
      sourceRevision: 'rev2',
    });
    const failed = await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v2.id,
      config: uatConfig({ port: 9999 }),
      user: admin(),
    });
    expect(failed.version.status).toBe('failed');
    expect(failed.environment.currentVersionId).toBe(v1.id);

    const stableDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === env.name && deployment.namespace === env.namespace);
    expect(stableDeployment).toBeDefined();
    expect(stableDeployment!.image).toContain('v1.0.0');
  });

  it('emits project-scoped notifications and activity audit for degraded and recovered transitions', async () => {
    const p = project();
    const env = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });

    const v1 = applicationEnvironmentService.createCandidateVersion({
      environmentId: env.id,
      deliveryId: 'delivery-1',
      image: 'registry.example.com/app',
      tag: 'v1.0.0',
      imageDigest: 'sha256:v1',
      sourceRevision: 'rev1',
    });
    await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v1.id,
      config: uatConfig(),
      user: admin(),
    });

    const v2 = applicationEnvironmentService.createCandidateVersion({
      environmentId: env.id,
      deliveryId: 'delivery-2',
      image: 'registry.example.com/app',
      tag: 'v2.0.0',
      imageDigest: 'sha256:v2',
      sourceRevision: 'rev2',
    });
    await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v2.id,
      config: uatConfig({ port: 9999 }),
      user: admin(),
    });

    const degradedNotification = store
      .getNotifications()
      .find((notification) => notification.projectId === p.id && notification.title.includes('降级'));
    expect(degradedNotification).toBeDefined();

    const degradedLog = store
      .getActivityLogs()
      .find((log) => log.resourceId === p.id && log.action.includes('降级'));
    expect(degradedLog).toBeDefined();

    await applicationEnvironmentService.startEnvironment(env.id);

    const recoveredNotification = store
      .getNotifications()
      .find((notification) => notification.projectId === p.id && notification.title.includes('恢复'));
    expect(recoveredNotification).toBeDefined();

    const recoveredLog = store
      .getActivityLogs()
      .find((log) => log.resourceId === p.id && log.action.includes('恢复'));
    expect(recoveredLog).toBeDefined();
  });

  it('logs are project scoped and limited to 200 lines', async () => {
    const p = project();
    const env = await applicationEnvironmentService.getOrCreateUat({ projectId: p.id, user: admin() });

    const logs = await applicationEnvironmentService.getEnvironmentLogs(env.id);

    expect(logs.projectId).toBe(p.id);
    expect(logs.lines.length).toBeLessThanOrEqual(200);
  });
});
