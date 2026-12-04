import { verifyMigration } from '../services/migrations/verification';
import type { MigrationRun } from '../services/operations/types';

function migrationRun(checkOverrides: Record<string, unknown> = {}): MigrationRun {
  return {
    id: 'run-verify',
    projectId: 'project-1',
    environmentId: 'env-1',
    name: 'verify-demo',
    source: { kind: 'docker-desktop', reference: 'demo' },
    target: { namespace: 'production' },
    status: 'running',
    currentStage: 'verify',
    plan: {
      services: [{ name: 'demo', image: 'nginx:1.27', ports: [80], envKeys: [], dependencies: [], mounts: [] }],
      risks: [],
      manifest: '',
      checks: [
        { type: 'http', service: 'demo', path: '/health', expectedStatus: 200 },
        { type: 'pvc', claimName: 'demo-data' },
        { type: 'job', name: 'demo-init' },
      ],
      ...checkOverrides,
    },
    stages: [],
    createdBy: '1',
    createdAt: '2026-11-26T00:00:00.000Z',
    updatedAt: '2026-11-26T00:00:00.000Z',
  };
}

function dependencies() {
  return {
    listDeployments: jest.fn().mockResolvedValue([{
      id: 'production:demo', name: 'demo', namespace: 'production', image: 'nginx:1.27',
      replicas: 1, availableReplicas: 1, status: 'running', ports: [], labels: {}, env: {}, createdBy: '1',
      createdAt: '', updatedAt: '',
    }]),
    listServices: jest.fn().mockResolvedValue([{
      name: 'demo', namespace: 'production', type: 'ClusterIP', clusterIP: '10.96.0.10',
      ports: [{ containerPort: 80, servicePort: 80, protocol: 'TCP' }], age: '1m',
    }]),
    listIngresses: jest.fn().mockResolvedValue([]),
    readPersistentVolumeClaim: jest.fn().mockResolvedValue({ status: { phase: 'Bound' } }),
    readJob: jest.fn().mockResolvedValue({ status: { succeeded: 1 } }),
    probeHttp: jest.fn().mockResolvedValue({ status: 200 }),
    probeTcp: jest.fn().mockResolvedValue(true),
  };
}

describe('migration verification', () => {
  it('passes only after resources, storage, job and business probes pass', async () => {
    const deps = dependencies();
    const report = await verifyMigration(migrationRun(), deps);

    expect(report.passed).toBe(true);
    expect(report.checks.every((check) => check.status === 'passed')).toBe(true);
    expect(deps.probeHttp).toHaveBeenCalledWith(expect.objectContaining({
      url: 'http://10.96.0.10:80/health',
      expectedStatus: 200,
      portForward: { namespace: 'production', service: 'demo', port: 80 },
    }));
  });

  it('fails the gate when the initialization job has not completed', async () => {
    const deps = dependencies();
    deps.readJob.mockResolvedValue({ status: { succeeded: 0 } });

    const report = await verifyMigration(migrationRun(), deps);

    expect(report.passed).toBe(false);
    expect(report.checks.find((check) => check.type === 'job')?.status).toBe('failed');
  });

  it('rejects arbitrary probe targets instead of probing user-provided IPs', async () => {
    const deps = dependencies();
    const run = migrationRun({
      checks: [{ type: 'http', service: 'demo', url: 'http://169.254.169.254/latest/meta-data', expectedStatus: 200 }],
    });

    await expect(verifyMigration(run, deps)).rejects.toThrow('arbitrary probe target');
    expect(deps.probeHttp).not.toHaveBeenCalled();
  });

  it('fails when the Service has no usable endpoint', async () => {
    const deps = dependencies();
    deps.listServices.mockResolvedValue([]);

    const report = await verifyMigration(migrationRun(), deps);

    expect(report.passed).toBe(false);
    expect(report.checks.some((check) => check.type === 'service' && check.status === 'failed')).toBe(true);
  });
});
