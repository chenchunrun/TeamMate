import { test, expect, Page, Route } from '@playwright/test';
import type {
  ApplicationEnvironmentDetail,
  EnvironmentAccess,
  EnvironmentVersionView,
  PublicExposureView,
} from '../src/types';

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5173';
const BACKEND_URL = process.env.PLAYWRIGHT_BACKEND_URL || 'http://127.0.0.1:33003';
const ENVIRONMENT = 'env-uat-1';
const OFFICE_HOST = 'uat-1a2b3c4d.office.example.com';
const OFFICE_URL = `http://${OFFICE_HOST}`;
const PUBLIC_HOST = 'uat-1a2b3c4d.public.example.com';
const PUBLIC_URL = `https://${PUBLIC_HOST}`;
const SHARE_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.share-token-canary';
const SHARE_URL = `http://127.0.0.1:5173/api/access/public-share/exchange?token=${SHARE_TOKEN}`;
const at = '2026-12-01T02:00:00.000Z';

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
      return { name: pair.slice(0, separator), value: pair.slice(separator + 1), url: BASE_URL, httpOnly: true, sameSite: 'Strict' as const };
    });
  await page.context().addCookies(cookies);
  await page.goto(BASE_URL);
}

function fulfillJson(route: Route, data: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ success: status < 400, data }) });
}

const versions: EnvironmentVersionView[] = [
  { id: 'ver-3', tag: 'v3', image: 'registry.example.com/ai-platform/team-app:v3', status: 'candidate', deliveryId: 'run-3', createdAt: at },
  { id: 'ver-2', tag: 'v2', image: 'registry.example.com/ai-platform/team-app:v2', imageDigest: `sha256:${'b'.repeat(64)}`, status: 'verified', deliveryId: 'run-2', createdAt: at, verifiedAt: at },
  { id: 'ver-1', tag: 'v1', image: 'registry.example.com/ai-platform/team-app:v1', status: 'verified', deliveryId: 'run-1', createdAt: '2026-11-01T00:00:00.000Z', verifiedAt: '2026-11-01T00:00:00.000Z' },
];

// Shaped like the member report the page reads: project managers of any role may read it.
const memberReport = {
  generatedAt: at,
  roleMapping: { admin: 'projectAdmin', developer: 'maintainer', viewer: 'guest' },
  projects: [{
    projectId: '1', projectName: 'AI 平台', harborProjectId: 'ai-platform', memberCount: 3,
    roleCounts: { admin: 1, developer: 2, viewer: 0 },
    members: [
      { userId: '1', name: '张三', email: 'zhangsan@company.com', platformRole: 'admin', harborRole: 'projectAdmin', permissions: [] },
      { userId: '2', name: '李四', email: 'lisi@company.com', platformRole: 'developer', harborRole: 'maintainer', permissions: [] },
      { userId: '3', name: '王五', email: 'wangwu@company.com', platformRole: 'developer', harborRole: 'maintainer', permissions: [] },
    ],
  }],
};

function environment(overrides: Partial<ApplicationEnvironmentDetail> = {}): ApplicationEnvironmentDetail {
  return {
    id: ENVIRONMENT, projectId: '1', key: 'uat', name: 'uat-1a2b3c4d', namespace: 'uat-ns',
    status: 'ready', currentVersionId: 'ver-2', desiredVersionId: 'ver-3', officeHost: OFFICE_HOST,
    createdAt: at, updatedAt: at,
    currentVersion: versions[1],
    desiredVersion: versions[0],
    runtime: {
      expectedReplicas: 2, readyReplicas: 1,
      pods: [
        { name: 'uat-1a2b3c4d-7d9f-x1', status: 'Running', restarts: 0 },
        { name: 'uat-1a2b3c4d-x2y3-z9', status: 'Pending', restarts: 2 },
      ],
    },
    urls: { office: OFFICE_URL },
    // The record stores its deployment config; the page has no use for it.
    ...({ target: { config: 'stored-config-canary' } } as object),
    ...overrides,
  };
}

