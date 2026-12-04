import type { spawn } from 'child_process';
import { verifyUatVersion, uatHttpProbe, uatTcpProbe } from '../services/applicationEnvironments/verification';
import type { UatVerificationDependencies } from '../services/applicationEnvironments/verification';
import { fetchThroughPortForward, withServicePortForward } from '../services/k8s/portForwardProbe';
import type { PortForwardTarget } from '../services/k8s/portForwardProbe';
import { runtimeConfig } from '../config/platform';
import type { Deployment, K8sServiceSummary } from '../types';
import type { ApplicationEnvironment, EnvironmentVersion } from '../services/operations/types';
import type { UatApplicationConfig } from '../services/applicationEnvironments/manifests';

// The backend runs outside the kind cluster and cannot reach a Service's cluster
// address, so a probe that goes there fails every real verification. Both probes
// are sent through the API server instead, as the migration verifier does.

const environment = {
  id: 'env-1',
  name: 'uat-1a2b3c4d',
  namespace: 'uat-ns',
  projectId: '1a2b3c4d-0000-4000-8000-000000000000',
  officeHost: 'uat-1a2b3c4d.office.example.com',
  status: 'ready',
  createdBy: '1',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
} as unknown as ApplicationEnvironment;

const version = { id: 'ver-1', environmentId: 'env-1', image: 'registry/app', tag: 'v1', status: 'candidate' } as unknown as EnvironmentVersion;

const config: UatApplicationConfig = { appName: 'app', port: 8080, replicas: 1, healthPath: '/health', protocol: 'http' };

const deployment = { name: 'uat-1a2b3c4d', namespace: 'uat-ns', status: 'running', replicas: 1, availableReplicas: 1 } as unknown as Deployment;
const service = {
  name: 'uat-1a2b3c4d',
  namespace: 'uat-ns',
  clusterIP: '10.96.0.10',
  ports: [{ servicePort: 8080 }],
} as unknown as K8sServiceSummary;
const candidateService = { ...service, name: 'uat-1a2b3c4d-candidate', clusterIP: '10.96.0.11' } as K8sServiceSummary;

const target: PortForwardTarget = { namespace: 'uat-ns', service: 'uat-1a2b3c4d', port: 8080 };
const clusterUrl = 'http://10.96.0.10:8080/health';
const kubectlCommand = (service: string) => [
  'kubectl', '--kubeconfig', '/tmp/kubeconfig-real.yaml', '--namespace', 'uat-ns', '--address', '127.0.0.1', 'port-forward', `service/${service}`, '18080:8080',
];

function fakeChild() {
  const stderr: Array<(chunk: Buffer) => void> = [];
  const errors: Array<(error: Error) => void> = [];
  return {
    stderr: { on: (_event: string, listener: (chunk: Buffer) => void) => { stderr.push(listener); } },
    on: (_event: string, listener: (error: Error) => void) => { errors.push(listener); },
    kill: jest.fn(),
    sayOnStderr: (text: string) => stderr.forEach((listener) => listener(Buffer.from(text))),
    failToStart: (message: string) => errors.forEach((listener) => listener(new Error(message))),
  };
}

function fakeSpawn() {
  const children: Array<ReturnType<typeof fakeChild>> = [];
  const commands: string[][] = [];
  const spawnCommand = ((command: string, args: string[]) => {
    commands.push([command, ...args]);
    const child = fakeChild();
    children.push(child);
    return child;
  }) as unknown as typeof spawn;
  return { children, commands, spawnCommand };
}

function statusFailing(times: number, status = 200) {
  let attempts = 0;
  return jest.fn(async (): Promise<{ status: number }> => {
    attempts += 1;
    if (attempts <= times) throw new Error('connect ECONNREFUSED 127.0.0.1');
    return { status };
  });
}

