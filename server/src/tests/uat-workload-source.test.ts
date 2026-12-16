import { store } from '../services/store';
import { k8sService } from '../services/k8s';
import { findDeploymentByName } from '../services/k8s/workloads';
import {
  applicationEnvironmentService,
  clearMockSecretFixtures,
} from '../services/applicationEnvironments/service';
import * as verification from '../services/applicationEnvironments/verification';
import type { UatApplicationConfig } from '../services/applicationEnvironments/manifests';
import type { K8sContext } from '../services/k8s/context';
import type { AuthUser } from '../types';

// Found while fixing what the real run exposed: the environment service looked
// for its workloads in the platform's records, which a manifest import behind
// real providers never writes. Nothing was stopped, a restart applied the
// manifest again, and every candidate stayed in the cluster.

function admin(): AuthUser {
  const user = store.getUserById('1')!;
  return { ...user, sessionVersion: user.sessionVersion };
}

const config: UatApplicationConfig = {
  appName: 'app',
  port: 8080,
  replicas: 1,
  healthPath: '/health',
  protocol: 'http',
};

function candidate(environmentId: string, deliveryId: string, tag: string) {
  return applicationEnvironmentService.createCandidateVersion({
    environmentId,
    deliveryId,
    image: 'registry.example.com/app',
    tag,
    imageDigest: `sha256:${tag}`,
    sourceRevision: tag,
  });
}

/** A verified environment. In mock mode the platform's records hold its workload. */
async function verifiedEnvironment() {
  const project = store.createTeamProject({
    name: `Env-Source-${Date.now()}-${Math.random()}`,
    harborProjectId: `env-source-${Date.now()}`,
    members: ['1'],
    namespaces: ['uat-ns'],
  });
  const environment = await applicationEnvironmentService.getOrCreateUat({ projectId: project.id, user: admin() });
  const v1 = candidate(environment.id, 'delivery-1', 'v1');
  await applicationEnvironmentService.applyAndVerifyVersion({ environmentId: environment.id, versionId: v1.id, config, user: admin() });
  return environment;
}

/**
 * Mock mode keeps one record for both sides. The cluster is given an id of its
 * own, so a test can tell which side the service asked.
 */
function theClusterAnswers() {
  return jest.spyOn(k8sService, 'findDeploymentByName').mockImplementation(async (_namespace, name) => {
    const recorded = store.getDeployments().find((deployment) => deployment.name === name);
    return recorded ? { ...recorded, id: 'cluster-uid' } : undefined;
  });
}

describe('where the environment service looks for a workload', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    clearMockSecretFixtures();
  });

  it('finds it in the cluster behind real providers, where the platform holds no record of it', async () => {
    await verifiedEnvironment();
    const ctx = {
      mode: 'real' as const,
      appsApi: {
        listDeploymentForAllNamespaces: async () => ({
          items: [{
            metadata: { name: 'uat-from-cluster', namespace: 'uat-ns', uid: 'uid-9' },
            spec: { replicas: 1, template: { spec: { containers: [{ name: 'app', image: 'registry.example.com/app:v1' }] } } },
            status: { availableReplicas: 1 },
          }],
        }),
      },
      coreApi: {
        listServiceForAllNamespaces: async () => ({ items: [] }),
        listPersistentVolumeClaimForAllNamespaces: async () => ({ items: [] }),
      },
      networkingApi: { listIngressForAllNamespaces: async () => ({ items: [] }) },
    } as unknown as K8sContext;
    expect(store.getDeployments().some((deployment) => deployment.name === 'uat-from-cluster')).toBe(false);

    const found = await findDeploymentByName(ctx, 'uat-ns', 'uat-from-cluster');

    expect(found).toMatchObject({ id: 'uid-9', name: 'uat-from-cluster', namespace: 'uat-ns', replicas: 1, availableReplicas: 1 });
  });

  it('stops the workload the cluster has', async () => {
    const environment = await verifiedEnvironment();
    theClusterAnswers();
    const stop = jest.spyOn(k8sService, 'stopDeployment').mockResolvedValue(undefined);

    await applicationEnvironmentService.stopEnvironment(environment.id);

    expect(stop.mock.calls).toEqual([['cluster-uid']]);
  });

  it('restarts the workload instead of applying its manifest again', async () => {
    const environment = await verifiedEnvironment();
    theClusterAnswers();
    const restart = jest.spyOn(k8sService, 'restartDeployment').mockResolvedValue(undefined);
    const apply = jest.spyOn(k8sService, 'applyDeploymentManifestBundle');

    await applicationEnvironmentService.restartEnvironment(environment.id);

    expect(restart.mock.calls).toEqual([['cluster-uid']]);
    expect(apply).not.toHaveBeenCalled();
  });

  it('retries the start verification while the service endpoints come back', async () => {
    const environment = await verifiedEnvironment();
    await applicationEnvironmentService.stopEnvironment(environment.id);
    const verify = jest.spyOn(verification, 'verifyUatVersion')
      .mockResolvedValueOnce({ passed: false, checks: [{ type: 'http', name: environment.name, status: 'failed', detail: 'no endpoints yet' }] })
      .mockResolvedValue({ passed: true, checks: [] });

    const started = await applicationEnvironmentService.startEnvironment(environment.id);

    expect(started.status).toBe('ready');
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('re-attaches the service endpoints a stop detached when starting again', async () => {
    const environment = await verifiedEnvironment();
    await applicationEnvironmentService.stopEnvironment(environment.id);
    const attach = jest.spyOn(k8sService, 'attachServiceEndpoints').mockResolvedValue(undefined);

    await applicationEnvironmentService.startEnvironment(environment.id);

    expect(attach).toHaveBeenCalledWith(environment.name, environment.namespace);
  });

  it('removes from the cluster the candidate of a version that was verified', async () => {
    const environment = await verifiedEnvironment();
    const v2 = candidate(environment.id, 'delivery-2', 'v2');
    theClusterAnswers();
    const remove = jest.spyOn(k8sService, 'deleteDeployment').mockResolvedValue(true);

    const result = await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: environment.id,
      versionId: v2.id,
      config,
      user: admin(),
    });

    expect(result.version.status).toBe('verified');
    expect(remove.mock.calls).toEqual([['cluster-uid']]);
  });

  it('removes from the cluster the candidate of a version that failed verification', async () => {
    const environment = await verifiedEnvironment();
    const v2 = candidate(environment.id, 'delivery-2', 'v2');
    theClusterAnswers();
    const remove = jest.spyOn(k8sService, 'deleteDeployment').mockResolvedValue(true);
    jest.spyOn(verification, 'verifyUatVersion').mockResolvedValue({
      passed: false,
      checks: [{ type: 'http', name: 'candidate', status: 'failed', detail: 'injected candidate failure' }],
    });

    const result = await applicationEnvironmentService.applyAndVerifyVersion({
      environmentId: environment.id,
      versionId: v2.id,
      config,
      user: admin(),
    });

    expect(result.version.status).toBe('failed');
    expect(remove.mock.calls).toEqual([['cluster-uid']]);
  });
});
