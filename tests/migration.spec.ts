import { test, expect, Page, Route } from '@playwright/test';

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5173';
const BACKEND_URL = process.env.PLAYWRIGHT_BACKEND_URL || 'http://127.0.0.1:33003';

async function login(page: Page) {
  const response = await page.request.post(`${BACKEND_URL}/api/auth/login`, {
    data: { email: 'zhangsan@company.com', password: 'demo123' },
  });
  expect(response.ok()).toBe(true);
  const cookies = response.headersArray()
    .filter((header) => header.name.toLowerCase() === 'set-cookie')
    .map((header) => {
      const pair = header.value.split(';')[0];
      const separator = pair.indexOf('=');
      return {
        name: pair.slice(0, separator),
        value: pair.slice(separator + 1),
        url: BASE_URL,
        httpOnly: true,
        sameSite: 'Strict' as const,
      };
    });
  await page.context().addCookies(cookies);
  await page.goto(BASE_URL);
}

function fulfillJson(route: Route, data: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ success: status < 400, data }) });
}

const agentEnvironments = [
  { id: 'env-codex', userId: '1', deviceName: 'Codex 工作站', ipAddress: '10.0.0.40', dockerConfigured: true, harborTrusted: true, associatedTools: [], lastConnected: new Date().toISOString(), lastHeartbeatClientType: 'codex', agentProtocolVersion: 'teamwork.agent.v1', agentCapabilities: ['image.push', 'docker.inventory'], status: 'online', createdAt: '' },
  { id: 'env-zcode', userId: '1', deviceName: 'ZCode 工作站', ipAddress: '10.0.0.41', dockerConfigured: true, harborTrusted: true, associatedTools: [], lastConnected: new Date().toISOString(), lastHeartbeatClientType: 'zcode', agentProtocolVersion: 'teamwork.agent.v1', agentCapabilities: ['image.push', 'docker.inventory'], status: 'online', createdAt: '' },
  { id: 'env-kimi', userId: '1', deviceName: 'Kimi Code 工作站', ipAddress: '10.0.0.42', dockerConfigured: true, harborTrusted: true, associatedTools: [], lastConnected: new Date().toISOString(), lastHeartbeatClientType: 'kimi-code', agentProtocolVersion: 'teamwork.agent.v1', agentCapabilities: ['image.push', 'docker.inventory'], status: 'online', createdAt: '' },
];

