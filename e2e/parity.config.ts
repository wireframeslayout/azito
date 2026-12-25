import { defineConfig, devices } from '@playwright/test';

/** The comparison of two builds (e2e/parity/). Run through `node e2e/parity/run.mjs`, not by `npm run e2e`. */
export default defineConfig({
  testDir: './parity',
  testMatch: '*.parity.ts',
  workers: 1,
  timeout: 900_000,
  expect: { timeout: 5000 },
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], locale: 'ja-JP' },
});
