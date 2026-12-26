import { defineConfig, devices } from '@playwright/test';

/** The comparison of two builds (e2e/parity/). Run through `node e2e/parity/run.mjs`, not by `npm run e2e`. */
export default defineConfig({
  testDir: './parity',
  testMatch: '*.parity.ts',
  workers: 1,
  // One test walks every screen, row and route of a build: well over half an hour on a loaded machine.
  timeout: 3_600_000,
  expect: { timeout: 5000 },
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], locale: 'ja-JP' },
});
