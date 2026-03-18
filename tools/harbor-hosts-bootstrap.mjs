#!/usr/bin/env node

import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const envPath = resolve(process.cwd(), 'server/.env');
const host = process.env.HARBOR_HOST || 'harbor.company.local';
const ipFromEnv = process.env.HARBOR_IP || '';

function parseEnv(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const rawLine of readFileSync(path, 'utf-8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

function run(cmd) {
  try {
    const output = execSync(cmd, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    return { ok: true, output };
  } catch (error) {
    return {
      ok: false,
      output: ((error?.stderr || error?.stdout || '') + '').trim() || String(error),
    };
  }
}

function upsertHosts(content, ip, domain) {
  const lines = content.split('\n');
  let replaced = false;
  const next = lines.map((line) => {
    if (line.includes(domain)) {
      replaced = true;
      return `${ip} ${domain}`;
    }
    return line;
  });
  if (!replaced) next.push(`${ip} ${domain}`);
  return next.join('\n').replace(/\n+$/, '\n');
}

function patchHostHosts(ip, domain) {
  const hostsPath = '/etc/hosts';
  try {
    const prev = readFileSync(hostsPath, 'utf-8');
    const next = upsertHosts(prev, ip, domain);
    if (next !== prev) {
      writeFileSync(hostsPath, next, 'utf-8');
    }
    console.log(`[PASS] 主机 hosts 已写入: ${ip} ${domain}`);
    return true;
  } catch (error) {
    console.log(`[FAIL] 主机 hosts 写入失败: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

function patchKindNodeHosts(ip, domain) {
  const nodeRes = run("docker ps --format '{{.Names}}' | grep 'control-plane' | head -n 1");
  if (!nodeRes.ok || !nodeRes.output) {
    console.log('[FAIL] 未找到 kind control-plane 容器');
    return false;
  }
  const node = nodeRes.output.split('\n')[0].trim();
  const cmd = `docker exec ${node} sh -lc "grep -q '${domain}' /etc/hosts && sed -i 's/.*${domain}.*/${ip} ${domain}/' /etc/hosts || echo '${ip} ${domain}' >> /etc/hosts"`;
  const res = run(cmd);
  if (!res.ok) {
    console.log(`[FAIL] 节点 hosts 写入失败(${node}): ${res.output}`);
    return false;
  }
  console.log(`[PASS] 节点 hosts 已写入(${node}): ${ip} ${domain}`);
  return true;
}

function main() {
  const env = parseEnv(envPath);
  const fallbackIp = env.K8S_MASTER_IP || '';
  const ip = ipFromEnv || fallbackIp;

  if (!ip) {
    console.log('[FAIL] 缺少 Harbor IP，请设置 HARBOR_IP 环境变量后重试');
    process.exit(1);
  }

  console.log(`Harbor hosts bootstrap: ${host} -> ${ip}`);
  const hostOk = patchHostHosts(ip, host);
  const nodeOk = patchKindNodeHosts(ip, host);

  if (!hostOk || !nodeOk) {
    console.log('\n建议:');
    if (!hostOk) console.log(`1. 手工执行（需要权限）: sudo sh -c "echo '${ip} ${host}' >> /etc/hosts"`);
    if (!nodeOk) console.log('2. 确认 kind 节点容器可写 /etc/hosts，或重建节点时注入 hosts');
    process.exit(1);
  }

  console.log('\n下一步:');
  console.log('1. npm run acceptance:harbor-diagnose:strict');
  console.log('2. npm run acceptance:real-ready:hard');
}

main();
