import { execFile } from 'child_process';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const script = join(__dirname, '..', '..', '..', 'tools', 'delivery-uat-smoke.mjs');

// The first real run stopped at its first step: the image push provider reports
// `docker-cli` in a real environment, which the script took for a mock. The script
// cannot be imported (it uses import.meta), so it is run against a stub platform.

const servers: Array<ReturnType<typeof createServer>> = [];

/** Answers what the preflight asks before the providers, and nothing after them. */
async function stubPlatform(providers: Record<string, { provider: string }>): Promise<number> {
  const server = createServer((req, res) => {
    req.resume();
    const path = (req.url || '').split('?')[0];
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (path === '/api/health') return json(200, { status: 'ok' });
    if (path === '/api/auth/login') return json(200, { success: true, data: { token: 'stub', user: { id: '1', role: 'admin' } } });
    if (path === '/api/platform/runtime') return json(200, { success: true, data: { providers } });
    return json(500, { success: false, error: 'nothing behind the stub' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

function runSmoke(args: string[], port: number): Promise<{ code: number; output: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'uat-smoke-script-'));
  return new Promise((resolve) => {
    execFile(process.execPath, [script, ...args], {
      env: { ...process.env, E2E_API_BASE: `http://127.0.0.1:${port}/api`, UAT_SMOKE_REPORT: join(dir, 'report.json') },
      timeout: 60_000,
    }, (error, stdout, stderr) => {
      rmSync(dir, { recursive: true, force: true });
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output: `${stdout}${stderr}` });
    });
  });
}

const real = { harbor: { provider: 'real' }, k8s: { provider: 'real' } };

describe('the smoke at a real environment', () => {
  afterAll(() => new Promise<void>((resolve) => {
    servers.forEach((server) => server.close());
    resolve();
  }));

  it.each(['docker-cli', 'workstation-agent'])('takes %s for the real image push it is', async (imagePush) => {
    const port = await stubPlatform({ ...real, imagePush: { provider: imagePush } });
    const { output } = await runSmoke([], port);
    expect(output).toContain(`[PASS] providers - {"harbor":"real","k8s":"real","imagePush":"${imagePush}"}`);
    expect(output).not.toContain('[FAIL] providers');
  });

  it('still refuses a mock provider unless asked', async () => {
    const port = await stubPlatform({ ...real, imagePush: { provider: 'mock' } });
    const { code, output } = await runSmoke([], port);
    expect(output).toContain('[FAIL] providers - providers are {"harbor":"real","k8s":"real","imagePush":"mock"}: this is not a real environment.');
    expect(code).toBe(1);
  });

  it('refuses a provider it does not know', async () => {
    const port = await stubPlatform({ ...real, imagePush: { provider: 'registry-api' } });
    const { code, output } = await runSmoke([], port);
    expect(output).toContain('[FAIL] providers - providers are {"harbor":"real","k8s":"real","imagePush":"registry-api"}: this is not a real environment.');
    expect(code).toBe(1);
  });

  it('accepts mocks only with --allow-mock, and says it is no acceptance', async () => {
    const port = await stubPlatform({ harbor: { provider: 'mock' }, k8s: { provider: 'mock' }, imagePush: { provider: 'mock' } });
    const { output } = await runSmoke(['--allow-mock'], port);
    expect(output).toContain('[PASS] providers - mock providers {"harbor":"mock","k8s":"mock","imagePush":"mock"}: NOT an acceptance');
  });
});
