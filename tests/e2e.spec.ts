import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { test, expect, Page } from '@playwright/test';

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5173';
const BACKEND_BASE_URL = process.env.PLAYWRIGHT_BACKEND_URL || 'http://127.0.0.1:33003';
const DEMO_EMAIL = 'zhangsan@company.com';
const DEMO_PASSWORD = 'demo123';
const AUTH_COOKIE_CACHE_PATH = '/tmp/teamwork-playwright-auth-cookies.json';

type AuthCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  httpOnly: boolean;
  sameSite: 'Strict';
};

let cachedAuthCookies: AuthCookie[] | null = null;

function readPersistedAuthCookies(): AuthCookie[] | null {
  if (!existsSync(AUTH_COOKIE_CACHE_PATH)) {
    return null;
  }

  try {
    return JSON.parse(readFileSync(AUTH_COOKIE_CACHE_PATH, 'utf8')) as AuthCookie[];
  } catch {
    return null;
  }
}

function persistAuthCookies(cookies: AuthCookie[]) {
  writeFileSync(AUTH_COOKIE_CACHE_PATH, JSON.stringify(cookies), 'utf8');
}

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

  const persistedCookies = readPersistedAuthCookies();
  if (persistedCookies) {
    cachedAuthCookies = persistedCookies;
    await page.context().addCookies(persistedCookies);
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
          domain: '127.0.0.1',
          path: '/',
          httpOnly: true,
          sameSite: 'Strict' as const,
        }));

      cachedAuthCookies = cookies;
      persistAuthCookies(cookies);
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
    await loginViaApi(page);
    await page.goto(BASE_URL);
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

  test('should display dashboard stats', async ({ page }) => {
    await page.click('button:has-text("仪表盘")');

    // Check stats cards are visible
    await expect(page.locator('text=镜像总数')).toBeVisible();
    await expect(page.locator('text=部署应用')).toBeVisible();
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
    // Test mobile viewport
    await page.setViewportSize({ width: 375, height: 667 });

    // Check that content is still accessible
    await expect(page.locator('aside')).toBeVisible();

    // Test desktop viewport
    await page.setViewportSize({ width: 1920, height: 1080 });
    await expect(page.locator('aside')).toBeVisible();
  });
});

test.describe('API Integration Tests', () => {
  test('should handle API errors gracefully', async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      await route.abort('failed');
    });

    await page.goto(BASE_URL);

    // App should still render with mock data
    await expect(page.locator('aside')).toBeVisible();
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

    // Tab through navigation
    await page.keyboard.press('Tab');

    // Check focus is visible (element should have focus styles)
    const focusedElement = page.locator(':focus');
    await expect(focusedElement).toBeVisible();
  });
});