test('migration center supports inventory, confirmation, apply and awaiting cutover', async ({ page }) => {
  let status = 'running';
  let currentStage = 'inventory';
  let createPayload: Record<string, unknown> = {};
  const run = () => ({
    id: 'run-ui-success', projectId: '1', environmentId: 'env-zcode', name: 'UI migration',
    source: { kind: 'docker-desktop', reference: 'demo' }, target: { namespace: 'production' },
    status, currentStage,
    plan: {
      services: [{ name: 'demo', image: 'nginx:1.27', ports: [80], envKeys: [], dependencies: [], mounts: [] }],
      risks: [], manifest: '', checks: [], secretValue: 'secret-value',
    },
    stages: [{ stage: currentStage, status: currentStage === 'verify' ? 'passed' : 'running', operationIds: ['op-1'] }],
    createdBy: '1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });

  await page.route('**/api/environments', (route) => fulfillJson(route, agentEnvironments));
  await page.route(/\/api\/migrations(?:\/|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/migrations' && request.method() === 'GET') return fulfillJson(route, status === 'running' ? [] : [run()]);
    if (url.pathname === '/api/migrations' && request.method() === 'POST') {
      createPayload = request.postDataJSON();
      status = 'running';
      currentStage = 'inventory';
      return fulfillJson(route, run(), 201);
    }
    if (url.pathname === '/api/migrations/run-ui-success' && request.method() === 'GET') {
      if (currentStage === 'inventory') {
        currentStage = 'plan';
        status = 'draft';
      }
      return fulfillJson(route, run());
    }
    if (url.pathname.endsWith('/plan/confirm')) {
      currentStage = 'validate';
      status = 'ready';
      return fulfillJson(route, run());
    }
    if (url.pathname.endsWith('/start')) {
      currentStage = 'awaiting_cutover';
      status = 'awaiting_cutover';
      return fulfillJson(route, run());
    }
    return fulfillJson(route, run());
  });

  await login(page);
  await page.getByRole('button', { name: '应用部署' }).click();
  await page.getByRole('button', { name: '迁移中心' }).click();
  await page.getByTestId('migration-project').selectOption('1');
  await page.getByTestId('migration-environment').selectOption('env-zcode');
  await page.getByTestId('migration-source').fill('demo');
  await page.getByTestId('migration-start-inventory').click();
  expect(createPayload.environmentId).toBe('env-zcode');

  await expect(page.getByTestId('migration-run')).toBeVisible();
  await page.getByTestId('migration-confirm-plan').click();
  await page.getByTestId('migration-start').click();
  await expect(page.getByText('awaiting_cutover', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('人工切换说明')).toBeVisible();
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  expect(storage).not.toContain('secret-value');
  expect(storage).not.toContain('api-token');
});

test('migration center exposes recovery and verification failures without allowing cutover', async ({ page }) => {
  await page.route('**/api/environments', (route) => fulfillJson(route, agentEnvironments));
  await page.route(/\/api\/migrations(?:\/|$)/, async (route) => {
    const run = {
      id: 'run-ui-blocked', projectId: '1', environmentId: 'env-zcode', name: 'Blocked migration',
      source: { kind: 'docker-desktop', reference: 'demo' }, target: { namespace: 'production' },
      status: 'blocked', currentStage: 'verify',
      plan: { services: [], risks: [{ code: 'job-failed', message: '初始化 Job 失败', blocking: true }], manifest: '', checks: [] },
      stages: [{ stage: 'verify', status: 'blocked', operationIds: ['op-blocked'], detail: '正在对账初始化结果' }],
      createdBy: '1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/migrations' && request.method() === 'GET') return fulfillJson(route, [run]);
    if (url.pathname.endsWith('/retry')) return fulfillJson(route, { ...run, status: 'ready', currentStage: 'validate' });
    return fulfillJson(route, run);
  });

  await login(page);
  await page.getByRole('button', { name: '应用部署' }).click();
  await page.getByRole('button', { name: '迁移中心' }).click();
  await expect(page.getByText('blocked', { exact: true })).toBeVisible();
  await expect(page.getByText('正在对账初始化结果')).toBeVisible();
  await expect(page.getByText('初始化 Job 失败')).toBeVisible();
  await expect(page.getByTestId('migration-retry')).toBeVisible();
  await expect(page.getByTestId('migration-start')).toHaveCount(0);
  await expect(page.getByText('人工切换说明')).toHaveCount(0);
});

test('migration center renders an inventory run before a plan exists', async ({ page }) => {
  await page.route('**/api/environments', (route) => fulfillJson(route, agentEnvironments));
  await page.route(/\/api\/migrations(?:\/|$)/, async (route) => {
    const run = {
      id: 'run-ui-inventory', projectId: '1', environmentId: 'env-zcode', name: 'Inventory migration',
      source: { kind: 'docker-desktop', reference: 'demo' }, target: { namespace: 'production' },
      status: 'running', currentStage: 'inventory', plan: {},
      stages: [{ stage: 'inventory', status: 'running', operationIds: ['op-inventory'] }],
      createdBy: '1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    return fulfillJson(route, [run]);
  });

  await login(page);
  await page.getByRole('button', { name: '应用部署' }).click();
  await page.getByRole('button', { name: '迁移中心' }).click();
  await expect(page.getByTestId('migration-run')).toBeVisible();
  await expect(page.getByText('running', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('inventory', { exact: true }).first()).toBeVisible();
});

test('environment cards expose codex, zcode and kimi-code capabilities', async ({ page }) => {
  await page.route('**/api/environments', (route) => fulfillJson(route, agentEnvironments));
  await login(page);
  await page.getByRole('button', { name: '开发环境', exact: true }).click();

  for (const client of ['codex', 'zcode', 'kimi-code']) {
    await expect(page.getByText(client, { exact: true }).first()).toBeVisible();
  }
  await expect(page.getByText('teamwork.agent.v1').first()).toBeVisible();
  await expect(page.getByText('image.push').first()).toBeVisible();
  await expect(page.getByText('docker.inventory').first()).toBeVisible();
});
