import { environmentTheRunCreated } from '../../../tools/delivery-uat-smoke-environment.mjs';

// Found by the fourth real run: its first delivery failed, and the environment
// that delivery created stayed in the cluster, crash-looping, until it was
// removed by hand. The run names the environment only after a first delivery
// succeeds, so at the end it had nothing to stop.

const noneBeforeTheRun = { previous: null, environmentId: '' };

describe('the environment a smoke run must stop', () => {
  it('is the one its successful first delivery named', async () => {
    const listed = jest.fn(async () => [{ id: 'env-new', projectId: 'project-1' }]);

    await expect(environmentTheRunCreated({ previous: null, environmentId: 'env-named' }, { projectId: 'project-1', listed }))
      .resolves.toBe('env-named');
    expect(listed).not.toHaveBeenCalled();
  });

  it('is found for a first delivery that failed, although nothing named it', async () => {
    const listed = jest.fn(async () => [{ id: 'env-other', projectId: 'project-2' }, { id: 'env-new', projectId: 'project-1' }]);

    await expect(environmentTheRunCreated(noneBeforeTheRun, { projectId: 'project-1', listed })).resolves.toBe('env-new');
  });

  it('is none when the project has none, or none was chosen, or the list cannot be read', async () => {
    await expect(environmentTheRunCreated(noneBeforeTheRun, { projectId: 'project-1', listed: async () => [] })).resolves.toBe('');
    await expect(environmentTheRunCreated(noneBeforeTheRun, { projectId: '', listed: async () => [{ id: 'env-x', projectId: '' }] })).resolves.toBe('');
    await expect(environmentTheRunCreated(noneBeforeTheRun, { projectId: 'project-1', listed: async () => { throw new Error('HTTP 500'); } })).resolves.toBe('');
  });

  it('is none for an environment the project had before the run', async () => {
    const listed = jest.fn(async () => [{ id: 'env-old', projectId: 'project-1' }]);

    await expect(environmentTheRunCreated({ previous: { id: 'env-old', verified: false }, environmentId: '' }, { projectId: 'project-1', listed }))
      .resolves.toBe('');
    expect(listed).not.toHaveBeenCalled();
  });
});
