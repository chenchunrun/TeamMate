import YAML from 'yaml';
import { store } from '../services/store';
import { reliableOperationsStore } from '../services/operations/store';
import {
  applicationEnvironmentService,
  setMockSecretKeys,
  clearMockSecretFixtures,
} from '../services/applicationEnvironments/service';
import { k8sService } from '../services/k8s';
import * as verification from '../services/applicationEnvironments/verification';
import type { UatApplicationConfig } from '../services/applicationEnvironments/manifests';
import type { AuthUser } from '../types';

function admin(): AuthUser {
  const user = store.getUserById('1')!;
  return { ...user, sessionVersion: user.sessionVersion };
}

function project() {
  return store.createTeamProject({
    name: `Env-Fix-${Date.now()}-${Math.random()}`,
    harborProjectId: `env-fix-${Date.now()}`,
    members: ['1'],
    namespaces: ['uat-ns'],
  });
}

function uatConfig(overrides: Partial<UatApplicationConfig> = {}): UatApplicationConfig {
  return {
    appName: 'app',
    port: 8080,
    replicas: 1,
    healthPath: '/health',
    protocol: 'http',
    ...overrides,
  };
}

describe('application environment fix coverage', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    clearMockSecretFixtures();
  });

  it('persists full config minus secret values and recovers on start', async () => {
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

    const config = uatConfig({
      env: { LOG_LEVEL: 'debug', API_KEY: 'secret-value' },
      envSecrets: [{ envName: 'API_KEY', secretName: 'app-credentials', secretKey: 'api-key' }],
      persistence: { enabled: true, pvcName: 'data', mountPath: '/data', size: '1Gi' },
      initJob: { name: 'init', image: 'init:latest' },
    });

    const verified = await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v1.id,
      config,
      user: admin(),
    });
    expect(verified.version.status).toBe('verified');

    const storedConfig = reliableOperationsStore
      .read()
      .environmentVersions.find((version) => version.id === v1.id)!.target!.config as typeof config;
    expect(storedConfig.env).toEqual({ LOG_LEVEL: 'debug' });
    expect(storedConfig.envSecrets).toEqual(config.envSecrets);
    expect(storedConfig.persistence).toEqual(config.persistence);
    expect(storedConfig.initJob).toEqual(config.initJob);

    await applicationEnvironmentService.stopEnvironment(env.id);
    const started = await applicationEnvironmentService.startEnvironment(env.id);
    expect(started.status).toBe('ready');
    expect(started.currentVersionId).toBe(v1.id);

    const stableDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === env.name && deployment.namespace === env.namespace);
    expect(stableDeployment).toBeDefined();
    expect(stableDeployment!.env).toEqual({ LOG_LEVEL: 'debug' });
    expect(stableDeployment!.persistence).toMatchObject({ enabled: true, pvcName: 'data', mountPath: '/data', size: '1Gi' });
  });

  it('excludes secret env values from manifest plain env', async () => {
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
      config: uatConfig({
        env: { DB_PASSWORD: 'secret123', PUBLIC: 'ok' },
        envSecrets: [{ envName: 'DB_PASSWORD', secretName: 'db-credentials', secretKey: 'password' }],
      }),
      user: admin(),
    });
    expect(verified.version.status).toBe('verified');

    const stableDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === env.name && deployment.namespace === env.namespace);
    expect(stableDeployment).toBeDefined();
    expect(stableDeployment!.env).not.toHaveProperty('DB_PASSWORD');
    expect(stableDeployment!.env).toHaveProperty('PUBLIC', 'ok');
    expect(stableDeployment!.envSecrets).toEqual([
      { envName: 'DB_PASSWORD', secretName: 'db-credentials', secretKey: 'password' },
    ]);
  });

  it('restores previous verified stable when stable verification fails', async () => {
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

    jest
      .spyOn(verification, 'verifyUatVersion')
      .mockResolvedValueOnce({ passed: true, checks: [] })
      .mockResolvedValueOnce({
        passed: false,
        checks: [{ type: 'http', name: 'stable', status: 'failed', detail: 'injected stable failure' }],
      });

    const result = await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v2.id,
      config: uatConfig(),
      user: admin(),
    });

    expect(result.version.status).toBe('failed');
    expect(result.environment.currentVersionId).toBe(v1.id);
    expect(result.environment.status).toBe('degraded');

    const stableDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === env.name && deployment.namespace === env.namespace);
    expect(stableDeployment).toBeDefined();
    expect(stableDeployment!.image).toContain('v1.0.0');

    const candidateDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === `${env.name}-candidate` && deployment.namespace === env.namespace);
    expect(candidateDeployment).toBeUndefined();
  });

  it('stops both stable and candidate deployments', async () => {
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

    store.createDeployment({
      name: `${env.name}-candidate`,
      namespace: env.namespace!,
      projectId: p.id,
      image: 'registry.example.com/app:v2.0.0',
      replicas: 1,
      ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
      labels: { app: env.name, 'teamwork/uat': 'true', 'teamwork/version': 'candidate' },
      env: {},
      createdBy: admin().id,
    });

    const stopped = await applicationEnvironmentService.stopEnvironment(env.id);
    expect(stopped.status).toBe('stopped');

    const stableDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === env.name && deployment.namespace === env.namespace);
    expect(stableDeployment!.status).toBe('stopped');

    const candidateDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === `${env.name}-candidate` && deployment.namespace === env.namespace);
    expect(candidateDeployment!.status).toBe('stopped');

    const versionsAfterStop = reliableOperationsStore
      .read()
      .environmentVersions.filter((version) => version.environmentId === env.id);
    expect(versionsAfterStop.length).toBeGreaterThan(0);
    expect(stopped.officeHost).toBe(env.officeHost);
  });

  it('detaches the service endpoints when stopping so the address stops serving at once', async () => {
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

    const detach = jest.spyOn(k8sService, 'detachServiceEndpoints').mockResolvedValue(undefined);
    await applicationEnvironmentService.stopEnvironment(env.id);
    expect(detach).toHaveBeenCalledWith(env.name, env.namespace);
  });

  it('restart from stopped emits recovered notification and activity audit', async () => {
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

    await applicationEnvironmentService.stopEnvironment(env.id);
    const restarted = await applicationEnvironmentService.restartEnvironment(env.id);
    expect(restarted.status).toBe('ready');

    const recoveredNotification = store
      .getNotifications()
      .find((notification) => notification.projectId === p.id && notification.title.includes('恢复'));
    expect(recoveredNotification).toBeDefined();

    const recoveredLog = store
      .getActivityLogs()
      .find((log) => log.resourceId === p.id && log.action.includes('恢复'));
    expect(recoveredLog).toBeDefined();
  });

  it('reconciles only remaining owned resources and leaves unrelated deployments untouched', async () => {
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

    const applySpy = jest.spyOn(k8sService, 'applyDeploymentManifestBundle');

    const result = await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v2.id,
      config: uatConfig(),
      user: admin(),
    });

    expect(result.version.status).toBe('verified');
    expect(result.environment.currentVersionId).toBe(v2.id);

    const reconciledCalls = applySpy.mock.calls
      .map(([manifest]) => YAML.parseAllDocuments(String(manifest)).map((doc) => doc.toJSON() as { kind?: string; metadata?: { name?: string } }))
      .flat()
      .filter((doc) => doc.metadata?.name === candidateServiceName || doc.metadata?.name === candidateDeploymentName);

    const serviceOnlyReconcile = reconciledCalls.some(
      (doc) => doc.kind === 'Service' && doc.metadata?.name === candidateServiceName
    );
    expect(serviceOnlyReconcile).toBe(true);
    expect(
      reconciledCalls.some((doc) => doc.kind === 'Deployment' && doc.metadata?.name === candidateDeploymentName)
    ).toBe(false);

    const unrelatedAfter = store.getDeploymentById(unrelatedDeployment.id);
    expect(unrelatedAfter).toBeDefined();
    expect(unrelatedAfter!.image).toContain('other:v1');
  });

  it('never writes an empty Secret on start or restart and keeps valueFrom references', async () => {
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

    const config = uatConfig({
      env: { PUBLIC: 'ok', API_KEY: 'super-secret-value' },
      envSecrets: [{ envName: 'API_KEY', secretName: 'app-credentials', secretKey: 'api-key' }],
    });

    const applySpy = jest.spyOn(k8sService, 'applyDeploymentManifestBundle');

    await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v1.id,
      config,
      user: admin(),
    });

    await applicationEnvironmentService.stopEnvironment(env.id);
    await applicationEnvironmentService.startEnvironment(env.id);

    const secretDocs = applySpy.mock.calls
      .map(([manifest]) => YAML.parseAllDocuments(String(manifest)).map((doc) => doc.toJSON() as Record<string, unknown>))
      .flat()
      .filter((doc) => doc.kind === 'Secret');
    expect(secretDocs).toHaveLength(0);

    const manifests = applySpy.mock.calls.map(([manifest]) => String(manifest));
    const lastStableManifest = manifests[manifests.length - 1];
    const docs = YAML.parseAllDocuments(lastStableManifest).map((doc) => doc.toJSON() as Record<string, unknown>);
    const deployment = docs.find((doc) => doc.kind === 'Deployment');
    const containerEnv = ((deployment?.spec as Record<string, unknown>)?.template as Record<string, unknown>)?.spec as
      | { containers?: Array<{ env?: Array<Record<string, unknown>> }> }
      | undefined;
    const apiKeyEnv = containerEnv?.containers?.[0]?.env?.find((entry) => entry.name === 'API_KEY');
    expect(apiKeyEnv).toBeDefined();
    expect(apiKeyEnv).not.toHaveProperty('value');
    expect(apiKeyEnv?.valueFrom).toEqual({
      secretKeyRef: { name: 'app-credentials', key: 'api-key' },
    });
  });

  it('rejects apply when referenced secret or key is missing without exposing values', async () => {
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

    setMockSecretKeys(env.namespace!, 'app-credentials', ['other-key']);

    const config = uatConfig({
      env: { API_KEY: 'super-secret-value' },
      envSecrets: [{ envName: 'API_KEY', secretName: 'app-credentials', secretKey: 'api-key' }],
    });

    await expect(
      applicationEnvironmentService.applyAndVerifyVersion({
        environmentId: env.id,
        versionId: v1.id,
        config,
        user: admin(),
      })
    ).rejects.toThrow(/Referenced secret key app-credentials\/api-key not found/);
  });

  it('validates the default secret name when secretName is omitted', async () => {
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

    const defaultSecretName = `${env.name}-credentials`;
    setMockSecretKeys(env.namespace!, defaultSecretName, ['api-key']);

    const config = uatConfig({
      env: { API_KEY: 'super-secret-value' },
      envSecrets: [{ envName: 'API_KEY', secretKey: 'api-key' }],
    });

    const result = await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: env.id,
      versionId: v1.id,
      config,
      user: admin(),
    });
    expect(result.version.status).toBe('verified');

    const stableDeployment = store
      .getDeployments()
      .find((deployment) => deployment.name === env.name && deployment.namespace === env.namespace);
    expect(stableDeployment).toBeDefined();
    expect(stableDeployment!.envSecrets).toEqual([
      { envName: 'API_KEY', secretName: defaultSecretName, secretKey: 'api-key' },
    ]);

    clearMockSecretFixtures();
    setMockSecretKeys(env.namespace!, defaultSecretName, ['other-key']);

    const v2 = applicationEnvironmentService.createCandidateVersion({
      environmentId: env.id,
      deliveryId: 'delivery-2',
      image: 'registry.example.com/app',
      tag: 'v2.0.0',
      imageDigest: 'sha256:v2',
      sourceRevision: 'rev2',
    });

    await expect(
      applicationEnvironmentService.applyAndVerifyVersion({
        environmentId: env.id,
        versionId: v2.id,
        config,
        user: admin(),
      })
    ).rejects.toThrow(/Referenced secret key .*\/api-key not found/);
  });
});