function access(overrides: Partial<EnvironmentAccess> = {}): EnvironmentAccess {
  return {
    canManage: true,
    callerAccess: { access: 'granted', role: 'tester' },
    grants: [
      { id: 'grant-1', userId: '2', userName: '李四', userEmail: 'lisi@company.com', role: 'tester', status: 'active', effectiveStatus: 'active', createdAt: at },
      { id: 'grant-0', userId: '1', userName: '张三', userEmail: 'zhangsan@company.com', role: 'tester', status: 'active', effectiveStatus: 'active', createdAt: at },
    ],
    publicExposure: null,
    ...overrides,
  };
}

interface Call { method: string; path: string; body: unknown }

/** Serves the environment and access API from memory and records every call the page makes. */
function uatApi() {
  const calls: Call[] = [];
  const state = {
    // How many coming reads of a path answer 500 before it answers normally.
    failures: {} as Record<string, number>,
    list: [{ id: ENVIRONMENT, projectId: '1', name: 'uat-1a2b3c4d', officeHost: OFFICE_HOST, status: 'ready', access: 'granted' }] as Array<{ id: string; projectId: string; name: string; officeHost: string; status: string; access: 'granted' | 'denied' }>,
    detail: environment(),
    // One line for each rule the page must apply, around two harmless lines.
    logs: [
      'starting app',
      'Authorization: Bearer raw-token-canary',
      'DB_PASSWORD=raw-password-canary',
      'upstream rejected Bearer raw-bearer-canary with 401',
      'clone https://git:raw-url-canary@git.example.com/team/app.git',
      'listening on 8080',
    ],
    access: access(),
    shareLinks: 0,
  };
  const handler = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const body = method === 'POST' ? request.postDataJSON() : undefined;
    calls.push({ method, path, body });
    await new Promise((resolve) => setTimeout(resolve, 120));
    if ((state.failures[`${method} ${path}`] || 0) > 0) {
      state.failures[`${method} ${path}`] -= 1;
      return fulfillJson(route, { message: 'temporarily unavailable' }, 500);
    }
    const root = `/api/application-environments/${ENVIRONMENT}`;
    // The shape the route really answers: the list under an `environments` key.
    if (path === '/api/access/environments') {
      return fulfillJson(route, { environments: state.list });
    }
    if (path === '/api/permissions/harbor-access') return fulfillJson(route, memberReport);
    if (path === '/api/deliveries') return fulfillJson(route, []);
    if (path === '/api/access/grants' && method === 'POST') {
      const user = memberReport.projects[0].members.find((item) => item.userId === body.userId)!;
      const grant = {
        id: `grant-${state.access.grants.length + 1}`, userId: user.userId, userName: user.name, userEmail: user.email,
        role: body.role, status: 'active', effectiveStatus: 'active', createdAt: at, ...(body.expiresAt ? { expiresAt: body.expiresAt } : {}),
      };
      state.access.grants = [grant, ...state.access.grants];
      return fulfillJson(route, { id: grant.id, environmentId: ENVIRONMENT, userId: user.id, role: body.role, status: 'active', expiresAt: body.expiresAt, createdAt: at }, 201);
    }
    const revoke = path.match(/^\/api\/access\/grants\/([^/]+)\/revoke$/);
    if (revoke && method === 'POST') {
      state.access.grants = state.access.grants.map((grant) => (grant.id === revoke[1] ? { ...grant, status: 'revoked', effectiveStatus: 'revoked', revokedAt: at } : grant));
      return fulfillJson(route, { id: revoke[1], status: 'revoked', revokedAt: at });
    }
    if (path === '/api/access/public-share/links' && method === 'POST') {
      state.shareLinks += 1;
      return fulfillJson(route, { url: SHARE_URL, jti: 'jti-1', expiresIn: 600 }, 201);
    }
    if (path === root && method === 'GET') return fulfillJson(route, state.detail);
    if (path === `${root}/versions`) return fulfillJson(route, { versions });
    if (path === `${root}/logs`) return fulfillJson(route, { projectId: '1', lines: state.logs });
    if (path === `${root}/access`) return fulfillJson(route, state.access);
    const lifecycle = path.match(/^\/api\/application-environments\/[^/]+\/(restart|stop|start)$/);
    if (lifecycle && method === 'POST') {
      if (lifecycle[1] === 'restart') state.detail = { ...state.detail, status: 'ready', updatedAt: '2026-12-02T00:00:01.000Z', runtime: { expectedReplicas: 2, readyReplicas: 2, pods: state.detail.runtime.unavailable ? [] : state.detail.runtime.pods.map((pod) => ({ ...pod, status: 'Running', restarts: pod.restarts + 1 })) } };
      if (lifecycle[1] === 'stop') state.detail = { ...state.detail, status: 'stopped', runtime: { readyReplicas: 0, pods: [] } };
      if (lifecycle[1] === 'start') state.detail = { ...state.detail, status: 'ready', runtime: { expectedReplicas: 2, readyReplicas: 1, pods: [{ name: 'uat-1a2b3c4d-new-1', status: 'Running', restarts: 0 }] } };
      return fulfillJson(route, state.detail);
    }
    if (path === `${root}/public-exposure/request` && method === 'POST') {
      const requested: PublicExposureView = { id: 'exp-1', state: 'pending', publicHost: body.publicHost, tls: true, requestedAt: at, requestedByName: '张三' };
      state.access = { ...state.access, publicExposure: requested };
      return fulfillJson(route, requested, 202);
    }
    if (path === `${root}/public-exposure/approve` && method === 'POST') {
      const approved: PublicExposureView = { ...state.access.publicExposure!, state: 'active', tls: body.tls, approvedAt: at, approvedByName: '张三', expiresAt: '2026-12-02T02:00:00.000Z' };
      state.access = { ...state.access, publicExposure: approved };
      state.detail = { ...state.detail, urls: { office: OFFICE_URL, public: body.tls ? PUBLIC_URL : `http://${PUBLIC_HOST}` } };
      return fulfillJson(route, approved);
    }
    if (path === `${root}/public-exposure/revoke` && method === 'POST') {
      state.access = { ...state.access, publicExposure: { ...state.access.publicExposure!, state: 'revoked', revokedAt: at, revokedByName: '张三' } };
      return fulfillJson(route, state.access.publicExposure);
    }
    return fulfillJson(route, { message: `unhandled ${method} ${path}` }, 404);
  };
  return {
    calls,
    handler,
    state,
    /** Makes the next `count` GETs of a path under the environment fail; the page must cope. */
    failNext: (suffix: string, count: number) => {
      state.failures[`GET /api/application-environments/${ENVIRONMENT}${suffix}`] = count;
    },
    posts: (suffix: string) => calls.filter((call) => call.method === 'POST' && call.path.endsWith(suffix)),
  };
}

