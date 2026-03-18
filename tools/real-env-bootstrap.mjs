#!/usr/bin/env node

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const envPath = resolve(process.cwd(), process.env.REAL_ENV_FILE || 'server/.env');
const envExamplePath = resolve(process.cwd(), 'server/.env.example');
const backupDir = resolve(process.cwd(), '.runtime/backups');
const ts = new Date().toISOString().replace(/[:.]/g, '-');
const backupPath = resolve(backupDir, `server.env.${ts}.bak`);

function ensureEnvFile() {
  if (existsSync(envPath)) return;
  if (!existsSync(envExamplePath)) {
    throw new Error(`missing env example: ${envExamplePath}`);
  }
  mkdirSync(dirname(envPath), { recursive: true });
  copyFileSync(envExamplePath, envPath);
  console.log(`[bootstrap] created ${envPath} from .env.example`);
}

function upsert(content, key, value) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escapedKey}=.*$`, 'm');
  if (re.test(content)) {
    return content.replace(re, `${key}=${value}`);
  }
  const suffix = content.endsWith('\n') ? '' : '\n';
  return `${content}${suffix}${key}=${value}\n`;
}

function main() {
  ensureEnvFile();
  mkdirSync(backupDir, { recursive: true });
  copyFileSync(envPath, backupPath);
  console.log(`[bootstrap] backup: ${backupPath}`);

  let content = readFileSync(envPath, 'utf-8');
  content = upsert(content, 'HARBOR_PROVIDER', 'real');
  content = upsert(content, 'K8S_PROVIDER', 'real');
  content = upsert(content, 'IMAGE_PUSH_PROVIDER', 'docker-cli');
  content = upsert(content, 'MONITOR_PROVIDER', 'derived');

  writeFileSync(envPath, content, 'utf-8');
  console.log('[bootstrap] provider modes updated for real acceptance');
  console.log(`[bootstrap] next: fill HARBOR_USERNAME/HARBOR_PASSWORD/KUBECONFIG in ${envPath}`);
}

main();
