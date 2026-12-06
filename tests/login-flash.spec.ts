import { expect, test } from '@playwright/test';

// Seen in the browser on 2026-12-06: a signed-out visit painted the main UI
// first — the store's current user begins as a mock admin — and the login
// screen covered it only after the bootstrap request had proved there was no
// session. The main UI must not appear before that question is answered.

test('a signed-out visit shows the login screen, never the main UI', async ({ page }) => {
  await page.addInitScript(() => {
    const record = window as { __shellPaintedBeforeLogin?: boolean };
    const sample = () => {
      const login = document.querySelector('input[type="password"]');
      if (document.querySelector('aside') && !login) record.__shellPaintedBeforeLogin = true;
      window.requestAnimationFrame(sample);
    };
    window.requestAnimationFrame(sample);
  });

  await page.goto('/');
  await expect(page.locator('input[type="password"]')).toBeVisible();

  expect(await page.evaluate(() => Boolean((window as { __shellPaintedBeforeLogin?: boolean }).__shellPaintedBeforeLogin))).toBe(false);
});
