import { test, expect, Page } from '@playwright/test';

const BASE_URL = 'http://localhost:5173';

test.describe('TeamMate AI Platform E2E Tests', () => {
  test.beforeEach(async ({ page }) => {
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

    // Check system health indicator
    await expect(page.locator('text=所有系统运行正常')).toBeVisible();
  });

  test('should show recent activities', async ({ page }) => {
    await page.click('button:has-text("仪表盘")');

    // Check recent activities section
    await expect(page.locator('text=最近活动')).toBeVisible();
  });

  test('should display cluster info', async ({ page }) => {
    await page.click('button:has-text("仪表盘")');

    // Check cluster info section
    await expect(page.locator('text=集群信息')).toBeVisible();
    await expect(page.locator('text=production-cluster')).toBeVisible();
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
    await page.click('header button:has(img)');

    // Check dropdown menu appears
    await expect(page.locator('text=个人资料')).toBeVisible();
    await expect(page.locator('text=账号设置')).toBeVisible();
    await expect(page.locator('text=退出登录')).toBeVisible();
  });

  test('should show notifications', async ({ page }) => {
    // Check notification bell
    const bellButton = page.locator('header button:has([class*="Bell"])');
    await bellButton.click();

    // Check notifications dropdown
    await expect(page.locator('text=通知')).toBeVisible();
  });

  test('should display image list', async ({ page }) => {
    await page.click('button:has-text("镜像管理")');

    // Check image cards are visible
    await expect(page.locator('text=ai-model-server')).toBeVisible();

    // Check filter and search functionality
    await expect(page.locator('input[placeholder*="搜索"]')).toBeVisible();
  });

  test('should display deployment list', async ({ page }) => {
    await page.click('button:has-text("应用部署")');

    // Check deployment cards are visible
    await expect(page.locator('text=ai-model-prod')).toBeVisible();

    // Check filter functionality
    await expect(page.locator('text=全部状态')).toBeVisible();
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

    // Check deployment selector
    await expect(page.locator('text=选择部署')).toBeVisible();

    // Check metrics cards
    await expect(page.locator('text=CPU 使用率')).toBeVisible();
    await expect(page.locator('text=内存使用')).toBeVisible();
    await expect(page.locator('text=网络入口')).toBeVisible();
    await expect(page.locator('text=运行 Pod')).toBeVisible();
  });

  test('should show team projects', async ({ page }) => {
    await page.click('button:has-text("权限管理")');

    // Check team projects section
    await expect(page.locator('text=团队项目')).toBeVisible();
    await expect(page.locator('text=AI平台组')).toBeVisible();
  });

  test('should display member list', async ({ page }) => {
    await page.click('button:has-text("权限管理")');

    // Check member list section
    await expect(page.locator('text=成员列表')).toBeVisible();
    await expect(page.locator('text=张三')).toBeVisible();
    await expect(page.locator('text=李四')).toBeVisible();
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

    // Check team projects section
    await expect(page.locator('text=团队项目')).toBeVisible();

    // Check bound environments
    await expect(page.locator('text=已绑定环境')).toBeVisible();
    await expect(page.locator('text=MacBook-Pro-zhangsan')).toBeVisible();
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

    // Check tool integration section
    await expect(page.locator('text=工具集成指引')).toBeVisible();
    await expect(page.locator('text=VS Code')).toBeVisible();
    await expect(page.locator('text=PyCharm')).toBeVisible();
    await expect(page.locator('text=JupyterLab')).toBeVisible();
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

    // Check chart sections are visible
    await expect(page.locator('text=集群资源使用趋势')).toBeVisible();
    await expect(page.locator('text=部署活动统计')).toBeVisible();
  });

  test('should show real-time clock', async ({ page }) => {
    // Check clock is displayed in header
    const clockElement = page.locator('header').locator('font-mono');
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
    // Simulate network error by going offline
    await page.context().setOffline(true);

    await page.goto(BASE_URL);

    // App should still render with mock data
    await expect(page.locator('aside')).toBeVisible();

    // Restore network
    await page.context().setOffline(false);
  });
});

test.describe('Accessibility Tests', () => {
  test('should have proper heading hierarchy', async ({ page }) => {
    await page.goto(BASE_URL);
    await page.click('button:has-text("仪表盘")');

    // Check main heading exists
    const h1 = page.locator('h1');
    await expect(h1).toBeVisible();
  });

  test('should have visible focus indicators', async ({ page }) => {
    await page.goto(BASE_URL);

    // Tab through navigation
    await page.keyboard.press('Tab');

    // Check focus is visible (element should have focus styles)
    const focusedElement = page.locator(':focus');
    await expect(focusedElement).toBeVisible();
  });
});
