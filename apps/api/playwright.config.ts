import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test',
  testMatch: '**/*.browser.spec.ts',
  workers: 1,
  timeout: 45_000,
  reporter: 'list',
  use: { browserName: 'chromium', trace: 'off' },
  outputDir: '../../test-results',
});
