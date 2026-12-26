import { defineConfig } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { REPO_ROOT, loadEnv } from './helpers/env';

loadEnv();

const runId = process.env.E2E_RUN_ID || new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
process.env.E2E_RUN_ID = runId;

const artifactRoot = path.join('/tmp', 'ragflow-e2e-artifacts', runId);
fs.mkdirSync(artifactRoot, { recursive: true });
fs.mkdirSync(path.join(REPO_ROOT, 'evidence', 'phase6', runId), { recursive: true });

export default defineConfig({
  testDir: './specs',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 600_000,
  globalSetup: require.resolve('./global-setup'),
  outputDir: path.join(artifactRoot, 'test-results'),
  reporter: [
    ['list'],
    ['html', { outputFolder: path.join(artifactRoot, 'playwright-report'), open: 'never' }],
    ['allure-playwright', { resultsDir: path.join(artifactRoot, 'allure-results') }],
  ],
  use: {
    baseURL: process.env.RAGFLOW_API_BASE || 'http://localhost:8080',
    headless: true,
    viewport: { width: 1440, height: 1000 },
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    actionTimeout: 30_000,
    navigationTimeout: 45_000,
  },
});
