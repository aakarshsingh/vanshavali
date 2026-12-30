const crypto = require('crypto');
const { defineConfig } = require('playwright/test');

const PORT = 3100;
const BASE_URL = `http://localhost:${PORT}`;

// One throwaway super-admin secret per run. Workers re-evaluate this file but
// inherit the main process environment, so they all see the same value.
process.env.E2E_BOOTSTRAP_TOKEN ||= crypto.randomUUID();

module.exports = defineConfig({
  testDir: './tests/e2e',
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
  webServer: {
    command: 'node scripts/dev-mock.js',
    url: `${BASE_URL}/health`,
    // Always a fresh in-memory database: rate limits and villages never carry over.
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: String(PORT),
      BOOTSTRAP_TOKEN: process.env.E2E_BOOTSTRAP_TOKEN,
      // Blank wins over any local .env, so typing a name never calls the paid API.
      ANTHROPIC_API_KEY: '',
    },
  },
});
