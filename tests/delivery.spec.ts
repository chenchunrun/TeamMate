import { test, expect, Page, Route } from '@playwright/test';
import type { DeliveryDetail, DeliveryRun, DeliveryStageView } from '../src/types';

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5173';
const BACKEND_URL = process.env.PLAYWRIGHT_BACKEND_URL || 'http://127.0.0.1:33003';
const STABLE_URL = 'http://uat-1a2b3c4d.office.example.com';

async function login(page: Page, email = 'zhangsan@company.com') {
  const response = await page.request.post(`${BACKEND_URL}/api/auth/login`, {
    data: { email, password: 'demo123' },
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

const workspaces = [
  { id: 'ws-team-app', projectId: '1', environmentId: 'env-zcode', name: 'team-app', defaultDockerfile: 'Dockerfile', createdBy: '1', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' },
];

const at = '2026-12-01T02:00:00.000Z';

function run(overrides: Partial<DeliveryRun> = {}): DeliveryRun {
  return {
    id: 'run-ui-1',
    workspaceId: 'ws-team-app',
    environmentId: 'env-uat-1',
    versionId: '',
    projectId: '1',
    status: 'building',
    stage: 'build',
    createdBy: '1',
    createdAt: at,
    updatedAt: at,
    source: { kind: 'workspace', workspaceId: 'ws-team-app', workspaceName: 'team-app' },
    url: STABLE_URL,
    ...overrides,
  };
}

function detailOf(item: DeliveryRun, stages: DeliveryStageView[] = [], logs: DeliveryDetail['logs'] = []): DeliveryDetail {
  return { ...item, stages, logs };
}

interface Call { method: string; path: string; body: unknown }

/** Serves the Delivery API from memory and records every call the page makes. */
function deliveryApi() {
  const calls: Call[] = [];
  let list: DeliveryRun[] = [run()];
  const details: Record<string, DeliveryDetail> = {};
  let onAction: ((action: 'cancel' | 'retry' | 'rollback', item: DeliveryRun) => DeliveryRun | undefined) | undefined;
  let onDetail: ((item: DeliveryRun, count: number) => DeliveryDetail | undefined) | undefined;
  const detailCounts: Record<string, number> = {};
  let failedReads: number[] = [];
  const handler = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const body = method === 'POST' ? request.postDataJSON() : undefined;
    calls.push({ method, path: url.pathname, body });
    // Answers take a moment, as a real request does, so a second click lands while the first is in flight.
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (url.pathname === '/api/deliveries' && method === 'GET') return fulfillJson(route, list);
    if (url.pathname === '/api/deliveries' && method === 'POST') {
      const created = run({ id: 'run-created', tag: body.tag || undefined, source: body.source || run().source });
      list = [created, ...list];
      return fulfillJson(route, created, 202);
    }
    const match = url.pathname.match(/^\/api\/deliveries\/([^/]+)(?:\/(cancel|retry|rollback))?$/);
    if (!match) return fulfillJson(route, { message: 'not found' }, 404);
    const [, id, action] = match;
    const current = list.find((item) => item.id === id) || run({ id });
    if (!action && method === 'GET') {
      detailCounts[id] = (detailCounts[id] || 0) + 1;
      if (failedReads.includes(detailCounts[id])) return fulfillJson(route, { message: 'upstream unavailable' }, 500);
      const custom = onDetail?.(current, detailCounts[id]);
      return fulfillJson(route, custom || details[id] || detailOf(current));
    }
    if (action && method === 'POST') {
      const answered = onAction?.(action, current);
      if (!answered) return fulfillJson(route, { message: `not ${action}able` }, 409);
      list = list.map((item) => (item.id === answered.id ? answered : item));
      if (!list.some((item) => item.id === answered.id)) list = [answered, ...list];
      return fulfillJson(route, answered, action === 'rollback' ? 201 : 200);
    }
    return fulfillJson(route, { message: 'not found' }, 404);
  };
  return {
    calls,
    handler,
    setList: (items: DeliveryRun[]) => { list = items; },
    setDetail: (id: string, value: DeliveryDetail) => { details[id] = value; },
    onAction: (fn: typeof onAction) => { onAction = fn; },
    onDetail: (fn: typeof onDetail) => { onDetail = fn; },
    failReads: (ordinals: number[]) => { failedReads = ordinals; },
    posts: (suffix: string) => calls.filter((call) => call.method === 'POST' && call.path.endsWith(suffix)),
  };
}

async function openCenter(page: Page, email?: string) {
  await login(page, email);
  const entry = page.getByRole('button', { name: '交付中心' });
  await entry.click();
  // The dev server may reload the page once, while it bundles a module it has not served yet;
  // a reload puts the user back on the dashboard, so the entry is pressed again.
  await expect(async () => {
    if (!(await page.getByTestId('delivery-center').isVisible())) await entry.click();
    await expect(page.getByTestId('delivery-center')).toBeVisible();
  }).toPass({ timeout: 30_000 });
}

test('creates a delivery and displays its id status and stable environment', async ({ page }) => {
  const api = deliveryApi();
  await page.route('**/api/workspaces', (route) => fulfillJson(route, workspaces));
  await page.route(/\/api\/deliveries(?:\/|$|\?)/, api.handler);

  await openCenter(page);
  await page.getByTestId('delivery-create-open').click();
  await page.getByTestId('delivery-workspace').selectOption('ws-team-app');
  await page.getByTestId('delivery-app-name').fill('team-app');
  // A double click sends the request once.
  await page.getByTestId('delivery-create-submit').dblclick();

  await expect(page.getByTestId('delivery-run-detail')).toBeVisible();
  await expect(page.getByTestId('delivery-run-id')).toHaveText('run-created');
  await expect(page.getByTestId('delivery-status')).toHaveText('building');
  await expect(page.getByTestId('delivery-run-url')).toHaveText(STABLE_URL);
  expect(api.posts('/api/deliveries')).toHaveLength(1);

  const created = api.posts('/api/deliveries')[0];
  expect(created.body).toEqual({
    workspaceId: 'ws-team-app',
    config: { appName: 'team-app', port: 8080, replicas: 1, healthPath: '/health', protocol: 'http' },
  });
});

test('keeps creating and acting disabled for a viewer', async ({ page }) => {
  const api = deliveryApi();
  api.setList([run({ id: 'run-ui-viewer', status: 'failed', stage: 'complete', error: { code: 'build_failed', message: '构建超时', retryable: true } })]);
  await page.route('**/api/workspaces', (route) => fulfillJson(route, workspaces));
  await page.route(/\/api\/deliveries(?:\/|$|\?)/, api.handler);

  await openCenter(page, 'zhaoliu@company.com');
  await expect(page.getByTestId('delivery-create-open')).toBeDisabled();

  await page.getByTestId('delivery-run-run-ui-viewer').click();
  await expect(page.getByTestId('delivery-retry')).toBeDisabled();
  await expect(page.getByTestId('delivery-retry')).toHaveText('重试');
  expect(api.calls.filter((call) => call.method !== 'GET')).toHaveLength(0);
});

test('creates a git delivery with a credential name and never a raw credential', async ({ page }) => {
  const api = deliveryApi();
  await page.route('**/api/workspaces', (route) => fulfillJson(route, workspaces));
  await page.route(/\/api\/deliveries(?:\/|$|\?)/, api.handler);
  const repository = 'https://git.company.local/team/app.git';
  const commit = 'abcdef0123456789abcdef0123456789abcdef01';

  await openCenter(page);
  await page.getByTestId('delivery-create-open').click();
  const dialog = page.getByTestId('delivery-create-dialog');
  await expect(dialog.locator('input[type="password"]')).toHaveCount(0);
  await page.getByTestId('delivery-workspace').selectOption('ws-team-app');
  await page.getByTestId('delivery-source-git').check();
  await page.getByTestId('delivery-repository').fill(repository);
  await page.getByTestId('delivery-commit').fill('abcdef01');
  await page.getByTestId('delivery-credential-name').fill('team-app-readonly');
  await page.getByTestId('delivery-app-name').fill('team-app');

  // A short commit is refused here; nothing is sent.
  await page.getByTestId('delivery-create-submit').click();
  await expect(page.getByTestId('delivery-create-error')).toContainText('40 位');
  expect(api.posts('/api/deliveries')).toHaveLength(0);

  await page.getByTestId('delivery-commit').fill(commit);
  await page.getByTestId('delivery-create-submit').click();
  await expect(page.getByTestId('delivery-run-id')).toHaveText('run-created');

  expect(api.posts('/api/deliveries')[0].body.source).toEqual({ kind: 'git', repository, commitSha: commit, credentialRef: 'team-app-readonly' });
  // Nothing typed into the form is kept in the browser's storage.
  const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(storage).not.toContain('team-app-readonly');
  expect(storage).not.toContain(repository);
});

test('shows build push deploy verify stages and redacted logs without secret values', async ({ page }) => {
  const api = deliveryApi();
  const failed = run({ id: 'run-ui-failed', status: 'failed', stage: 'complete', tag: 'v3', error: { code: 'verify_failed', message: '健康检查未通过', retryable: false } });
  api.setList([failed]);
  // The server has already bounded and redacted the logs; the stored config is not something the page shows.
  api.setDetail(failed.id, detailOf({ ...failed, config: { env: { PUBLIC_NAME: 'config-env-canary' } } } as DeliveryRun, [
    { name: 'build', status: 'succeeded', startedAt: at, completedAt: at },
    { name: 'push', status: 'succeeded', startedAt: at, completedAt: at },
    { name: 'deploy', status: 'succeeded', startedAt: at, completedAt: at },
    { name: 'verify', status: 'failed', startedAt: at, completedAt: at, error: failed.error },
  ], [
    { stage: 'build', operationId: 'op-build', lines: ['step 1/3 : ok', 'DB_PASSWORD=[REDACTED]'] },
    { stage: 'push', operationId: 'op-push', lines: ['pushed team-app:v3'] },
  ]));
  await page.route('**/api/workspaces', (route) => fulfillJson(route, workspaces));
  await page.route(/\/api\/deliveries(?:\/|$|\?)/, api.handler);

  await openCenter(page);
  await page.getByTestId('delivery-run-run-ui-failed').click();

  await expect(page.getByTestId('delivery-status')).toHaveText('failed');
  await expect(page.getByTestId('delivery-error')).toContainText('健康检查未通过');
  for (const [stage, status] of [['build', 'succeeded'], ['push', 'succeeded'], ['deploy', 'succeeded'], ['verify', 'failed']]) {
    await expect(page.getByTestId(`delivery-stage-${stage}`)).toContainText(stage);
    await expect(page.getByTestId(`delivery-stage-${stage}`)).toContainText(status);
  }
  await expect(page.getByTestId('delivery-logs')).toContainText('DB_PASSWORD=[REDACTED]');
  await expect(page.getByTestId('delivery-logs')).toContainText('pushed team-app:v3');
  const body = await page.locator('body').innerText();
  expect(body).not.toContain('config-env-canary');
  // A failure that cannot be retried offers no retry, and a finished run cannot be cancelled.
  await expect(page.getByTestId('delivery-retry')).toHaveCount(0);
  await expect(page.getByTestId('delivery-cancel')).toHaveCount(0);
});

test('retries retryable failures and cancels active deliveries without duplicate submissions', async ({ page }) => {
  const api = deliveryApi();
  const retryable = run({ id: 'run-ui-retry', status: 'failed', stage: 'complete', error: { code: 'build_failed', message: '构建超时', retryable: true } });
  const active = run({ id: 'run-ui-active', status: 'pushing', stage: 'push' });
  api.setList([retryable, active]);
  api.onAction((action, item) => ({ ...item, status: action === 'cancel' ? 'cancelled' : 'building', stage: action === 'cancel' ? 'complete' : 'build' }));
  await page.route('**/api/workspaces', (route) => fulfillJson(route, workspaces));
  await page.route(/\/api\/deliveries(?:\/|$|\?)/, api.handler);

  await openCenter(page);
  await page.getByTestId('delivery-run-run-ui-retry').click();
  await page.getByTestId('delivery-retry').dblclick();
  await expect(page.getByTestId('delivery-status')).toHaveText('building');
  expect(api.posts('/retry')).toHaveLength(1);

  await page.getByTestId('delivery-run-run-ui-active').click();
  await page.getByTestId('delivery-cancel').click();
  await expect(page.getByTestId('delivery-confirm')).toContainText('取消');
  await page.getByTestId('delivery-confirm-accept').dblclick();
  await expect(page.getByTestId('delivery-status')).toHaveText('cancelled');
  expect(api.posts('/cancel')).toHaveLength(1);
  // The list follows the server's answer.
  await expect(page.getByTestId('delivery-run-run-ui-active')).toContainText('cancelled');
});

test('creates a rollback as a new delivery rather than editing history', async ({ page }) => {
  const api = deliveryApi();
  const succeeded = run({ id: 'run-ui-ok', status: 'succeeded', stage: 'complete', versionId: 'ver-1', tag: 'v2', image: { repository: 'team/app', tag: 'v2', digest: 'sha256:abc' } });
  api.setList([succeeded]);
  api.setDetail(succeeded.id, detailOf(succeeded, [{ name: 'build', status: 'succeeded' }]));
  api.onAction((action, item) => (action === 'rollback' ? run({ id: 'run-ui-rollback', status: 'verifying', stage: 'verify', versionId: 'ver-1', rollbackOfDeliveryId: item.id }) : undefined));
  await page.route('**/api/workspaces', (route) => fulfillJson(route, workspaces));
  await page.route(/\/api\/deliveries(?:\/|$|\?)/, api.handler);

  await openCenter(page);
  await page.getByTestId('delivery-run-run-ui-ok').click();
  await expect(page.getByTestId('delivery-image')).toContainText('team/app:v2');
  await page.getByTestId('delivery-rollback').click();
  await page.getByTestId('delivery-confirm-accept').click();

  // The rollback is its own run; the delivery it came back from is unchanged.
  await expect(page.getByTestId('delivery-run-id')).toHaveText('run-ui-rollback');
  await expect(page.getByTestId('delivery-rollback-of')).toHaveText('run-ui-ok');
  await expect(page.getByTestId('delivery-run-run-ui-ok')).toContainText('succeeded');
  expect(api.posts('/rollback')).toHaveLength(1);
  expect(api.calls.filter((call) => call.method === 'PUT' || call.method === 'PATCH')).toHaveLength(0);
});

test('polls the detail read only until the run finishes', async ({ page }) => {
  const api = deliveryApi();
  const verifying = run({ id: 'run-ui-poll', status: 'verifying', stage: 'verify' });
  api.setList([verifying]);
  api.onDetail((item, count) => {
    if (count < 3) return detailOf(item, [
      { name: 'build', status: 'succeeded' }, { name: 'push', status: 'succeeded' }, { name: 'deploy', status: 'running' }, { name: 'verify', status: 'pending' },
    ]);
    return detailOf({ ...item, status: 'succeeded', stage: 'complete' }, [
      { name: 'build', status: 'succeeded' }, { name: 'push', status: 'succeeded' }, { name: 'deploy', status: 'succeeded' }, { name: 'verify', status: 'succeeded' },
    ]);
  });
  await page.route('**/api/workspaces', (route) => fulfillJson(route, workspaces));
  await page.route(/\/api\/deliveries(?:\/|$|\?)/, api.handler);

  await openCenter(page);
  await page.getByTestId('delivery-run-run-ui-poll').click();
  // Until the server moves the run on, the page shows what it was told and nothing more.
  await expect(page.getByTestId('delivery-status')).toHaveText('verifying');
  await expect(page.getByTestId('delivery-stage-deploy')).toContainText('running');
  await expect(page.getByTestId('delivery-stage-verify')).toContainText('pending');

  await expect(page.getByTestId('delivery-status')).toHaveText('succeeded', { timeout: 15_000 });
  await expect(page.getByTestId('delivery-stage-verify')).toContainText('succeeded');
  expect(api.calls.filter((call) => call.method !== 'GET')).toHaveLength(0);
});

test('recovers from a failed read without leaving a stale error', async ({ page }) => {
  const api = deliveryApi();
  api.setList([run({ id: 'run-ui-blip' })]);
  // Two reads fail: in development React runs an effect's first pass twice, and only the second pass is live.
  api.failReads([1, 2]);
  await page.route('**/api/workspaces', (route) => fulfillJson(route, workspaces));
  await page.route(/\/api\/deliveries(?:\/|$|\?)/, api.handler);

  await openCenter(page);
  await page.getByTestId('delivery-run-run-ui-blip').click();
  await expect(page.getByTestId('delivery-read-error')).toBeVisible();
  await expect(page.getByTestId('delivery-read-error')).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByTestId('delivery-run-id')).toHaveText('run-ui-blip');
});

test('keeps the form and the run cards within a 390px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = deliveryApi();
  const running = run({ id: 'run-ui-' + 'x'.repeat(36), image: { repository: 'ai-platform/team-app', tag: 'v1', digest: `sha256:${'a'.repeat(64)}` } });
  api.setList([running]);
  api.setDetail(running.id, detailOf(running, [{ name: 'build', status: 'running', startedAt: at }], [{ stage: 'build', lines: [`x`.repeat(400)] }]));
  await page.route('**/api/workspaces', (route) => fulfillJson(route, workspaces));
  await page.route(/\/api\/deliveries(?:\/|$|\?)/, api.handler);

  await openCenter(page);
  const noOverflow = async (label: string) => {
    const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, view: window.innerWidth }));
    expect(widths.scroll, label).toBeLessThanOrEqual(widths.view);
    const overflowing = await page.locator('[data-overflow-check]').evaluateAll((nodes) => nodes
      .filter((node) => node.scrollWidth > node.clientWidth + 1)
      .map((node) => node.getAttribute('data-overflow-check')));
    expect(overflowing, label).toEqual([]);
  };

  await page.getByTestId('delivery-create-open').click();
  await page.getByTestId('delivery-source-git').check();
  await noOverflow('create dialog');
  await page.getByTestId('delivery-create-submit').click();
  await expect(page.getByTestId('delivery-create-error')).toBeVisible();
  await noOverflow('create dialog with its error');
  await page.getByTestId('delivery-create-cancel').click();

  await page.getByTestId(`delivery-run-${running.id}`).click();
  await expect(page.getByTestId('delivery-stage-build')).toBeVisible();
  await noOverflow('run detail');
});