/** Opens the UAT tab of the delivery center on whatever page is showing. */
async function showUatTab(page: Page) {
  const entry = page.getByRole('button', { name: '交付中心' });
  await entry.click();
  // The dev server may reload the page once while it bundles a module it has not served yet.
  await expect(async () => {
    if (!(await page.getByRole('tab', { name: 'UAT 环境' }).isVisible())) await entry.click();
    await expect(page.getByRole('tab', { name: 'UAT 环境' })).toBeVisible();
  }).toPass({ timeout: 30_000 });
  await page.getByRole('tab', { name: 'UAT 环境' }).click();
}

async function showEnvironment(page: Page) {
  await page.getByTestId('uat-environment').selectOption(ENVIRONMENT);
  await expect(page.getByTestId('uat-status')).toBeVisible();
}

async function openUat(page: Page, email?: string) {
  await login(page, email);
  await showUatTab(page);
  await showEnvironment(page);
}

test('shows current and desired versions health replicas and stable URLs', async ({ page }) => {
  const api = uatApi();
  await page.route(/\/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);

  await openUat(page);
  await expect(page.getByTestId('uat-status')).toHaveText('ready');
  await expect(page.getByTestId('uat-current-version')).toContainText('v2');
  await expect(page.getByTestId('uat-current-version')).toContainText('team-app:v2');
  await expect(page.getByTestId('uat-desired-version')).toContainText('v3');
  await expect(page.getByTestId('uat-replicas')).toHaveText('1 / 2');
  await expect(page.getByTestId('uat-pods')).toContainText('Running');
  await expect(page.getByTestId('uat-pods')).toContainText('Pending');
  await expect(page.getByTestId('uat-office-url')).toHaveText(OFFICE_URL);
  // No exposure is active, so there is no public address to show.
  await expect(page.getByTestId('uat-public-url')).toHaveCount(0);

  await page.getByTestId('uat-office-copy').click();
  await expect(page.getByTestId('uat-office-copy')).toContainText('已复制');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(OFFICE_URL);

  const history = page.getByTestId('uat-versions');
  await expect(history.locator('[data-testid^="uat-version-"]')).toHaveText([/v3/, /v2/, /v1/]);
  await expect(page.getByTestId('uat-version-ver-1')).toContainText('verified');
  // Rolling back to the version already running would only redeploy it.
  await expect(page.getByTestId('uat-rollback-ver-1')).toBeVisible();
  await expect(page.getByTestId('uat-rollback-ver-2')).toHaveCount(0);
  // The stored deployment config is never part of what the page shows.
  await expect(page.locator('body')).not.toContainText('stored-config-canary');
});

