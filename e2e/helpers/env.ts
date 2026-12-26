import * as fs from 'fs';
import * as path from 'path';

export const REPO_ROOT = path.resolve(__dirname, '..', '..');

function parseEnvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(filePath)) return out;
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

let loaded = false;

export function loadEnv(): NodeJS.ProcessEnv {
  if (loaded) return process.env;
  const rootEnv = parseEnvFile(path.join(REPO_ROOT, '.env'));
  for (const [key, value] of Object.entries(rootEnv)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  // Langfuse project keys are read from the existing local deployment env file
  // when the test process has not been given them explicitly.
  if (!process.env.LANGFUSE_PUBLIC_KEY || !process.env.LANGFUSE_SECRET_KEY) {
    const lfFile = process.env.LANGFUSE_ENV_FILE || '/mnt/d/dev/langfuse-demo/.env';
    const lfEnv = parseEnvFile(lfFile);
    for (const key of ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_BASE_URL']) {
      if (!process.env[key] && lfEnv[key]) process.env[key] = lfEnv[key];
    }
  }
  loaded = true;
  return process.env;
}

export function requireEnv(name: string): string {
  const env = loadEnv();
  const value = env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export function apiBase(): string {
  return requireEnv('RAGFLOW_API_BASE').replace(/\/+$/, '');
}

export function langfuseBase(): string {
  return (process.env.LANGFUSE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

export function runId(): string {
  return process.env.E2E_RUN_ID || 'manual';
}

export function evidenceRoot(): string {
  const dir = path.join(REPO_ROOT, 'evidence', 'phase6', runId());
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function repoRoot(): string {
  return REPO_ROOT;
}
