#!/usr/bin/env node

/**
 * Workstation heartbeat + image push agent prototype.
 * Usage:
 * node tools/workstation-agent.mjs --endpoint "http://host/api/environments/heartbeat" --environment-id "env-id" --token "token" --interval 60
 * Optional:
 *   --transport auto|ws|http   (default auto)
 *   --ws-endpoint ws://host:3001
 *   --agent-type claude-code|codex|kimi|codebuddy|custom
 *   --ip-address 10.x.x.x
 */
import { spawn } from 'node:child_process';

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key || !key.startsWith('--') || typeof value === 'undefined') {
      continue;
    }
    args[key.slice(2)] = value;
    i += 1;
  }
  return args;
}

async function sendHeartbeat(endpoint, environmentId, token, meta = {}) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      environmentId,
      token,
      ...(meta.ipAddress ? { ipAddress: meta.ipAddress } : {}),
      ...(meta.clientType ? { clientType: meta.clientType } : {}),
      ...(meta.userAgent ? { userAgent: meta.userAgent } : {}),
    }),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success === false) {
    const message = payload?.error || `HTTP ${response.status}`;
    throw new Error(message);
  }

  return payload;
}

function deriveWsEndpoint(endpoint, override) {
  if (override) {
    return override;
  }
  try {
    const parsed = new URL(endpoint);
    const protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCommand(command, args, { stdin } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: process.env,
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.on('error', (error) => {
      reject(error);
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve(output.trim());
        return;
      }
      reject(new Error(`${command} ${args.join(' ')} exited with code ${code}: ${output.trim()}`));
    });
    if (stdin) {
      child.stdin.write(stdin);
      child.stdin.end();
    }
  });
}

function isRetryablePushError(message) {
  const lower = String(message || '').toLowerCase();
  return (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('connection reset') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('tls handshake timeout') ||
    lower.includes('eof') ||
    lower.includes('network')
  );
}

async function executePushTask(task) {
  const logs = [];
  const maxAttempts = Number.isFinite(Number(task.maxAttempts)) && Number(task.maxAttempts) > 0
    ? Math.floor(Number(task.maxAttempts))
    : 3;
  const targetRegistry = String(task.targetImage || '').split('/')[0];

  if (!task.sourceImage || !task.targetImage) {
    throw new Error('agent_push_task missing sourceImage/targetImage');
  }

  logs.push(`inspect ${task.sourceImage}`);
  await runCommand('docker', ['image', 'inspect', task.sourceImage]);
  logs.push(`tag ${task.sourceImage} -> ${task.targetImage}`);
  await runCommand('docker', ['tag', task.sourceImage, task.targetImage]);

  if (task.harborUsername && task.harborPassword && targetRegistry) {
    logs.push(`docker login ${targetRegistry} -u ${task.harborUsername}`);
    await runCommand(
      'docker',
      ['login', targetRegistry, '-u', task.harborUsername, '--password-stdin'],
      { stdin: task.harborPassword }
    );
  }

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    logs.push(`push attempt ${attempt}/${maxAttempts}: ${task.targetImage}`);
    try {
      const output = await runCommand('docker', ['push', task.targetImage]);
      if (output) {
        logs.push(output);
      }
      return logs;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      lastError = new Error(message);
      logs.push(`push failed: ${message}`);
      if (attempt >= maxAttempts || !isRetryablePushError(message)) {
        throw lastError;
      }
      await sleep(attempt * 1000);
    }
  }

  throw lastError || new Error('docker push failed');
}