test('restarts stops and starts the environment with confirmation and refreshed status', async ({ page }) => {
  const api = uatApi();
  await page.route(/\/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);

  await openUat(page);
  await page.getByTestId('uat-stop').click();
  await expect(page.getByTestId('uat-confirm')).toContainText('停止');
  expect(api.posts('/stop')).toHaveLength(0);
  await page.getByTestId('uat-confirm-accept').click();
  // The card follows the server's answer: no replicas, and nothing left to expect.
  await expect(page.getByTestId('uat-status')).toHaveText('stopped');
  await expect(page.getByTestId('uat-replicas')).toHaveText('0');
  expect(api.posts('/stop')).toHaveLength(1);

  // Starting again needs no second thought.
  await page.getByTestId('uat-start').click();
  await expect(page.getByTestId('uat-status')).toHaveText('ready');
  await expect(page.getByTestId('uat-replicas')).toHaveText('1 / 2');
  expect(api.posts('/start')).toHaveLength(1);

  await page.getByTestId('uat-restart').dblclick();
  await expect(page.getByTestId('uat-confirm')).toContainText('重启');
  await page.getByTestId('uat-confirm-accept').dblclick();
  await expect(page.getByTestId('uat-pods')).toContainText('uat-1a2b3c4d-new-1 · Running · 重启 1 次');
  expect(api.posts('/restart')).toHaveLength(1);
});

test('adds expires and revokes tester grants without displaying cookies', async ({ page }) => {
  const api = uatApi();
  await page.route(/\/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);

  await openUat(page);
  await expect(page.getByTestId('access-caller')).toContainText('tester');
  await expect(page.getByTestId('access-grant-grant-1')).toContainText('李四');
  await expect(page.getByTestId('access-grant-grant-1')).toContainText('有效');

  // The two members who already hold a grant are not offered again.
  await expect(page.getByTestId('access-user').locator('option')).toHaveText(['选择要授权的成员', '王五 · wangwu@company.com']);
  await page.getByTestId('access-user').selectOption('3');
  await page.getByTestId('access-role').selectOption('viewer');
  await page.getByTestId('access-expires').fill('2020-01-01T18:00');
  await page.getByTestId('access-grant-submit').click();
  await expect(page.getByTestId('access-error')).toContainText('有效期');
  expect(api.posts('/api/access/grants')).toHaveLength(0);
  await page.getByTestId('access-expires').fill('2026-12-31T18:00');
  await page.getByTestId('access-grant-submit').click();
  await expect(page.getByTestId('access-grant-grant-3')).toContainText('王五');
  await expect(page.getByTestId('access-grant-grant-3')).toContainText('viewer');
  await expect(page.getByTestId('access-grant-grant-3')).toContainText('有效');
  // The form does not keep asking for the member it just granted: nobody is left to choose.
  await expect(page.getByTestId('access-user')).toHaveValue('');
  await expect(page.getByTestId('access-user').locator('option')).toHaveText(['选择要授权的成员']);
  expect(api.posts('/api/access/grants')[0].body).toEqual({
    environmentId: ENVIRONMENT, userId: '3', role: 'viewer', expiresAt: new Date('2026-12-31T18:00').toISOString(),
  });

  await page.getByTestId('access-revoke-grant-1').click();
  await expect(page.getByTestId('access-confirm')).toContainText('撤销');
  expect(api.posts('/revoke')).toHaveLength(0);
  await page.getByTestId('access-confirm-accept').click();
  await expect(page.getByTestId('access-grant-grant-1')).toContainText('已撤销');
  expect(api.posts('/revoke')).toHaveLength(1);

  // The page manages grants; it never exchanges a cookie, and none is shown or kept.
  expect(api.calls.filter((call) => call.path.includes('/authorize') || call.path.includes('/exchange'))).toHaveLength(0);
  await expect(page.locator('body')).not.toContainText('HttpOnly');
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain('grant-');
});

