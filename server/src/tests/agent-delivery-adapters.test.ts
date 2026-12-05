import { createServer, IncomingMessage, ServerResponse } from 'http';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import readline from 'readline';
import { runAgentTool, toolDefinitions } from '../../../tools/agent-adapter.mjs';

const EXPECTED_TOOLS = [
  'migration_inventory', 'migration_plan', 'migration_validate', 'image_push_request',
  'deployment_apply', 'migration_status', 'migration_retry', 'migration_rollback',
  'workspace_register', 'delivery_create', 'delivery_status', 'delivery_cancel',
  'delivery_retry', 'delivery_rollback',
  'environment_status', 'environment_restart', 'environment_stop', 'environment_start', 'environment_logs',
  'environment_access_get', 'environment_access_request',
];

const DELIVERY_TOOLS = ['delivery_create', 'delivery_status', 'delivery_cancel', 'delivery_retry', 'delivery_rollback'];

const CLIENTS = ['codex', 'zcode', 'claude-code', 'kimi-code'];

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

describe('Delivery and environment adapters', () => {
  let api: ReturnType<typeof createServer>;
  let baseUrl = '';
  let deliveryStatus = 'building';
  let envStatus = 'ready';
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
        return json(res, { id: 'run-1', status: 'running', token: 'api-token', nested: { password: 'secret' }, secretName: 'safe-ref' });
      }
      if (req.url === '/api/migrations/run-1' && req.method === 'GET') return json(res, { id: 'run-1', status: 'draft' });
      if (req.url === '/api/migrations/run-1/plan/confirm') return json(res, { id: 'run-1', status: 'ready' });
      if (req.url === '/api/migrations/run-1/start') return json(res, { id: 'run-1', status: 'awaiting_cutover' });
      if (req.url === '/api/migrations/run-1/retry') return json(res, { id: 'run-1', status: 'ready' });
      if (req.url === '/api/migrations/run-1/rollback') return json(res, { id: 'run-1', status: 'cancelled' });
      if (req.url === '/api/images/push-requests') return json(res, { id: 'push-1', taskId: 'task-1' }, 201);

      if (req.url === '/api/workspaces/register' && req.method === 'POST') {
        return json(res, { id: 'ws-1', projectId: body.projectId, environmentId: body.environmentId, name: body.name }, 201);
      }

      if (req.url === '/api/deliveries' && req.method === 'POST') {
        const source = body.source as { repository?: string } | undefined;
        // The server refuses a repository with a stable code instead of a failed run.
        if (source?.repository === 'https://git.evil.local/team/app.git') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: false,
            error: 'repository is not on the git runner allowlist',
            code: 'git_repository_not_allowed',
            retryable: false,
          }));
          return;
        }
        deliveryStatus = 'building';
        return json(res, { id: 'delivery-1', status: deliveryStatus, token: 'hidden' }, 202);
      }
      if (req.url === '/api/deliveries/delivery-1' && req.method === 'GET') {
        return json(res, { id: 'delivery-1', status: deliveryStatus, token: 'hidden' });
      }
      if (req.url === '/api/deliveries/delivery-1/cancel') return json(res, { id: 'delivery-1', status: 'cancelled' });
      if (req.url === '/api/deliveries/delivery-1/retry') {
        deliveryStatus = 'building';
        return json(res, { id: 'delivery-1', status: deliveryStatus });
      }
      if (req.url === '/api/deliveries/delivery-1/rollback') return json(res, { id: 'delivery-rollback-1', status: 'succeeded' }, 201);

      if (req.url === '/api/application-environments/env-1' && req.method === 'GET') {
        return json(res, { id: 'env-1', status: envStatus, projectId: '1', credential: 'should-redact' });
      }
      if (req.url === '/api/application-environments/env-1/restart') {
        envStatus = 'ready';
        return json(res, { id: 'env-1', status: envStatus });
      }
      if (req.url === '/api/application-environments/env-1/stop') {
        envStatus = 'stopped';
        return json(res, { id: 'env-1', status: envStatus });
      }
      if (req.url === '/api/application-environments/env-1/start') {
        envStatus = 'ready';
        return json(res, { id: 'env-1', status: envStatus });
      }
      if (req.url === '/api/application-environments/env-1/logs') {
        return json(res, { projectId: '1', lines: ['log line'] });
      }
      if (req.url === '/api/access/environments' && req.method === 'GET') {
        return json(res, {
          environments: [
            { id: 'env-1', projectId: '1', status: envStatus, access: 'granted' },
            { id: 'env-2', projectId: '2', status: 'ready', access: 'denied' },
          ],
        });
      }
      if (req.url === '/api/application-environments/env-1/public-exposure/request' && req.method === 'POST') {
        const requestBody = body as Record<string, unknown>;
        return json(res, { id: 'exp-1', environmentId: 'env-1', status: 'pending', publicHost: requestBody.publicHost }, 202);
      }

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

  it('exposes the controlled workspace, delivery and environment tools', () => {
    const names = toolDefinitions.map((tool) => tool.name);
    expect(names).toEqual(EXPECTED_TOOLS);
    expect(toolDefinitions.some((tool) => /shell|secret|approve/i.test(tool.name))).toBe(false);
  });

  it('maps workspace_register consistently', async () => {
    for (const client of CLIENTS) {
      const result = await runAgentTool('workspace_register', {
        projectId: '1', environmentId: 'env-1', name: 'demo-ws', rootReference: './demo',
      }, options(client));
      expect(result.id).toBe('ws-1');
    }
    expect(requests.filter((request) => request.url === '/api/workspaces/register')).toHaveLength(CLIENTS.length);
  });

  it('exposes identical delivery schemas and redaction for all clients', async () => {
    for (const client of CLIENTS) {
      const created = await runAgentTool('delivery_create', {
        workspaceId: 'ws-1', config: { image: 'demo' }, tag: 'v1',
      }, options(client));
      expect(created.id).toBe('delivery-1');
      expect(created.token).toBe('[REDACTED]');

      expect((await runAgentTool('delivery_status', { id: 'delivery-1' }, options(client))).id).toBe('delivery-1');
      expect((await runAgentTool('delivery_cancel', { id: 'delivery-1' }, options(client))).status).toBe('cancelled');
      expect((await runAgentTool('delivery_retry', { id: 'delivery-1' }, options(client))).status).toBe('building');
      expect((await runAgentTool('delivery_rollback', { id: 'delivery-1' }, options(client))).id).toBe('delivery-rollback-1');
    }

    const deliveryRequests = requests.filter((request) => request.url.startsWith('/api/deliveries'));
    expect(deliveryRequests.length).toBe(CLIENTS.length * DELIVERY_TOOLS.length);
    expect(deliveryRequests.every((request) => request.authorization === 'Bearer adapter-test-token')).toBe(true);
    expect(deliveryRequests.every((request) => request.idempotencyKey)).toBe(true);
  });

  it('passes an optional pinned git source through delivery_create', async () => {
    const commitSha = 'abcdef0123456789abcdef0123456789abcdef01';
    const created = await runAgentTool('delivery_create', {
      workspaceId: 'ws-1',
      config: { image: 'demo' },
      source: {
        kind: 'git',
        repository: 'https://git.company.local/team/app.git',
        commitSha,
        credentialRef: 'team-app-readonly',
      },
    }, options('codex'));
    expect(created.id).toBe('delivery-1');

    const gitRequest = requests
      .filter((request) => request.url === '/api/deliveries' && request.method === 'POST')
      .at(-1) as RequestCapture;
    expect(gitRequest.body).toMatchObject({
      workspaceId: 'ws-1',
      source: {
        kind: 'git',
        repository: 'https://git.company.local/team/app.git',
        commitSha,
        credentialRef: 'team-app-readonly',
      },
    });
  });

  it('reports the stable code of a refused git delivery to every client', async () => {
    for (const client of CLIENTS) {
      await expect(runAgentTool('delivery_create', {
        workspaceId: 'ws-1',
        config: { image: 'demo' },
        source: {
          kind: 'git',
          repository: 'https://git.evil.local/team/app.git',
          commitSha: 'abcdef0123456789abcdef0123456789abcdef01',
        },
      }, options(client))).rejects.toMatchObject({
        code: 'git_repository_not_allowed',
        status: 403,
        message: 'repository is not on the git runner allowlist',
      });
    }
  });

  it('exposes identical environment schemas and redaction for all clients', async () => {
    for (const client of CLIENTS) {
      const status = await runAgentTool('environment_status', { id: 'env-1' }, options(client));
      expect(status.id).toBe('env-1');
      expect(status.credential).toBe('[REDACTED]');

      expect((await runAgentTool('environment_restart', { id: 'env-1' }, options(client))).status).toBe('ready');
      expect((await runAgentTool('environment_stop', { id: 'env-1' }, options(client))).status).toBe('stopped');
      expect((await runAgentTool('environment_start', { id: 'env-1' }, options(client))).status).toBe('ready');
      expect((await runAgentTool('environment_logs', { id: 'env-1' }, options(client))).lines).toEqual(['log line']);
    }
  });

  it('returns only visible environments and access status through environment_access_get', async () => {
    for (const client of CLIENTS) {
      const result = await runAgentTool('environment_access_get', {}, options(client));
      expect(Array.isArray(result.environments)).toBe(true);
      expect(result.environments.length).toBe(2);
      expect(result.environments[0].id).toBe('env-1');
      expect(result.environments[0].access).toBe('granted');
      expect(result.environments[1].id).toBe('env-2');
    }
    expect(requests.filter((request) => request.url === '/api/access/environments')).toHaveLength(CLIENTS.length);
  });

  it('submits public exposure requests through environment_access_request', async () => {
    for (const client of CLIENTS) {
      const result = await runAgentTool('environment_access_request', {
        id: 'env-1', publicHost: 'uat-env1.example.com',
      }, options(client));
      expect(result.id).toBe('exp-1');
      expect(result.status).toBe('pending');
    }
    const requestCalls = requests.filter((request) => request.url === '/api/application-environments/env-1/public-exposure/request');
    expect(requestCalls.length).toBe(CLIENTS.length);
    expect(requestCalls.every((request) => request.method === 'POST')).toBe(true);
    expect(requestCalls.every((request) => (request.body as Record<string, unknown>).publicHost === 'uat-env1.example.com')).toBe(true);
  });

  it('rejects unknown clients', async () => {
    await expect(runAgentTool('environment_status', { id: 'env-1' }, options('unknown-client')))
      .rejects.toMatchObject({ code: 'invalid_client' });
  });

  it('supports MCP initialize, tools/list and tools/call for new tools', async () => {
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
      mcp!.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params }) }\n`);
    });

    const initialized = await call(1, 'initialize', {
      protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'adapter-test', version: '1.0.0' },
    });
    expect(initialized.result).toMatchObject({ protocolVersion: expect.any(String) });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const listed = await call(2, 'tools/list', {});
    expect((listed.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name)).toEqual(EXPECTED_TOOLS);

    const status = await call(3, 'tools/call', {
      name: 'environment_status', arguments: { id: 'env-1' },
    });
    expect(JSON.stringify(status.result)).toContain('env-1');
  });
});
