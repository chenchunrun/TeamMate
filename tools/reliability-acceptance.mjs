#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const serverRequire = createRequire(resolve(process.cwd(), 'server', 'package.json'));
const WebSocket = serverRequire('ws');
const port = 33005;
const apiBase = `http://127.0.0.1:${port}/api`;
const databasePath = resolve(process.cwd(), '.runtime', 'reliability-acceptance.db');
const reportPath = resolve(process.cwd(), '.runtime/reports/reliability-acceptance-latest.json');
const markdownPath = resolve(process.cwd(), '.runtime/reports/reliability-acceptance-latest.md');
const steps = [];
const sockets = [];
let backend;
let adminToken = '';

function logStep(name, status, detail) {
  steps.push({ name, status, detail });
  console.log(`[${status === 'passed' ? 'PASS' : 'FAIL'}] ${name} - ${detail}`);
}

async function api(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Idempotency-Key': `reliability-${Date.now()}-${Math.random()}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  if (!response.ok || !payload.success) throw new Error(payload.error || `${method} ${path} ${response.status}`);
  return payload.data;
}

function waitForBackend(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = async () => {
      if (Date.now() > deadline) {
        reject(new Error('Backend startup timeout'));
        return;
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`);
        if (response.ok) {
          resolve();
          return;
        }
      } catch {
        // Backend is still starting.
      }
      setTimeout(check, 150);
    };
    void check();
  });
}

async function startBackend() {
  backend = spawn('node', ['dist/index.js'], {
    cwd: resolve(process.cwd(), 'server'),
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(port),
      HOST: '127.0.0.1',
      ENABLE_DEMO_USERS: 'true',
      HARBOR_PROVIDER: 'mock',
      K8S_PROVIDER: 'mock',
      IMAGE_PUSH_PROVIDER: 'workstation-agent',
      LIGHTWEIGHT_DELIVERY_MODE: 'true',
      STORE_BACKEND: 'sqlite',
      STORE_DB_FILE: databasePath,
      STORE_STATE_FILE: resolve(process.cwd(), '.runtime', 'reliability-acceptance-store-state.json'),
      API_RATE_LIMIT_MAX: '10000',
      AUTH_LOGIN_RATE_LIMIT_MAX: '10000',
      AUTH_REFRESH_RATE_LIMIT_MAX: '10000',
      AUTH_REGISTER_RATE_LIMIT_MAX: '10000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  backend.stdout.on('data', (chunk) => process.stdout.write(chunk));
  backend.stderr.on('data', (chunk) => process.stderr.write(chunk));
  await waitForBackend();
}

async function stopBackend() {
  if (!backend || backend.killed) return;
  backend.kill('SIGTERM');
  await new Promise((resolve) => backend.once('exit', resolve));
  backend = undefined;
}

function waitMessage(ws, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error('WebSocket message timeout'));
    }, timeoutMs);
    const onMessage = (raw) => {
      try {
        const value = JSON.parse(raw.toString());
        if (!predicate(value)) return;
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(value);
      } catch {
        return;
      }
    };
    ws.on('message', onMessage);
  });
}

async function bindEnvironment(deviceName) {
  const binding = await api('/environments/binding-package', {
    method: 'POST', token: adminToken, body: { deviceName },
  });
  return api('/environments/bind-with-token', {
    method: 'POST',
    body: { token: binding.token, deviceName, ipAddress: '127.0.0.1' },
  });
}

async function connectAgent(environmentId, token, clientType) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  sockets.push(ws);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const result = waitMessage(ws, (value) => value.type === 'agent_auth_result');
  ws.send(JSON.stringify({
    type: 'agent_auth',
    environmentId,
    token,
    protocolVersion: 'teamwork.agent.v1',
    clientType,
    capabilities: ['docker.inventory'],
  }));
  const auth = await result;
  if (!auth.ok) throw new Error(auth.error || 'Agent auth failed');
  return ws;
}

async function writeReport(result, error) {
  await mkdir(dirname(reportPath), { recursive: true });
  const report = {
    generatedAt: new Date().toISOString(),
    result,
    error: error || null,
    total: steps.length,
    failed: steps.filter((step) => step.status === 'failed').length,
    steps,
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  const markdown = [
    '# TeamWork Reliability Acceptance', '',
    `- Generated At: ${report.generatedAt}`,
    `- Result: ${result}`,
    `- Failed: ${report.failed}`, '',
    ...steps.map((step) => `- ${step.status.toUpperCase()}: ${step.name} => ${step.detail}`), '',
  ].join('\n');
  await writeFile(markdownPath, markdown);
}

async function run() {
  await api('/auth/login', {
    method: 'POST', body: { email: 'zhangsan@company.com', password: 'demo123' },
  }).then((login) => { adminToken = login.token; });
  logStep('登录管理员', 'passed', adminToken ? 'ok' : 'missing');

  const environments = [];
  for (const client of ['codex', 'zcode', 'kimi-code']) {
    const bound = await bindEnvironment(`reliability-${client}-${Date.now()}`);
    environments.push({ id: bound.environment.id, token: bound.heartbeat.token, clientType: client });
  }
  const agents = [];
  for (const environment of environments) {
    agents.push(await connectAgent(environment.id, environment.token, environment.clientType));
  }
  logStep('绑定并认证三个 Agent', 'passed', environments.map((item) => item.clientType).join(','));

  const assignmentPromise = waitMessage(agents[1], (value) => value.type === 'operation_assigned');
  const run = await api('/migrations', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'Reliability migration',
      projectId: '1',
      environmentId: environments[1].id,
      namespace: 'production',
      sourceReference: 'reliability-demo',
    },
  });
  const assignment = await assignmentPromise;
  if (assignment.operationType !== 'docker.inventory') throw new Error('Unexpected operation type');
  logStep('按 environmentId 精确派发', 'passed', assignment.operationId);

  agents[1].close();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await stopBackend();
  await startBackend();
  logStep('后端停止并恢复持久化状态', 'passed', assignment.operationId);

  const reconnected = await connectAgent(environments[1].id, environments[1].token, 'zcode');
  const resultPayload = {
    inventory: {
      containers: [{ name: 'reliability-demo', image: 'nginx:1.27', status: 'running', ports: { '80/tcp': {} }, envKeys: [], mounts: [] }],
      composeProjects: [],
      warnings: [],
    },
  };
  reconnected.send(JSON.stringify({
    type: 'operation_result',
    operationId: assignment.operationId,
    commandId: assignment.commandId,
    requestHash: assignment.requestHash,
    ok: true,
    result: resultPayload,
  }));
  let detail;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    detail = await api(`/migrations/${run.id}`, { token: adminToken });
    if (detail.status === 'draft') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (detail.status !== 'draft') throw new Error(`Migration did not recover: ${detail.status}/${detail.currentStage}`);
  logStep('原凭据重连并恢复迁移计划', 'passed', detail.currentStage);

  const duplicate = waitMessage(reconnected, (value) => value.type === 'operation_result_ack');
  reconnected.send(JSON.stringify({
    type: 'operation_result',
    operationId: assignment.operationId,
    commandId: assignment.commandId,
    requestHash: assignment.requestHash,
    ok: true,
    result: resultPayload,
  }));
  if (!(await duplicate).ok) throw new Error('Duplicate result was not idempotent');
  logStep('重复回执幂等处理', 'passed', assignment.operationId);

  const codexReconnected = await connectAgent(environments[0].id, environments[0].token, 'codex');
  const forged = waitMessage(codexReconnected, (value) => value.type === 'operation_result_error');
  codexReconnected.send(JSON.stringify({
    type: 'operation_result',
    operationId: assignment.operationId,
    commandId: assignment.commandId,
    requestHash: assignment.requestHash,
    ok: true,
    result: resultPayload,
  }));
  if (!(await forged).error.includes('environment')) throw new Error('Cross-Agent result was not rejected');
  logStep('跨 Agent 回执拒绝', 'passed', 'environment mismatch');

  await api(`/migrations/${run.id}/cancel`, { method: 'POST', token: adminToken });
  logStep('清理迁移运行单', 'passed', run.id);
}

try {
  await rm(databasePath, { force: true });
  await rm(`${databasePath}-wal`, { force: true });
  await rm(`${databasePath}-shm`, { force: true });
  await startBackend();
  await run();
  await writeReport('passed', null);
  process.exitCode = 0;
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  try {
    const Database = serverRequire('better-sqlite3');
    const db = new Database(databasePath, { readonly: true });
    const row = db.prepare('SELECT data FROM documents WHERE name = ?').get('reliable-operations-state');
    db.close();
    const state = row?.data ? JSON.parse(row.data) : null;
    const operation = state?.operations?.find((item) => item.type === 'docker.inventory');
    if (operation) console.error(`[diagnostic] ${JSON.stringify(operation)}`);
  } catch {
    // Keep the original acceptance error.
  }
  logStep('可靠性验收', 'failed', message);
  await writeReport('failed', message);
  process.exitCode = 1;
} finally {
  for (const socket of sockets) socket.close();
  await stopBackend();
  await rm(databasePath, { force: true });
  await rm(`${databasePath}-wal`, { force: true });
  await rm(`${databasePath}-shm`, { force: true });
}
