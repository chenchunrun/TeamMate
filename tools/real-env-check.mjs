#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { lookup } from 'node:dns/promises';
import net from 'node:net';

const envPath = resolve(process.cwd(), process.env.REAL_ENV_FILE || 'server/.env');
const checks = [];
const jsonReportPath = resolve(
  process.cwd(),
  process.env.REAL_ENV_CHECK_REPORT_PATH || '.runtime/reports/real-env-check-latest.json'
);
const mdReportPath = resolve(
  process.cwd(),
  process.env.REAL_ENV_CHECK_MARKDOWN_PATH || '.runtime/reports/real-env-check-latest.md'
);

function parseEnv(content) {
  const map = new Map();
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    map.set(key, value);
  }
  return map;
}

function addCheck(name, passed, detail) {
  checks.push({ name, passed, detail });
  console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name} - ${detail}`);
}

function writeReport(result, note = '') {
  const failed = checks.filter((item) => !item.passed).length;
  const report = {
    generatedAt: new Date().toISOString(),
    envPath,
    result,
    note,
    total: checks.length,
    failed,
    checks,
  };
  mkdirSync(resolve(process.cwd(), '.runtime/reports'), { recursive: true });
  writeFileSync(jsonReportPath, JSON.stringify(report, null, 2), 'utf-8');
  const markdown = [
    '# TeamWork Real Env Check',
    '',
    `- Generated At: ${report.generatedAt}`,
    `- Env Path: ${envPath}`,
    `- Result: ${result}`,
    `- Failed: ${failed}`,
    ...(note ? [`- Note: ${note}`] : []),
    '',
    '## Checks',
    ...checks.map((item) => `- ${item.passed ? 'PASS' : 'FAIL'}: ${item.name} => ${item.detail}`),
    '',
  ].join('\n');
  writeFileSync(mdReportPath, `${markdown}\n`, 'utf-8');
  console.log(`[report] ${jsonReportPath}`);
  console.log(`[report] ${mdReportPath}`);
}

function requiredNonEmpty(env, key) {
  const value = env.get(key) || '';
  if (value) {
    addCheck(`配置项(${key})`, true, '已配置');
    return true;
  }
  addCheck(`配置项(${key})`, false, '缺失或为空');
  return false;
}

function expectedValue(env, key, expect) {
  const value = env.get(key) || '';
  const ok = value === expect;
  addCheck(`模式检查(${key})`, ok, `current=${value || '-'}, expected=${expect}`);
  return ok;
}

async function checkTcpConnectivity(host, port, timeoutMs = 3000) {
  return new Promise((resolveCheck) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok, detail) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveCheck({ ok, detail });
    };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => finish(true, `connected ${host}:${port}`));
    socket.on('timeout', () => finish(false, `timeout ${host}:${port}`));
    socket.on('error', (error) => finish(false, `error ${host}:${port} - ${error.message}`));
    socket.connect(port, host);
  });
}

async function main() {
  if (!existsSync(envPath)) {
    console.error(`[FAIL] 未找到配置文件: ${envPath}`);
    console.error('[HINT] 可先执行: cp server/.env.example server/.env');
    writeReport('failed', 'missing env file');
    process.exit(1);
  }

  const env = parseEnv(readFileSync(envPath, 'utf-8'));
  console.log(`TeamWork real env check: ${envPath}`);

  const results = [];
  results.push(expectedValue(env, 'HARBOR_PROVIDER', 'real'));
  results.push(expectedValue(env, 'K8S_PROVIDER', 'real'));

  const imagePushProvider = env.get('IMAGE_PUSH_PROVIDER') || '';
  const imagePushOk = imagePushProvider === 'docker-cli'
    || imagePushProvider === 'workstation-agent'
    || imagePushProvider === 'real';
  addCheck(
    '模式检查(IMAGE_PUSH_PROVIDER)',
    imagePushOk,
    `current=${imagePushProvider || '-'}, expected=docker-cli|workstation-agent|real`
  );
  results.push(imagePushOk);

  results.push(requiredNonEmpty(env, 'HARBOR_API_BASE_URL'));
  results.push(requiredNonEmpty(env, 'HARBOR_UI_BASE_URL'));
  results.push(requiredNonEmpty(env, 'HARBOR_USERNAME'));
  results.push(requiredNonEmpty(env, 'HARBOR_PASSWORD'));
  results.push(requiredNonEmpty(env, 'KUBECONFIG'));
  results.push(requiredNonEmpty(env, 'OFFICE_INGRESS_DOMAIN'));
  results.push(requiredNonEmpty(env, 'OFFICE_INGRESS_CLASS'));
  results.push(requiredNonEmpty(env, 'OFFICE_NETWORK_CIDRS'));

  const kubeconfig = env.get('KUBECONFIG') || '';
  if (kubeconfig) {
    const kubePath = resolve(process.cwd(), kubeconfig);
    addCheck('文件检查(KUBECONFIG)', existsSync(kubePath), `path=${kubePath}`);
    results.push(existsSync(kubePath));
  }

  const harborApi = env.get('HARBOR_API_BASE_URL') || '';
  if (harborApi) {
    try {
      const parsed = new URL(harborApi);
      const harborHost = parsed.hostname;
      const harborPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
      try {
        const resolved = await lookup(harborHost);
        addCheck('网络检查(Harbor DNS)', true, `${harborHost} -> ${resolved.address}`);
        results.push(true);
      } catch (error) {
        addCheck('网络检查(Harbor DNS)', false, `${harborHost} - ${error instanceof Error ? error.message : String(error)}`);
        results.push(false);
      }

      const tcp = await checkTcpConnectivity(harborHost, harborPort);
      addCheck('网络检查(Harbor TCP)', tcp.ok, tcp.detail);
      results.push(tcp.ok);
    } catch (error) {
      addCheck('网络检查(Harbor URL)', false, error instanceof Error ? error.message : String(error));
      results.push(false);
    }
  }

  const passed = results.every(Boolean);
  const failedCount = checks.filter((item) => !item.passed).length;
  console.log(`[SUMMARY] total=${checks.length} failed=${failedCount}`);
  writeReport(passed ? 'passed' : 'failed');
  process.exit(passed ? 0 : 1);
}

main();
