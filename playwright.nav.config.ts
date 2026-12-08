import { defineConfig, devices } from '@playwright/test';

/**
 * Dedicated Playwright config for `e2e/navigation-and-caching.spec.ts`.
 * Runs WITHOUT a global Playwright webServer so `startMockAppEnvironment()`
 * owns the sole Next.js production process against `.next`, preventing any
 * port/cache contention with `playwright.config.ts`'s port-3100 map server.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: /navigation-and-caching\.spec\.ts/,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 45_000,
  expect: {
    timeout: 15_000,
  },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-nav' }]] : 'list',
  use: {
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-webgl',
            '--ignore-gpu-blocklist',
          ],
        },
      },
    },
  ],
});
