import { test, expect, Page } from '@playwright/test';

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5173';
const BACKEND_URL = process.env.PLAYWRIGHT_BACKEND_URL || 'http://127.0.0.1:33003';

async function login(page: Page) {
  const response = await page.request.post(`${BACKEND_URL}/api/auth/login`, {
    data: { email: 'zhangsan@company.com', password: 'demo123' },
  });
  expect(response.ok(), `${response.status()}: ${await response.text()}`).toBe(true);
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

test('deployment creation requires a project and never persists sensitive drafts', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: '应用部署' }).click();
  await page.getByRole('button', { name: '创建部署' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('deployment-project')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '创建部署' })).toBeDisabled();

  await dialog.getByTestId('deployment-project').click();
  await page.getByRole('option', { name: /AI平台组/ }).click();
  await dialog.getByTestId('deployment-namespace').click();
  await expect(page.getByRole('option', { name: 'ai-platform' })).toBeVisible();
  await expect(page.getByRole('option', { name: 'data-science' })).toHaveCount(0);
  await page.getByRole('option', { name: 'ai-platform' }).click();

  await dialog.getByTestId('deployment-image').click();
  await page.getByRole('option').first().click();

  await dialog.getByTestId('dependency-template').click();
  await page.getByRole('option', { name: /MySQL/ }).click();
  const password = dialog.getByTestId('dependency-password');
  await expect(password).toHaveValue('');
  await password.fill('Secure!23456789');
  await expect(password).toHaveValue('Secure!23456789');
  await dialog.getByTestId('deployment-name').fill('secure-draft');
  await expect(dialog.getByRole('button', { name: '创建部署' })).toBeEnabled();

  await expect.poll(() => page.evaluate(() => localStorage.getItem('teamwork:deployment-create-draft'))).not.toBeNull();
  const draft = await page.evaluate(() => localStorage.getItem('teamwork:deployment-create-draft') || '');
  expect(draft).not.toContain('Secure!23456789');
  expect(draft).not.toContain('dependencyPassword');
  expect(draft).not.toContain('change-me');
});

test('manifest import requires an explicit project', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: '应用部署' }).click();
  await page.getByRole('button', { name: '导入编排' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('manifest-project')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '开始导入' })).toBeDisabled();
});
