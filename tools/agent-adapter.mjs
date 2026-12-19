#!/usr/bin/env node

import { AgentToolError, AGENT_CLIENTS, callApi, toolDefinitions } from './agent-contracts.mjs';

export { toolDefinitions } from './agent-contracts.mjs';

function normalizeOptions(options) {
  const baseUrl = options.baseUrl || process.env.TEAMWORK_API_BASE_URL || 'http://127.0.0.1:3001/api';
  // Agent access keys (AK/SK) sign each request; the legacy bearer token is
  // the transitional path and still works.
  const accessKeyId = options.accessKeyId || process.env.TEAMWORK_ACCESS_KEY_ID || '';
  const secretKey = options.secretKey || process.env.TEAMWORK_SECRET_KEY || '';
  const token = options.token || process.env.TEAMWORK_ACCESS_TOKEN || '';
  if (!accessKeyId && !secretKey && !token) {
    throw new AgentToolError('TEAMWORK_ACCESS_KEY_ID and TEAMWORK_SECRET_KEY (or TEAMWORK_ACCESS_TOKEN) are required', { code: 'unauthorized', status: 401 });
  }
  if (Boolean(accessKeyId) !== Boolean(secretKey)) {
    throw new AgentToolError('TEAMWORK_ACCESS_KEY_ID and TEAMWORK_SECRET_KEY must be provided together', { code: 'unauthorized', status: 401 });
  }
  return {
    baseUrl,
    token,
    ...(accessKeyId ? { accessKeyId, secretKey } : {}),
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
    case 'workspace_register':
      return callApi({
        ...options,
        method: 'POST',
        path: '/api/workspaces/register',
        body: {
          projectId: input.projectId,
          environmentId: input.environmentId,
          name: input.name,
          rootReference: input.rootReference,
          defaultDockerfile: input.defaultDockerfile,
        },
      });
    case 'delivery_create':
      return callApi({
        ...options,
        method: 'POST',
        path: '/api/deliveries',
        body: {
          workspaceId: input.workspaceId,
          config: input.config,
          tag: input.tag,
          // Optional pinned-git source; workspace deliveries stay unchanged.
          ...(input.source !== undefined ? { source: input.source } : {}),
        },
      });
    case 'delivery_status':
      return callApi({ ...options, path: `/api/deliveries/${input.id}` });
    case 'delivery_cancel':
      return callApi({ ...options, method: 'POST', path: `/api/deliveries/${input.id}/cancel`, body: {} });
    case 'delivery_retry':
      return callApi({ ...options, method: 'POST', path: `/api/deliveries/${input.id}/retry`, body: {} });
    case 'delivery_rollback':
      return callApi({ ...options, method: 'POST', path: `/api/deliveries/${input.id}/rollback`, body: {} });
    case 'environment_status':
      return callApi({ ...options, path: `/api/application-environments/${input.id}` });
    case 'environment_restart':
      return callApi({ ...options, method: 'POST', path: `/api/application-environments/${input.id}/restart`, body: {} });
    case 'environment_stop':
      return callApi({ ...options, method: 'POST', path: `/api/application-environments/${input.id}/stop`, body: {} });
    case 'environment_start':
      return callApi({ ...options, method: 'POST', path: `/api/application-environments/${input.id}/start`, body: {} });
    case 'environment_logs':
      return callApi({ ...options, path: `/api/application-environments/${input.id}/logs` });
    case 'environment_access_get':
      return callApi({ ...options, path: '/api/access/environments' });
    case 'environment_access_request':
      return callApi({
        ...options,
        method: 'POST',
        path: `/api/application-environments/${input.id}/public-exposure/request`,
        body: { publicHost: input.publicHost },
      });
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
    accessKeyId: args['access-key-id'],
    secretKey: args['secret-key'],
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
