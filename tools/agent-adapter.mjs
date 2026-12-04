#!/usr/bin/env node

import { AgentToolError, AGENT_CLIENTS, callApi, toolDefinitions } from './agent-contracts.mjs';

export { toolDefinitions } from './agent-contracts.mjs';

function normalizeOptions(options) {
  const baseUrl = options.baseUrl || process.env.TEAMWORK_API_BASE_URL || 'http://127.0.0.1:3001/api';
  const token = options.token || process.env.TEAMWORK_ACCESS_TOKEN || '';
  if (!token) throw new AgentToolError('TEAMWORK_ACCESS_TOKEN is required', { code: 'unauthorized', status: 401 });
  return {
    baseUrl,
    token,
    timeoutMs: Number(options.timeoutMs || 5000),
    pollIntervalMs: Number(options.pollIntervalMs || 250),
  };
}

function assertClient(client) {
  if (!AGENT_CLIENTS.includes(client)) {
    throw new AgentToolError(`Unsupported agent client: ${client}`, { code: 'invalid_client' });
  }
}

async function waitForMigration(options, id, apply, initial = {}) {
  const deadline = Date.now() + options.timeoutMs;
  while (Date.now() <= deadline) {
    const current = await callApi({ ...options, path: `/api/migrations/${id}` });
    const terminal = apply
      ? ['awaiting_cutover', 'completed', 'failed', 'cancelled', 'blocked'].includes(current.status)
      : current.status !== 'running';
    if (terminal) return { ...initial, ...current };
    await new Promise((resolve) => setTimeout(resolve, options.pollIntervalMs));
  }
  throw new AgentToolError('Migration status polling timed out', { code: 'recovery_pending', status: 202 });
}

export async function runAgentTool(toolName, input = {}, rawOptions = {}) {
  assertClient(rawOptions.client || 'generic');
  if (!toolDefinitions.some((tool) => tool.name === toolName)) {
    throw new AgentToolError(`Unsupported tool: ${toolName}`, { code: 'invalid_tool' });
  }
  const options = normalizeOptions(rawOptions);
  switch (toolName) {
    case 'migration_inventory': {
      const created = await callApi({ ...options, method: 'POST', path: '/api/migrations', body: input });
      return created.status === 'running' ? waitForMigration(options, created.id, false, created) : created;
    }
    case 'migration_plan':
      return callApi({ ...options, path: `/api/migrations/${input.id}` });
    case 'migration_validate':
      return callApi({ ...options, method: 'POST', path: `/api/migrations/${input.id}/plan/confirm`, body: {} });
    case 'image_push_request':
      return callApi({
        ...options,
        method: 'POST',
        path: '/api/images/push-requests',
        body: { ...input, reason: input.reason || `Submitted by ${rawOptions.client || 'generic'}` },
      });
    case 'deployment_apply': {
      const started = await callApi({ ...options, method: 'POST', path: `/api/migrations/${input.id}/start`, body: {} });
      return waitForMigration(options, started.id, true, started);
    }
    case 'migration_status':
      return callApi({ ...options, path: `/api/migrations/${input.id}` });
    case 'migration_retry':
      return callApi({ ...options, method: 'POST', path: `/api/migrations/${input.id}/retry`, body: {} });
    case 'migration_rollback':
      return callApi({ ...options, method: 'POST', path: `/api/migrations/${input.id}/rollback`, body: {} });
    default:
      throw new AgentToolError(`Unsupported tool: ${toolName}`, { code: 'invalid_tool' });
  }
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (!argv[index].startsWith('--')) continue;
    args[argv[index].slice(2)] = argv[index + 1];
    index += 1;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const input = args.input ? JSON.parse(args.input) : {};
  const result = await runAgentTool(args.tool, input, {
    client: args.client || 'generic',
    baseUrl: args['api-base'],
    token: args.token,
  });
  console.log(JSON.stringify(result, null, 2));
}

if (process.env.NODE_ENV !== 'test' && process.argv[1]?.endsWith('agent-adapter.mjs')) {
  main().catch((error) => {
    console.error(JSON.stringify({
      code: error.code || 'adapter_error',
      message: error.message,
      status: error.status || 500,
      details: error.details,
    }));
    process.exitCode = 1;
  });
}