async function runHttpLoop({ endpoint, environmentId, token, intervalMs, stoppedRef, agentType, ipAddress }) {
  const userAgent = `workstation-agent/${agentType || 'unknown'}`;
  const tick = async () => {
    if (stoppedRef.value) return;
    try {
      await sendHeartbeat(endpoint, environmentId, token, {
        ipAddress,
        clientType: agentType,
        userAgent,
      });
      console.log(
        `[agent][http] heartbeat sent at ${new Date().toISOString()} env=${environmentId}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `[agent][http] heartbeat failed at ${new Date().toISOString()} error=${message}`
      );
    }
  };

  await tick();
  const timer = setInterval(() => {
    void tick();
  }, intervalMs);

  return () => clearInterval(timer);
}

async function runWebSocketLoop({
  wsEndpoint,
  environmentId,
  token,
  intervalMs,
  stoppedRef,
  agentType,
  ipAddress,
}) {
  if (typeof WebSocket === 'undefined') {
    throw new Error('Current Node runtime does not provide WebSocket client support');
  }

  let backoffMs = 1000;
  let activePushTask = false;
  while (!stoppedRef.value) {
    let ws;
    try {
      ws = new WebSocket(wsEndpoint);
      await new Promise((resolve, reject) => {
        const onOpen = () => {
          ws.removeEventListener('error', onError);
          resolve();
        };
        const onError = (event) => {
          ws.removeEventListener('open', onOpen);
          reject(event?.error || new Error('WebSocket connect error'));
        };
        ws.addEventListener('open', onOpen, { once: true });
        ws.addEventListener('error', onError, { once: true });
      });

      ws.send(
        JSON.stringify({
          type: 'agent_auth',
          environmentId,
          token,
          clientType: agentType,
          ipAddress,
          userAgent: `workstation-agent/${agentType || 'unknown'}`,
        })
      );

      const authResult = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('agent_auth timeout'));
        }, 5000);

        const onMessage = (event) => {
          try {
            const payload = JSON.parse(String(event.data || '{}'));
            if (payload.type !== 'agent_auth_result') return;
            clearTimeout(timer);
            ws.removeEventListener('message', onMessage);
            if (payload.ok) {
              resolve(payload);
              return;
            }
            reject(new Error(payload.error || 'agent auth failed'));
          } catch (error) {
            clearTimeout(timer);
            ws.removeEventListener('message', onMessage);
            reject(error instanceof Error ? error : new Error('invalid auth response'));
          }
        };
        ws.addEventListener('message', onMessage);
      });

      const onTaskMessage = (event) => {
        let payload = {};
        try {
          payload = JSON.parse(String(event.data || '{}'));
        } catch {
          return;
        }
        if (payload.type !== 'agent_push_task' || !payload.commandId) {
          return;
        }
        if (activePushTask) {
          ws.send(
            JSON.stringify({
              type: 'agent_push_result',
              commandId: payload.commandId,
              ok: false,
              error: 'agent busy: previous push task is still running',
              logs: [],
              timestamp: new Date().toISOString(),
            })
          );
          return;
        }
        activePushTask = true;
        void executePushTask(payload)
          .then((logs) => {
            ws.send(
              JSON.stringify({
                type: 'agent_push_result',
                commandId: payload.commandId,
                ok: true,
                logs,
                timestamp: new Date().toISOString(),
              })
            );
          })
          .catch((error) => {
            const message = error instanceof Error ? error.message : String(error);
            ws.send(
              JSON.stringify({
                type: 'agent_push_result',
                commandId: payload.commandId,
                ok: false,
                error: message,
                logs: [],
                timestamp: new Date().toISOString(),
              })
            );
          })
          .finally(() => {
            activePushTask = false;
          });
      };
      ws.addEventListener('message', onTaskMessage);

      console.log(
        `[agent][ws] connected at ${new Date().toISOString()} env=${environmentId} endpoint=${wsEndpoint} auth=${JSON.stringify(authResult)}`
      );

      backoffMs = 1000;
      while (!stoppedRef.value && ws.readyState === ws.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'agent_ping',
            ipAddress,
          })
        );
        await sleep(intervalMs);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `[agent][ws] connection failed at ${new Date().toISOString()} error=${message} retry=${backoffMs}ms`
      );
      await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 10000);
    } finally {
      try {
        ws?.close();
      } catch {
        // ignore
      }
    }
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const endpoint = args.endpoint;
  const environmentId = args['environment-id'];
  const token = args.token;
  const interval = Number(args.interval || '60');
  const transport = String(args.transport || 'auto').toLowerCase();
  const wsEndpoint = deriveWsEndpoint(endpoint, args['ws-endpoint']);
  const agentType = args['agent-type'] || 'generic';
  const ipAddress = args['ip-address'];

  if (!endpoint || !environmentId || !token) {
    console.error(
      'Missing required args: --endpoint --environment-id --token [--interval 60]'
    );
    process.exit(1);
  }

  if (!Number.isFinite(interval) || interval < 5) {
    console.error('Invalid --interval, must be >= 5 seconds');
    process.exit(1);
  }

  if (!['auto', 'ws', 'http'].includes(transport)) {
    console.error('Invalid --transport, must be one of: auto, ws, http');
    process.exit(1);
  }

  if ((transport === 'ws' || transport === 'auto') && !wsEndpoint) {
    console.error('Failed to derive --ws-endpoint from --endpoint, please pass --ws-endpoint');
    process.exit(1);
  }

  const intervalMs = Math.floor(interval * 1000);
  const stoppedRef = { value: false };
  let stopHttpLoop = null;

  const shutdown = () => {
    stoppedRef.value = true;
    if (stopHttpLoop) {
      stopHttpLoop();
    }
    console.log('[agent] stopped');
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  if (transport === 'http') {
    stopHttpLoop = await runHttpLoop({
      endpoint,
      environmentId,
      token,
      intervalMs,
      stoppedRef,
      agentType,
      ipAddress,
    });
    return;
  }

  if (transport === 'ws') {
    await runWebSocketLoop({
      wsEndpoint,
      environmentId,
      token,
      intervalMs,
      stoppedRef,
      agentType,
      ipAddress,
    });
    return;
  }

  try {
    await runWebSocketLoop({
      wsEndpoint,
      environmentId,
      token,
      intervalMs,
      stoppedRef,
      agentType,
      ipAddress,
    });
  } catch {
    stopHttpLoop = await runHttpLoop({ endpoint, environmentId, token, intervalMs, stoppedRef });
  }
}

void main();
