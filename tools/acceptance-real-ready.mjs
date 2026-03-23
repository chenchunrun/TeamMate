#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const baseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:3001';
const adminEmail = process.env.E2E_ADMIN_EMAIL || 'zhangsan@company.com';
const adminPassword = process.env.E2E_ADMIN_PASSWORD || 'demo123';
const allowHarborFailure = String(process.env.ACCEPTANCE_ALLOW_HARBOR_FAILURE || '').toLowerCase() === 'true';
const strictFailOnWarning = String(process.env.ACCEPTANCE_STRICT_FAIL_ON_WARNING || '').toLowerCase() === 'true';

const reportJsonPath = resolve(process.cwd(), '.runtime/reports/acceptance-real-ready-latest.json');
const reportMdPath = resolve(process.cwd(), '.runtime/reports/acceptance-real-ready-latest.md');

const checks = [];

function addCheck(name, status, detail) {
  checks.push({ name, status, detail });
  const marker = status === 'passed' ? 'PASS' : status === 'warning' ? 'WARN' : 'FAIL';
  console.log(`[${marker}] ${name} - ${detail}`);
}

function runCommand(command, args, { env = process.env, cwd = process.cwd() } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', env });
    child.on('error', rejectRun);
    child.on('exit', (code) => {
      if (code === 0) {
        resolveRun();
        return;
      }
      rejectRun(new Error(`${command} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

async function apiRequest(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  if (!response.ok || !payload?.success) {
    throw new Error(payload?.error || `${method} ${path} failed`);
  }
  return payload.data;
}

async function apiRequestWithPayload(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  return { response, payload };
}

function providerDetail(providerStatus) {
  const missing = Array.isArray(providerStatus?.missingConfig) ? providerStatus.missingConfig.join(',') : '';
  return `provider=${providerStatus?.provider || 'unknown'}, configured=${String(providerStatus?.configured)}, missing=${missing || '-'}`;
}

function ensureRealProvider(runtime, key) {
  const status = runtime?.providers?.[key];
  const p = status?.provider;
  if (p !== 'real' && !(key === 'imagePush' && (p === 'docker-cli' || p === 'workstation-agent'))) {
    throw new Error(`${key} provider must be real${key === 'imagePush' ? '/docker-cli/workstation-agent' : ''}, current=${p}`);
  }
  if (status?.configured === false) {
    throw new Error(`${key} provider configured=false (${providerDetail(status)})`);
  }
  if (Array.isArray(status?.missingConfig) && status.missingConfig.length > 0) {
    throw new Error(`${key} provider missing config: ${status.missingConfig.join(',')}`);
  }
  addCheck(`运行态检查(${key})`, 'passed', providerDetail(status));
}

function isHarborRelatedFailure(item) {
  const text = `${item?.name || ''} ${item?.detail || ''}`.toLowerCase();
  return text.includes('harbor');
}

function writeReport(result, error) {
  const failed = checks.filter((item) => item.status === 'failed').length;
  const warning = checks.filter((item) => item.status === 'warning').length;
  const report = {
    generatedAt: new Date().toISOString(),
    baseUrl,
    allowHarborFailure,
    strictFailOnWarning,
    result,
    error: error || null,
    failed,
    warning,
    total: checks.length,
    checks,
  };
  mkdirSync(resolve(process.cwd(), '.runtime/reports'), { recursive: true });
  writeFileSync(reportJsonPath, JSON.stringify(report, null, 2), 'utf-8');
  const md = [
    '# TeamWork Real Ready Acceptance',
    '',
    `- Generated At: ${report.generatedAt}`,
    `- Base URL: ${baseUrl}`,
    `- Result: ${report.result}`,
    `- Failed: ${failed}`,
    `- Warning: ${warning}`,
    '',
    '## Checks',
    ...checks.map((item) => `- ${item.status.toUpperCase()}: ${item.name} => ${item.detail}`),
    ...(error ? ['', '## Error', `- ${error}`] : []),
    '',
  ].join('\n');
  writeFileSync(reportMdPath, md, 'utf-8');
  console.log(`[real-ready-report] ${reportJsonPath}`);
  console.log(`[real-ready-report] ${reportMdPath}`);
}

async function main() {
  console.log('TeamWork real-ready acceptance');

  const login = await apiRequest('/api/auth/login', {
    method: 'POST',
    body: { email: adminEmail, password: adminPassword },
  });
  addCheck('登录管理员', 'passed', adminEmail);

  const runtime = await apiRequest('/api/platform/runtime', { token: login.token });
  ensureRealProvider(runtime, 'harbor');
  ensureRealProvider(runtime, 'k8s');
  ensureRealProvider(runtime, 'imagePush');

  const { response: preflightResponse, payload: preflightPayload } = await apiRequestWithPayload('/api/platform/preflight', {
    method: 'POST',
    token: login.token,
    body: { enableWrite: false },
  });
  const preflight = preflightPayload?.data;
  const failedItems = Array.isArray(preflight?.results)
    ? preflight.results.filter((item) => item.status === 'failed')
    : [];
  if (!preflightResponse.ok || failedItems.length > 0) {
    const harborOnly = failedItems.every(isHarborRelatedFailure);
    if (allowHarborFailure && harborOnly) {
      addCheck(
        '执行 preflight-real',
        'warning',
        `仅 Harbor 失败，按 ACCEPTANCE_ALLOW_HARBOR_FAILURE=true 放行 (${failedItems.map((i) => i.name).join(', ')})`
      );
    } else {
      throw new Error(
        failedItems.length > 0
          ? `preflight 存在失败项: ${failedItems.map((item) => `${item.name}:${item.detail}`).join(' | ')}`
          : preflightPayload?.error || 'preflight failed'
      );
    }
  } else {
    addCheck('执行 preflight-real', 'passed', 'platform preflight passed');
  }

  const strictEnv = {
    ...process.env,
    ...(strictFailOnWarning ? { ACCEPTANCE_FAIL_ON_WARNING: 'true' } : {}),
    ...(allowHarborFailure
      ? {
          E2E_SKIP_IMAGE_PUSH_APPROVAL: 'true',
          E2E_SKIP_HARBOR_DEPENDENT_STEPS: 'true',
        }
      : {}),
  };
  await runCommand('npm', ['run', 'acceptance:local:strict'], { env: strictEnv });
  addCheck('执行 acceptance:local:strict', 'passed', 'strict acceptance gate passed');

  writeReport('passed', null);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    const msg = error instanceof Error ? error.message : String(error);
    addCheck('real-ready', 'failed', msg);
    writeReport('failed', msg);
    process.exit(1);
  });
