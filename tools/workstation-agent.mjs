#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, readlink, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, normalize, relative, resolve, sep } from 'node:path';
import {
  AGENT_PROTOCOL_VERSION,
  BUILD_CONTEXT_MAX_BYTES,
  BUILD_LOG_MAX_BYTES,
  BUILD_TIMEOUT_MS,
  normalizeAgentClientType,
} from './agent-protocol.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key || !key.startsWith('--') || typeof value === 'undefined') continue;
    args[key.slice(2)] = value;
    i += 1;
  }
  return args;
}

async function sendHeartbeat(endpoint, environmentId, token, meta = {}) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      environmentId,
      token,
      ...(meta.ipAddress ? { ipAddress: meta.ipAddress } : {}),
      ...(meta.clientType ? { clientType: meta.clientType } : {}),
      ...(meta.userAgent ? { userAgent: meta.userAgent } : {}),
      protocolVersion: AGENT_PROTOCOL_VERSION,
      capabilities: ['image.push', 'image.build', 'docker.inventory'],
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success === false) {
    throw new Error(payload?.error || `HTTP ${response.status}`);
  }
  return payload;
}

function deriveWsEndpoint(endpoint, override) {
  if (override) return override;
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

function runCommand(command, args, { stdin, timeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: process.env });
    let output = '';
    let killed = false;
    const timer = timeoutMs ? setTimeout(() => {
      killed = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    }, timeoutMs) : null;
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (killed) {
        reject(new Error(`${command} ${args.join(' ')} timed out after ${timeoutMs}ms`));
        return;
      }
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
  return lower.includes('timeout') || lower.includes('timed out') || lower.includes('connection reset')
    || lower.includes('temporarily unavailable') || lower.includes('tls handshake timeout')
    || lower.includes('eof') || lower.includes('network');
}

async function executePushTask(operation, runCommandFn) {
  const task = operation.request;
  const logs = [];
  const maxAttempts = Number.isFinite(Number(operation.maxAttempts)) && Number(operation.maxAttempts) > 0
    ? Math.floor(Number(operation.maxAttempts))
    : 3;
  const targetRegistry = String(task.targetImage || '').split('/')[0];
  if (!task.sourceImage || !task.targetImage) {
    throw new Error('image.push requires sourceImage/targetImage');
  }

  logs.push(`inspect ${task.sourceImage}`);
  await runCommandFn('docker', ['image', 'inspect', task.sourceImage]);
  logs.push(`tag ${task.sourceImage} -> ${task.targetImage}`);
  await runCommandFn('docker', ['tag', task.sourceImage, task.targetImage]);

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    logs.push(`push attempt ${attempt}/${maxAttempts}: ${task.targetImage}`);
    try {
      const output = await runCommandFn('docker', ['push', task.targetImage]);
      if (output) logs.push(output);
      return logs;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      lastError = new Error(message);
      logs.push(`push failed: ${message}`);
      if (attempt >= maxAttempts || !isRetryablePushError(message)) throw lastError;
      await sleep(attempt * 1000);
    }
  }
  throw lastError || new Error('docker push failed');
}

const SECRET_KEY_PATTERN = '\\w*(?:password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth)\\w*';

function redactBuildLogs(output) {
  let redacted = String(output || '');

  redacted = redacted.replace(
    new RegExp(`"(${SECRET_KEY_PATTERN})"\\s*:\\s*"[^"]+"`, 'gi'),
    '"$1": "[REDACTED]"'
  );

  redacted = redacted.replace(
    new RegExp(`\\b(${SECRET_KEY_PATTERN})\\s*[=:]\\s*["']([^"']+)["']`, 'gi'),
    '$1=[REDACTED]'
  );

  redacted = redacted.replace(
    new RegExp(`\\b(${SECRET_KEY_PATTERN})\\s*[=:]\\s*[^\\s"]+`, 'gi'),
    '$1=[REDACTED]'
  );

  redacted = redacted.replace(/(https?:\/\/)[^:]+:[^@]+@/gi, '$1[REDACTED]@');
  return redacted;
}

function truncateLogs(output) {
  const text = String(output || '');
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= BUILD_LOG_MAX_BYTES) return text;
  const slice = buffer.slice(-BUILD_LOG_MAX_BYTES);
  let offset = 0;
  while (offset < slice.length && (slice[offset] & 0b11000000) === 0b10000000) {
    offset += 1;
  }
  return slice.slice(offset).toString('utf8');
}

function ensureContained(rootPath, targetPath, label) {
  const prefix = rootPath.endsWith(sep) ? rootPath : rootPath + sep;
  if (!targetPath.startsWith(prefix) && targetPath !== rootPath) {
    throw new Error(`${label} outside workspace: ${targetPath}`);
  }
}

