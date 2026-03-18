#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const strictIngress = process.argv.includes('--strict-ingress');
const failOnWarning = String(process.env.ACCEPTANCE_FAIL_ON_WARNING || '').toLowerCase() === 'true';
const allowMockStrict = String(process.env.ACCEPTANCE_ALLOW_MOCK_STRICT || '').toLowerCase() === 'true';
const baseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:3001';
const adminEmail = process.env.E2E_ADMIN_EMAIL || 'zhangsan@company.com';
const adminPassword = process.env.E2E_ADMIN_PASSWORD || 'demo123';

const latestReportPath = resolve(process.cwd(), '.runtime/reports/workflow-smoke-latest.json');
const compareReportPath = resolve(process.cwd(), '.runtime/reports/workflow-smoke-compare-latest.md');
const gateJsonPath = resolve(process.cwd(), '.runtime/reports/acceptance-gate-latest.json');
const gateMdPath = resolve(process.cwd(), '.runtime/reports/acceptance-gate-latest.md');

function runCommand(command, args, env = process.env) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      stdio: 'inherit',
      env,
    });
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

async function fetchRuntimeInfo() {
  const login = await apiRequest('/api/auth/login', {
    method: 'POST',
    body: { email: adminEmail, password: adminPassword },
  });
  const runtime = await apiRequest('/api/platform/runtime', { token: login.token });
  return {
    k8sProvider: runtime?.providers?.k8s?.provider || 'unknown',
    ingressDomain: runtime?.platform?.ingressDomain || '-',
  };
}

async function main() {
  console.log(`[acceptance-gate] strictIngress=${strictIngress}, failOnWarning=${failOnWarning}`);
  const runtimeInfo = await fetchRuntimeInfo();
  console.log(`[acceptance-gate] runtime: k8s=${runtimeInfo.k8sProvider}, ingressDomain=${runtimeInfo.ingressDomain}`);

  if (strictIngress && runtimeInfo.k8sProvider !== 'real' && !allowMockStrict) {
    throw new Error(
      `strict ingress gate requires k8s provider=real, current=${runtimeInfo.k8sProvider}. ` +
        '可切到 real provider 后重试，或临时设置 ACCEPTANCE_ALLOW_MOCK_STRICT=true 跳过前置检查。'
    );
  }

  if (strictIngress) {
    await runCommand('npm', ['run', 'workflow-smoke:local:strict']);
  } else {
    await runCommand('npm', ['run', 'workflow-smoke:local']);
  }

  await runCommand('npm', ['run', 'workflow-smoke:compare']);

  const latest = JSON.parse(readFileSync(latestReportPath, 'utf-8'));
  const compareMarkdown = readFileSync(compareReportPath, 'utf-8');
  const warning = Number(latest.warning || 0);
  const failed = Number(latest.failed || 0);
  const passed =
    failed === 0 &&
    latest.result === 'passed' &&
    (!failOnWarning || warning === 0);

  const gate = {
    generatedAt: new Date().toISOString(),
    strictIngress,
    failOnWarning,
    allowMockStrict,
    runtime: runtimeInfo,
    status: passed ? 'passed' : 'failed',
    smoke: {
      result: latest.result,
      failed,
      warning,
      total: latest.total,
      reportPath: latestReportPath,
    },
    compare: {
      reportPath: compareReportPath,
    },
  };

  mkdirSync(resolve(process.cwd(), '.runtime/reports'), { recursive: true });
  writeFileSync(gateJsonPath, JSON.stringify(gate, null, 2), 'utf-8');

  const markdown = [
    '# TeamWork Acceptance Gate',
    '',
    `- Generated At: ${gate.generatedAt}`,
    `- Status: ${gate.status}`,
    `- Strict Ingress: ${strictIngress}`,
    `- Fail On Warning: ${failOnWarning}`,
    `- Runtime K8s Provider: ${runtimeInfo.k8sProvider}`,
    `- Runtime Ingress Domain: ${runtimeInfo.ingressDomain}`,
    '',
    '## Smoke Summary',
    `- Result: ${latest.result}`,
    `- Failed: ${failed}`,
    `- Warning: ${warning}`,
    `- Total: ${latest.total}`,
    `- Report: ${latestReportPath}`,
    '',
    '## Compare Summary',
    `- Report: ${compareReportPath}`,
    '',
    compareMarkdown.trim(),
    '',
  ].join('\n');
  writeFileSync(gateMdPath, markdown, 'utf-8');

  console.log(`[acceptance-gate] json: ${gateJsonPath}`);
  console.log(`[acceptance-gate] markdown: ${gateMdPath}`);

  if (!passed) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`[acceptance-gate] failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
