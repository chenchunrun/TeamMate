#!/usr/bin/env node

import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const root = process.cwd();
const runtimeDir = resolve(root, '.runtime/local-stack');
const logDir = resolve(runtimeDir, 'logs');
const statePath = resolve(runtimeDir, 'state.json');
const backendPort = Number(process.env.STACK_BACKEND_PORT || '3001');
const frontendPort = Number(process.env.STACK_FRONTEND_PORT || '5174');
const backendHealthUrl = `http://127.0.0.1:${backendPort}/health`;
const backendReadyUrl = `http://127.0.0.1:${backendPort}/ready`;
const frontendUrl = `http://127.0.0.1:${frontendPort}/`;

function ensureDirs() {
  mkdirSync(logDir, { recursive: true });
}

function readState() {
  if (!existsSync(statePath)) return {};
  try {
    return JSON.parse(readFileSync(statePath, 'utf-8'));
  } catch {
    return {};
  }
}

function writeState(next) {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(next, null, 2)}\n`, 'utf-8');
}

function removeState() {
  if (existsSync(statePath)) {
    rmSync(statePath, { force: true });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isHealthy(url, expectText) {
  try {
    const response = await fetch(url);
    if (!response.ok) return false;
    if (!expectText) return true;
    const text = await response.text();
    return text.includes(expectText);
  } catch {
    return false;
  }
}

async function getStackSnapshot() {
  const state = readState();
  const detectedBackendPid = detectListeningPid(state.backendPort || backendPort);
  const detectedFrontendPid = detectListeningPid(state.frontendPort || frontendPort);
  const backendPid = detectedBackendPid
    || (state.backendPid && isProcessAlive(state.backendPid) ? state.backendPid : null);
  const frontendPid = detectedFrontendPid
    || (state.frontendPid && isProcessAlive(state.frontendPid) ? state.frontendPid : null);
  const backendHealthy = await isHealthy(backendHealthUrl);
  const backendReady = await isHealthy(backendReadyUrl);
  const frontendHealthy = await isHealthy(frontendUrl, '<!doctype html>');

  return {
    state,
    backendPid: backendPid || null,
    frontendPid: frontendPid || null,
    backendAlive: Boolean(backendPid),
    frontendAlive: Boolean(frontendPid),
    backendHealthy,
    backendReady,
    frontendHealthy,
  };
}

function spawnDetached(command, args, options) {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    detached: true,
    stdio: ['ignore', options.outFd, options.errFd],
  });
  child.unref();
  return child.pid;
}

function isProcessAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function detectListeningPid(port) {
  const result = spawnSync('lsof', ['-ti', `tcp:${port}`], {
    encoding: 'utf-8',
  });
  if (result.status !== 0) {
    return null;
  }
  const value = result.stdout.trim().split('\n')[0];
  return value ? Number(value) : null;
}

async function start() {
  ensureDirs();
  const snapshot = await getStackSnapshot();
  const { state } = snapshot;
  const detectedBackendPid = snapshot.backendHealthy ? snapshot.backendPid : null;
  const detectedFrontendPid = snapshot.frontendHealthy ? snapshot.frontendPid : null;
  const needsBackend = !detectedBackendPid;
  const needsFrontend = !detectedFrontendPid;

  if (!needsBackend && !needsFrontend) {
    const backendPid = state.backendPid && isProcessAlive(state.backendPid) ? state.backendPid : detectedBackendPid;
    const frontendPid = state.frontendPid && isProcessAlive(state.frontendPid) ? state.frontendPid : detectedFrontendPid;
    writeState({
      startedAt: state.startedAt || new Date().toISOString(),
      backendPid,
      frontendPid,
      backendPort,
      frontendPort,
    });
    console.log(`stack already running: backend=${backendPid}, frontend=${frontendPid}`);
    console.log(`frontend: http://127.0.0.1:${frontendPort}`);
    console.log(`backend:  http://127.0.0.1:${backendPort}`);
    return;
  }

  const { openSync } = await import('node:fs');
  const backendOut = openSync(resolve(logDir, 'backend.log'), 'a');
  const frontendOut = openSync(resolve(logDir, 'frontend.log'), 'a');

  const backendPid = needsBackend
    ? spawnDetached(
        'node',
        ['dist/index.js'],
        {
          cwd: resolve(root, 'server'),
          env: {
            HOST: '127.0.0.1',
            PORT: String(backendPort),
          },
          outFd: backendOut,
          errFd: backendOut,
        }
      )
    : detectedBackendPid;

  if (needsBackend) {
    for (let i = 0; i < 20; i += 1) {
      if (await isHealthy(`http://127.0.0.1:${backendPort}/health`)) {
        break;
      }
      await sleep(500);
    }
  }

  const frontendPid = needsFrontend
    ? spawnDetached(
        'npm',
        ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(frontendPort)],
        {
          cwd: root,
          env: {},
          outFd: frontendOut,
          errFd: frontendOut,
        }
      )
    : detectedFrontendPid;

  if (needsFrontend) {
    for (let i = 0; i < 30; i += 1) {
      if (await isHealthy(`http://127.0.0.1:${frontendPort}/`, '<!doctype html>')) {
        break;
      }
      await sleep(500);
    }
  }

  writeState({
    startedAt: new Date().toISOString(),
    backendPid,
    frontendPid,
    backendPort,
    frontendPort,
  });

  console.log(`stack ready: backend=${backendPid}, frontend=${frontendPid}`);
  console.log(`frontend: http://127.0.0.1:${frontendPort}`);
  console.log(`backend:  http://127.0.0.1:${backendPort}`);
}