async function resolveBuildContext(workspaceRoot, dockerfile) {
  if (isAbsolute(dockerfile)) {
    throw new Error('dockerfile path must be relative');
  }
  const rootReal = await realpath(workspaceRoot);
  if (rootReal === sep) {
    throw new Error('workspace root cannot be filesystem root');
  }
  const dockerfilePath = resolve(rootReal, dockerfile);
  const normalizedRelative = normalize(relative(rootReal, dockerfilePath));
  if (normalizedRelative.startsWith(`..${sep}`) || normalizedRelative === '..') {
    throw new Error('dockerfile escapes workspace');
  }
  let dockerfileReal;
  try {
    dockerfileReal = await realpath(dockerfilePath);
  } catch (error) {
    throw new Error(`dockerfile not found: ${dockerfile}`);
  }
  ensureContained(rootReal, dockerfileReal, 'dockerfile');
  const stat = await lstat(dockerfilePath);
  if (stat.isSymbolicLink()) {
    throw new Error('dockerfile must not be a symlink');
  }
  return { rootReal, dockerfileReal };
}

async function measureAndDigestContext(rootReal) {
  let size = 0;
  const hash = createHash('sha256');
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    const sorted = entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
      const fullPath = resolve(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const linkTarget = await readlink(fullPath);
        const resolved = resolve(dir, linkTarget);
        const targetReal = await realpath(resolved).catch(() => resolved);
        ensureContained(rootReal, targetReal, 'symlink');
        continue;
      }
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (entry.isFile()) {
        const info = await lstat(fullPath);
        size += info.size;
        if (size > BUILD_CONTEXT_MAX_BYTES) {
          throw new Error('build context exceeds 200 MiB');
        }
        const rel = relative(rootReal, fullPath);
        hash.update(rel);
        hash.update(await readFile(fullPath));
      }
    }
  }
  await walk(rootReal);
  return { size, digest: hash.digest('hex') };
}

export async function executeBuildOperation(operation, runCommandFn = runCommand) {
  const task = operation.request || {};
  const workspaceRoot = String(task.workspaceRoot || '');
  const dockerfile = String(task.dockerfile || '');
  const tag = String(task.tag || '');
  const target = task.target ? String(task.target) : undefined;
  const sourceRevision = task.sourceRevision ? String(task.sourceRevision) : '';

  if (!workspaceRoot) throw new Error('image.build requires workspaceRoot');
  if (!dockerfile) throw new Error('image.build requires dockerfile');
  if (!tag) throw new Error('image.build requires tag');

  const { rootReal, dockerfileReal } = await resolveBuildContext(workspaceRoot, dockerfile);
  const { digest: contextDigest } = await measureAndDigestContext(rootReal);

  const args = ['build', '--file', dockerfileReal, '--tag', tag];
  if (target) args.push('--target', target);
  args.push(rootReal);

  const output = await runCommandFn('docker', args, { timeoutMs: BUILD_TIMEOUT_MS });
  const logs = truncateLogs(redactBuildLogs(output));

  return {
    sourceImage: tag,
    contextDigest,
    sourceRevision,
    dockerfile: dockerfileReal,
    builtAt: new Date().toISOString(),
    logs: logs ? logs.split('\n') : [],
  };
}

function environmentKeys(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry).split('=')[0]).filter(Boolean);
  }
  if (value && typeof value === 'object') return Object.keys(value);
  return [];
}

