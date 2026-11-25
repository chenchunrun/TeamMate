import { defineConfig, devices } from '@playwright/test';

const frontendPort = Number(process.env.PLAYWRIGHT_FRONTEND_PORT || 5173);
const backendPort = Number(process.env.PLAYWRIGHT_BACKEND_PORT || 33003);

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  use: {
    baseURL: `http://127.0.0.1:${frontendPort}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROME_EXECUTABLE_PATH,
    },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: `npm --prefix server run build && PORT=${backendPort} ENABLE_DEMO_USERS=true HARBOR_PROVIDER=mock K8S_PROVIDER=mock MONITOR_PROVIDER=derived IMAGE_PUSH_PROVIDER=mock API_RATE_LIMIT_MAX=10000 AUTH_LOGIN_RATE_LIMIT_MAX=10000 AUTH_REFRESH_RATE_LIMIT_MAX=10000 AUTH_REGISTER_RATE_LIMIT_MAX=10000 node server/dist/index.js`,
      url: `http://127.0.0.1:${backendPort}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120000,
    },
    {
      command: `VITE_PROXY_TARGET=http://127.0.0.1:${backendPort} npm run dev -- --host 127.0.0.1 --port ${frontendPort}`,
      url: `http://127.0.0.1:${frontendPort}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120000,
    },
  ],
});
