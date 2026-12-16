#!/usr/bin/env node

/**
 * Real-environment acceptance for agent delivery and the fixed UAT environment.
 *
 * Binds a dev machine, starts a workstation agent, registers a workspace over the
 * demo application and delivers it to the project's UAT environment: a first
 * version, a second one, a version that must fail verification, a rollback to the
 * first, then stop and start. It checks who may reach the office address (through the
 * ingress, unless --without-ingress), and only when asked (--with-public-exposure) a
 * public exposure from request to revocation.
 *
 * What the run does to the project's UAT environment is put back at the end: the
 * version that ran before the run is rolled back to, and an environment the run
 * created itself is stopped. The delivery runs, versions and audit records it
 * produced stay, as records of what happened.
 *
 * Usage: node tools/delivery-uat-smoke.mjs [--with-public-exposure] [--without-ingress] [--allow-mock] [--keep]
 *
 *   --with-public-exposure  also request, approve (TLS) and revoke a public exposure;
 *                          needs E2E_PUBLIC_HOST. Off by default.
 *   --without-ingress       the cluster has no ingress controller: the steps that need the
 *                          office address are reported as skipped, with that reason, and
 *                          everything else runs. Access through the office ingress is then
 *                          NOT verified, and the report says so. Cannot be combined with
 *                          --with-public-exposure, which needs the ingress too.
 *   --allow-mock            let the run continue against mock providers to check the
 *                          script's own plumbing. Such a run is never an acceptance:
 *                          it needs a real cluster, and says so in its report.
 *   --keep                  leave the dev binding, the workspace and the built images.
 *
 * Environment: E2E_API_BASE (default http://127.0.0.1:3001/api), E2E_ADMIN_EMAIL and
 * E2E_ADMIN_PASSWORD, E2E_DEVELOPER_EMAIL and E2E_DEVELOPER_PASSWORD, E2E_OUTSIDER_EMAIL
 * and E2E_OUTSIDER_PASSWORD (a user with no grant), E2E_PROJECT_ID (default: the
 * developer's first project with a namespace), E2E_INGRESS_ADDRESS (where the office
 * host is reached, host or host:port, when it does not resolve), E2E_PUBLIC_HOST,
 * UAT_SMOKE_BASE_IMAGE, UAT_SMOKE_DELIVERY_TIMEOUT_MS, UAT_SMOKE_REPORT.
 */