function sanitizeContainer(container) {
  const config = container.Config || {};
  return {
    id: container.Id || container.ID || '',
    name: String(container.Name || container.Names || '').replace(/^\//, ''),
    image: config.Image || container.Image || '',
    status: container.State?.Status || container.State || '',
    composeProject: config.Labels?.['com.docker.compose.project'] || '',
    envKeys: environmentKeys(config.Env),
    ports: container.NetworkSettings?.Ports || {},
    mounts: (container.Mounts || []).map((mount) => ({
      type: mount.Type,
      name: mount.Name,
      source: mount.Source,
      destination: mount.Destination,
      mode: mount.Mode,
    })),
  };
}

function sanitizeComposeConfig(config) {
  const services = {};
  for (const [name, service] of Object.entries(config.services || {})) {
    services[name] = {
      image: service.image || '',
      ports: service.ports || [],
      dependsOn: service.depends_on || [],
      environment: environmentKeys(service.environment),
      volumes: service.volumes || [],
    };
  }
  return { services };
}

export async function executeDockerInventory(runCommandFn = runCommand, reference = '') {
  const warnings = [];
  const containerOutput = await runCommandFn('docker', ['ps', '--all', '--no-trunc', '--format', '{{json .}}']);
  const containerRows = containerOutput.split('\n').map((line) => line.trim()).filter(Boolean)
    .map((line) => JSON.parse(line));
  const containers = [];
  for (const row of containerRows) {
    const id = String(row.Id || row.ID || '');
    if (!id) continue;
    const inspected = JSON.parse(await runCommandFn('docker', ['inspect', id]));
    if (Array.isArray(inspected) && inspected[0]) {
      const container = sanitizeContainer(inspected[0]);
      if (!reference || container.composeProject === reference || container.name === reference) {
        containers.push(container);
      }
    }
  }

  const composeProjects = [];
  try {
    const output = await runCommandFn('docker', ['compose', 'ls', '--all', '--format', 'json']);
    const projects = JSON.parse(output || '[]');
    for (const project of (Array.isArray(projects) ? projects : []).filter((project) => !reference || project.Name === reference)) {
      const configFiles = String(project.ConfigFiles || '').split(',').filter(Boolean);
      let config = { services: {} };
      if (configFiles[0]) {
        try {
          const rawConfig = await runCommandFn(
            'docker', ['compose', '-f', configFiles[0], 'config', '--format', 'json']
          );
          config = sanitizeComposeConfig(JSON.parse(rawConfig));
        } catch (error) {
          warnings.push(`Compose 配置读取失败 ${project.Name || 'unknown'}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      composeProjects.push({
        name: project.Name || '',
        configFiles,
        config,
      });
    }
  } catch (error) {
    warnings.push(`Compose 项目读取失败: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { containers, composeProjects, warnings };
}

async function executeAssignedOperation(operation, runCommandFn = runCommand) {
  if (operation.operationType === 'image.push') {
    return { logs: await executePushTask(operation, runCommandFn) };
  }
  if (operation.operationType === 'image.build') {
    return executeBuildOperation(operation, runCommandFn);
  }
  if (operation.operationType === 'docker.inventory') {
    return { inventory: await executeDockerInventory(runCommandFn, String(operation.request.reference || '')) };
  }
  throw new Error(`Unsupported operation type: ${operation.operationType}`);
}

export function createOperationProcessor({ execute = executeAssignedOperation, send }) {
  const executions = new Map();
  let activeOperationId = null;

  async function handle(operation) {
    if (activeOperationId && activeOperationId !== operation.operationId) {
      send({
        type: 'operation_ack',
        operationId: operation.operationId,
        commandId: operation.commandId,
        accepted: false,
        error: 'agent busy: another operation is still running',
      });
      return;
    }

    const cached = executions.get(operation.operationId);
    if (cached?.message) {
      send(cached.message);
      return;
    }
    if (cached?.promise) {
      await cached.promise;
      return;
    }

    activeOperationId = operation.operationId;
    const entry = { promise: null, message: null };
    executions.set(operation.operationId, entry);
    if (executions.size > 100) executions.delete(executions.keys().next().value);
    send({
      type: 'operation_ack',
      operationId: operation.operationId,
      commandId: operation.commandId,
      accepted: true,
    });
    entry.promise = (async () => {
      try {
        send({
          type: 'operation_progress',
          operationId: operation.operationId,
          commandId: operation.commandId,
          detail: 'running',
        });
        const result = await execute(operation);
        entry.message = {
          type: 'operation_result',
          operationId: operation.operationId,
          commandId: operation.commandId,
          requestHash: operation.requestHash,
          ok: true,
          result,
        };
      } catch (error) {
        entry.message = {
          type: 'operation_result',
          operationId: operation.operationId,
          commandId: operation.commandId,
          requestHash: operation.requestHash,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      try {
        send(entry.message);
      } catch {
        return;
      }
    })();
    try {
      await entry.promise;
    } finally {
      if (activeOperationId === operation.operationId) activeOperationId = null;
    }
  }

  return { handle };
}

async function runHttpLoop({ endpoint, environmentId, token, intervalMs, stoppedRef, agentType, ipAddress }) {
  const userAgent = `workstation-agent/${agentType || 'unknown'}`;
  const tick = async () => {
    if (stoppedRef.value) return;
    try {
      await sendHeartbeat(endpoint, environmentId, token, { ipAddress, clientType: agentType, userAgent });
      console.log(`[agent][http] heartbeat sent at ${new Date().toISOString()} env=${environmentId}`);
    } catch (error) {
      console.error(`[agent][http] heartbeat failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  await tick();
  const timer = setInterval(() => { void tick(); }, intervalMs);
  return () => clearInterval(timer);
}

function loadWebSocketClass() {
  if (globalThis.WebSocket) return globalThis.WebSocket;
  const serverRequire = createRequire(resolve(process.cwd(), 'server', 'package.json'));
  return serverRequire('ws');
}

export async function runWebSocketLoop({
  wsEndpoint,
  environmentId,
  token,
  intervalMs,
  stoppedRef,
  agentType,
  ipAddress,
  maxFailures = 0,
  sleepFn = sleep,
  WebSocketImpl,
}) {
  const WebSocketClass = WebSocketImpl || loadWebSocketClass();
  let backoffMs = 1000;
  let failures = 0;
  let currentSocket = null;
  const processor = createOperationProcessor({
    send: (message) => {
      if (!currentSocket || currentSocket.readyState !== currentSocket.OPEN) throw new Error('disconnected');
      currentSocket.send(JSON.stringify(message));
    },
  });

  while (!stoppedRef.value) {
    let ws;
    try {
      ws = new WebSocketClass(wsEndpoint);
      currentSocket = ws;
      await new Promise((resolve, reject) => {
        const onOpen = () => { ws.removeEventListener('error', onError); resolve(); };
        const onError = (event) => {
          ws.removeEventListener('open', onOpen);
          reject(event?.error || new Error('WebSocket connect error'));
        };
        ws.addEventListener('open', onOpen, { once: true });
        ws.addEventListener('error', onError, { once: true });
      });

      ws.send(JSON.stringify({
        type: 'agent_auth',
        environmentId,
        token,
        protocolVersion: AGENT_PROTOCOL_VERSION,
        clientType: normalizeAgentClientType(agentType),
        capabilities: ['image.push', 'image.build', 'docker.inventory'],
        ipAddress,
        userAgent: `workstation-agent/${agentType || 'unknown'}`,
      }));

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('agent_auth timeout')), 5000);
        const onMessage = (event) => {
          try {
            const payload = JSON.parse(String(event.data || '{}'));
            if (payload.type !== 'agent_auth_result') return;
            clearTimeout(timer);
            ws.removeEventListener('message', onMessage);
            if (payload.ok) resolve(payload);
            else reject(new Error(payload.error || 'agent auth failed'));
          } catch (error) {
            clearTimeout(timer);
            ws.removeEventListener('message', onMessage);
            reject(error instanceof Error ? error : new Error('invalid auth response'));
          }
        };
        ws.addEventListener('message', onMessage);
      });

      const onTaskMessage = (event) => {
        try {
          const payload = JSON.parse(String(event.data || '{}'));
          if (payload.type === 'operation_assigned') void processor.handle(payload);
        } catch {
          return;
        }
      };
      ws.addEventListener('message', onTaskMessage);
      failures = 0;
      backoffMs = 1000;
      console.log(`[agent][ws] connected env=${environmentId} endpoint=${wsEndpoint}`);
      while (!stoppedRef.value && ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'agent_ping', ipAddress }));
        await sleepFn(intervalMs);
      }
    } catch (error) {
      failures += 1;
      console.error(`[agent][ws] connection failed: ${error instanceof Error ? error.message : String(error)} retry=${backoffMs}ms`);
      if (maxFailures > 0 && failures >= maxFailures) return;
      await sleepFn(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 10000);
    } finally {
      try { ws?.close(); } catch { /* ignore close failure */ }
      if (currentSocket === ws) currentSocket = null;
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
  const agentType = normalizeAgentClientType(args['agent-type'] || 'generic');
  const ipAddress = args['ip-address'];

  if (!endpoint || !environmentId || !token) {
    console.error('Missing required args: --endpoint --environment-id --token [--interval 60]');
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
    console.error('Failed to derive --ws-endpoint; pass --ws-endpoint');
    process.exit(1);
  }

  const intervalMs = Math.floor(interval * 1000);
  const stoppedRef = { value: false };
  let stopHttpLoop = null;
  const shutdown = () => {
    stoppedRef.value = true;
    if (stopHttpLoop) stopHttpLoop();
    process.exitCode = 0;
    console.log('[agent] stopped');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  if (transport === 'http') {
    stopHttpLoop = await runHttpLoop({ endpoint, environmentId, token, intervalMs, stoppedRef, agentType, ipAddress });
    return;
  }
  if (transport === 'ws') {
    await runWebSocketLoop({ wsEndpoint, environmentId, token, intervalMs, stoppedRef, agentType, ipAddress });
    return;
  }

  await runWebSocketLoop({
    wsEndpoint, environmentId, token, intervalMs, stoppedRef, agentType, ipAddress, maxFailures: 5,
  });
  if (!stoppedRef.value) {
    stopHttpLoop = await runHttpLoop({ endpoint, environmentId, token, intervalMs, stoppedRef, agentType, ipAddress });
  }
}

if (process.env.NODE_ENV !== 'test' && process.argv[1]?.endsWith('workstation-agent.mjs')) void main();
