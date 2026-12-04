import { createServer, IncomingMessage, ServerResponse } from 'http';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import readline from 'readline';
import { runAgentTool, toolDefinitions } from '../../../tools/agent-adapter.mjs';

const EXPECTED_TOOLS = [
  'migration_inventory', 'migration_plan', 'migration_validate', 'image_push_request',
  'deployment_apply', 'migration_status', 'migration_retry', 'migration_rollback',
];

type RequestCapture = { method: string; url: string; body: unknown; idempotencyKey?: string; authorization?: string };

function json(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ success: status < 400, data: status < 400 ? data : undefined, error: status >= 400 ? 'not found' : undefined }));
}

async function bodyOf(req: IncomingMessage) {
  let text = '';
  for await (const chunk of req) text += chunk.toString();
  return text ? JSON.parse(text) : {};
}

describe('Codex/ZCode/Kimi Code adapters', () => {
  let api: ReturnType<typeof createServer>;
  let baseUrl = '';
  let runStatus = 'draft';
  const requests: RequestCapture[] = [];
  let mcp: ChildProcessWithoutNullStreams | undefined;

  beforeAll(async () => {
    api = createServer(async (req, res) => {
      const body = await bodyOf(req);
      requests.push({
        method: req.method || '',
        url: req.url || '',
        body,
        idempotencyKey: req.headers['idempotency-key'] as string | undefined,
        authorization: req.headers.authorization,
      });
      if (req.url === '/api/migrations/missing') return json(res, undefined, 404);
      if (req.url === '/api/migrations' && req.method === 'POST') {
        runStatus = 'running';
        return json(res, { id: 'run-1', status: 'running', token: 'api-token', nested: { password: 'secret' }, secretName: 'safe-ref' });
      }
      if (req.url === '/api/migrations/run-1' && req.method === 'GET') {
        if (runStatus === 'running') runStatus = 'draft';
        return json(res, { id: 'run-1', status: runStatus, currentStage: 'plan', plan: { manifest: '' } });
      }
      if (req.url === '/api/migrations/run-1/plan/confirm') {
        runStatus = 'ready';
        return json(res, { id: 'run-1', status: runStatus });
      }
      if (req.url === '/api/migrations/run-1/start') {
        runStatus = 'awaiting_cutover';
        return json(res, { id: 'run-1', status: runStatus });
      }
      if (req.url === '/api/migrations/run-1/retry') {
        runStatus = 'ready';
        return json(res, { id: 'run-1', status: runStatus });
      }
      if (req.url === '/api/migrations/run-1/rollback') {
        runStatus = 'cancelled';
        return json(res, { id: 'run-1', status: runStatus });
      }
      if (req.url === '/api/images/push-requests') return json(res, { id: 'push-1', taskId: 'task-1' }, 201);
      return json(res, undefined, 404);
    });
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    const address = api.address();
    if (!address || typeof address === 'string') throw new Error('Missing adapter API address');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    mcp?.kill();
    await new Promise<void>((resolve) => api.close(() => resolve()));
  });

  function options(client: string) {
    return { client, baseUrl, token: 'adapter-test-token', pollIntervalMs: 1, timeoutMs: 50 };
  }

  it('exposes the eight controlled migration tools and no unsafe tools', () => {
    const names = toolDefinitions.map((tool) => tool.name);
    expect(EXPECTED_TOOLS.every((name) => names.includes(name))).toBe(true);
    expect(toolDefinitions.some((tool) => /shell|secret|approve/i.test(tool.name))).toBe(false);
  });

  it('uses identical CLI behavior and redacts sensitive output for all three clients', async () => {
    for (const client of ['codex', 'zcode', 'kimi-code']) {
      const result = await runAgentTool('migration_inventory', {
        name: 'demo', projectId: '1', environmentId: 'env-1', namespace: 'production', sourceReference: 'demo',
      }, options(client));
      expect(result.id).toBe('run-1');
      expect(result.token).toBe('[REDACTED]');
      expect(result.nested.password).toBe('[REDACTED]');
      expect(result.secretName).toBe('safe-ref');
    }
    expect(requests.filter((request) => request.url === '/api/migrations')).toHaveLength(3);
    expect(requests.every((request) => request.authorization === 'Bearer adapter-test-token')).toBe(true);
    expect(requests.every((request) => request.idempotencyKey)).toBe(true);
  });

  it('maps validation, apply, retry, rollback and upstream errors consistently', async () => {
    expect((await runAgentTool('migration_validate', { id: 'run-1' }, options('codex'))).status).toBe('ready');
    expect((await runAgentTool('deployment_apply', { id: 'run-1' }, options('codex'))).status).toBe('awaiting_cutover');
    expect((await runAgentTool('migration_retry', { id: 'run-1' }, options('codex'))).status).toBe('ready');
    expect((await runAgentTool('migration_rollback', { id: 'run-1' }, options('codex'))).status).toBe('cancelled');
    expect((await runAgentTool('image_push_request', {
      sourceImage: 'alpine:3.20', targetProject: '1', targetName: 'demo', targetTag: 'v1', environmentId: 'env-1',
    }, options('codex'))).id).toBe('push-1');
    await expect(runAgentTool('migration_status', { id: 'missing' }, options('codex')))
      .rejects.toMatchObject({ status: 404, code: 'upstream_error' });
  });

  it('accepts an API base URL that already includes the /api suffix', async () => {
    const result = await runAgentTool('migration_status', { id: 'run-1' }, {
      ...options('codex'),
      baseUrl: `${baseUrl}/api`,
    });
    expect(result.id).toBe('run-1');
  });

  it('supports MCP initialize, tools/list and tools/call', async () => {
    mcp = spawn(process.execPath, ['../tools/mcp-server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'development',
        TEAMWORK_API_BASE_URL: baseUrl,
        TEAMWORK_ACCESS_TOKEN: 'adapter-test-token',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = readline.createInterface({ input: mcp.stdout! });
    const pending = new Map<number, (value: Record<string, unknown>) => void>();
    lines.on('line', (line) => {
      const value = JSON.parse(line) as Record<string, unknown>;
      if (typeof value.id === 'number') pending.get(value.id)?.(value);
    });
    const call = (id: number, method: string, params?: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve) => {
      pending.set(id, resolve);
      mcp!.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

    const initialized = await call(1, 'initialize', {
      protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'adapter-test', version: '1.0.0' },
    });
    expect(initialized.result).toMatchObject({ protocolVersion: expect.any(String) });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const listed = await call(2, 'tools/list', {});
    const names = (listed.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    expect(EXPECTED_TOOLS.every((name) => names.includes(name))).toBe(true);

    const status = await call(3, 'tools/call', {
      name: 'migration_status', arguments: { id: 'run-1' },
    });
    expect(JSON.stringify(status.result)).toContain('run-1');
  });
});