test('requests public exposure and shows pending active expired and revoked states', async ({ page }) => {
  const api = uatApi();
  await page.route(/\/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);

  await openUat(page);
  await expect(page.getByTestId('exposure-state')).toHaveText('未申请');
  await page.getByTestId('exposure-host').fill(PUBLIC_HOST);
  await page.getByTestId('exposure-request').click();
  await expect(page.getByTestId('exposure-state')).toHaveText('等待审批');
  await expect(page.getByTestId('exposure-state')).toHaveAttribute('title', 'pending');
  await expect(page.getByTestId('exposure-state').locator('..')).toContainText('等待管理员审批');
  // A second request would silently replace the one waiting, so the form closes until it is decided.
  await expect(page.getByTestId('exposure-host')).toHaveCount(0);
  expect(api.posts('/public-exposure/request')[0].body).toEqual({ publicHost: PUBLIC_HOST });
  // A request that waits for approval opens nothing.
  await page.getByTestId('uat-refresh').click();
  await expect(page.getByTestId('uat-public-url')).toHaveCount(0);

  api.state.access = { ...api.state.access, publicExposure: { ...api.state.access.publicExposure!, state: 'active', tls: true, approvedAt: at, approvedByName: '张三', expiresAt: '2026-12-02T02:00:00.000Z' } };
  api.state.detail = { ...api.state.detail, urls: { office: OFFICE_URL, public: PUBLIC_URL } };
  await page.getByTestId('uat-refresh').click();
  await expect(page.getByTestId('uat-public-url')).toHaveText(PUBLIC_URL);
  await expect(page.getByTestId('exposure-state')).toHaveText('已开放');

  api.state.access = { ...api.state.access, publicExposure: { ...api.state.access.publicExposure!, state: 'expired' } };
  api.state.detail = { ...api.state.detail, urls: { office: OFFICE_URL } };
  await page.getByTestId('uat-refresh').click();
  await expect(page.getByTestId('exposure-state')).toHaveText('已过期');
  // An exposure that has ended can be asked for again.
  await expect(page.getByTestId('exposure-host')).toBeVisible();

  await page.getByTestId('exposure-revoke').click();
  await page.getByTestId('access-confirm-accept').click();
  await expect(page.getByTestId('exposure-state')).toHaveText('已撤销');
  expect(api.posts('/public-exposure/revoke')).toHaveLength(1);
});