import { spawn, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { environmentTheRunCreated } from './delivery-uat-smoke-environment.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(repoRoot, 'tools', 'fixtures', 'uat-demo');
const agentScript = join(repoRoot, 'tools', 'workstation-agent.mjs');

const config = {
  apiBase: process.env.E2E_API_BASE || 'http://127.0.0.1:3001/api',
  adminEmail: process.env.E2E_ADMIN_EMAIL || 'zhangsan@company.com',
  adminPassword: process.env.E2E_ADMIN_PASSWORD || 'demo123',
  developerEmail: process.env.E2E_DEVELOPER_EMAIL || 'lisi@company.com',
  developerPassword: process.env.E2E_DEVELOPER_PASSWORD || 'demo123',
  outsiderEmail: process.env.E2E_OUTSIDER_EMAIL || 'zhaoliu@company.com',
  outsiderPassword: process.env.E2E_OUTSIDER_PASSWORD || 'demo123',
  projectId: process.env.E2E_PROJECT_ID || '',
  ingressAddress: process.env.E2E_INGRESS_ADDRESS || '',
  publicHost: process.env.E2E_PUBLIC_HOST || '',
  deliveryTimeoutMs: Number(process.env.UAT_SMOKE_DELIVERY_TIMEOUT_MS || 15 * 60_000),
  baseImage: process.env.UAT_SMOKE_BASE_IMAGE || '',
  reportPath: process.env.UAT_SMOKE_REPORT || join(repoRoot, '.runtime', 'reports', 'delivery-uat-smoke-latest.json'),
};

const FINISHED = new Set(['succeeded', 'failed', 'cancelled', 'blocked']);
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

const KNOWN_FLAGS = new Set(['--with-public-exposure', '--without-ingress', '--allow-mock', '--keep', '--help']);
const flags = new Set(process.argv.slice(2));
const unknownFlags = [...flags].filter((flag) => !KNOWN_FLAGS.has(flag));

const summary = [];
const facts = {};
const startedAt = new Date();

class SmokeFailure extends Error {}

function step(name, status, detail) {
  summary.push({ name, status, detail });
  const mark = { passed: 'PASS', warning: 'WARN', failed: 'FAIL', skipped: 'SKIP' }[status];
  console.log(`[${mark}] ${name} - ${detail}`);
}

/** One named check: a false answer or a throw is a failed step, and the run stops there. */
async function check(name, run) {
  try {
    const detail = await run();
    step(name, 'passed', typeof detail === 'string' ? detail : 'ok');
  } catch (error) {
    const detail = error instanceof SmokeFailure ? error.message : `${error instanceof Error ? error.message : String(error)}`;
    step(name, 'failed', detail);
    throw new SmokeFailure(`${name}: ${detail}`);
  }
}

function requireThat(condition, message) {
  if (!condition) throw new SmokeFailure(message);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------- sessions and calls

const sessions = new Map();

async function login(email, password) {
  const response = await fetch(`${config.apiBase}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload?.success || !payload.data?.token) {
    throw new SmokeFailure(`login as ${email} failed: HTTP ${response.status} ${payload?.error || ''}`.trim());
  }
  const session = { email, password, token: payload.data.token, user: payload.data.user };
  sessions.set(email, session);
  return session;
}

async function sessionFor(email) {
  return sessions.get(email) || login(email, passwordOf(email));
}

function passwordOf(email) {
  const passwords = {
    [config.adminEmail]: config.adminPassword,
    [config.developerEmail]: config.developerPassword,
    [config.outsiderEmail]: config.outsiderPassword,
  };
  if (!(email in passwords)) throw new SmokeFailure(`no password configured for ${email}`);
  return passwords[email];
}

/**
 * Calls the API as a signed-in user (by email) or anonymously. A session that
 * expired on the way is renewed once. Answers `{ status, data, error, code }`.
 */
async function call(path, { method = 'GET', as, body, headers = {}, retryAuth = true } = {}) {
  let token;
  if (as) token = (await sessionFor(as)).token;
  const response = await fetch(`${config.apiBase}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { error: `not JSON: ${text.slice(0, 200)}` };
  }
  if (response.status === 401 && as && retryAuth) {
    sessions.delete(as);
    return call(path, { method, as, body, headers, retryAuth: false });
  }
  return { status: response.status, data: payload?.data, error: payload?.error, code: payload?.code };
}

/** A call that must succeed; anything else stops the run with the server's own words. */
async function must(path, options, { statuses = [200], label } = {}) {
  const result = await call(path, options);
  if (!statuses.includes(result.status)) {
    throw new SmokeFailure(`${label || `${options.method || 'GET'} ${path}`} answered HTTP ${result.status}, expected ${statuses.join(' or ')}${result.code ? ` [${result.code}]` : ''}${result.error ? `: ${result.error}` : ''}`);
  }
  return result.data;
}

// ---------------------------------------------------------------- ingress requests

/** GET on an ingress host. `address` says where to connect when the host itself does not resolve. */
function ingressGet({ protocol, host, address, path, cookie = '', extraHeaders = {} }) {
  const secure = protocol === 'https';
  let hostname = host;
  let port = secure ? 443 : 80;
  if (address) {
    const match = address.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
    requireThat(match, `E2E_INGRESS_ADDRESS must be a host or host:port, got "${address}"`);
    hostname = match[1].replace(/^\[|\]$/g, '');
    if (match[2]) port = Number(match[2]);
  }
  return new Promise((resolvePromise, reject) => {
    const request = (secure ? httpsRequest : httpRequest)({
      hostname,
      port,
      path,
      method: 'GET',
      // A cluster's own certificate is rarely signed by a CA this machine knows.
      rejectUnauthorized: !secure,
      ...(secure ? { servername: host } : {}),
      headers: { host, ...(cookie ? { cookie } : {}), ...extraHeaders },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolvePromise({
        status: response.statusCode || 0,
        body,
        setCookie: response.headers['set-cookie'] || [],
      }));
    });
    request.on('error', reject);
    request.setTimeout(15_000, () => request.destroy(new Error(`no answer from ${protocol}://${hostname}:${port} for host ${host}`)));
    request.end();
  });
}

function cookiePairFrom(setCookie) {
  const pair = String(setCookie || '').split(';')[0];
  const separator = pair.indexOf('=');
  return separator > 0 ? { name: pair.slice(0, separator), value: pair.slice(separator + 1) } : null;
}

function releaseOf(body) {
  try {
    return JSON.parse(body).release || '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- the run

const created = {
  contextDir: '',
  contextRoot: '',
  devEnvironmentId: '',
  workspaceId: '',
  builtTags: [],
  agent: null,
  agentLog: [],
  exposureApproved: false,
  environmentId: '',
  previous: null,
  restored: false,
};

function rememberAgentLog(chunk) {
  created.agentLog.push(...String(chunk).split('\n').filter(Boolean).map((line) => line.replace(/^.*token=[^\s]+.*$/, '[agent line with a token removed]')));
  if (created.agentLog.length > 120) created.agentLog.splice(0, created.agentLog.length - 120);
}

function stopAgent() {
  const agent = created.agent;
  if (!agent || agent.exitCode !== null) return;
  agent.kill('SIGTERM');
}

/** Removes an image the run built. One that was never built (a failed build) is not worth a word. */
function removeImage(reference) {
  const result = spawnSync('docker', ['image', 'rm', reference], { encoding: 'utf8' });
  const stderr = (result.stderr || '').trim();
  if (result.status !== 0 && !/No such image/i.test(stderr)) console.log(`[WARN] could not remove ${reference}: ${stderr.slice(0, 200)}`);
}

/** What the run leaves behind on purpose, and what it takes back. */
async function cleanup({ keep, mockRun }) {
  const notes = [];
  if (created.exposureApproved) {
    try {
      await must(`/application-environments/${created.environmentId}/public-exposure/revoke`, { method: 'POST', as: config.adminEmail, body: {} }, { label: 'revoke public exposure' });
      notes.push('public exposure revoked');
    } catch (error) {
      notes.push(`PUBLIC EXPOSURE MAY STILL BE OPEN: ${error.message}`);
    }
  }
  // A run that stopped early must not leave the smoke build in place of the user's version.
  if (created.previous && !created.restored && created.environmentId) {
    try {
      const rollback = await must(`/deliveries/${created.previous.deliveryId}/rollback`, { method: 'POST', as: config.developerEmail, body: {} }, { statuses: [201, 200], label: 'restore the previous version' });
      notes.push(`previous version restored by delivery ${rollback.id}`);
    } catch (error) {
      notes.push(`PREVIOUS VERSION NOT RESTORED: ${error.message}`);
    }
  }
  stopAgent();

  if (!keep) {
    for (const reference of created.builtTags) removeImage(reference);
    if (created.workspaceId) {
      const revoked = await call(`/workspaces/${created.workspaceId}`, { method: 'DELETE', as: config.developerEmail });
      notes.push(revoked.status === 200 ? 'workspace revoked' : `workspace not revoked: HTTP ${revoked.status}`);
    }
    if (created.devEnvironmentId) {
      const unbound = await call(`/environments/${created.devEnvironmentId}`, { method: 'DELETE', as: config.developerEmail });
      notes.push(unbound.status === 200 ? 'dev machine unbound' : `dev machine not unbound: HTTP ${unbound.status}`);
    }
  }
  if (created.contextRoot && created.contextRoot.startsWith(join(tmpdir(), 'teamwork-uat-smoke-'))) {
    await rm(created.contextRoot, { recursive: true, force: true });
  }
  return notes;
}

async function writeReport({ exitCode, mockRun, failure, notes }) {
  const report = {
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    realAcceptance: !mockRun,
    exitCode,
    failure: failure || null,
    facts,
    steps: summary,
    cleanup: notes,
    agentLogTail: failure ? created.agentLog.slice(-40) : [],
  };
  await mkdir(dirname(config.reportPath), { recursive: true });
  await writeFile(config.reportPath, `${JSON.stringify(report, null, 2)}\n`);
}

async function preflight({ allowMock, withPublicExposure }) {
  await check('backend answers', async () => {
    const response = await fetch(`${config.apiBase}/health`).catch(() => null);
    requireThat(response && response.ok, `no answer at ${config.apiBase}/health`);
    return `${config.apiBase}`;
  });
  await check('accounts sign in', async () => {
    const admin = await login(config.adminEmail, config.adminPassword);
    await login(config.developerEmail, config.developerPassword);
    let outsider = true;
    try {
      await login(config.outsiderEmail, config.outsiderPassword);
    } catch {
      outsider = false;
    }
    facts.outsiderAvailable = outsider;
    requireThat(admin.user?.role === 'admin', `${config.adminEmail} is not an admin`);
    return `admin, developer${outsider ? ', outsider' : ''} (no outsider: the denied-user check will be skipped)`;
  });
  let mockRun = false;
  await check('providers', async () => {
    const runtime = await must('/platform/runtime', { as: config.adminEmail }, { label: 'platform runtime' });
    const providers = runtime?.providers || {};
    const modes = {
      harbor: providers.harbor?.provider,
      k8s: providers.k8s?.provider,
      imagePush: providers.imagePush?.provider,
    };
    facts.providers = modes;
    facts.platform = runtime?.platform;
    mockRun = !isRealProviders(modes);
    if (mockRun && !allowMock) {
      throw new SmokeFailure(`providers are ${JSON.stringify(modes)}: this is not a real environment. Pass --allow-mock only to check the script itself.`);
    }
    return mockRun ? `mock providers ${JSON.stringify(modes)}: NOT an acceptance` : JSON.stringify(modes);
  });
  await check('docker is at hand', async () => {
    const result = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' });
    requireThat(result.status === 0, `docker version failed: ${(result.stderr || '').trim().slice(0, 200)}`);
    return `server ${result.stdout.trim()}`;
  });
  await check('demo application is in the repository', async () => {
    for (const file of ['Dockerfile', 'www/index.html', 'www/health']) {
      await readFile(join(fixtureDir, file));
    }
    return fixtureDir;
  });
  if (withPublicExposure) {
    await check('public host named', async () => {
      requireThat(config.publicHost, '--with-public-exposure needs E2E_PUBLIC_HOST');
      return config.publicHost;
    });
  }
  return mockRun;
}

async function chooseProject() {
  return check('project', async () => {
    const projects = await must('/permissions/projects', { as: config.developerEmail }, { label: 'projects' });
    const project = config.projectId
      ? projects.find((item) => item.id === config.projectId)
      : projects.find((item) => item.namespaces?.length);
    requireThat(project, config.projectId
      ? `project ${config.projectId} is not visible to ${config.developerEmail}`
      : 'the developer has no project with a namespace; set E2E_PROJECT_ID');
    facts.project = { id: project.id, name: project.name, namespaces: project.namespaces };
    return `${project.name} (${project.id}), namespace ${project.namespaces[0]}`;
  });
}

async function bindAndStartAgent(runPrefix) {
  await check('dev machine bound', async () => {
    const pkg = await must('/environments/binding-package', { method: 'POST', as: config.developerEmail, body: { deviceName: `${runPrefix}-agent` } }, { statuses: [201], label: 'binding package' });
    const bound = await must('/environments/bind-with-token', { method: 'POST', body: { token: pkg.token, deviceName: `${runPrefix}-agent`, ipAddress: '127.0.0.1', associatedTools: [] } }, { statuses: [201], label: 'bind' });
    created.devEnvironmentId = bound.environment.id;
    created.heartbeat = bound.heartbeat;
    return bound.environment.id;
  });
  await check('agent online with the build capability', async () => {
    const heartbeat = created.heartbeat;
    const wsEndpoint = heartbeat.wsEndpoint || heartbeat.endpoint.replace(/^http/, 'ws').replace(/\/api\/.*$/, '');
    const agent = spawn(process.execPath, [
      agentScript,
      '--endpoint', heartbeat.endpoint,
      '--environment-id', created.devEnvironmentId,
      '--token', heartbeat.token,
      '--transport', 'ws',
      '--ws-endpoint', wsEndpoint,
      '--agent-type', 'generic',
      '--interval', '5',
      // The agent accepts a workspace root only when it equals a registered root, character for character.
      '--allowed-root', created.contextDir,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    created.agent = agent;
    agent.stdout.on('data', rememberAgentLog);
    agent.stderr.on('data', rememberAgentLog);
    agent.on('exit', () => { created.agentLog.push('[agent exited]'); });
    const deadline = Date.now() + 60_000;
    while (Date.now() <= deadline) {
      if (agent.exitCode !== null) throw new SmokeFailure(`agent exited with code ${agent.exitCode}`);
      const environment = await must(`/environments/${created.devEnvironmentId}`, { as: config.developerEmail }, { label: 'dev machine' });
      if (environment.status === 'online' && (environment.agentCapabilities || []).includes('image.build')) {
        return `${environment.lastHeartbeatTransport || 'ws'}, capabilities ${environment.agentCapabilities.join(',')}`;
      }
      await sleep(2_000);
    }
    throw new SmokeFailure(`agent did not come online in 60 s; last agent output: ${created.agentLog.slice(-3).join(' | ')}`);
  });
}

async function registerWorkspace(projectId) {
  await check('workspace registered', async () => {
    const workspace = await must('/workspaces/register', {
      method: 'POST',
      as: config.developerEmail,
      body: {
        projectId,
        environmentId: created.devEnvironmentId,
        name: facts.runPrefix,
        rootReference: created.contextDir,
        defaultDockerfile: 'Dockerfile',
      },
    }, { statuses: [201], label: 'workspace register' });
    created.workspaceId = workspace.id;
    requireThat(!('rootReference' in workspace), 'the workspace answer carries the host path');
    return workspace.id;
  });
}

function releaseFor(label) {
  return `${facts.runPrefix}/${label}`;
}

/** Writes the version's pages into the build context; `broken` takes the health page away. */
async function prepareContext(label, { broken = false } = {}) {
  const release = releaseFor(label);
  await writeFile(join(created.contextDir, 'www', 'index.html'), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>UAT demo</title></head><body><h1>TeamWork UAT demo</h1><p>release: ${release}</p></body></html>\n`);
  const health = join(created.contextDir, 'www', 'health');
  if (broken) await rm(health, { force: true });
  else await writeFile(health, `${JSON.stringify({ ok: true, release })}\n`);
  if (config.baseImage) {
    const dockerfile = await readFile(join(created.contextDir, 'Dockerfile'), 'utf8');
    await writeFile(join(created.contextDir, 'Dockerfile'), dockerfile.replace(/^FROM .*$/m, `FROM ${config.baseImage}`));
  }
  return release;
}

async function createDelivery(label, { broken = false } = {}) {
  const release = await prepareContext(label, { broken });
  const run = await must('/deliveries', {
    method: 'POST',
    as: config.developerEmail,
    headers: { 'Idempotency-Key': `${facts.runPrefix}-${label}` },
    body: {
      workspaceId: created.workspaceId,
      tag: label,
      config: { appName: 'uat-demo', port: 8080, replicas: 1, protocol: 'http', healthPath: '/health' },
    },
  }, { statuses: [202], label: 'create delivery' });
  created.builtTags.push(`${facts.runPrefix}:${label}`);
  return { run, release };
}

/** Reads the run until the server finishes it, sampling the office address meanwhile when there is one. */
async function waitDelivery(run, { label, sample }) {
  const deadline = Date.now() + config.deliveryTimeoutMs;
  let detail = run;
  let nextSample = 0;
  while (Date.now() <= deadline) {
    detail = await must(`/deliveries/${run.id}`, { as: config.developerEmail }, { label: `delivery ${label}` });
    if (FINISHED.has(detail.status)) return detail;
    if (sample && Date.now() >= nextSample) {
      nextSample = Date.now() + 2_000;
      await sample();
    }
    await sleep(2_000);
  }
  throw new SmokeFailure(`delivery ${label} (${run.id}) was still ${detail.status} after ${config.deliveryTimeoutMs / 60_000} min`);
}

async function readEnvironment() {
  return must(`/application-environments/${created.environmentId}`, { as: config.developerEmail }, { label: 'environment' });
}

/** The project's UAT environments as the developer sees them; the route answers the list under an `environments` key. */
async function environmentsOfTheProject() {
  const { environments } = await must('/access/environments', { as: config.developerEmail }, { label: 'environments' });
  return environments.filter((item) => item.projectId === facts.project.id);
}

/**
 * Sends the same request an ingress sends to the platform's authorize endpoint:
 * the office one decides by session or grant, the public one by the share cookie.
 */
async function authorizeDecision({ as, host, cookie = '', kind = 'office' }) {
  const headers = { 'x-forwarded-host': host };
  if (cookie) headers.cookie = cookie;
  const path = kind === 'public' ? '/access/public/authorize' : '/access/authorize';
  const result = await call(path, { method: 'POST', as, headers, retryAuth: false });
  return result.status;
}

/** The provider names that stand for the real thing. Any other name makes the run no acceptance. */
const REAL_PROVIDERS = {
  harbor: ['real'],
  k8s: ['real'],
  imagePush: ['docker-cli', 'workstation-agent'],
};

/** Whether every provider the platform reports stands for the real thing. */
function isRealProviders(modes) {
  return Object.entries(REAL_PROVIDERS).every(([name, real]) => real.includes(modes[name]));
}

function describe(error) {
  return error instanceof SmokeFailure ? error.message : `${error instanceof Error ? error.message : String(error)}`;
}

async function main() {
  if (flags.has('--help') || unknownFlags.length) {
    if (unknownFlags.length) console.error(`Unknown argument(s): ${unknownFlags.join(' ')}\n`);
    console.log('Usage: node tools/delivery-uat-smoke.mjs [--with-public-exposure] [--without-ingress] [--allow-mock] [--keep]');
    return unknownFlags.length ? 2 : 0;
  }
  const withPublicExposure = flags.has('--with-public-exposure');
  const withoutIngress = flags.has('--without-ingress');
  const allowMock = flags.has('--allow-mock');
  const keep = flags.has('--keep');
  if (withoutIngress && withPublicExposure) {
    console.error('--without-ingress cannot be combined with --with-public-exposure: the public exposure is reached through the ingress too.');
    return 2;
  }
  // Lower case letters, digits and separators: a name Docker accepts for an image.
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/T/, '-').replace(/\..+/, '');
  facts.runPrefix = `uat-smoke-${stamp}`;
  let mockRun = false;
  let failure = null;

  try {
    mockRun = await preflight({ allowMock, withPublicExposure });

    await check('build context prepared', async () => {
      created.contextRoot = await mkdtemp(join(tmpdir(), 'teamwork-uat-smoke-'));
      created.contextDir = join(created.contextRoot, 'app');
      await mkdir(join(created.contextDir, 'www'), { recursive: true });
      for (const file of ['Dockerfile', 'www/index.html', 'www/health']) {
        await copyFile(join(fixtureDir, file), join(created.contextDir, file));
      }
      return created.contextDir;
    });

    await chooseProject();
    await bindAndStartAgent(facts.runPrefix);
    await registerWorkspace(facts.project.id);

    await check('the UAT environment as it is before the run', async () => {
      const [existing] = await environmentsOfTheProject();
      if (!existing) return 'none yet: the run will create it and stop it at the end';
      const detail = await must(`/application-environments/${existing.id}`, { as: config.developerEmail }, { label: 'environment' });
      created.environmentId = existing.id;
      created.previous = {
        id: existing.id,
        status: detail.status,
        currentVersionId: detail.currentVersionId || '',
        deliveryId: detail.currentVersion?.deliveryId || '',
        tag: detail.currentVersion?.tag || '',
        verified: detail.currentVersion?.status === 'verified',
        officeHost: detail.officeHost || '',
      };
      return detail.currentVersion ? `current version ${created.previous.tag}, status ${detail.status}` : `no version yet, status ${detail.status}`;
    });

    // ---- first version
    const first = await createDelivery('v1');
    const firstDetail = await waitDelivery(first.run, { label: 'v1' });
    facts.v1 = { id: firstDetail.id, status: firstDetail.status, image: firstDetail.image };
    await check('first delivery succeeds with a digest', async () => {
      requireThat(firstDetail.status === 'succeeded', `delivery ${firstDetail.id} ended ${firstDetail.status}${firstDetail.error ? `: ${firstDetail.error.code} ${firstDetail.error.message}` : ''}`);
      requireThat(firstDetail.buildProvider === 'agent-docker', `built by ${firstDetail.buildProvider}`);
      if (mockRun) return `succeeded through ${facts.runPrefix} (digest not checked against a real registry)`;
      requireThat(DIGEST_PATTERN.test(firstDetail.image?.digest || ''), `no sha256 digest on the delivery: ${JSON.stringify(firstDetail.image)}`);
      return `delivery ${firstDetail.id}, ${firstDetail.image.repository}:${firstDetail.image.tag} ${firstDetail.image.digest}`;
    });

    const office = { host: '', protocol: 'http', reachable: false, readings: null };
    await check('fixed UAT environment and its stable address', async () => {
      // A delivery's own environmentId names the dev machine that built it; the
      // UAT environment is the project's, and the run says so through its address.
      const [existing] = await environmentsOfTheProject();
      requireThat(existing, 'no UAT environment for the project after a successful delivery');
      if (!created.environmentId) created.environmentId = existing.id;
      requireThat(created.environmentId === existing.id, 'the delivery created a second environment for the project');
      const environment = await readEnvironment();
      office.host = environment.officeHost;
      requireThat(/^uat-[0-9a-f]{8}\..+/.test(office.host) || environment.key === 'uat', `unexpected environment: ${JSON.stringify({ key: environment.key, officeHost: office.host })}`);
      requireThat(environment.currentVersion?.tag === 'v1', `current version is ${environment.currentVersion?.tag}`);
      facts.environment = { id: environment.id, officeHost: office.host, url: firstDetail.url };
      return `${office.host}`;
    });

    await check('office access is decided by a grant', async () => {
      const anonymous = await authorizeDecision({ host: office.host });
      requireThat(anonymous === 401 || anonymous === 302, `anonymous office request answered ${anonymous}`);
      const developer = await authorizeDecision({ as: config.developerEmail, host: office.host });
      requireThat(developer === 200, `the environment's creator answered ${developer}`);
      let outsider = 'skipped: no outsider account';
      if (facts.outsiderAvailable) {
        const denied = await authorizeDecision({ as: config.outsiderEmail, host: office.host });
        requireThat(denied === 403, `a user without a grant answered ${denied}`);
        outsider = 'a user without a grant: 403';
      }
      return `anonymous: ${anonymous}; creator: 200; ${outsider}`;
    });

    if (!mockRun && !withoutIngress) {
      await check('the office address serves through the ingress', async () => {
        const protocol = facts.platform?.ingressProtocol === 'https' ? 'https' : 'http';
        office.protocol = protocol;
        // The controller may still be loading the freshly created Ingress (its
        // default backend answers 404 before that). Wait until the address
        // really serves, then judge who may reach it.
        let allowed = { status: 0, body: '' };
        for (let attempt = 0; attempt < 30 && allowed.status !== 200; attempt += 1) {
          if (attempt > 0) await sleep(2_000);
          allowed = await ingressGet({ protocol, host: office.host, address: config.ingressAddress, path: '/health', cookie: `auth_token=${sessions.get(config.developerEmail).token}` }).catch(() => ({ status: 0, body: '' }));
        }
        requireThat(allowed.status === 200, `request with a session answered ${allowed.status}`);
        requireThat(releaseOf(allowed.body) === first.release, `served release "${releaseOf(allowed.body)}", expected ${first.release}`);
        const denied = await ingressGet({ protocol, host: office.host, address: config.ingressAddress, path: '/health' });
        requireThat(denied.status !== 200, `anonymous request answered ${denied.status}: the office ingress has no forward-auth (PLATFORM_ACCESS_AUTHORIZE_URL)`);
        office.reachable = true;
        return `anonymous ${denied.status}, signed-in creator 200, release ${first.release}`;
      });
    } else {
      // Skipped is not passed: the run goes on, and the report keeps saying this was not looked at.
      step('the office address serves through the ingress', 'skipped', withoutIngress
        ? '--without-ingress: no ingress controller in this cluster; access through the office address was NOT checked'
        : 'no ingress behind mock providers');
      if (withoutIngress) facts.officeAddress = 'NOT checked: --without-ingress';
    }

    const sample = office.reachable
      ? async () => {
        office.readings.attempts += 1;
        try {
          const answer = await ingressGet({ protocol: office.protocol, host: office.host, address: config.ingressAddress, path: '/health', cookie: `auth_token=${sessions.get(config.developerEmail).token}` });
          if (answer.status !== 200) office.readings.failures += 1;
          else office.readings.releases.add(releaseOf(answer.body));
        } catch {
          office.readings.failures += 1;
        }
      }
      : null;

    // ---- second version, watched while it rolls out
    office.readings = { attempts: 0, failures: 0, releases: new Set() };
    const second = await createDelivery('v2');
    const secondDetail = await waitDelivery(second.run, { label: 'v2', sample });
    await check('second delivery succeeds and the old version serves until it is verified', async () => {
      requireThat(secondDetail.status === 'succeeded', `delivery ${secondDetail.id} ended ${secondDetail.status}: ${secondDetail.error?.message || ''}`);
      const environment = await readEnvironment();
      requireThat(environment.currentVersion?.tag === 'v2', `current version is ${environment.currentVersion?.tag}`);
      if (!sample) return `delivery ${secondDetail.id}; no address to watch behind mock providers`;
      const readings = office.readings;
      facts.keepAlive = { attempts: readings.attempts, failures: readings.failures, releases: [...readings.releases] };
      requireThat(readings.failures === 0, `${readings.failures} of ${readings.attempts} requests failed while v2 rolled out`);
      requireThat(readings.releases.has(first.release) || readings.attempts === 0, 'the old version was not seen while the new one rolled out');
      return `${readings.attempts} requests, ${readings.failures} failures, releases seen: ${[...readings.releases].join(', ') || 'none during rollout'}`;
    });

    // ---- a version that must fail verification, leaving the old one in place
    if (mockRun) {
      step('a failed verification keeps the old version', 'skipped', 'verification always passes behind mock providers');
    } else {
      office.readings = { attempts: 0, failures: 0, releases: new Set() };
      const third = await createDelivery('v3', { broken: true });
      const thirdDetail = await waitDelivery(third.run, { label: 'v3', sample });
      await check('a failed verification keeps the old version', async () => {
        requireThat(thirdDetail.status === 'failed', `the broken version ended ${thirdDetail.status}`);
        // A run's own stage reads `complete` once it has ended; the timeline says which stage failed.
        const failed = (thirdDetail.stages || []).filter((item) => item.status === 'failed').map((item) => item.name);
        requireThat(failed.join(', ') === 'verify', `it failed at ${failed.join(', ') || thirdDetail.stage}, expected verify: ${thirdDetail.error?.message || ''}`);
        const environment = await readEnvironment();
        requireThat(environment.currentVersion?.tag === 'v2', `current version is ${environment.currentVersion?.tag} after the failure`);
        requireThat(environment.status === 'degraded', `environment status is ${environment.status}`);
        const readings = office.readings;
        facts.failedRollout = { id: thirdDetail.id, error: thirdDetail.error, attempts: readings.attempts, failures: readings.failures };
        requireThat(readings.failures === 0, `${readings.failures} of ${readings.attempts} requests failed while the broken version was tried`);
        return `delivery ${thirdDetail.id} failed at verify (${thirdDetail.error?.code}); ${readings.attempts} requests, ${readings.failures} failures; v2 still current`;
      });
    }

    // ---- rollback to the first version
    const rollback = await must(`/deliveries/${firstDetail.id}/rollback`, { method: 'POST', as: config.developerEmail, body: {} }, { statuses: [201], label: 'rollback' });
    const rollbackDetail = await waitDelivery(rollback, { label: 'rollback' });
    await check('rollback is a new delivery that restores the first version', async () => {
      requireThat(rollbackDetail.rollbackOfDeliveryId === firstDetail.id, 'the rollback does not name the delivery it returns to');
      requireThat(rollbackDetail.status === 'succeeded', `rollback ${rollbackDetail.id} ended ${rollbackDetail.status}: ${rollbackDetail.error?.message || ''}`);
      const environment = await readEnvironment();
      requireThat(environment.currentVersion?.tag === 'v1', `current version is ${environment.currentVersion?.tag}`);
      requireThat(environment.status === 'ready', `environment status is ${environment.status}`);
      const original = await must(`/deliveries/${firstDetail.id}`, { as: config.developerEmail }, { label: 'first delivery' });
      requireThat(original.status === 'succeeded' && !original.rollbackOfDeliveryId, 'the first delivery was rewritten by the rollback');
      if (!office.reachable) return `delivery ${rollbackDetail.id}; v1 current again`;
      // The endpoint flips to the restored version while the old pods drain, so
      // like the start check below: sample until the first release comes back.
      let release = '';
      for (let attempt = 0; attempt < 30 && release !== first.release; attempt += 1) {
        if (attempt > 0) await sleep(2_000);
        const answer = await ingressGet({ protocol: office.protocol, host: office.host, address: config.ingressAddress, path: '/health', cookie: `auth_token=${sessions.get(config.developerEmail).token}` }).catch(() => ({ status: 0, body: '' }));
        release = answer.status === 200 ? releaseOf(answer.body) : '';
      }
      requireThat(release === first.release, `after the rollback the address did not serve ${first.release} again (last saw "${release}")`);
      return `delivery ${rollbackDetail.id}; v1 current and served again`;
    });

    // ---- stop and start
    await check('stop and start', async () => {
      const stopped = await must(`/application-environments/${created.environmentId}/stop`, { method: 'POST', as: config.developerEmail, body: {} }, { label: 'stop' });
      requireThat(stopped.status === 'stopped', `after stop the status is ${stopped.status}`);
      if (office.reachable) {
        // The endpoint change reaches the balancer a beat after stop answers.
        let code = 200;
        for (let attempt = 0; attempt < 15 && code === 200; attempt += 1) {
          if (attempt > 0) await sleep(1_000);
          const answer = await ingressGet({ protocol: office.protocol, host: office.host, address: config.ingressAddress, path: '/health', cookie: `auth_token=${sessions.get(config.developerEmail).token}` }).catch(() => ({ status: 0, body: '' }));
          code = answer.status;
        }
        requireThat(code !== 200, `the office address still answers ${code} while stopped`);
      }
      const started = await must(`/application-environments/${created.environmentId}/start`, { method: 'POST', as: config.developerEmail, body: {} }, { label: 'start' });
      requireThat(started.status === 'ready', `after start the status is ${started.status}`);
      requireThat(started.currentVersionId, 'no current version after start');
      if (!office.reachable) return 'stopped, then ready again';
      let release = '';
      for (let attempt = 0; attempt < 30 && release !== first.release; attempt += 1) {
        await sleep(2_000);
        const answer = await ingressGet({ protocol: office.protocol, host: office.host, address: config.ingressAddress, path: '/health', cookie: `auth_token=${sessions.get(config.developerEmail).token}` }).catch(() => ({ status: 0, body: '' }));
        release = answer.status === 200 ? releaseOf(answer.body) : '';
      }
      requireThat(release === first.release, `after start the address did not serve ${first.release} again`);
      return `stopped (address off), started (serving ${release})`;
    });

    if (withPublicExposure) await publicExposure({ mockRun, office });

    step('run', 'passed', mockRun
      ? 'every check that mock providers allow passed; THIS IS NOT AN ACCEPTANCE'
      : withoutIngress
        ? 'every check that needs no office address passed; access through the office ingress was NOT checked (--without-ingress)'
        : 'every check passed');
  } catch (error) {
    failure = describe(error);
    console.error(`[FAIL] run stopped: ${failure}`);
  } finally {
    // The run's own version is not what the project had: give the project's version back.
    if (created.previous?.verified && created.previous.deliveryId && created.environmentId) {
      const environment = await readEnvironment().catch(() => null);
      if (environment && environment.currentVersionId !== created.previous.currentVersionId) {
        try {
          const restore = await must(`/deliveries/${created.previous.deliveryId}/rollback`, { method: 'POST', as: config.developerEmail, body: {} }, { statuses: [201, 200], label: 'restore the previous version' });
          await waitDelivery(restore, { label: 'restore' });
          created.restored = true;
          step('previous version restored', 'passed', `delivery ${restore.id}`);
        } catch (error) {
          step('previous version restored', 'failed', describe(error));
        }
      } else {
        created.restored = true;
      }
    } else if (created.previous && created.environmentId && !created.previous.verified) {
      step('previous version restored', 'warning', `the environment had no verified version to return to; the run's version stays (status ${created.previous.status} before the run)`);
      created.restored = true;
    } else if (created.previous === null) {
      // The run created this environment: leave it stopped rather than serving a demo build.
      const own = await environmentTheRunCreated(created, { projectId: facts.project?.id, listed: environmentsOfTheProject });
      if (own) {
        const stopped = await call(`/application-environments/${own}/stop`, { method: 'POST', as: config.developerEmail, body: {} });
        step('environment the run created is stopped', stopped.status === 200 ? 'passed' : 'warning', `HTTP ${stopped.status}`);
      }
      created.restored = true;
    }
    const notes = await cleanup({ keep, mockRun }).catch((error) => [`cleanup failed: ${describe(error)}`]);
    for (const note of notes) console.log(`[cleanup] ${note}`);
    const failed = summary.some((item) => item.status === 'failed');
    const exitCode = failed || failure ? 1 : 0;
    await writeReport({ exitCode, mockRun, failure, notes });
    console.log(`report: ${config.reportPath}`);
    if (mockRun) console.log('NOT AN ACCEPTANCE: at least one provider is a mock.');
    if (facts.officeAddress) console.log('NOT CHECKED: access through the office ingress (--without-ingress).');
    return exitCode;
  }
}

/** Request, admin approval with TLS, the one-time share link, and revocation. */
async function publicExposure({ mockRun, office }) {
  const host = config.publicHost;
  const root = `/application-environments/${created.environmentId}`;
  await check('public exposure is closed until an admin approves it', async () => {
    const requested = await must(`${root}/public-exposure/request`, { method: 'POST', as: config.developerEmail, body: { publicHost: host } }, { statuses: [202], label: 'request exposure' });
    requireThat(requested.state === 'pending' || requested.status === 'pending', `the request is ${requested.state || requested.status}`);
    const anonymous = await authorizeDecision({ host, kind: 'public' });
    requireThat(anonymous === 401 || anonymous === 403, `anonymous public request answered ${anonymous}`);
    return 'pending; anonymous: denied';
  });
  let shareCookie = '';
  await check('approval turns it on with TLS', async () => {
    const approved = await must(`${root}/public-exposure/approve`, { method: 'POST', as: config.adminEmail, body: { tls: true } }, { label: 'approve exposure' });
    created.exposureApproved = true;
    requireThat((approved.state || approved.status) === 'active' || (approved.state || approved.status) === 'approved', `after approval the exposure is ${approved.state || approved.status}`);
    requireThat(approved.tls === true, 'the approval did not switch TLS on');
    const access = await must(`${root}/access`, { as: config.adminEmail }, { label: 'access' });
    requireThat(access.publicExposure?.state === 'active' && access.publicExposure.tls === true, `access view shows ${JSON.stringify(access.publicExposure && { state: access.publicExposure.state, tls: access.publicExposure.tls })}`);
    facts.publicExposure = { host, state: 'active', tls: true };
    return `${host}, TLS on`;
  });
  await check('the share link is one-time and buys a scoped cookie', async () => {
    const link = await must('/access/public-share/links', { method: 'POST', as: config.adminEmail, body: { environmentId: created.environmentId, host } }, { statuses: [201], label: 'share link' });
    requireThat(typeof link.url === 'string' && link.expiresIn <= 600, 'no link, or a lifetime over ten minutes');
    const first = await openLink(link, host);
    requireThat(first.status === 302 && first.setCookie.length > 0, `the link answered ${first.status} with ${first.setCookie.length} cookies: ${String(first.body).slice(0, 200)}`);
    const pair = cookiePairFrom(first.setCookie[0]);
    requireThat(pair && /httponly/i.test(first.setCookie[0]), 'the exchange cookie is not HttpOnly');
    shareCookie = `${pair.name}=${pair.value}`;
    const replay = await openLink(link, host);
    requireThat(replay.status === 403, `a second use of the link answered ${replay.status}`);
    return `one use, then ${replay.status}; cookie HttpOnly, lifetime ${first.setCookie[0].match(/max-age=(\d+)/i)?.[1] || '?'} s`;
  });
  await check('the public cookie reaches this environment only', async () => {
    const allowed = await authorizeDecision({ host, cookie: shareCookie, kind: 'public' });
    requireThat(allowed === 200, `the public cookie answered ${allowed}`);
    const other = await authorizeDecision({ host: `other.${host}`, cookie: shareCookie, kind: 'public' });
    requireThat(other === 403, `the same cookie on another host answered ${other}`);
    const officeAnswer = await authorizeDecision({ host: office.host, cookie: shareCookie });
    requireThat(officeAnswer !== 200, `the public cookie opened the office address: ${officeAnswer}`);
    return 'its own host: 200; another host and the office address: refused';
  });
  if (!mockRun) {
    await check('the public host serves through the ingress', async () => {
      const protocol = 'https';
      const anonymous = await ingressGet({ protocol, host, address: config.ingressAddress, path: '/health' });
      requireThat(anonymous.status !== 200, `anonymous public request answered ${anonymous.status}`);
      const allowed = await ingressGet({ protocol, host, address: config.ingressAddress, path: '/health', cookie: shareCookie });
      requireThat(allowed.status === 200, `public request with the share cookie answered ${allowed.status}`);
      return `anonymous ${anonymous.status}, with the share cookie 200`;
    });
  } else {
    step('the public host serves through the ingress', 'skipped', 'no ingress behind mock providers');
  }
  await check('revocation closes it at once', async () => {
    const revoked = await must(`${root}/public-exposure/revoke`, { method: 'POST', as: config.adminEmail, body: {} }, { label: 'revoke exposure' });
    created.exposureApproved = false;
    requireThat((revoked.state || revoked.status) === 'revoked', `after revocation the exposure is ${revoked.state || revoked.status}`);
    const refused = await authorizeDecision({ host, cookie: shareCookie, kind: 'public' });
    requireThat(refused === 403, `the share cookie still answered ${refused} after revocation`);
    return 'cookie refused: 403';
  });
}

/**
 * Opens the share link the way a browser does: at the address it names, with that
 * host. A link that names the public host is reached through the ingress address.
 */
async function openLink(link, publicHost) {
  const url = new URL(link.url);
  const onPublicHost = url.hostname === publicHost;
  return ingressGet({
    protocol: url.protocol.replace(':', ''),
    host: onPublicHost ? publicHost : url.hostname,
    address: onPublicHost ? config.ingressAddress : url.host,
    path: `${url.pathname}${url.search}`,
  });
}

// Only a direct invocation runs; importing the file (a syntax check, a test) does nothing.
if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
