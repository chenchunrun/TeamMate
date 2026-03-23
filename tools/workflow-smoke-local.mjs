#!/usr/bin/env node

import { spawn } from 'node:child_process';

const baseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:3001';
const strict = process.argv.includes('--strict');
const runTs = new Date().toISOString().replace(/[:.]/g, '-');
const defaultReportPath = `.runtime/reports/workflow-smoke-${strict ? 'strict-' : ''}${runTs}.json`;
const defaultLatestPath = '.runtime/reports/workflow-smoke-latest.json';
const defaultMarkdownPath = '.runtime/reports/workflow-smoke-latest.md';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function checkHealth() {
  try {
    const response = await fetch(`${baseUrl}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
      ...options,
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

async function waitUntilHealthy(timeoutMs = 45_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await checkHealth()) {
      return true;
    }
    await sleep(500);
  }
  return false;
}

async function main() {
  const alreadyRunning = await checkHealth();
  let serverProcess = null;

  if (!alreadyRunning) {
    console.log(`[workflow-smoke:local] backend not detected on ${baseUrl}, building and starting server...`);
    await runCommand('npm', ['--prefix', 'server', 'run', 'build'], {
      cwd: process.cwd(),
      env: process.env,
    });

    serverProcess = spawn('npm', ['--prefix', 'server', 'run', 'start'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HOST: process.env.HOST || '127.0.0.1',
      },
      stdio: 'inherit',
    });

    const healthy = await waitUntilHealthy();
    if (!healthy) {
      if (serverProcess) {
        serverProcess.kill('SIGTERM');
      }
      throw new Error('backend failed health check after startup');
    }
    console.log('[workflow-smoke:local] backend is healthy');
  } else {
    console.log(`[workflow-smoke:local] reuse running backend: ${baseUrl}`);
  }

  const smokeEnv = {
    ...process.env,
    E2E_API_BASE: process.env.E2E_API_BASE || `${baseUrl}/api`,
    E2E_REPORT_PATH: process.env.E2E_REPORT_PATH || defaultReportPath,
    E2E_REPORT_LATEST_PATH: process.env.E2E_REPORT_LATEST_PATH || defaultLatestPath,
    E2E_REPORT_MARKDOWN_PATH: process.env.E2E_REPORT_MARKDOWN_PATH || defaultMarkdownPath,
    ...(strict ? { E2E_STRICT_INGRESS: 'true' } : {}),
  };
  console.log(`[workflow-smoke:local] report path: ${smokeEnv.E2E_REPORT_PATH}`);
  console.log(`[workflow-smoke:local] latest report: ${smokeEnv.E2E_REPORT_LATEST_PATH}`);
  console.log(`[workflow-smoke:local] markdown summary: ${smokeEnv.E2E_REPORT_MARKDOWN_PATH}`);

  try {
    await runCommand('node', ['tools/e2e-workflow-smoke.mjs'], {
      cwd: process.cwd(),
      env: smokeEnv,
    });
  } finally {
    if (serverProcess) {
      serverProcess.kill('SIGTERM');
      await sleep(300);
      if (!serverProcess.killed) {
        serverProcess.kill('SIGKILL');
      }
      console.log('[workflow-smoke:local] backend stopped');
    }
  }
}

main().catch((error) => {
  console.error(`[workflow-smoke:local] failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