function stopPid(pid) {
  if (!pid || !isProcessAlive(pid)) {
    return false;
  }
  try {
    process.kill(pid, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}

function stop() {
  const state = readState();
  let stopped = false;
  for (const pid of [state.frontendPid, state.backendPid]) {
    if (stopPid(pid)) {
      stopped = true;
    }
  }
  removeState();
  console.log(stopped ? 'stack stopped' : 'stack already stopped');
}

async function repair() {
  ensureDirs();
  const snapshot = await getStackSnapshot();
  let restartedBackend = false;
  let restartedFrontend = false;

  if (snapshot.backendPid && (!snapshot.backendHealthy || !snapshot.backendReady)) {
    stopPid(snapshot.backendPid);
    await sleep(800);
  }

  if (snapshot.frontendPid && !snapshot.frontendHealthy) {
    stopPid(snapshot.frontendPid);
    await sleep(800);
  }

  const afterStop = await getStackSnapshot();
  if (!afterStop.backendPid) {
    restartedBackend = true;
  }
  if (!afterStop.frontendPid) {
    restartedFrontend = true;
  }

  await start();
  console.log(
    `repair completed: backend=${restartedBackend ? 'restarted' : 'kept'}, frontend=${restartedFrontend ? 'restarted' : 'kept'}`
  );
}

async function status() {
  const snapshot = await getStackSnapshot();
  const { state } = snapshot;

  console.log(JSON.stringify({
    startedAt: state.startedAt || null,
    backend: {
      pid: snapshot.backendPid,
      alive: snapshot.backendAlive,
      healthy: snapshot.backendHealthy,
      ready: snapshot.backendReady,
      url: `http://127.0.0.1:${state.backendPort || backendPort}`,
    },
    frontend: {
      pid: snapshot.frontendPid,
      alive: snapshot.frontendAlive,
      healthy: snapshot.frontendHealthy,
      url: `http://127.0.0.1:${state.frontendPort || frontendPort}`,
    },
  }, null, 2));
}

const command = process.argv[2] || 'status';

if (command === 'start') {
  await start();
} else if (command === 'stop') {
  stop();
} else if (command === 'repair') {
  await repair();
} else if (command === 'status') {
  await status();
} else {
  console.error(`unsupported command: ${command}`);
  process.exit(1);
}
