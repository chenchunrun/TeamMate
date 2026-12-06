import { test, expect, Page } from '@playwright/test';

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5173';
const BACKEND_BASE_URL = process.env.PLAYWRIGHT_BACKEND_URL || 'http://127.0.0.1:33003';
const DEMO_EMAIL = 'zhangsan@company.com';
const DEMO_PASSWORD = 'demo123';

type AuthCookie = {
  name: string;
  value: string;
  url: string;
  httpOnly: boolean;
  sameSite: 'Strict';
};

let cachedAuthCookies: AuthCookie[] | null = null;

function parseCookie(setCookie: string) {
  const [pair] = setCookie.split(';');
  const separatorIndex = pair.indexOf('=');
  if (separatorIndex === -1) {
    return null;
  }

  return {
    name: pair.slice(0, separatorIndex),
    value: pair.slice(separatorIndex + 1),
  };
}

async function loginViaApi(page: Page) {
  if (cachedAuthCookies) {
    await page.context().addCookies(cachedAuthCookies);
    return;
  }

  let lastStatus = 0;
  let lastBody = '';

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await page.request.post(`${BACKEND_BASE_URL}/api/auth/login`, {
      headers: {
        'Content-Type': 'application/json',
      },
      data: {
        email: DEMO_EMAIL,
        password: DEMO_PASSWORD,
      },
    });

    if (response.ok()) {
      const cookies = response.headersArray()
        .filter((header) => header.name.toLowerCase() === 'set-cookie')
        .map((header) => parseCookie(header.value))
        .filter((cookie): cookie is NonNullable<ReturnType<typeof parseCookie>> => Boolean(cookie))
        .map((cookie) => ({
          ...cookie,
          url: BASE_URL,
          httpOnly: true,
          sameSite: 'Strict' as const,
        }));

      cachedAuthCookies = cookies;
      await page.context().addCookies(cookies);
      return;
    }

    lastStatus = response.status();
    lastBody = await response.text();
    await page.waitForTimeout(250 * (attempt + 1));
  }

  throw new Error(`API login failed after retries: status=${lastStatus}, body=${lastBody}`);
}

