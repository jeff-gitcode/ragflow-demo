import fs from 'node:fs';

const ROOT = process.cwd();

function parseEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function loadPocEnv(): Record<string, string> {
  const env: Record<string, string> = { ...process.env as Record<string, string> };
  for (const [key, value] of Object.entries(parseEnvFile(`${ROOT}/.env`))) {
    if (env[key] === undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(parseEnvFile(`${ROOT}/infra/ragflow/docker/.env`))) {
    if (env[key] === undefined) env[key] = value;
  }
  const langfuseFile = env.LANGFUSE_ENV_FILE || '/mnt/d/dev/langfuse-demo/.env';
  for (const [key, value] of Object.entries(parseEnvFile(langfuseFile))) {
    if (key.startsWith('LANGFUSE_') && env[key] === undefined) env[key] = value;
  }
  return env;
}

export function requirePocEnv(env: Record<string, string>, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
}

export function getRunId(): string {
  if (!process.env.E2E_RUN_ID) {
    process.env.E2E_RUN_ID = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  }
  return process.env.E2E_RUN_ID;
}