describe('UAT probes', () => {
  describe('verifyUatVersion', () => {
    function dependencies(workload: string, probes: Partial<UatVerificationDependencies>): UatVerificationDependencies {
      return {
        listDeployments: async () => [{ ...deployment, name: workload }],
        listServices: async () => [service, candidateService],
        readPersistentVolumeClaim: async () => ({ status: { phase: 'Bound' } }),
        readJob: async () => ({ status: { succeeded: 1 } }),
        probeHttp: async () => ({ ok: true, detail: 'HTTP 200' }),
        probeTcp: async () => ({ ok: true, detail: 'TCP 已连接' }),
        ...probes,
      };
    }

    it.each([
      { case: 'a stable version', candidate: false, name: 'uat-1a2b3c4d', clusterIP: '10.96.0.10' },
      { case: 'a candidate', candidate: true, name: 'uat-1a2b3c4d-candidate', clusterIP: '10.96.0.11' },
    ])('has an HTTP health check on $case reach its own service through the API server', async ({ candidate, name, clusterIP }) => {
      const probeHttp = jest.fn().mockResolvedValue({ ok: true, detail: 'HTTP 200' });

      const report = await verifyUatVersion(environment, version, config, undefined, dependencies(name, { probeHttp }), candidate);

      expect(report.passed).toBe(true);
      expect(probeHttp).toHaveBeenCalledTimes(1);
      expect(probeHttp).toHaveBeenCalledWith({
        url: `http://${clusterIP}:8080/health`,
        portForward: { namespace: 'uat-ns', service: name, port: 8080 },
      });
    });

    it('has a TCP health check do the same', async () => {
      const probeTcp = jest.fn().mockResolvedValue({ ok: true, detail: 'TCP 已连接' });

      const report = await verifyUatVersion(environment, version, { ...config, protocol: 'tcp' }, undefined, dependencies('uat-1a2b3c4d', { probeTcp }));

      expect(report.passed).toBe(true);
      expect(probeTcp).toHaveBeenCalledTimes(1);
      expect(probeTcp).toHaveBeenCalledWith({ host: '10.96.0.10', port: 8080, portForward: target });
    });

    it('probes the office host itself when the Service has no cluster address to forward to', async () => {
      const probeHttp = jest.fn().mockResolvedValue({ ok: true, detail: 'HTTP 200' });
      const deps = dependencies('uat-1a2b3c4d', { probeHttp });
      deps.listServices = async () => [{ ...service, clusterIP: '' }];

      await verifyUatVersion(environment, version, config, undefined, deps);

      expect(probeHttp).toHaveBeenCalledWith({
        url: `http://uat-1a2b3c4d.${runtimeConfig.ingressDomain}:8080/health`,
        portForward: undefined,
      });
    });
  });

  describe('uatHttpProbe', () => {
    it('probes through the API server when the backend has a kubeconfig', async () => {
      const forward = jest.fn(async () => ({ status: 200 }));
      const fetchStatus = jest.fn();
      const probe = uatHttpProbe({ kubeconfig: () => '/tmp/kubeconfig', forward, fetchStatus });

      await expect(probe({ url: clusterUrl, portForward: target })).resolves.toEqual({ ok: true, detail: 'HTTP 200' });
      expect(forward).toHaveBeenCalledWith(clusterUrl, target, fetchStatus);
      expect(fetchStatus).not.toHaveBeenCalled();
    });

    it('falls back to the address itself without a kubeconfig, and refuses a non-200 answer', async () => {
      const fetchStatus = jest.fn().mockResolvedValue({ status: 503 });
      const forward = jest.fn(async () => ({ status: 200 }));
      const probe = uatHttpProbe({ kubeconfig: () => '', forward, fetchStatus });

      await expect(probe({ url: clusterUrl, portForward: target })).resolves.toEqual({ ok: false, detail: 'HTTP 503，期望 200' });
      expect(forward).not.toHaveBeenCalled();
      expect(fetchStatus).toHaveBeenCalledWith(clusterUrl);
    });

    it('reports a probe that could not be made instead of throwing', async () => {
      const probe = uatHttpProbe({
        kubeconfig: () => '',
        forward: jest.fn(async () => ({ status: 200 })),
        fetchStatus: async () => { throw new Error('connect ECONNREFUSED 10.96.0.10'); },
      });

      await expect(probe({ url: clusterUrl })).resolves.toEqual({ ok: false, detail: 'connect ECONNREFUSED 10.96.0.10' });
    });
  });

  describe('uatTcpProbe', () => {
    const input = { host: '10.96.0.10', port: 8080, portForward: target };

    it('connects through the API server when the backend has a kubeconfig', async () => {
      const connect = jest.fn().mockResolvedValue(undefined);
      const forward = jest.fn(async (_target: PortForwardTarget, use: (localPort: number) => Promise<void>) => use(18111));
      const probe = uatTcpProbe({ kubeconfig: () => '/tmp/kubeconfig', forward, connect });

      await expect(probe(input)).resolves.toEqual({ ok: true, detail: 'TCP 已连接' });
      expect(forward).toHaveBeenCalledWith(target, expect.any(Function));
      expect(connect).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledWith('127.0.0.1', 18111);
    });

    it('connects to the address itself without a kubeconfig', async () => {
      const connect = jest.fn().mockResolvedValue(undefined);
      const forward = jest.fn();
      const probe = uatTcpProbe({ kubeconfig: () => '', forward, connect });

      await expect(probe(input)).resolves.toEqual({ ok: true, detail: 'TCP 已连接' });
      expect(forward).not.toHaveBeenCalled();
      expect(connect).toHaveBeenCalledWith('10.96.0.10', 8080);
    });

    it('reports a connection that could not be made instead of throwing', async () => {
      const probe = uatTcpProbe({
        kubeconfig: () => '',
        forward: jest.fn(),
        connect: async () => { throw new Error('connect ETIMEDOUT'); },
      });

      await expect(probe({ host: '10.96.0.10', port: 8080 })).resolves.toEqual({ ok: false, detail: 'connect ETIMEDOUT' });
    });
  });

  describe('the port forward', () => {
    const originalKubeconfig = process.env.KUBECONFIG;
    beforeEach(() => { process.env.KUBECONFIG = '/tmp/kubeconfig-real.yaml'; });
    afterAll(() => {
      if (originalKubeconfig === undefined) delete process.env.KUBECONFIG;
      else process.env.KUBECONFIG = originalKubeconfig;
    });

    it('forwards the service to a local port, probes there, and stops forwarding', async () => {
      const run = fakeSpawn();
      const fetchStatus = statusFailing(0);
      const probe = uatHttpProbe({
        kubeconfig: () => process.env.KUBECONFIG,
        forward: (url, service, status) => fetchThroughPortForward(url, service, status, { spawnCommand: run.spawnCommand, random: () => 0 }),
        fetchStatus,
      });

      await expect(probe({ url: clusterUrl, portForward: target })).resolves.toEqual({ ok: true, detail: 'HTTP 200' });

      expect(run.commands).toEqual([kubectlCommand('uat-1a2b3c4d')]);
      expect(fetchStatus).toHaveBeenCalledTimes(1);
      expect(fetchStatus).toHaveBeenCalledWith('http://127.0.0.1:18080/health');
      expect(run.children[0].kill).toHaveBeenCalled();
    });

    it('does the same for a TCP check, retrying until the forward is up', async () => {
      const run = fakeSpawn();
      let attempts = 0;
      const connect = jest.fn(async () => {
        attempts += 1;
        if (attempts <= 2) throw new Error('connect ECONNREFUSED 127.0.0.1');
      });
      const probe = uatTcpProbe({
        kubeconfig: () => process.env.KUBECONFIG,
        forward: (service, use) => withServicePortForward(service, use, { spawnCommand: run.spawnCommand, random: () => 0, waitMs: 1 }),
        connect,
      });

      await expect(probe({ host: '10.96.0.10', port: 8080, portForward: target })).resolves.toEqual({ ok: true, detail: 'TCP 已连接' });

      expect(run.commands).toEqual([kubectlCommand('uat-1a2b3c4d')]);
      expect(connect).toHaveBeenCalledTimes(3);
      expect(connect).toHaveBeenLastCalledWith('127.0.0.1', 18080);
      expect(run.children[0].kill).toHaveBeenCalled();
    });

    it('keeps asking until the forward is up', async () => {
      const run = fakeSpawn();
      const fetchStatus = statusFailing(2);
      const result = await fetchThroughPortForward(clusterUrl, target, fetchStatus, { spawnCommand: run.spawnCommand, waitMs: 1 });

      expect(result).toEqual({ status: 200 });
      expect(fetchStatus).toHaveBeenCalledTimes(3);
      expect(run.children[0].kill).toHaveBeenCalled();
    });

    it('gives up after the deadline with what kubectl said, and still stops forwarding', async () => {
      const run = fakeSpawn();
      const forward = fetchThroughPortForward(clusterUrl, target, statusFailing(Number.POSITIVE_INFINITY), {
        spawnCommand: run.spawnCommand,
        waitMs: 1,
        deadlineMs: 5,
      });
      run.children[0].sayOnStderr('error: unable to port-forward: service not found\n');

      await expect(forward).rejects.toThrow(/Port-forward probe failed: connect ECONNREFUSED 127\.0\.0\.1; .*service not found/);
      expect(run.children[0].kill).toHaveBeenCalled();
    });

    it('stops at once when kubectl cannot be started, and still stops forwarding', async () => {
      const run = fakeSpawn();
      const fetchStatus = statusFailing(Number.POSITIVE_INFINITY);
      const forward = fetchThroughPortForward(clusterUrl, target, fetchStatus, { spawnCommand: run.spawnCommand, waitMs: 1 });
      run.children[0].failToStart('spawn kubectl ENOENT');

      await expect(forward).rejects.toThrow('Port-forward probe failed: spawn kubectl ENOENT');
      expect(fetchStatus).toHaveBeenCalledTimes(1);
      expect(run.children[0].kill).toHaveBeenCalled();
    });
  });
});