test('admin approval requires TLS and never exposes signed token material in logs', async ({ page }) => {
  const api = uatApi();
  api.state.access = { ...api.state.access, publicExposure: { id: 'exp-1', state: 'pending', publicHost: PUBLIC_HOST, tls: true, requestedAt: at, requestedByName: '李四' } };
  await page.route(/\/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const consoleText: string[] = [];
  page.on('console', (message) => consoleText.push(message.text()));

  await openUat(page);
  // TLS is part of the approval and cannot be switched off.
  await expect(page.getByTestId('exposure-tls')).toBeChecked();
  await expect(page.getByTestId('exposure-tls')).toBeDisabled();
  // A request still waiting is turned down, not "revoked".
  await expect(page.getByTestId('exposure-revoke')).toHaveText('驳回申请');
  await page.getByTestId('exposure-approve').click();
  await expect(page.getByTestId('access-confirm')).toContainText('TLS');
  await page.getByTestId('access-confirm-accept').click();
  await expect(page.getByTestId('exposure-state')).toHaveText('已开放');
  expect(api.posts('/public-exposure/approve')[0].body).toEqual({ tls: true });

  await page.getByTestId('share-create').click();
  await expect(page.getByTestId('share-url')).toHaveText(SHARE_URL);
  expect(api.posts('/api/access/public-share/links')).toHaveLength(1);
  await page.getByTestId('share-copy').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(SHARE_URL);
  // The link lives in the page's memory only: nothing is logged and nothing is stored.
  expect(consoleText.join('\n')).not.toContain(SHARE_TOKEN);
  const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(storage).not.toContain(SHARE_TOKEN);
  // Closing the dialog takes the link off the page.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('share-url')).toHaveCount(0);

  // After a reload the link cannot be brought back: the page opens afresh on its environment.
  await page.reload();
  await showUatTab(page);
  await showEnvironment(page);
  await expect(page.getByTestId('share-url')).toHaveCount(0);
  expect(api.posts('/api/access/public-share/links')).toHaveLength(1);

  // What the page calls logs is redacted before it is shown.
  const logs = page.getByTestId('uat-logs');
  await expect(logs).toHaveText([
    'starting app',
    'Authorization: [REDACTED]',
    'DB_PASSWORD=[REDACTED]',
    'upstream rejected Bearer [REDACTED] with 401',
    'clone https://[REDACTED]@git.example.com/team/app.git',
    'listening on 8080',
  ].join('\n'));
});

test('keeps the environment card and the access area readable on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = uatApi();
  await page.route(/\/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);

  await openUat(page);
  await expect(page.getByTestId('access-grant-grant-1')).toBeVisible();
  const noOverflow = async (label: string) => {
    const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, view: window.innerWidth }));
    expect(widths.scroll, label).toBeLessThanOrEqual(widths.view);
    const overflowing = await page.locator('[data-overflow-check]').evaluateAll((nodes) => nodes
      .filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.getAttribute('data-overflow-check')));
    expect(overflowing, label).toEqual([]);
  };
  await noOverflow('environment and access');
  await page.getByTestId('uat-stop').click();
  await noOverflow('confirmation');
  await page.getByTestId('uat-confirm-cancel').click();
});

test('lets a project manager request exposure but leaves approval revocation and share links to admins', async ({ page }) => {
  const api = uatApi();
  await page.route(/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);

  // A developer who manages this project: the platform role alone does not decide what is offered.
  await openUat(page, 'lisi@company.com');
  await expect(page.getByTestId('access-grant-submit')).toBeVisible();
  await expect(page.getByTestId('exposure-host')).toBeVisible();
  await page.getByTestId('exposure-host').fill(PUBLIC_HOST);
  await page.getByTestId('exposure-request').click();
  await expect(page.getByTestId('exposure-state')).toHaveText('等待审批');
  await expect(page.getByTestId('exposure-state').locator('..')).toContainText('等待管理员审批');
  await expect(page.getByTestId('exposure-approve')).toHaveCount(0);
  await expect(page.getByTestId('exposure-revoke')).toHaveCount(0);
  await expect(page.getByTestId('exposure-tls')).toHaveCount(0);

  api.state.access = { ...api.state.access, publicExposure: { ...api.state.access.publicExposure!, state: 'active', tls: true, approvedAt: at, approvedByName: '张三', expiresAt: '2026-12-02T02:00:00.000Z' } };
  api.state.detail = { ...api.state.detail, urls: { office: OFFICE_URL, public: PUBLIC_URL } };
  await page.getByTestId('uat-refresh').click();
  await expect(page.getByTestId('uat-public-url')).toHaveText(PUBLIC_URL);
  await expect(page.getByTestId('share-create')).toHaveCount(0);
  expect(api.posts('/api/access/public-share/links')).toHaveLength(0);
});

