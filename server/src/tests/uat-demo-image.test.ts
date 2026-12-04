import { spawnSync } from 'child_process';
import { get, createServer } from 'http';
import type { AddressInfo } from 'net';
import { join } from 'path';

// Found by the fourth real run: the stand-in application's image started and
// exited at once. Its CMD ran `busybox httpd`, an applet Alpine 3.20 does not
// ship, and behind mock providers nothing had ever started the container. An
// image that stands in for an application must serve, so this starts it.
// Where Docker is not at hand there is nothing to start, and the suite is skipped.

const fixture = join(__dirname, '..', '..', '..', 'tools', 'fixtures', 'uat-demo');

/** What Docker answered, both its streams; an answer that is not a success is thrown with them. */
function docker(args: string[]): string {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  const output = `${result.stdout}${result.stderr}`.trim();
  if (result.status !== 0) throw new Error(`docker ${args.join(' ')} exited ${result.status}: ${output}`);
  return output;
}

const dockerAtHand = spawnSync('docker', ['version'], { encoding: 'utf8' }).status === 0;

/** A port on the loopback nothing holds, for the container to be given. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function getBody(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    get(url, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode || 0, body }));
    }).on('error', reject);
  });
}

const describeImage = dockerAtHand ? describe : describe.skip;

describeImage("the stand-in application's image", () => {
  const tag = `teamwork-uat-demo-test-${process.pid}`;
  let container = '';

  afterAll(() => {
    if (container) spawnSync('docker', ['rm', '-f', container]);
    spawnSync('docker', ['image', 'rm', tag]);
  });

  it('serves its pages and keeps running', async () => {
    const port = await freePort();
    docker(['build', '-q', '-t', tag, fixture]);
    container = docker(['run', '-d', '-p', `127.0.0.1:${port}:8080`, tag]);
    const address = `127.0.0.1:${port}`;

    let page: { status: number; body: string } | undefined;
    for (let attempt = 0; attempt < 50 && !page; attempt += 1) {
      page = await getBody(`http://${address}/`).catch(() => undefined);
      if (!page) await new Promise<void>((resolve) => setTimeout(resolve, 200));
    }
    // A container that exits takes its answer with it: say why it left.
    const state = docker(['inspect', '-f', '{{.State.Status}} exit {{.State.ExitCode}}', container]);
    expect(state === 'running exit 0' ? state : `${state}\n${docker(['logs', container])}`).toBe('running exit 0');

    const health = await getBody(`http://${address}/health`);
    expect(page!.status).toBe(200);
    expect(page!.body).toContain('TeamWork UAT demo');
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ ok: true, release: 'uat-demo-unreleased' });
  }, 120_000);
});
