#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { runAgentTool, toolDefinitions } from './agent-adapter.mjs';

const idOnly = { id: z.string().min(1) };
const inputShapes = {
  migration_inventory: {
    name: z.string().optional(),
    projectId: z.string().min(1),
    environmentId: z.string().min(1),
    namespace: z.string().min(1),
    sourceReference: z.string().min(1),
  },
  migration_plan: idOnly,
  migration_validate: idOnly,
  image_push_request: {
    sourceImage: z.string().min(1),
    targetProject: z.string().min(1),
    targetName: z.string().min(1),
    targetTag: z.string().min(1),
    environmentId: z.string().min(1),
    reason: z.string().optional(),
  },
  deployment_apply: idOnly,
  migration_status: idOnly,
  migration_retry: idOnly,
  migration_rollback: idOnly,
  workspace_register: {
    projectId: z.string().min(1),
    environmentId: z.string().min(1),
    name: z.string().min(1),
    rootReference: z.string().min(1),
    defaultDockerfile: z.string().optional(),
  },
  delivery_create: {
    workspaceId: z.string().min(1),
    config: z.record(z.any()),
    tag: z.string().optional(),
    source: z.object({
      kind: z.literal('git'),
      repository: z.string().min(1),
      commitSha: z.string().regex(/^[0-9a-f]{40}$/, 'commitSha must be a full 40-character git commit SHA'),
      // A store name the runner resolves locally; never a credential value.
      credentialRef: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).optional(),
      dockerfile: z.string().min(1).optional(),
      target: z.string().min(1).optional(),
    }).optional(),
  },
  delivery_status: idOnly,
  delivery_cancel: idOnly,
  delivery_retry: idOnly,
  delivery_rollback: idOnly,
  environment_status: idOnly,
  environment_restart: idOnly,
  environment_stop: idOnly,
  environment_start: idOnly,
  environment_logs: idOnly,
  environment_access_get: {},
  environment_access_request: {
    id: z.string().min(1),
    publicHost: z.string().min(1),
  },
};

export function createTeamworkMcpServer() {
  const server = new McpServer({ name: 'teamwork-agent-adapter', version: '1.0.0' });
  for (const definition of toolDefinitions) {
    server.registerTool(
      definition.name,
      {
        title: definition.name,
        description: definition.description,
        inputSchema: inputShapes[definition.name],
      },
      async (args) => {
        try {
          const result = await runAgentTool(definition.name, args, {
            client: process.env.TEAMWORK_AGENT_CLIENT || 'generic',
            timeoutMs: Number(process.env.TEAMWORK_TOOL_TIMEOUT_MS || 5000),
            pollIntervalMs: Number(process.env.TEAMWORK_TOOL_POLL_INTERVAL_MS || 250),
          });
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
          };
        } catch (error) {
          return {
            isError: true,
            content: [{
              type: 'text',
              text: JSON.stringify({
                code: error.code || 'adapter_error',
                message: error.message,
                status: error.status || 500,
              }),
            }],
          };
        }
      }
    );
  }
  return server;
}

async function main() {
  const server = createTeamworkMcpServer();
  await server.connect(new StdioServerTransport());
}

if (process.env.NODE_ENV !== 'test' && process.argv[1]?.endsWith('mcp-server.mjs')) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