test('offers no change to a caller the server says cannot manage the environment', async ({ page }) => {
  const api = uatApi();
  api.state.access = access({ canManage: false });
  await page.route(/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);

  // Signed in as an admin, whom the server alone can still refuse for this project.
  await openUat(page);
  await expect(page.getByTestId('uat-restart')).toBeDisabled();
  await expect(page.getByTestId('uat-stop')).toBeDisabled();
  await expect(page.getByTestId('uat-rollback-ver-1')).toHaveCount(0);
  await expect(page.getByTestId('uat-rollback-ver-2')).toHaveCount(0);
  await expect(page.getByTestId('access-user')).toHaveCount(0);
  await expect(page.getByTestId('access-revoke-grant-1')).toBeDisabled();
  // Asking for public access only needs to read the project on the server, so it stays offered; an admin decides.
  await expect(page.getByTestId('exposure-host')).toBeVisible();
  // The member list is read for the grant form alone, so it is not read at all.
  expect(api.calls.filter((call) => call.path === '/api/permissions/harbor-access')).toHaveLength(0);
});

test('shows at most the last 200 log lines', async ({ page }) => {
  const api = uatApi();
  api.state.logs = Array.from({ length: 250 }, (_, index) => `line ${index + 1}`);
  await page.route(/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);

  await openUat(page);
  const lines = (await page.getByTestId('uat-logs').innerText()).split('\n');
  expect(lines).toHaveLength(200);
  expect(lines[0]).toBe('line 51');
  expect(lines[199]).toBe('line 250');
});

test('keeps the card standing when the history or the log fails to load', async ({ page }) => {
  const api = uatApi();
  // Two, because StrictMode's first pass reads once and is discarded.
  api.failNext('/logs', 2);
  await page.route(/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);

  await openUat(page);
  await expect(page.getByTestId('uat-status')).toHaveText('ready');
  await expect(page.getByTestId('uat-current-version')).toContainText('v2');
  await expect(page.getByTestId('uat-replicas')).toHaveText('1 / 2');
  await expect(page.getByTestId('uat-read-error')).toContainText('版本历史或日志读取失败');
  await expect(page.getByTestId('uat-logs')).toHaveText('暂无日志。');

  await page.getByTestId('uat-refresh').click();
  await expect(page.getByTestId('uat-read-error')).toHaveCount(0);
  await expect(page.getByTestId('uat-logs')).toContainText('listening on 8080');
});

test('marks an environment the caller cannot enter and says so when there is none', async ({ page }) => {
  const api = uatApi();
  api.state.list = [
    ...api.state.list,
    { id: 'env-uat-2', projectId: '1', name: 'uat-other', officeHost: 'uat-other.office.example.com', status: 'stopped', access: 'denied' },
  ];
  await page.route(/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);

  await login(page);
  await showUatTab(page);
  await expect(page.getByTestId('uat-environment').locator('option')).toHaveText(['uat-1a2b3c4d · ready', 'uat-other · stopped · 未授权']);

  api.state.list = [];
  await page.reload();
  await showUatTab(page);
  await expect(page.getByTestId('uat-environment').locator('option')).toHaveText(['还没有 UAT 环境']);
  await expect(page.getByTestId('uat-card')).toHaveCount(0);
});

test('reports a failed copy of the share link', async ({ page }) => {
  const api = uatApi();
  api.state.access = { ...api.state.access, publicExposure: { id: 'exp-1', state: 'active', publicHost: PUBLIC_HOST, tls: true, requestedAt: at, approvedAt: at, approvedByName: '张三', expiresAt: '2026-12-02T02:00:00.000Z' } };
  // A browser that refuses the clipboard: the message says what happened, and not something about permissions.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('Write permission denied')) }, configurable: true });
  });
  await page.route(/api\/(?:application-environments|access|deliveries)(?:\/|$|\?)|\/api\/permissions\/harbor-access$/, api.handler);

  await openUat(page);
  await page.getByTestId('share-create').click();
  await expect(page.getByTestId('share-url')).toHaveText(SHARE_URL);
  await page.getByTestId('share-copy').click();
  await expect(page.getByTestId('access-error')).toHaveText('复制失败，请手动选择链接');
  // The link stays on the page so it can still be selected by hand.
  await expect(page.getByTestId('share-url')).toHaveText(SHARE_URL);
});
