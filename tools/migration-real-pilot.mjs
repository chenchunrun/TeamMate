#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const serverRequire = createRequire(resolve(process.cwd(), 'server', 'package.json'));
const runId = `migration-pilot-${Date.now().toString().slice(-6)}`;
const port = 33006;
const apiBase = `http://127.0.0.1:${port}/api`;
const databasePath = resolve(process.cwd(), '.runtime', `${runId}.db`);
const statePath = resolve(process.cwd(), '.runtime', `${runId}-store-state.json`);
const kubeconfig = process.env.KUBECONFIG || resolve(process.cwd(), '.runtime/kubeconfig-real.yaml');
const reportPath = resolve(process.cwd(), '.runtime/reports/migration-real-pilot-latest.json');
const markdownPath = resolve(process.cwd(), '.runtime/reports/migration-real-pilot-latest.md');
const steps = [];
let backend;
let agent;
let adminToken = '';
let migrationId = '';
let started = false;
let createdNamespace = false;

function logStep(name, status, detail) {
  steps.push({ name, status, detail });
  console.log(`[${status === 'passed' ? 'PASS' : status === 'warning' ? 'WARN' : 'FAIL'}] ${name} - ${detail}`);
}

async function api(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Idempotency-Key': `${runId}-${Math.random()}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  if (!response.ok || !payload.success) throw new Error(payload.error || `${method} ${path} ${response.status}`);
  return payload.data;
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
      HARBOR_PROVIDER: 'real',
      K8S_PROVIDER: 'real',
      IMAGE_PUSH_PROVIDER: 'docker-cli',
      LIGHTWEIGHT_DELIVERY_MODE: 'false',
      STORE_BACKEND: 'sqlite',
      STORE_DB_FILE: databasePath,
      STORE_STATE_FILE: statePath,
      API_RATE_LIMIT_MAX: '10000',
      AUTH_LOGIN_RATE_LIMIT_MAX: '10000',
      AUTH_REFRESH_RATE_LIMIT_MAX: '10000',
      AUTH_REGISTER_RATE_LIMIT_MAX: '10000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  backend.stdout.on('data', (chunk) => process.stdout.write(chunk));
  backend.stderr.on('data', (chunk) => process.stderr.write(chunk));
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch {
      // Backend is starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Real backend startup timeout');
}

async function stopProcess(child) {
  if (!child || child.killed) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function waitForStatus(id, expected, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let latest;
  while (Date.now() < deadline) {
    latest = await api(`/migrations/${id}`, { token: adminToken });
    if (latest.status === expected) return latest;
    if (['failed', 'cancelled'].includes(latest.status)) {
      throw new Error(`${latest.status}/${latest.currentStage}: ${latest.stages.map((stage) => stage.detail || stage.status).join(' | ')}`);
    }
    if (latest.status === 'blocked' && expected !== 'blocked') {
      throw new Error(`blocked/${latest.currentStage}: ${latest.stages.map((stage) => stage.detail || stage.status).join(' | ')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Migration status timeout, latest=${latest?.status}/${latest?.currentStage}`);
}

async function writeReport(result, error) {
  await mkdir(dirname(reportPath), { recursive: true });
  const report = {
    generatedAt: new Date().toISOString(),
    runId,
    result,
    error: error || null,
    total: steps.length,
    failed: steps.filter((step) => step.status === 'failed').length,
    steps,
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  const markdown = [
    '# TeamWork Real Migration Pilot', '',
    `- Generated At: ${report.generatedAt}`,
    `- Run ID: ${runId}`,
    `- Result: ${result}`,
    `- Failed: ${report.failed}`, '',
    ...steps.map((step) => `- ${step.status.toUpperCase()}: ${step.name} => ${step.detail}`), '',
  ].join('\n');
  await writeFile(markdownPath, markdown);
}

async function cleanupKubernetes() {
  if (!started) return;
  try {
    await api(`/migrations/${migrationId}/rollback`, { method: 'POST', token: adminToken });
    logStep('回滚迁移资源', 'passed', migrationId);
  } catch {
    const result = spawnSync('kubectl', [
      '--kubeconfig', kubeconfig,
      '--namespace', 'production',
      'delete', `deployment/${runId}`, `service/${runId}`,
      '--ignore-not-found=true', '--wait=true', '--timeout=120s',
    ], { encoding: 'utf-8' });
    if (result.status !== 0) throw new Error(`Kubernetes cleanup failed: ${result.stderr}`);
    logStep('回滚迁移资源', 'warning', 'API 回滚未完成，已按 runId 精确清理');
  }
  started = false;
}

function ensureNamespace() {
  const existing = spawnSync('kubectl', ['--kubeconfig', kubeconfig, 'get', 'namespace', 'production'], { encoding: 'utf-8' });
  if (existing.status === 0) return;
  const created = spawnSync('kubectl', ['--kubeconfig', kubeconfig, 'create', 'namespace', 'production'], { encoding: 'utf-8' });
  if (created.status !== 0) throw new Error(`Namespace creation failed: ${created.stderr}`);
  createdNamespace = true;
  logStep('创建临时迁移 namespace', 'passed', 'production');
}

try {
  await rm(databasePath, { force: true });
  await rm(`${databasePath}-wal`, { force: true });
  await rm(`${databasePath}-shm`, { force: true });
  await rm(statePath, { force: true });
  ensureNamespace();
  await startBackend();
  const login = await api('/auth/login', {
    method: 'POST', body: { email: 'zhangsan@company.com', password: 'demo123' },
  });
  adminToken = login.token;

  const binding = await api('/environments/binding-package', {
    method: 'POST', token: adminToken, body: { deviceName: runId },
  });
  const bound = await api('/environments/bind-with-token', {
    method: 'POST',
    body: { token: binding.token, deviceName: runId, ipAddress: '127.0.0.1' },
  });
  agent = spawn('node', [
    'tools/workstation-agent.mjs',
    '--endpoint', `${apiBase}/environments/heartbeat`,
    '--ws-endpoint', `ws://127.0.0.1:${port}`,
    '--environment-id', bound.environment.id,
    '--token', bound.heartbeat.token,
    '--transport', 'ws',
    '--agent-type', 'codex',
  ], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_ENV: 'development' } });
  agent.stdout.on('data', (chunk) => process.stdout.write(chunk));
  agent.stderr.on('data', (chunk) => process.stderr.write(chunk));
  await new Promise((resolve) => setTimeout(resolve, 300));
  logStep('启动真实后端与 Codex Agent', 'passed', bound.environment.id);

  const source = spawnSync('docker', [
    'run', '-d', '--name', runId,
    '--label', `com.docker.compose.project=${runId}`,
    'nginx:1.27',
  ], { encoding: 'utf-8' });
  if (source.status !== 0) throw new Error(`Docker source creation failed: ${source.stderr}`);
  logStep('创建源 Docker 示例应用', 'passed', runId);

  const created = await api('/migrations', {
    method: 'POST',
    token: adminToken,
    body: {
      name: runId,
      projectId: '1',
      environmentId: bound.environment.id,
      namespace: 'production',
      sourceReference: runId,
    },
  });
  migrationId = created.id;
  await waitForStatus(migrationId, 'draft', 30_000);
  logStep('真实 Docker 盘点与迁移计划', 'passed', migrationId);

  await api(`/migrations/${migrationId}/plan/confirm`, { method: 'POST', token: adminToken });
  logStep('人工确认迁移计划', 'passed', migrationId);

  started = true;
  await api(`/migrations/${migrationId}/start`, { method: 'POST', token: adminToken });
  await waitForStatus(migrationId, 'awaiting_cutover', 120_000);
  logStep('真实资源下发与业务验证', 'passed', 'awaiting_cutover');

  const sourceRunning = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', runId], { encoding: 'utf-8' });
  if (sourceRunning.status !== 0 || sourceRunning.stdout.trim() !== 'true') {
    throw new Error('Source Docker application was modified unexpectedly');
  }
  logStep('源 Docker 应用保持运行', 'passed', runId);

  await cleanupKubernetes();
  await writeReport('passed', null);
  process.exitCode = 0;
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  logStep('真实迁移试点', 'failed', message);
  await writeReport('failed', message);
  process.exitCode = 1;
} finally {
  try {
    await cleanupKubernetes();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
  if (createdNamespace) {
    spawnSync('kubectl', ['--kubeconfig', kubeconfig, 'delete', 'namespace', 'production', '--wait=true', '--timeout=120s'], { encoding: 'utf-8' });
  }
  spawnSync('docker', ['rm', '-f', runId], { encoding: 'utf-8' });
  await stopProcess(agent);
  await stopProcess(backend);
  await rm(databasePath, { force: true });
  await rm(`${databasePath}-wal`, { force: true });
  await rm(`${databasePath}-shm`, { force: true });
  await rm(statePath, { force: true });
}
