import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';
import { htmlReporter } from '@e2e-dev/html-reporter';
import { opencodeConsole } from 'e2e/oauth/opencode-console';

export default {
  agents: {
    default: {
      model: opencodeConsole('go/deepseek-v4.1-flash'),
      system: 'You are a thorough QA agent. Verify every outcome on screen.',
    },
  },
  targets: [
    {
      name: 'ragflow-poc',
      engine: web({
        viewport: { width: 1440, height: 1000 },
        screencast: { size: { width: 800, height: 554 }, quality: 85 },
      }),
      app: { url: process.env.APP_URL ?? 'http://localhost:8080' },
    },
  ],
  video: 'on',
  timeout: 900_000,
  actionTimeout: 30_000,
  workers: 1,
  reporters: ['list', htmlReporter({ outputFile: 'evidence/e2e-report.html' })],
} satisfies E2EConfig;
