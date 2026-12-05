import { store } from '../services/store';
import { reliableOperationsStore } from '../services/operations/store';
import { applicationEnvironmentService } from '../services/applicationEnvironments/service';
import type { AuthUser } from '../types';

function admin(): AuthUser {
  const user = store.getUserById('1')!;
  return { ...user, sessionVersion: user.sessionVersion };
}

function project() {
  return store.createTeamProject({
    name: `Env-Recovery-${Date.now()}-${Math.random()}`,
    harborProjectId: `env-recovery-${Date.now()}`,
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

describe('application environment recovery', () => {
  it('reconciles only owned unfinished resources after an apply interruption', async () => {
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

    const candidateDeploymentName = `${env.name}-candidate`;
    const candidateServiceName = `${env.name}-candidate`;

    // Simulate a previous partial apply that created the candidate Deployment but not the candidate Service.
    reliableOperationsStore.update((state) => {
      const version = state.environmentVersions.find((item) => item.id === v2.id)!;
      version.target = {
        applied: [{ kind: 'Deployment', namespace: env.namespace, name: candidateDeploymentName, action: 'created' }],
      };
      return undefined;
    });
    store.createDeployment({
      name: candidateDeploymentName,
      namespace: env.namespace!,
      projectId: p.id,
      image: 'registry.example.com/app:v2.0.0',
      replicas: 1,
      ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
      labels: { app: env.name, 'teamwork/uat': 'true', 'teamwork/version': 'candidate' },
      env: {},
      createdBy: admin().id,
    });

    const result = await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v2.id,
      config: uatConfig(),
      user: admin(),
    });

    expect(result.version.status).toBe('verified');
    expect(result.environment.currentVersionId).toBe(v2.id);

    const stableDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === env.name && deployment.namespace === env.namespace);
    expect(stableDeployment).toBeDefined();
    expect(stableDeployment!.image).toContain('v2.0.0');

    const candidateDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === candidateDeploymentName && deployment.namespace === env.namespace);
    expect(candidateDeployment).toBeUndefined();

    const stableService = store
      .getDeployments()
      .find((deployment) => deployment.name === env.name && deployment.namespace === env.namespace);
    expect(stableService).toBeDefined();

    const unrelatedDeployment = store.createDeployment({
      name: 'other-env-app',
      namespace: env.namespace!,
      projectId: p.id,
      image: 'registry.example.com/other:v1',
      replicas: 1,
      ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
      labels: { app: 'other' },
      env: {},
      createdBy: admin().id,
    });

    await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v2.id,
      config: uatConfig(),
      user: admin(),
    });

    const unrelatedAfter = store.getDeploymentById(unrelatedDeployment.id);
    expect(unrelatedAfter).toBeDefined();
    expect(unrelatedAfter!.image).toContain('other:v1');
  });

  it('stop preserves versions storage and host while start restores the latest verified version', async () => {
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

    const stopped = await applicationEnvironmentService.stopEnvironment(env.id);
    expect(stopped.status).toBe('stopped');

    const versionsAfterStop = reliableOperationsStore
      .read()
      .environmentVersions.filter((version) => version.environmentId === env.id);
    expect(versionsAfterStop.length).toBeGreaterThan(0);

    const envAfterStop = reliableOperationsStore
      .read()
      .applicationEnvironments.find((environment) => environment.id === env.id);
    expect(envAfterStop?.officeHost).toBe(env.officeHost);

    const started = await applicationEnvironmentService.startEnvironment(env.id);
    expect(started.status).toBe('ready');
    expect(started.currentVersionId).toBe(v1.id);

    const stableDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === env.name && deployment.namespace === env.namespace);
    expect(stableDeployment).toBeDefined();
    expect(stableDeployment!.status).not.toBe('stopped');
  });
});
