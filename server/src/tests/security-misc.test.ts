import request from 'supertest';
import { app } from '../index';
import { loopbackServer } from './loopbackServer';
import { toSafeCsv } from '../services/csv';
import { readinessCache } from '../services/readinessCache';
import { imagePushService } from '../services/imagePush';
import { assertDemoUsersAllowed } from '../services/store';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

describe('security utility boundaries', () => {
  afterEach(() => jest.restoreAllMocks());

  it('neutralizes spreadsheet formulas while preserving CSV structure', () => {
    const csv = toSafeCsv(
      ['id', 'detail'],
      [
        [1, '=HYPERLINK("https://example.com")'],
        [2, '  +plus'],
        [3, '-minus'],
        [4, '@sum'],
        [5, 'plain, "quote"\nnext'],
      ]
    );

    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'  +plus");
    expect(csv).toContain("'-minus");
    expect(csv).toContain("'@sum");
    expect(csv).toContain('"plain, ""quote""\nnext"');
  });

  it('shares one readiness loader across concurrent callers and the TTL', async () => {
    let complete: ((value: string) => void) | undefined;
    const loader = jest.fn(() => new Promise<string>((resolve) => {
      complete = resolve;
    }));

    const first = readinessCache.getOrRefresh('single-flight-test', 60_000, loader);
    const second = readinessCache.getOrRefresh('single-flight-test', 60_000, loader);
    expect(loader).toHaveBeenCalledTimes(1);
    complete!('ready');
    await expect(first).resolves.toBe('ready');
    await expect(second).resolves.toBe('ready');
    await expect(readinessCache.getOrRefresh('single-flight-test', 60_000, loader)).resolves.toBe('ready');
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('does not run expensive image self-checks on every readiness request', async () => {
    const check = jest.spyOn(imagePushService, 'runSelfCheck');
    const first = await request(testServer).get('/ready');
    const second = await request(testServer).get('/ready');

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('rejects demo users in production and allows them in tests', () => {
    expect(() => assertDemoUsersAllowed('production', 'true')).toThrow(/Demo users/);
    expect(() => assertDemoUsersAllowed('test', 'true')).not.toThrow();
  });
});
