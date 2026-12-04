import { waitForDeploymentReady } from '../services/applicationEnvironments/service';
import type { Deployment } from '../types';

// Found by the first real run: readiness was looked up in the platform's own
// records, which a manifest import in real mode never writes. Nothing was ever
// awaited, and the verification ran a tenth of a second after the apply.

function deployment(status: string, availableReplicas: number, replicas = 2): Deployment {
  return { id: `uid-${status}-${availableReplicas}`, name: 'uat-1a2b3c4d', namespace: 'uat-ns', status, replicas, availableReplicas } as Deployment;
}

const target = { name: 'uat-1a2b3c4d', namespace: 'uat-ns' };

describe('waiting for a deployment to be ready', () => {
  it('returns once the cluster reports every replica ready', async () => {
    const answers = [deployment('pending', 0), deployment('pending', 1), deployment('running', 2)];
    const find = jest.fn(async () => answers.shift());
    const sleeps: number[] = [];

    await waitForDeploymentReady(target, { find, wait: async (ms) => { sleeps.push(ms); }, intervalMs: 2_000 });

    expect(find).toHaveBeenCalledWith('uat-ns', 'uat-1a2b3c4d');
    expect(find).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([2000, 2000]);
  });

  it('gives up after the timeout, saying what the cluster showed last', async () => {
    const find = jest.fn(async () => deployment('pending', 0, 1));
    let now = 0;
    const wait = async () => { now += 1_000; };

    await expect(waitForDeploymentReady(target, { find, wait, now: () => now, timeoutMs: 5_000, intervalMs: 1_000 }))
      .rejects.toThrow('Deployment uat-1a2b3c4d 未在 5 秒内就绪：状态 pending，就绪副本 0/1');
  });

  it('names a workload the cluster does not have', async () => {
    const find = jest.fn(async () => undefined);
    let now = 0;
    const wait = async () => { now += 1_000; };

    await expect(waitForDeploymentReady(target, { find, wait, now: () => now, timeoutMs: 5_000, intervalMs: 1_000 }))
      .rejects.toThrow('Deployment uat-1a2b3c4d 未在 5 秒内就绪：不存在');
  });
});