test.describe('TeamMate AI Platform E2E Tests', () => {
  test.beforeEach(async ({ page }) => {
    // The shell renders only after the session is proven — the app no longer
    // begins with a mock user — so the logged-in chip is awaited, not sampled
    // in the single frame right after the load event.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await loginViaApi(page);
      await page.goto(BASE_URL);
      try {
        await expect(page.getByRole('button', { name: /张三/ }).first()).toBeVisible({ timeout: 15_000 });
        return;
      } catch {
        cachedAuthCookies = null;
        await page.context().clearCookies();
      }
    }
    throw new Error('Unable to establish authenticated session for E2E test');
  });

  test('should load the dashboard', async ({ page }) => {
    // Check page title
    await expect(page).toHaveTitle(/AI编码及应用发布管理平台/);

    // Check that main navigation is visible
    await expect(page.locator('aside')).toBeVisible();

    // Check that header is visible
    await expect(page.locator('header')).toBeVisible();
  });

  test('should navigate between modules', async ({ page }) => {
    // Navigate to Dashboard
    await page.click('button:has-text("仪表盘")');
    await expect(page.locator('h1:has-text("仪表盘")')).toBeVisible();

    // Navigate to Dev Environment
    await page.click('button:has-text("开发环境")');
    await expect(page.locator('h1:has-text("开发环境绑定")')).toBeVisible();

    // Navigate to Image Management
    await page.click('button:has-text("镜像管理")');
    await expect(page.locator('h1:has-text("镜像管理")')).toBeVisible();

    // Navigate to Deployments
    await page.click('button:has-text("应用部署")');
    await expect(page.locator('h1:has-text("应用部署")')).toBeVisible();

    // Navigate to Monitor
    await page.click('button:has-text("运维监控")');
    await expect(page.locator('h1:has-text("运维监控")')).toBeVisible();

    // Navigate to Permissions
    await page.click('button:has-text("权限管理")');
    await expect(page.locator('h1:has-text("权限管理")')).toBeVisible();
  });

  test('should open overdue tickets in the monitor module', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const overdueCard = page.getByRole('button', { name: /逾期工单/ });
    await expect(overdueCard).toBeVisible();
    await overdueCard.click();

    await expect(page.getByRole('heading', { name: '运维监控', exact: true })).toBeVisible();
    await expect(page.getByText('预检处置工单', { exact: true })).toBeInViewport();
  });

  test('should display dashboard stats', async ({ page }) => {
    await page.click('button:has-text("仪表盘")');

    // Check stats cards are visible
    await expect(page.locator('text=镜像总数')).toBeVisible();
    await expect(page.locator('text=部署应用').first()).toBeVisible();
    await expect(page.locator('text=运行 Pod')).toBeVisible();
    await expect(page.locator('text=团队成员')).toBeVisible();
  });

  test('should display system health status', async ({ page }) => {
    await page.click('button:has-text("仪表盘")');

    // Check dashboard health/alerts indicator
    await expect(page.getByText('待处理告警')).toBeVisible();
  });

  test('should show recent activities', async ({ page }) => {
    await page.click('button:has-text("仪表盘")');
    const main = page.locator('main');

    // Check recent activities section
    await expect(main.getByText('最近活动').first()).toBeVisible();
  });

  test('should display cluster info', async ({ page }) => {
    await page.click('button:has-text("仪表盘")');
    const main = page.locator('main');

    // Check cluster info section
    await expect(main.getByText('集群资源使用趋势').first()).toBeVisible();
    await expect(main.getByText('部署活动统计').first()).toBeVisible();
  });

  test('should toggle sidebar', async ({ page }) => {
    // Check sidebar is expanded by default
    const sidebar = page.locator('aside');
    await expect(sidebar).toHaveCSS('width', '256px');

    // Click collapse button
    await page.click('aside button:has(svg)');

    // Wait for animation
    await page.waitForTimeout(600);

    // Check sidebar is collapsed (width should be around 80px)
    await expect(sidebar).toHaveCSS('width', '80px');
  });

  test('should display user menu', async ({ page }) => {
    // Click user avatar/menu
    await page.getByRole('button', { name: /张三/ }).click();

    // Check dropdown menu appears
    await expect(page.locator('text=个人资料')).toBeVisible();
    await expect(page.locator('text=账号设置')).toBeVisible();
    await expect(page.locator('text=退出登录')).toBeVisible();
  });

  test('should show notifications', async ({ page }) => {
    // Check notification bell
    const bellButton = page.locator('header button').first();
    await bellButton.click();

    // Check notifications dropdown
    await expect(page.locator('text=通知')).toBeVisible();
  });

  test('should display image list', async ({ page }) => {
    await page.click('button:has-text("镜像管理")');
    const main = page.locator('main');

    // Check image cards are visible
    await expect(main.getByRole('heading', { name: '镜像管理' })).toBeVisible();
    await expect(main.locator('text=ai-model-server').first()).toBeVisible();

    // Check filter and search functionality
    await expect(main.locator('input[placeholder*="搜索镜像名称"]')).toBeVisible();
  });

  test('should display deployment list', async ({ page }) => {
    await page.click('button:has-text("应用部署")');
    const main = page.locator('main');

    // Check deployment cards are visible
    await expect(main.getByRole('heading', { name: '应用部署' })).toBeVisible();
    await expect(main.locator('text=ai-model-prod').first()).toBeVisible();

    // Check filter functionality
    await expect(main.getByText('全部状态').first()).toBeVisible();
  });

  test('should show deployment creation dialog', async ({ page }) => {
    await page.click('button:has-text("应用部署")');

    // Click create deployment button
    await page.click('button:has-text("创建部署")');

    // Check dialog appears
    await expect(page.locator('text=创建新部署')).toBeVisible();
    await expect(page.locator('label:has-text("应用名称")')).toBeVisible();
    await expect(page.locator('label:has-text("命名空间")')).toBeVisible();
  });

  test('should display monitor metrics', async ({ page }) => {
    await page.click('button:has-text("运维监控")');
    const main = page.locator('main');

    // Check deployment selector
    await expect(main.getByText('选择部署').first()).toBeVisible();

    // Check metrics cards
    await expect(main.getByText('CPU 使用率').first()).toBeVisible();
    await expect(main.getByText('内存使用').first()).toBeVisible();
    await expect(main.getByText('网络入口').first()).toBeVisible();
    await expect(main.getByText('运行 Pod').first()).toBeVisible();
  });

  test('should show team projects', async ({ page }) => {
    await page.click('button:has-text("权限管理")');
    const main = page.locator('main');

    // Check team projects section
    await expect(main.getByRole('heading', { name: '团队项目' })).toBeVisible();
    await expect(main.getByText('AI平台组').first()).toBeVisible();
  });

  test('should display member list', async ({ page }) => {
    await page.click('button:has-text("权限管理")');
    const main = page.locator('main');

    // Check member list section
    await expect(main.getByRole('heading', { name: '成员列表' })).toBeVisible();
    await expect(main.getByText('张三').first()).toBeVisible();
    await expect(main.getByText('李四').first()).toBeVisible();
  });

  test('should show invite member dialog', async ({ page }) => {
    await page.click('button:has-text("权限管理")');

    // Click invite button
    await page.click('button:has-text("邀请成员")');

    // Check dialog appears
    await expect(page.locator('text=邀请新成员')).toBeVisible();
    await expect(page.locator('input[placeholder*="colleague"]')).toBeVisible();
  });

  test('should display dev environments', async ({ page }) => {
    await page.click('button:has-text("开发环境")');
    const main = page.locator('main');

    // Check team projects section
    await expect(main.getByRole('heading', { name: '团队项目' })).toBeVisible();

    // Check bound environments
    await expect(main.getByRole('heading', { name: '已绑定环境' })).toBeVisible();
    await expect(main.getByText('绑定新环境').first()).toBeVisible();
    await expect(main.getByText('当前显示 0 / 0').first()).toBeVisible();
  });

  test('should show Docker config guide', async ({ page }) => {
    await page.click('button:has-text("开发环境")');

    // Click config guide button
    await page.click('button:has-text("配置指南")');

    // Check dialog appears
    await expect(page.locator('text=Docker 配置指南')).toBeVisible();
    await expect(page.locator('text=配置 Docker Daemon')).toBeVisible();
  });

  test('should display tool integration guides', async ({ page }) => {
    await page.click('button:has-text("开发环境")');
    const main = page.locator('main');

    // Check tool integration section
    await expect(main.getByRole('heading', { name: '工具集成指引' })).toBeVisible();
    await expect(main.getByText('VS Code').first()).toBeVisible();
    await expect(main.getByText('PyCharm').first()).toBeVisible();
    await expect(main.getByText('JupyterLab').first()).toBeVisible();
  });

  test('should search in header', async ({ page }) => {
    // Type in search box
    const searchInput = page.locator('header input[placeholder*="搜索"]');
    await searchInput.fill('ai-model');

    // Check search input has value
    await expect(searchInput).toHaveValue('ai-model');
  });

  test('should display charts on dashboard', async ({ page }) => {
    await page.click('button:has-text("仪表盘")');
    const main = page.locator('main');

    // Check chart sections are visible
    await expect(main.getByText('集群资源使用趋势').first()).toBeVisible();
    await expect(main.getByText('部署活动统计').first()).toBeVisible();
  });

  test('should show real-time clock', async ({ page }) => {
    // Check clock is displayed in header
    const clockElement = page.locator('header .font-mono');
    await expect(clockElement).toBeVisible();
  });

  test('should display particle background', async ({ page }) => {
    // Check that canvas element exists for particle background
    const canvas = page.locator('canvas');
    await expect(canvas).toBeVisible();
  });

  test('should have responsive design', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });

    await expect(page.locator('aside')).toBeVisible();
    await expect(page.getByRole('heading', { name: '仪表盘', exact: true })).toBeInViewport();
    await expect.poll(() => page.locator('main').evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(280);
    const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(hasHorizontalOverflow).toBe(false);

    await page.setViewportSize({ width: 1920, height: 1080 });
    await expect(page.locator('aside')).toBeVisible();
  });

  test('should reset scroll position when changing modules', async ({ page }) => {
    await page.getByRole('button', { name: '平台配置', exact: true }).click();
    await expect(page.getByText('平台配置中心', { exact: true })).toBeVisible();
    await page.waitForFunction(() => document.documentElement.scrollHeight > window.innerHeight);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

    await page.getByRole('button', { name: '仪表盘', exact: true }).click();

    await expect(page.getByRole('heading', { name: '仪表盘', exact: true })).toBeVisible();
    await page.waitForFunction(() => window.scrollY === 0);
  });

  test('should open the rollback approval board from SLA cards', async ({ page }) => {
    await page.getByRole('button', { name: /严重超时/ }).click();

    await expect(page.getByText('回滚审批单', { exact: true })).toBeInViewport();
  });

  test('should clear a recovered monitor error after automatic refresh', async ({ page }) => {
    test.setTimeout(60000);
    let failRequestMetrics = true;
    await page.route('**/api/monitor/request-metrics?*', async (route) => {
      if (failRequestMetrics) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.goto(BASE_URL);
    await page.getByRole('button', { name: '运维监控', exact: true }).click();
    const main = page.locator('main');
    await expect(main.getByText(/无法连接平台服务/)).toBeVisible();

    failRequestMetrics = false;

    await expect(main.getByText(/自动轮询 30s · 上次/)).toBeVisible({ timeout: 40000 });
    await expect(main.getByText(/无法连接平台服务/)).toHaveCount(0);
  });

  test('should not present demo trends as production metrics', async ({ page }) => {
    const main = page.locator('main');

    await expect(main.getByText('较上周', { exact: true })).toHaveCount(0);
    await expect(main.locator('.recharts-wrapper')).toHaveCount(0);
    await expect(main.getByText('暂未采集历史趋势数据。', { exact: true })).toHaveCount(2);
  });

  test('should open all recent activities', async ({ page }) => {
    await page.getByRole('button', { name: '查看全部', exact: true }).click();

    await expect(page.getByRole('heading', { name: '运维监控', exact: true })).toBeVisible();
  });

  test('should open account settings from the user menu', async ({ page }) => {
    await page.getByRole('button', { name: /张三/ }).click();
    await page.getByText('账号设置', { exact: true }).click();

    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText('维护管理员账号信息，必要时可修改登录密码。', { exact: true })).toBeVisible();
  });
});

test.describe('API Integration Tests', () => {
  test('should handle API errors gracefully', async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      await route.abort('failed');
    });

    await page.goto(BASE_URL);

    // With every API call failing the app must not pretend to be signed in
    // on mock data: it says what failed and offers the login screen.
    await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('平台初始化失败')).toBeVisible();
  });
});

test.describe('Accessibility Tests', () => {
  test('should have proper heading hierarchy', async ({ page }) => {
    await loginViaApi(page);
    await page.goto(BASE_URL);

    // Check main heading exists
    const h1 = page.locator('h1');
    await expect(h1).toBeVisible();
  });

  test('should have visible focus indicators', async ({ page }) => {
    await loginViaApi(page);
    await page.goto(BASE_URL);

    // The shell appears once the session is proven; only then is there
    // anything to focus.
    await expect(page.locator('aside')).toBeVisible();

    // Tab through navigation
    await page.keyboard.press('Tab');

    // Check focus is visible (element should have focus styles)
    const focusedElement = page.locator(':focus');
    await expect(focusedElement).toBeVisible();
  });
});
