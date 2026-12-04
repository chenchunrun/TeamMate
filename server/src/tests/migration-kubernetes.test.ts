import { store } from '../services/store';
import { validateManifestDocuments } from '../services/k8s/policy';
import {
  applyMigrationManifest,
  cleanupMigrationResources,
  remainingMigrationManifest,
} from '../services/migrations/kubernetes';
import type { AuthUser } from '../types';

function admin(): AuthUser {
  const user = store.getUserById('1')!;
  return { ...user, sessionVersion: user.sessionVersion };
}

function project() {
  return store.createTeamProject({
    name: `Migration-K8s-${Date.now()}-${Math.random()}`,
    harborProjectId: `migration-k8s-${Date.now()}`,
    members: ['1'],
    namespaces: ['production'],
  });
}

const pvc = {
  apiVersion: 'v1', kind: 'PersistentVolumeClaim',
  metadata: { name: 'demo-data', namespace: 'production' },
  spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } },
};
const deployment = {
  apiVersion: 'apps/v1', kind: 'Deployment',
  metadata: { name: 'demo', namespace: 'production' },
  spec: {
    replicas: 1,
    selector: { matchLabels: { app: 'demo' } },
    template: {
      metadata: { labels: { app: 'demo' } },
      spec: { containers: [{ name: 'demo', image: 'nginx:1.27', ports: [{ containerPort: 80 }] }] },
    },
  },
};
const service = {
  apiVersion: 'v1', kind: 'Service', metadata: { name: 'demo', namespace: 'production' },
  spec: { selector: { app: 'demo' }, ports: [{ port: 80, targetPort: 80 }] },
};

describe('migration Kubernetes ownership and recovery', () => {
  it('adds ownership annotations to every migration resource', () => {
    const selected = project();
    const result = validateManifestDocuments([pvc, deployment, service], selected, admin(), {
      migrationRunId: 'run-ownership', managed: true,
    });

    expect(result.valid).toBe(true);
    for (const document of result.documents) {
      const annotations = (document.metadata as { annotations?: Record<string, string> }).annotations || {};
      expect(annotations['teamwork/project-id']).toBe(selected.id);
      expect(annotations['teamwork/migration-run-id']).toBe('run-ownership');
      expect(annotations['teamwork/managed']).toBe('true');
    }
  });

  it('stops after a dependency failure without writing later resources', async () => {
    const createDeployment = jest.fn();
    const ctx = {
      mode: 'real' as const,
      missingConfig: [],
      appsApi: { createNamespacedDeployment: createDeployment },
      coreApi: {
        readNamespacedPersistentVolumeClaim: jest.fn().mockRejectedValue({ code: 404 }),
        createNamespacedPersistentVolumeClaim: jest.fn().mockRejectedValue(new Error('PVC unavailable')),
      },
      networkingApi: {},
    };
    const selected = project();

    const result = await applyMigrationManifest(
      ctx as never,
      `${JSON.stringify(pvc)}\n---\n${JSON.stringify(deployment)}`,
      '1', selected.id, admin(), 'run-stop-on-error'
    );

    expect(result.skipped).toHaveLength(1);
    expect(createDeployment).not.toHaveBeenCalled();
  });

  it('returns only resources missing from a previous partial apply', async () => {
    const remaining = remainingMigrationManifest(
      `${JSON.stringify(pvc)}\n---\n${JSON.stringify(deployment)}\n---\n${JSON.stringify(service)}`,
      [{ kind: 'PersistentVolumeClaim', namespace: 'production', name: 'demo-data', action: 'created' }]
    );

    expect(remaining).toContain('kind: Deployment');
    expect(remaining).toContain('kind: Service');
    expect(remaining).not.toContain('kind: PersistentVolumeClaim');
  });

  it('refuses cleanup when resource ownership does not match', async () => {
    const deleteDeployment = jest.fn();
    const ctx = {
      mode: 'real' as const,
      missingConfig: [],
      appsApi: { deleteNamespacedDeployment: deleteDeployment },
      coreApi: {},
      networkingApi: {},
    };
    const otherDeployment = {
      ...deployment,
      metadata: {
        ...deployment.metadata,
        annotations: { 'teamwork/project-id': 'other-project', 'teamwork/migration-run-id': 'other-run', 'teamwork/managed': 'true' },
      },
    };

    await expect(cleanupMigrationResources(ctx as never, [otherDeployment], 'project-1', 'run-1'))
      .rejects.toThrow('ownership');
    expect(deleteDeployment).not.toHaveBeenCalled();
  });
});
