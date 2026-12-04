import { imagePushService } from '../services/imagePush';
import { harborService } from '../services/harbor';

// Found by the first real run: a team project may name a Harbor project that was
// created after the platform's catalog was written. The precheck looked no further
// and refused every push to it.

const target = { sourceImage: 'v1', targetProject: 'uat-smoke', targetName: 'app', targetTag: 'v1' };
const projectCheck = (report: Awaited<ReturnType<typeof imagePushService.runPushPrecheck>>) =>
  report.checks.find((check) => check.id === 'target-project');

describe("the push precheck's Harbor project check", () => {
  afterEach(() => jest.restoreAllMocks());

  function realRegistry(projects: Array<{ id: string; name: string }>) {
    jest.spyOn(harborService, 'getRuntimeStatus')
      .mockReturnValue({ provider: 'real' } as ReturnType<typeof harborService.getRuntimeStatus>);
    jest.spyOn(harborService, 'listProjects')
      .mockResolvedValue(projects.map((project) => ({ ...project, public: false, repoCount: 0, creationTime: '2026-12-04T00:00:00Z' })));
  }

  it('accepts a project the registry has and the catalog does not', async () => {
    realRegistry([{ id: '36', name: 'uat-smoke' }, { id: '1', name: 'library' }]);

    const report = await imagePushService.runPushPrecheck(target);

    expect(projectCheck(report)).toMatchObject({ status: 'passed', detail: '目标项目可用: uat-smoke' });
  });

  it('still fails when the registry does not have it either', async () => {
    realRegistry([{ id: '1', name: 'library' }]);

    const report = await imagePushService.runPushPrecheck(target);

    expect(projectCheck(report)).toMatchObject({ status: 'failed', detail: '目标 Harbor 项目不存在' });
  });

  it('asks no registry behind mock providers', async () => {
    const listProjects = jest.spyOn(harborService, 'listProjects');

    const report = await imagePushService.runPushPrecheck(target);

    expect(projectCheck(report)).toMatchObject({ status: 'failed', detail: '目标 Harbor 项目不存在' });
    expect(listProjects).not.toHaveBeenCalled();
  });
});
