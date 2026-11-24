#!/usr/bin/env node

import { execSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const envPath = resolve(process.cwd(), 'server/.env');
const strict = String(process.env.HARBOR_DIAG_STRICT || '').toLowerCase() === 'true';
const jsonReportPath = resolve(
  process.cwd(),
  process.env.HARBOR_DIAG_REPORT_JSON || '.runtime/reports/harbor-diagnose-latest.json',
);
const mdReportPath = resolve(
  process.cwd(),
  process.env.HARBOR_DIAG_REPORT_MD || '.runtime/reports/harbor-diagnose-latest.md',
);
let failCount = 0;
const checks = [];

function parseEnvFile(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const rawLine of readFileSync(path, 'utf-8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function run(cmd) {
  try {
    return { ok: true, output: execSync(cmd, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() };
  } catch (error) {
    const out = (error?.stdout || '').toString().trim();
    const err = (error?.stderr || '').toString().trim();
    return { ok: false, output: out || err || String(error) };
  }
}

function tcpCheck(host, port, timeoutMs = 3000) {
  return new Promise((resolveCheck) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok, detail) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolveCheck({ ok, detail });
    };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => finish(true, `connected ${host}:${port}`));
    socket.on('timeout', () => finish(false, `timeout ${host}:${port}`));
    socket.on('error', (e) => finish(false, `error ${host}:${port} - ${e.message}`));
    socket.connect(port, host);
  });
}

function print(name, ok, detail) {
  if (!ok) failCount += 1;
  checks.push({ name, ok, detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name} - ${detail}`);
}

function writeReport(host, port) {
  const generatedAt = new Date().toISOString();
  const failed = checks.filter((item) => !item.ok).length;
  const total = checks.length;
  const report = {
    generatedAt,
    strict,
    target: { host, port },
    summary: { failed, total },
    checks,
  };

  mkdirSync(resolve(process.cwd(), '.runtime/reports'), { recursive: true });
  writeFileSync(jsonReportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');

  const mdLines = [
    '# Harbor Diagnose Report',
    '',
    `- Generated At: ${generatedAt}`,
    `- Strict Mode: ${strict}`,
    `- Target: ${host}:${port}`,
    `- Failed/Total: ${failed}/${total}`,
    '',
    '## Checks',
    '',
    ...checks.map((item) => `- [${item.ok ? 'PASS' : 'FAIL'}] ${item.name}: ${item.detail}`),
    '',
  ];
  writeFileSync(mdReportPath, `${mdLines.join('\n')}\n`, 'utf-8');
}

async function main() {
  const env = parseEnvFile(envPath);
  const harborEndpoint = env.HARBOR_ENDPOINT || 'harbor.company.local';
  const harborApiBase = env.HARBOR_API_BASE_URL || `https://${harborEndpoint}/api/v2.0`;
  const harborUrl = new URL(harborApiBase);
  const host = harborUrl.hostname;
  const port = harborUrl.port ? Number(harborUrl.port) : harborUrl.protocol === 'https:' ? 443 : 80;

  console.log(`Harbor diagnose target: ${host}:${port}`);
  console.log(`Using env: ${envPath}`);

  let hostDnsOk = false;
  try {
    const resolved = await lookup(host);
    hostDnsOk = true;
    print('主机 DNS', true, `${host} -> ${resolved.address}`);
  } catch (error) {
    print('主机 DNS', false, `${host} - ${error.message}`);
  }

  const hostTcp = await tcpCheck(host, port);
  print('主机 TCP', hostTcp.ok, hostTcp.detail);

  const nodeNameRes = run("docker ps --format '{{.Names}}' | grep 'control-plane' | head -n 1");
  if (!nodeNameRes.ok || !nodeNameRes.output) {
    print('K8s 节点容器发现', false, '未找到 control-plane 容器');
  } else {
    const node = nodeNameRes.output.split('\n')[0].trim();
    print('K8s 节点容器发现', true, node);

    const nodeNslookup = run(`docker exec ${node} sh -lc "getent hosts ${host} || nslookup ${host} || true"`);
    const nodeDnsOk = nodeNslookup.ok && /\d+\.\d+\.\d+\.\d+/.test(nodeNslookup.output);
    print('节点 DNS', nodeDnsOk, nodeNslookup.output || '无输出');

    const nodeTcp = run(`docker exec ${node} sh -lc "nc -z -w3 ${host} ${port} 2>&1 || true"`);
    if (/not found/i.test(nodeTcp.output || '')) {
      print('节点 TCP', true, '节点缺少 nc，跳过该项（不计失败）');
    } else {
      const nodeTcpOk =
        nodeTcp.ok &&
        !/not found|timed out|failed|unreachable|refused|error/i.test(nodeTcp.output || '');
      print('节点 TCP', nodeTcpOk, nodeTcp.output || `connected ${host}:${port}`);
    }
  }

  const curlRes = run(`curl -k -I --connect-timeout 3 ${harborUrl.protocol}//${harborUrl.host}/api/v2.0/ping 2>&1 | head -n 20`);
  const hostHttpsOk =
    curlRes.ok &&
    !/timed out|could not resolve|couldn't connect|failed|error/i.test(curlRes.output || '') &&
    /HTTP\/|200|401|403|pong/i.test(curlRes.output || '');
  print('主机 HTTPS', hostHttpsOk, curlRes.output || '无输出');

  console.log('\n建议:');
  if (!hostDnsOk) {
    console.log(`1. 在办公网 DNS 或本机 hosts 增加 ${host} 的可达解析。`);
  }
  if (!hostTcp.ok) {
    console.log(`2. 确认从平台宿主机到 ${host}:${port} 防火墙/路由放通。`);
  }
  console.log('3. Harbor 就绪后重新执行: npm run acceptance:real-env-check && npm run acceptance:real-ready');
  console.log(`[SUMMARY] failed=${failCount} strict=${strict}`);
  writeReport(host, port);
  console.log(`[REPORT] json=${jsonReportPath}`);
  console.log(`[REPORT] md=${mdReportPath}`);
  if (strict && failCount > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`[FAIL] harbor diagnose failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
