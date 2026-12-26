import { APIRequestContext, Page, expect, test } from '@playwright/test';
import { spawn, spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { apiBase, evidenceRoot, loadEnv, repoRoot, requireEnv, runId } from '../helpers/env';
import { waitForLiveTrace } from '../helpers/langfuse';
import { renderLiveTerminalPage } from '../helpers/live-terminal';
import {
  chunkDocumentName,
  chatAnswer,
  finalChatData,
  parseChatSse,
  referenceDocNames,
  referenceTotal,
} from '../helpers/sse';
import { JsonRecord, asRecord, asString, isRecord } from '../helpers/types';

function recordsFrom(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function saveJson(evidenceDir: string, relativePath: string, value: unknown): void {
  const target = path.join(evidenceDir, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

interface ChatCapture {
  status: number;
  events: JsonRecord[];
  final: JsonRecord;
  answer: string;
  referenceDocs: string[];
  referenceTotal: number;
}

async function sendUiQuestion(page: Page, question: string): Promise<ChatCapture> {
  const textarea = page.locator('textarea[placeholder="Type your message here..."]');
  await textarea.fill(question);
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) =>
        candidate.url().endsWith('/api/v1/chat/completions') && candidate.request().method() === 'POST',
      { timeout: 90_000 },
    ),
    page.locator('[data-testid="chat-detail-send"]').click(),
  ]);
  const raw = await response.text();
  const events = parseChatSse(raw);
  const final = finalChatData(events);
  if (!final) throw new Error('Real chat SSE response did not contain a final data event');
  const reference = final.reference;
  return {
    status: response.status(),
    events,
    final,
    answer: chatAnswer(events, final),
    referenceDocs: referenceDocNames(reference),
    referenceTotal: referenceTotal(reference),
  };
}

interface LoginBootstrap {
  authorization: string;
  cookieValue: string;
  userInfo: string;
  httpStatus: number;
  cookiePresent: boolean;
}

async function loginViaRealApi(request: APIRequestContext, email: string, password: string): Promise<LoginBootstrap> {
  const response = await request.post(`${apiBase()}/api/v1/auth/login`, {
    data: { email, password: Buffer.from(password, 'utf8').toString('base64') },
  });
  expect(response.status()).toBe(200);
  const body: unknown = await response.json();
  if (!isRecord(body) || body.code !== 0) {
    throw new Error('Live login API returned an unsuccessful response');
  }
  const authorization = response.headers()['authorization'] || '';
  if (!authorization) throw new Error('Live login response did not include an Authorization header');
  const setCookie = response.headers()['set-cookie'] || '';
  const match = /ragflow_auth=([^;]+)/.exec(setCookie);
  if (!match) throw new Error('ragflow_auth cookie missing from live login response');
  const profile = asRecord(body.data);
  const userInfo = JSON.stringify({
    avatar: asString(profile.avatar),
    name: asString(profile.nickname),
    email: asString(profile.email),
  });
  return { authorization, cookieValue: match[1], userInfo, httpStatus: response.status(), cookiePresent: true };
}

interface ClipFact {
  label: string;
  value: string;
}

function clipFact(label: string, value: unknown): ClipFact {
  let rendered: string;
  if (typeof value === 'string') {
    rendered = value;
  } else {
    try {
      rendered = JSON.stringify(value);
    } catch {
      rendered = String(value ?? '');
    }
  }
  return { label, value: rendered };
}

interface CommandResult {
  status: number;
  output: string;
  durationMs: number;
  commandLabel: string;
}

function runRepoCommand(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs = 120_000,
): CommandResult {
  const started = Date.now();
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  const durationMs = Date.now() - started;
  const parts = [result.stdout ?? '', result.stderr ?? ''];
  if (result.error) parts.push(String(result.error));
  const status = typeof result.status === 'number' ? result.status : result.error ? 1 : 0;
  return {
    status,
    output: parts.join(''),
    durationMs,
    commandLabel: `${command} ${args.join(' ')}`.trim(),
  };
}

function requireCommandOk(result: CommandResult, what: string): string {
  if (result.status !== 0) {
    throw new Error(`${what} failed (exit ${result.status}): ${result.output.slice(-1500)}`);
  }
  return result.output;
}

let liveTerminalReady = false;

async function ensureLiveTerminal(page: Page, runIdValue: string): Promise<void> {
  if (liveTerminalReady) return;
  await page.setContent(renderLiveTerminalPage(runIdValue), { waitUntil: 'load' });
  liveTerminalReady = true;
}

async function appendTerminalText(page: Page, text: string): Promise<void> {
  if (!text) return;
  await page
    .evaluate((value) => {
      const out = document.getElementById('out');
      const cursor = out?.querySelector('.cursor');
      if (!out || !cursor) return;
      const span = document.createElement('span');
      span.textContent = value;
      out.insertBefore(span, cursor);
      window.scrollTo(0, document.body.scrollHeight);
    }, text)
    .catch(() => {
      // Ignore transient DOM update errors while the page is transitioning.
    });
}

async function captureCommandClip(
  page: Page,
  runIdValue: string,
  title: string,
  result: CommandResult,
  _facts: ClipFact[],
  _bodyLabel = 'Live command output',
): Promise<void> {
  await ensureLiveTerminal(page, runIdValue);
  await appendTerminalText(
    page,
    `\n# ${title}\n$ ${result.commandLabel}\n${result.output.trimEnd()}\n[exit ${result.status} — ${result.durationMs} ms]\n`,
  );
  await page.waitForTimeout(700);
}

interface StreamStep {
  label: string;
  command: string;
  args: string[];
  cwd: string;
}

async function captureStreamingStepsClip(
  page: Page,
  runIdValue: string,
  title: string,
  steps: StreamStep[],
  timeoutMs: number,
): Promise<CommandResult[]> {
  await ensureLiveTerminal(page, runIdValue);
  await appendTerminalText(page, `\n# ${title}\n`);
  const results: CommandResult[] = [];
  for (const step of steps) {
    await appendTerminalText(page, `$ ${step.label}\n`);
    const stepStarted = Date.now();
    let stepOutput = '';
    let appendChain = Promise.resolve();
    const enqueue = (text: string) => {
      if (!text) return;
      appendChain = appendChain.then(() => appendTerminalText(page, text));
    };
    const result = await new Promise<CommandResult>((resolve) => {
      let settled = false;
      const child = spawn(step.command, step.args, {
        cwd: step.cwd,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
      });
      const killTimer = setTimeout(() => {
        child.kill('SIGTERM');
      }, timeoutMs);
      const onData = (chunk: unknown) => {
        const text = String(chunk);
        stepOutput += text;
        enqueue(text);
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      const finish = (status: number, extra = '') => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        if (extra) {
          stepOutput += extra;
          enqueue(extra);
        }
        const durationMs = Date.now() - stepStarted;
        enqueue(`\n[exit ${status} — ${durationMs} ms]\n`);
        void appendChain.then(() => {
          resolve({
            status,
            output: stepOutput,
            durationMs,
            commandLabel: step.label,
          });
        });
      };
      child.on('error', (error) => {
        finish(1, `${String(error)}\n`);
      });
      child.on('close', (code) => {
        finish(typeof code === 'number' ? code : 1);
      });
    });
    results.push(result);
  }
  await page.waitForTimeout(500);
  return results;
}

async function captureFileClip(
  page: Page,
  runIdValue: string,
  title: string,
  sourceLabel: string,
  _startedAtMs: number,
  _facts: ClipFact[],
  body: unknown,
  _method = 'READ',
  _bodyLabel = 'Live file / artifact content',
): Promise<void> {
  await ensureLiveTerminal(page, runIdValue);
  const bodyText = typeof body === 'string' ? body : JSON.stringify(body, null, 2);
  await appendTerminalText(page, `\n# ${title}\n$ cat ${sourceLabel}\n${String(bodyText ?? '').trimEnd()}\n`);
  await page.waitForTimeout(700);
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function countFilesRecursive(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) count += countFilesRecursive(full);
    else if (entry.isFile()) count += 1;
  }
  return count;
}

function excerptText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n… excerpt truncated (${text.length - maxChars} more chars)`;
}

function latestFileByMtime(dirPath: string, predicate: (name: string) => boolean): string | null {
  if (!fs.existsSync(dirPath)) return null;
  const candidates = fs
    .readdirSync(dirPath)
    .filter(predicate)
    .map((name) => ({ name, mtime: fs.statSync(path.join(dirPath, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return candidates.length > 0 ? path.join(dirPath, candidates[0].name) : null;
}

async function scrollLivePage(page: Page): Promise<void> {
  const viewportHeight = page.viewportSize()?.height ?? 1000;
  const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  const maxScroll = Math.max(0, scrollHeight - viewportHeight);
  const steps = Math.min(8, Math.max(2, Math.ceil(maxScroll / 450)));
  for (let i = 1; i <= steps; i++) {
    const top = Math.round((maxScroll * i) / steps);
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'smooth' }), top);
    await page.waitForTimeout(260);
  }
  await page.waitForTimeout(700);
}

async function captureLiveGetClip(
  page: Page,
  _runIdValue: string,
  _title: string,
  url: string,
  _factsBuilder: (parsed: unknown, text: string) => ClipFact[],
): Promise<void> {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  if (!response) throw new Error(`No HTTP response navigating to live endpoint ${url}`);
  if (response.status() !== 200) {
    throw new Error(`Live endpoint ${url} returned HTTP ${response.status()}`);
  }
  await page.waitForTimeout(700);
  await scrollLivePage(page);
}

async function captureLivePostClip(
  page: Page,
  _runIdValue: string,
  _title: string,
  baseUrl: string,
  apiPath: string,
  requestBody: unknown,
  _factsBuilder: (parsed: unknown, text: string) => ClipFact[],
): Promise<void> {
  await page.goto(`${baseUrl}/api/v1/system/version`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  const result = await page.evaluate(
    async ({ apiPath: path, body }) => {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, text };
    },
    { apiPath, body: requestBody },
  );
  if (result.status !== 200) throw new Error(`Live POST ${apiPath} returned HTTP ${result.status}`);
  const navigation = page
    .waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10_000 })
    .catch(() => undefined);
  await page.evaluate(
    ({ text, status, path }) => {
      const blob = new Blob([`POST ${path}\nHTTP ${status}\n\n${text}`], { type: 'text/plain' });
      window.location.href = URL.createObjectURL(blob);
    },
    { text: result.text, status: result.status, path: apiPath },
  );
  await navigation;
  await page.waitForTimeout(700);
  await scrollLivePage(page);
}

test('J1/J2/J5 live user journey: grounded citations, empty_response and Langfuse trace', async ({ page, request }) => {
  loadEnv();
  const evidenceDir = evidenceRoot();
  const base = apiBase();
  const apiKey = requireEnv('RAGFLOW_API_KEY');
  const chatId = requireEnv('RAGFLOW_CHAT_ID');
  const datasetId = requireEnv('RAGFLOW_DATASET_ID');
  const email = requireEnv('RAGFLOW_EMAIL');
  const password = requireEnv('RAGFLOW_PASSWORD');
  const chatModel = process.env.RAGFLOW_CHAT_MODEL || 'openbmb/minicpm5-2b@Ollama';

  // Authenticate through the real login API and bootstrap the browser with the
  // real session token in localStorage/cookie; credentials never enter the browser.
  const login = await loginViaRealApi(request, email, password);
  await page.context().addCookies([
    { name: 'ragflow_auth', value: login.cookieValue, domain: 'localhost', path: '/' },
  ]);
  await page.context().addInitScript((session: { authorization: string; userInfo: string }) => {
    window.localStorage.setItem('Authorization', session.authorization);
    window.localStorage.setItem('token', session.authorization);
    window.localStorage.setItem('userInfo', session.userInfo);
  }, { authorization: login.authorization, userInfo: login.userInfo });

  // Fetch real tenant identity using the tenant API key.
  const meResponse = await request.get(`${base}/api/v1/users/me/models`, {
    headers: { Authorization: apiKey },
  });
  expect(meResponse.status()).toBe(200);
  const meJson: unknown = await meResponse.json();
  const tenantId = isRecord(meJson) ? asString(asRecord(meJson.data).tenant_id) : '';
  expect(tenantId).not.toBe('');

  const startedAt = Date.now();
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByText('cobalt-ledger-assistant').first()).toBeVisible({ timeout: 30_000 });
  await page.getByText('cobalt-ledger-assistant').first().click();
  await page.waitForURL(new RegExp(`/chat/${chatId}`), { timeout: 30_000 });

  await page.locator('[data-testid="chat-detail-session-new"]').click();
  await page.waitForTimeout(1200);

  const textarea = page.locator('textarea[placeholder="Type your message here..."]');
  await expect(textarea).toBeVisible();

  // --- J2: answerable question via live UI ---
  const answerQuestion = 'What is the Cobalt Ledger request rate limit per access token?';
  const answerCapture = await sendUiQuestion(page, answerQuestion);
  expect(answerCapture.status).toBe(200);
  expect(answerCapture.answer).toContain('600');
  expect(answerCapture.answer).toContain('600 requests per minute');
  expect(answerCapture.referenceDocs).toContain('api-guide.md');
  expect(answerCapture.referenceTotal).toBeGreaterThan(0);

  await expect(page.getByText(/600 requests per minute/).first()).toBeVisible({ timeout: 30_000 });
  const citationAnchors = page.locator('a').filter({ hasText: /^\[\d+\]$/ });
  const citationAnchorCount = await citationAnchors.count();
  expect(citationAnchorCount).toBeGreaterThan(0);

  saveJson(evidenceDir, 'api/chat-answerable-ui.json', {
    http_status: answerCapture.status,
    question: answerQuestion,
    answer: answerCapture.answer,
    reference_total: answerCapture.referenceTotal,
    reference_documents: answerCapture.referenceDocs,
    session_id: asString(answerCapture.final.session_id),
    chat_id: asString(answerCapture.final.chat_id),
    elapsed_ms: answerCapture.final.elapsed_ms,
    usage: answerCapture.final.usage,
    final_event: answerCapture.final,
  });

  // --- Direct live retrieval cross-check ---
  const retrievalResponse = await request.post(`${base}/api/v1/retrieval`, {
    headers: { Authorization: apiKey },
    data: {
      question: answerQuestion,
      dataset_ids: [datasetId],
      knn_top_k: 5,
      similarity_threshold: 0.2,
      keywords_similarity_weight: 0.7,
      rerank_id: '',
    },
  });
  expect(retrievalResponse.status()).toBe(200);
  const retrievalJson: unknown = await retrievalResponse.json();
  expect(isRecord(retrievalJson) ? retrievalJson.code : undefined).toBe(0);
  const retrievalChunks = recordsFrom(
    isRecord(retrievalJson) ? asRecord(retrievalJson.data).chunks : undefined,
  ).slice(0, 5);
  expect(retrievalChunks.map(chunkDocumentName)).toContain('api-guide.md');
  saveJson(evidenceDir, 'api/retrieval.json', {
    question: answerQuestion,
    top_k: 5,
    chunks: retrievalChunks.map((chunk) => ({
      document_name: chunkDocumentName(chunk),
      similarity: chunk.similarity,
      term_similarity: chunk.term_similarity,
      vector_similarity: chunk.vector_similarity,
    })),
  });

  // --- Direct OpenAI-compatible endpoint cross-check (real, reference=true) ---
  const openaiStartedAt = Date.now();
  const openaiResponse = await request.post(`${base}/api/v1/openai/${chatId}/chat/completions`, {
    headers: { Authorization: apiKey },
    data: {
      model: chatModel,
      messages: [{ role: 'user', content: answerQuestion }],
      stream: false,
      extra_body: { reference: true },
    },
  });
  expect(openaiResponse.status()).toBe(200);
  const openaiJson: unknown = await openaiResponse.json();
  const choices = isRecord(openaiJson) ? recordsFrom(openaiJson.choices) : [];
  const openaiMessage = asRecord(choices[0]?.message);
  const openaiAnswer = asString(openaiMessage.content);
  const openaiReferences = Array.isArray(openaiMessage.reference) ? openaiMessage.reference : [];
  const openAiReferenceDocs = referenceDocNames(openaiReferences);
  const openAiReferenceTotal = referenceTotal(openaiReferences);
  expect(openaiAnswer).toContain('600');
  expect(openAiReferenceDocs).toContain('api-guide.md');
  saveJson(evidenceDir, 'api/chat-openai-answerable.json', {
    model: chatModel,
    question: answerQuestion,
    answer: openaiAnswer,
    reference_documents: openAiReferenceDocs,
    reference_total: openAiReferenceTotal,
    references: openaiReferences,
  });

  // --- J5: live Langfuse trace verification (asynchronous ingestion) ---
  // Native UI chat and the OpenAI-compatible endpoint are both real live paths;
  // the patched native Langfuse tracing is exercised on the OpenAI-compatible
  // endpoint, which is also the architecture.md evaluation/contract path.
  const trace = await waitForLiveTrace({
    sinceMs: openaiStartedAt - 2000,
    sessionId: chatId,
    timeoutMs: 45_000,
  });
  expect(trace.traceId).not.toBe('');
  expect(asString(trace.trace.name)).toBe('openai_chat');
  expect(trace.userId).toBe(tenantId);
  expect(trace.sessionId).toBe(chatId);
  expect(trace.model).toContain('minicpm5-2b');
  expect(trace.input.prompt).toBeTruthy();
  expect(trace.input.prompt4citation).toBeTruthy();
  expect(Array.isArray(trace.input.messages)).toBe(true);
  expect(trace.output.length).toBeGreaterThan(0);
  const usageTotal = typeof trace.usage.total === 'number' ? trace.usage.total : 0;
  expect(usageTotal).toBeGreaterThan(0);

  saveJson(evidenceDir, 'api/langfuse-trace.json', {
    trace_id: trace.traceId,
    user_id: trace.userId,
    session_id: trace.sessionId,
    model: trace.model,
    usage: trace.usage,
    observation_count: trace.observationCount,
    generation: trace.generation,
    trace: trace.trace,
  });

  // --- J2: off-domain unanswerable question via live UI ---
  const citationsBeforeUnanswerable = await citationAnchors.count();
  const unanswerableQuestion = 'Who won the 1998 FIFA World Cup?';
  const unanswerableCapture = await sendUiQuestion(page, unanswerableQuestion);
  expect(unanswerableCapture.status).toBe(200);
  expect(unanswerableCapture.answer).toContain("I don't know based on the uploaded documents.");
  expect(unanswerableCapture.referenceTotal).toBe(0);
  expect(unanswerableCapture.referenceDocs).toEqual([]);
  expect(await page.getByText("I don't know based on the uploaded documents.").first()).toBeVisible({
    timeout: 15_000,
  });
  const citationsAfterUnanswerable = await citationAnchors.count();
  expect(citationsAfterUnanswerable).toBe(citationsBeforeUnanswerable);

  saveJson(evidenceDir, 'api/chat-unanswerable-ui.json', {
    http_status: unanswerableCapture.status,
    question: unanswerableQuestion,
    answer: unanswerableCapture.answer,
    reference_total: unanswerableCapture.referenceTotal,
    reference_documents: unanswerableCapture.referenceDocs,
    final_event: unanswerableCapture.final,
  });

  saveJson(evidenceDir, 'run-summary.json', {
    run_id: runId(),
    started_at: new Date(startedAt).toISOString(),
    chat_id: chatId,
    answerable_reference_documents: answerCapture.referenceDocs,
    unanswerable_reference_total: unanswerableCapture.referenceTotal,
    langfuse_trace_id: trace.traceId,
    langfuse_usage: trace.usage,
    langfuse_model: trace.model,
    video_live_evidence_clips: [
      'ragflow-healthz',
      'ragflow-admin-healthz',
      'ollama-tags',
      'dataset-config',
      'dataset-documents',
      'chat-config',
      'retrieval-top5',
      'openai-chat-completions',
      'langfuse-health',
      'langfuse-trace',
      'health-sh',
      'docker-runtime-image',
      'infra-config-build-inputs',
      'sample-docs',
      'eval-questions',
      'verify-prompts',
      'prompt-eval-harness',
      'docs-skills-agent-files',
      'eval-self-test',
      'eval-full-report',
      'eval-report-artifact',
      'prompt-static-report-artifact',
      'prompt-eval-summary-artifact',
      'evidence-reports-inventory',
      'e2e-harness-publisher',
      'ragflow-console',
      'minio-console',
      'docker-cli-console',
    ],
  });

  // --- Live evidence tour (rendered in the same browser page/video) ---
  // Every clip below navigates to / fetches the real running endpoint and
  // renders the actual response body; nothing is synthesized.
  const tourRunId = runId();
  const repo = repoRoot();

  // --- Live component-console tour (actual UI / console surfaces themselves) ---
  // These are real browser navigations to the component UIs and consoles, not
  // API-response cards. No secrets are typed into the browser.
  const consoleTour = [
    { label: 'RAGFlow web UI', url: `${base}/`, waitMs: 1400 },
    { label: 'MinIO / SILO object-storage console', url: 'http://localhost:9101/', waitMs: 2200 },
  ];
  for (const target of consoleTour) {
    await page.setExtraHTTPHeaders({});
    const response = await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    if (!response || response.status() >= 400) {
      throw new Error(`Live component console ${target.label} failed: HTTP ${response?.status() ?? 'none'}`);
    }
    await page.waitForTimeout(target.waitMs);
    await scrollLivePage(page);
  }

  // Docker / Ollama / Elasticsearch / MySQL / Kvrocks native CLI surfaces,
  // streamed live into the same terminal with credentials read from gitignored
  // .env only in memory and never printed or stored.
  const composeBase = path.join(repo, 'infra', 'ragflow', 'docker');
  const componentSteps: StreamStep[] = [
    { label: 'docker ps --format "{{.Names}}|{{.Image}}|{{.Status}}"', command: 'docker', args: ['ps', '--format', '{{.Names}}|{{.Image}}|{{.Status}}'], cwd: repo },
    { label: 'docker stats --no-stream', command: 'docker', args: ['stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}'], cwd: repo },
    { label: 'docker logs --tail 5 docker-ragflow-cpu-1', command: 'docker', args: ['logs', '--tail', '5', 'docker-ragflow-cpu-1'], cwd: repo },
    { label: 'ollama list', command: 'ollama', args: ['list'], cwd: repo },
    { label: 'ollama show openbmb/minicpm5-2b:latest', command: 'ollama', args: ['show', 'openbmb/minicpm5-2b:latest'], cwd: repo },
  ];
  const dockerEnvRaw = fs.readFileSync(path.join(composeBase, '.env'), 'utf8');
  const dockerEnv: Record<string, string> = {};
  for (const rawLine of dockerEnvRaw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    dockerEnv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
  }
  const componentEnvScript = [
    'import json, subprocess, urllib.request, base64',
    `env = json.loads(${JSON.stringify(JSON.stringify(dockerEnv))})`,
    'req = urllib.request.Request("http://127.0.0.1:1200/_cluster/health?pretty")',
    'req.add_header("Authorization", "Basic " + base64.b64encode(("elastic:" + env["ELASTIC_PASSWORD"]).encode()).decode())',
    'print(urllib.request.urlopen(req, timeout=10).read().decode())',
    'for name, cmd in [',
    '  ("Kvrocks", ["docker","compose","-f","docker-compose.yml","exec","-T","kvrocks","redis-cli","-a",env["REDIS_PASSWORD"],"--no-auth-warning","info","server"]),',
    '  ("MySQL", ["docker","compose","-f","docker-compose.yml","exec","-T","-e","MYSQL_PWD="+env["MYSQL_PASSWORD"],"mysql","mysql","-u","root","-e","SELECT VERSION() AS mysql_version;"]),',
    ']:',
    '  r = subprocess.run(cmd, capture_output=True, text=True)',
    '  print("== " + name + " (exit " + str(r.returncode) + ") ==")',
    '  print((r.stdout + r.stderr).strip())',
  ].join('\n');
  componentSteps.push({
    label: 'live component consoles: Elasticsearch, Kvrocks, MySQL (credentials from .env in memory only)',
    command: 'python3',
    args: ['-c', componentEnvScript],
    cwd: composeBase,
  });
  const componentResults = await captureStreamingStepsClip(
    page,
    tourRunId,
    'Live component consoles — Docker, Ollama, Elasticsearch, Kvrocks, MySQL',
    componentSteps,
    120_000,
  );
  for (const componentResult of componentResults) {
    requireCommandOk(componentResult, componentResult.commandLabel);
  }

  await page.setExtraHTTPHeaders({});
  await captureLiveGetClip(
    page,
    tourRunId,
    'J1 Live health — RAGFlow API',
    `${base}/api/v1/system/healthz`,
    (parsed) => {
      const data = asRecord(parsed);
      return [
        clipFact('status', asString(data.status)),
        clipFact('db', asString(data.db)),
        clipFact('redis', asString(data.redis)),
        clipFact('doc_engine', asString(data.doc_engine)),
        clipFact('storage', asString(data.storage)),
        clipFact('message_queue', asString(data.message_queue)),
      ];
    },
  );

  await captureLiveGetClip(
    page,
    tourRunId,
    'J1 Live health — RAGFlow admin',
    'http://localhost:9381/healthz',
    (parsed) => {
      const data = asRecord(asRecord(parsed).data);
      return [
        clipFact('status', asString(data.status)),
        clipFact('db', asString(data.db)),
        clipFact('redis', asString(data.redis)),
        clipFact('doc_engine', asString(data.doc_engine)),
        clipFact('storage', asString(data.storage)),
        clipFact('message_queue', asString(data.message_queue)),
      ];
    },
  );

  await captureLiveGetClip(
    page,
    tourRunId,
    'J1 Live Ollama models — /api/tags',
    'http://localhost:11434/api/tags',
    (parsed) => {
      const models = recordsFrom(asRecord(parsed).models)
        .map((model) => asString(model.name))
        .filter(Boolean);
      return [clipFact('models', models.join(', '))];
    },
  );

  await page.setExtraHTTPHeaders({ Authorization: apiKey });
  await captureLiveGetClip(
    page,
    tourRunId,
    'J1 Live dataset configuration',
    `${base}/api/v1/datasets/${datasetId}`,
    (parsed) => {
      const data = asRecord(asRecord(parsed).data);
      return [
        clipFact('name', asString(data.name)),
        clipFact('embedding_model', asString(data.embedding_model)),
        clipFact('parser_id', asString(data.parser_id)),
        clipFact('document_count', data.document_count),
        clipFact('chunk_count', data.chunk_count),
      ];
    },
  );

  await captureLiveGetClip(
    page,
    tourRunId,
    'J1 Live dataset documents — ingestion status',
    `${base}/api/v1/datasets/${datasetId}/documents`,
    (parsed) => {
      const docs = recordsFrom(asRecord(asRecord(parsed).data).docs);
      return [
        clipFact('document count', String(docs.length)),
        clipFact(
          'documents',
          docs.map((doc) => `${asString(doc.name)} (${asString(doc.ingestion_status)})`).join(', '),
        ),
      ];
    },
  );

  await captureLiveGetClip(
    page,
    tourRunId,
    'J1 Live chat assistant configuration',
    `${base}/api/v1/chats/${chatId}`,
    (parsed) => {
      const data = asRecord(asRecord(parsed).data);
      return [
        clipFact('name', asString(data.name)),
        clipFact('llm_id', asString(data.llm_id)),
        clipFact('similarity_threshold', data.similarity_threshold),
        clipFact('keywords_similarity_weight', data.keywords_similarity_weight),
        clipFact('top_n', data.top_n),
      ];
    },
  );

  await captureLivePostClip(
    page,
    tourRunId,
    'J2 Direct API — live retrieval top-5',
    base,
    '/api/v1/retrieval',
    {
      question: answerQuestion,
      dataset_ids: [datasetId],
      knn_top_k: 5,
      similarity_threshold: 0.2,
      keywords_similarity_weight: 0.7,
      rerank_id: '',
    },
    (parsed) => {
      const chunks = recordsFrom(asRecord(asRecord(parsed).data).chunks).slice(0, 5);
      return [
        clipFact('top-5 documents', chunks.map(chunkDocumentName).join(', ')),
        clipFact('top similarity', chunks[0]?.similarity),
      ];
    },
  );

  await captureLivePostClip(
    page,
    tourRunId,
    'J2 Direct API — live OpenAI-compatible chat',
    base,
    `/api/v1/openai/${chatId}/chat/completions`,
    {
      model: chatModel,
      messages: [{ role: 'user', content: answerQuestion }],
      stream: false,
      extra_body: { reference: true },
    },
    (parsed) => {
      const choices = recordsFrom(asRecord(parsed).choices);
      const message = asRecord(choices[0]?.message);
      const references = Array.isArray(message.reference) ? message.reference : [];
      return [
        clipFact('answer mentions 600', asString(message.content).includes('600') ? 'yes' : 'no'),
        clipFact('reference documents', referenceDocNames(references).join(', ')),
        clipFact('reference total', String(referenceTotal(references))),
      ];
    },
  );
  await page.setExtraHTTPHeaders({});

  await captureLiveGetClip(
    page,
    tourRunId,
    'J5 Live Langfuse health',
    'http://localhost:3000/api/public/health',
    (parsed) => {
      const data = asRecord(parsed);
      return [clipFact('status', asString(data.status)), clipFact('version', asString(data.version))];
    },
  );

  const langfuseAuth =
    'Basic ' +
    Buffer.from(
      `${requireEnv('LANGFUSE_PUBLIC_KEY')}:${requireEnv('LANGFUSE_SECRET_KEY')}`,
    ).toString('base64');
  await page.setExtraHTTPHeaders({ Authorization: langfuseAuth });
  await captureLiveGetClip(
    page,
    tourRunId,
    'J5 Live Langfuse trace — openai_chat + chat generation',
    `http://localhost:3000/api/public/traces/${encodeURIComponent(trace.traceId)}?fields=core,io,observations`,
    (parsed) => {
      const data = asRecord(parsed);
      const observations = recordsFrom(data.observations);
      const generation = observations.find(
        (obs) => asString(obs.name) === 'chat' && asString(obs.type) === 'GENERATION',
      );
      const usage = asRecord(generation?.usage);
      return [
        clipFact('trace name', asString(data.name)),
        clipFact('trace id', asString(data.id)),
        clipFact('userId / sessionId', `${asString(data.userId)} / ${asString(data.sessionId)}`),
        clipFact(
          'generation',
          generation ? `${asString(generation.name)} / ${asString(generation.type)}` : 'missing',
        ),
        clipFact('model', asString(generation?.model)),
        clipFact(
          'tokens',
          `input=${usage.input ?? '-'} output=${usage.output ?? '-'} total=${usage.total ?? '-'}`,
        ),
      ];
    },
  );
  await page.setExtraHTTPHeaders({});

  // --- Revised Phase 6 (user-approved): live repo tooling & artifact clips ---
  // Every clip below executes a real command or reads a real repo file/artifact
  // during this run. Secret values from .env are never read into clips.
  const rel = (filePath: string) => path.relative(repo, filePath).split(path.sep).join('/');

  const healthRun = runRepoCommand('bash', ['infra/health.sh'], repo, 60_000);
  const healthOut = requireCommandOk(healthRun, 'infra/health.sh');
  const healthyDeps = (healthOut.match(/^PASS healthy: /gm) ?? []).length;
  const endpointPasses = (healthOut.match(/^PASS http:\/\//gm) ?? []).length;
  await captureCommandClip(page, tourRunId, 'J1 Live gate — infra/health.sh', healthRun, [
    clipFact('exit code', healthRun.status),
    clipFact('healthy dependencies', `${healthyDeps}/5`),
    clipFact('health endpoints 200', `${endpointPasses}/2`),
    clipFact('ragflow-cpu running', healthOut.includes('PASS running: ragflow-cpu') ? 'yes' : 'no'),
    clipFact('restart check', healthOut.includes('PASS ragflow-cpu not restarting') ? 'pass' : 'fail'),
  ]);

  const dockerPs = runRepoCommand(
    'docker',
    ['ps', '--format', '{{.Names}}|{{.Image}}|{{.Status}}'],
    repo,
    30_000,
  );
  const dockerPsOut = requireCommandOk(dockerPs, 'docker ps');
  const imageInspect = runRepoCommand(
    'docker',
    ['image', 'inspect', 'ragflow-poc:v1.1.0', '--format', '{{.Id}}|{{.Created}}|{{json .RepoTags}}'],
    repo,
    30_000,
  );
  const imageInspectOut = requireCommandOk(imageInspect, 'docker image inspect ragflow-poc:v1.1.0');
  const requiredServices = ['es01', 'mysql', 'minio', 'kvrocks', 'nats', 'ragflow-cpu'];
  const liveContainerLines = dockerPsOut.split('\n').filter(Boolean);
  const foundServices = requiredServices.filter((svc) =>
    liveContainerLines.some((line) => (line.split('|')[0] ?? '').includes(svc)),
  );
  const imageParts = imageInspectOut.trim().split('|');
  const imageId = (imageParts[0] ?? '').replace(/^sha256:/, '').slice(0, 12);
  const dockerCombined: CommandResult = {
    status: 0,
    output: `$ docker ps --format '{{.Names}}|{{.Image}}|{{.Status}}'\n${dockerPsOut.trim()}\n\n$ docker image inspect ragflow-poc:v1.1.0 ...\n${imageInspectOut.trim()}`,
    durationMs: dockerPs.durationMs + imageInspect.durationMs,
    commandLabel: 'docker ps + docker image inspect ragflow-poc:v1.1.0',
  };
  await captureCommandClip(page, tourRunId, 'J1 Live Docker runtime — containers + image', dockerCombined, [
    clipFact('required services found', `${foundServices.length}/${requiredServices.length}`),
    clipFact('services', foundServices.join(', ')),
    clipFact('image tags', imageParts[2] ?? 'ragflow-poc:v1.1.0'),
    clipFact('image id', imageId),
    clipFact('image created', imageParts[1] ?? ''),
  ]);

  const infraStarted = Date.now();
  const overridesText = fs.readFileSync(path.join(repo, 'infra', 'ragflow.env.overrides'), 'utf8');
  const dockerfileText = fs.readFileSync(path.join(repo, 'infra', 'ragflow-poc.Dockerfile'), 'utf8');
  const patchText = fs.readFileSync(path.join(repo, 'infra', 'langfuse-v4.patch'), 'utf8');
  const composeRun = runRepoCommand(
    'docker',
    ['compose', '-f', 'docker-compose.yml', 'config', '--services'],
    path.join(repo, 'infra', 'ragflow', 'docker'),
    30_000,
  );
  const composeOut = requireCommandOk(composeRun, 'docker compose config --services');
  const composeServices = composeOut.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const overridePorts = [...overridesText.matchAll(/^([A-Z_]+_PORT)=(\d+)$/gm)].map(
    (match) => `${match[1]}=${match[2]}`,
  );
  await captureFileClip(
    page,
    tourRunId,
    'J1 Live infra config — compose, overrides, image/patch inputs',
    'infra/ragflow.env.overrides + infra/ragflow-poc.Dockerfile + infra/langfuse-v4.patch + docker compose config --services',
    infraStarted,
    [
      clipFact('compose services', composeServices.join(', ')),
      clipFact('override ports', overridePorts.join(', ')),
      clipFact('Dockerfile base', 'infiniflow/ragflow:v1.1.0'),
      clipFact('Dockerfile lines', dockerfileText.split(/\r?\n/).length),
      clipFact('Langfuse v4 patch', `${patchText.split(/\r?\n/).length} lines / ${patchText.length} bytes`),
      clipFact('compose config exit', composeRun.status),
    ],
    [
      '--- infra/ragflow.env.overrides ---',
      overridesText.trim(),
      '',
      '--- infra/ragflow-poc.Dockerfile ---',
      dockerfileText.trim(),
      '',
      '--- docker compose config --services ---',
      composeOut.trim(),
      '',
      `--- infra/langfuse-v4.patch (first 20 lines of ${patchText.split(/\r?\n/).length}) ---`,
      patchText.split(/\r?\n/).slice(0, 20).join('\n'),
    ].join('\n'),
    'READ',
    'Live repo infra files + compose service list',
  );

  const docsStarted = Date.now();
  const sampleDir = path.join(repo, 'sample-docs');
  const docRows = fs
    .readdirSync(sampleDir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => {
      const full = path.join(sampleDir, name);
      return { name, bytes: fs.statSync(full).size, sha256_12: sha256File(full).slice(0, 12) };
    });
  await captureFileClip(
    page,
    tourRunId,
    'J4 Live corpus — sample-docs inventory',
    'sample-docs/*.md',
    docsStarted,
    [
      clipFact('documents', String(docRows.length)),
      clipFact('total bytes', String(docRows.reduce((sum, row) => sum + row.bytes, 0))),
      clipFact('document names', docRows.map((row) => row.name).join(', ')),
      clipFact('sha256 prefixes', docRows.map((row) => row.sha256_12).join(', ')),
    ],
    JSON.stringify({ files: docRows }, null, 2),
  );

  const questionsStarted = Date.now();
  const questionsPath = path.join(repo, 'evaluations', 'questions.json');
  const questionsRaw = JSON.parse(fs.readFileSync(questionsPath, 'utf8')) as unknown;
  const questionItems: JsonRecord[] = Array.isArray(questionsRaw)
    ? recordsFrom(questionsRaw)
    : recordsFrom(asRecord(questionsRaw).questions ?? asRecord(questionsRaw).items);
  const answerableCount = questionItems.filter((item) => item.answerable === true).length;
  const unanswerableCount = questionItems.length - answerableCount;
  await captureFileClip(
    page,
    tourRunId,
    'J4 Live eval fixtures — evaluations/questions.json',
    'evaluations/questions.json',
    questionsStarted,
    [
      clipFact('questions', String(questionItems.length)),
      clipFact('answerable / unanswerable', `${answerableCount} / ${unanswerableCount}`),
      clipFact('ids', questionItems.map((item) => asString(item.id)).join(', ')),
      clipFact('file bytes', String(fs.statSync(questionsPath).size)),
    ],
    JSON.stringify(
      {
        question_count: questionItems.length,
        answerable: answerableCount,
        unanswerable: unanswerableCount,
        items: questionItems.map((item) => ({
          id: item.id,
          question: item.question,
          answerable: item.answerable,
          expected_documents: item.expected_documents,
        })),
      },
      null,
      2,
    ),
  );

  const verifyStarted = Date.now();
  const verifyRun = runRepoCommand('python3', ['scripts/verify_prompts.py'], repo, 60_000);
  const verifyOut = requireCommandOk(verifyRun, 'scripts/verify_prompts.py');
  const hashMatch = /prompt hash: ([0-9a-f]{12})/.exec(verifyOut);
  const verifiedHash = hashMatch ? hashMatch[1] : '';
  const staticJsonPath = path.join(repo, 'reports', `prompt-static-${verifiedHash}.json`);
  const staticReport = fs.existsSync(staticJsonPath)
    ? (JSON.parse(fs.readFileSync(staticJsonPath, 'utf8')) as JsonRecord)
    : {};
  const verifyCombined: CommandResult = {
    status: verifyRun.status,
    durationMs: Date.now() - verifyStarted,
    commandLabel: 'python3 scripts/verify_prompts.py',
    output: `${verifyOut.trim()}\n\n--- saved report summary (${rel(staticJsonPath)}) ---\n${JSON.stringify(
      {
        generated_at: staticReport.generated_at,
        prompt_file: staticReport.prompt_file,
        prompt_sha256_12: staticReport.prompt_sha256_12,
        total: staticReport.total,
        passed: staticReport.passed,
        failed: staticReport.failed,
        ok: staticReport.ok,
      },
      null,
      2,
    )}`,
  };
  await captureCommandClip(
    page,
    tourRunId,
    'J4 Live prompt verifier — scripts/verify_prompts.py',
    verifyCombined,
    [
      clipFact('exit code', verifyRun.status),
      clipFact('prompt hash', verifiedHash),
      clipFact('checks passed', `${staticReport.passed ?? '?'}/${staticReport.total ?? '?'}`),
      clipFact('failed checks', staticReport.failed),
      clipFact('report', rel(staticJsonPath)),
    ],
  );

  const peStarted = Date.now();
  const peHelp = runRepoCommand('python3', ['scripts/run_prompt_evals.py', '--help'], repo, 30_000);
  const peHelpOut = requireCommandOk(peHelp, 'scripts/run_prompt_evals.py --help');
  const peConfigPath = path.join(repo, 'evals', 'prompt-evals.json');
  const peConfig = JSON.parse(fs.readFileSync(peConfigPath, 'utf8')) as JsonRecord;
  const peEvals = recordsFrom(peConfig.evals);
  const peCategories: Record<string, number> = {};
  for (const item of peEvals) {
    const category = asString(item.category) || 'unknown';
    peCategories[category] = (peCategories[category] ?? 0) + 1;
  }
  const peRunsDir = path.join(repo, 'reports', 'prompt-evals');
  const peRunDirs = fs.existsSync(peRunsDir)
    ? fs
        .readdirSync(peRunsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^\d{8}T\d{6}Z$/.test(entry.name))
        .map((entry) => entry.name)
        .sort()
    : [];
  const peLatestDir = peRunDirs.length > 0 ? peRunDirs[peRunDirs.length - 1] : '';
  const peLatestSummaryPath = peLatestDir ? path.join(peRunsDir, peLatestDir, 'summary.md') : '';
  const peLatestSummary =
    peLatestSummaryPath && fs.existsSync(peLatestSummaryPath)
      ? fs.readFileSync(peLatestSummaryPath, 'utf8')
      : '(no timestamped prompt-eval summary found)';
  const peConfigurations = Array.isArray(peConfig.configurations)
    ? peConfig.configurations.map(String).join(', ')
    : '';
  const peReleaseGates = Object.keys(asRecord(asRecord(peConfig.grading).release_gates));
  const peCombined: CommandResult = {
    status: peHelp.status,
    durationMs: Date.now() - peStarted,
    commandLabel:
      'python3 scripts/run_prompt_evals.py --help + evals/prompt-evals.json + latest saved summary',
    output: [
      '$ python3 scripts/run_prompt_evals.py --help',
      peHelpOut.trim(),
      '',
      '--- evals/prompt-evals.json summary ---',
      JSON.stringify(
        {
          scenario_count: peEvals.length,
          categories: peCategories,
          configurations: peConfig.configurations,
          runs_per_configuration: peConfig.runs_per_configuration,
          release_gates: peReleaseGates,
          eval_ids_and_names: peEvals.map((item) => `${item.id}:${item.name}`),
        },
        null,
        2,
      ),
      '',
      `--- latest saved summary (${peLatestDir || 'none'}/summary.md; LLM matrix not re-run inside video) ---`,
      excerptText(peLatestSummary, 4000),
    ].join('\n'),
  };
  await captureCommandClip(
    page,
    tourRunId,
    'J4 Live prompt-eval harness — CLI, 13-scenario config, saved summary',
    peCombined,
    [
      clipFact('CLI --help exit', peHelp.status),
      clipFact('scenarios', String(peEvals.length)),
      clipFact('categories', Object.entries(peCategories).map(([key, value]) => `${key}:${value}`).join(', ')),
      clipFact('configs / runs', `${peConfigurations} / ${String(peConfig.runs_per_configuration ?? '')}`),
      clipFact('latest saved run', peLatestDir || 'none'),
    ],
  );

  const repoDocsStarted = Date.now();
  const docsDir = path.join(repo, 'docs');
  const docEntries = fs
    .readdirSync(docsDir)
    .filter((name) => fs.statSync(path.join(docsDir, name)).isFile())
    .sort()
    .map((name) => {
      const full = path.join(docsDir, name);
      return { path: rel(full), bytes: fs.statSync(full).size, sha256_12: sha256File(full).slice(0, 12) };
    });
  const claudeSkillPath = path.join(repo, '.claude', 'skills', 'ragflow-poc', 'SKILL.md');
  const githubSkillPath = path.join(repo, '.github', 'skills', 'ragflow-poc', 'SKILL.md');
  const claudeSkillSha = sha256File(claudeSkillPath);
  const githubSkillSha = sha256File(githubSkillPath);
  const coreEntries = ['README.md', 'AGENTS.md', 'CLAUDE.md'].map((name) => {
    const full = path.join(repo, name);
    return { path: name, bytes: fs.statSync(full).size, sha256_12: sha256File(full).slice(0, 12) };
  });
  const skillEntries = [
    {
      path: rel(claudeSkillPath),
      bytes: fs.statSync(claudeSkillPath).size,
      sha256_12: claudeSkillSha.slice(0, 12),
    },
    {
      path: rel(githubSkillPath),
      bytes: fs.statSync(githubSkillPath).size,
      sha256_12: githubSkillSha.slice(0, 12),
    },
  ];
  await captureFileClip(
    page,
    tourRunId,
    'J4 Live docs, skills & agent rules — inventory + mirror parity',
    'docs/ + README.md + AGENTS.md + CLAUDE.md + .claude/.github skill mirrors',
    repoDocsStarted,
    [
      clipFact('docs files', String(docEntries.length)),
      clipFact('core files', coreEntries.map((entry) => entry.path).join(', ')),
      clipFact('skill mirror parity', claudeSkillSha === githubSkillSha ? 'identical' : 'DIFFERENT'),
      clipFact(
        'total bytes',
        String(
          [...docEntries, ...coreEntries, ...skillEntries].reduce((sum, entry) => sum + entry.bytes, 0),
        ),
      ),
    ],
    JSON.stringify({ docs: docEntries, core: coreEntries, skills: skillEntries }, null, 2),
  );

  const selfTestRun = runRepoCommand('python3', ['scripts/eval.py', '--self-test'], repo, 60_000);
  const selfTestOut = requireCommandOk(selfTestRun, 'scripts/eval.py --self-test');
  await captureCommandClip(
    page,
    tourRunId,
    'J1 Live eval self-test — scripts/eval.py --self-test',
    selfTestRun,
    [
      clipFact('exit code', selfTestRun.status),
      clipFact('result', selfTestOut.includes('self-test: PASS') ? 'PASS' : 'UNEXPECTED'),
    ],
  );

  const [fullEvalRun] = await captureStreamingStepsClip(
    page,
    tourRunId,
    'J1 Live full eval — scripts/eval.py 19 questions (live stream)',
    [{ label: 'python3 scripts/eval.py', command: 'python3', args: ['scripts/eval.py'], cwd: repo }],
    300_000,
  );
  const fullEvalOut = requireCommandOk(fullEvalRun, 'scripts/eval.py');
  const evalPathMatch = /reports: (reports\/eval-[^\s]+\.json) (reports\/eval-[^\s]+\.md)/.exec(fullEvalOut);
  if (!evalPathMatch) throw new Error('Full eval output did not report JSON/MD report paths');
  const fullEvalJsonRel = evalPathMatch[1];
  const fullEvalMdRel = evalPathMatch[2];
  const fullEvalJsonAbs = path.join(repo, fullEvalJsonRel);
  const fullEvalMdAbs = path.join(repo, fullEvalMdRel);
  const fullEvalReport = JSON.parse(fs.readFileSync(fullEvalJsonAbs, 'utf8')) as JsonRecord;
  const fullEvalSummary = asRecord(fullEvalReport.summary);
  const fullEvalMd = fs.readFileSync(fullEvalMdAbs, 'utf8');
  const latency = asRecord(fullEvalSummary.latency_ms);
  const asPct = (value: unknown) =>
    typeof value === 'number' ? `${(value * 100).toFixed(2)}%` : value == null ? 'n/a' : String(value);
  const fullEvalCombined: CommandResult = {
    status: fullEvalRun.status,
    durationMs: fullEvalRun.durationMs,
    commandLabel: 'python3 scripts/eval.py',
    output: `${fullEvalOut.trim()}\n\n--- saved markdown report (${fullEvalMdRel}) ---\n${excerptText(fullEvalMd, 5000)}`,
  };
  await captureCommandClip(
    page,
    tourRunId,
    'J1 Live full eval — scripts/eval.py 19 questions',
    fullEvalCombined,
    [
      clipFact('exit code', fullEvalRun.status),
      clipFact('questions', String(fullEvalSummary.total_questions ?? '?')),
      clipFact('document hit@5', asPct(fullEvalSummary.retrieval_hit_at_5)),
      clipFact('MRR', fullEvalSummary.mrr),
      clipFact('citation validity', asPct(fullEvalSummary.citation_validity)),
      clipFact(
        'refusal accuracy / text',
        `${asPct(fullEvalSummary.refusal_accuracy)} / ${asPct(fullEvalSummary.refusal_text_rate)}`,
      ),
      clipFact('expected facts coverage', asPct(fullEvalSummary.expected_facts_coverage)),
      clipFact('errors', fullEvalSummary.errors),
      clipFact(
        'latency p50/p95',
        `chat ${latency.chat_p50}/${latency.chat_p95} ms; retrieval ${latency.retrieval_p50}/${latency.retrieval_p95} ms`,
      ),
      clipFact('report JSON', fullEvalJsonRel),
      clipFact('report MD', fullEvalMdRel),
    ],
  );

  const evalArtifactStarted = Date.now();
  const recentEvalReports = fs
    .readdirSync(path.join(repo, 'reports'))
    .filter((name) => /^eval-.*\.(json|md)$/.test(name))
    .sort();
  await captureFileClip(
    page,
    tourRunId,
    'J1 Live eval report artifact — latest reports/eval-*.md',
    fullEvalMdRel,
    evalArtifactStarted,
    [
      clipFact('json path', fullEvalJsonRel),
      clipFact('md path', fullEvalMdRel),
      clipFact('generated at', fullEvalReport.generated_at),
      clipFact('eval report files', String(recentEvalReports.length)),
      clipFact('md bytes', String(fs.statSync(fullEvalMdAbs).size)),
    ],
    excerptText(fullEvalMd, 5000),
    'ARTIFACT',
    'Live artifact content (read after creation)',
  );

  const staticArtifactStarted = Date.now();
  const latestStaticMdPath = latestFileByMtime(
    path.join(repo, 'reports'),
    (name) => /^prompt-static-.*\.md$/.test(name),
  );
  const latestStaticMd = latestStaticMdPath
    ? fs.readFileSync(latestStaticMdPath, 'utf8')
    : '(no prompt-static report)';
  const latestStaticJsonPath = latestStaticMdPath ? latestStaticMdPath.replace(/\.md$/, '.json') : '';
  const latestStaticJson =
    latestStaticJsonPath && fs.existsSync(latestStaticJsonPath)
      ? (JSON.parse(fs.readFileSync(latestStaticJsonPath, 'utf8')) as JsonRecord)
      : {};
  await captureFileClip(
    page,
    tourRunId,
    'J4 Live prompt static report artifact — reports/prompt-static-*.md',
    latestStaticMdPath ? rel(latestStaticMdPath) : 'reports/prompt-static-*.md',
    staticArtifactStarted,
    [
      clipFact('report', latestStaticMdPath ? rel(latestStaticMdPath) : 'missing'),
      clipFact('passed / total', `${latestStaticJson.passed ?? '?'}/${latestStaticJson.total ?? '?'}`),
      clipFact('failed', latestStaticJson.failed),
      clipFact('ok', latestStaticJson.ok),
    ],
    excerptText(latestStaticMd, 4000),
    'ARTIFACT',
    'Live artifact content',
  );

  const peArtifactStarted = Date.now();
  const peFinalSummaryPath = path.join(peRunsDir, 'final-summary.md');
  const peFinalSummary = fs.existsSync(peFinalSummaryPath)
    ? fs.readFileSync(peFinalSummaryPath, 'utf8')
    : '';
  await captureFileClip(
    page,
    tourRunId,
    'J4 Live prompt-eval artifact — latest summary + final-summary.md',
    peLatestSummaryPath ? rel(peLatestSummaryPath) : 'reports/prompt-evals',
    peArtifactStarted,
    [
      clipFact('latest run', peLatestDir || 'none'),
      clipFact('latest summary', peLatestSummaryPath ? rel(peLatestSummaryPath) : 'missing'),
      clipFact('pilot runs saved', String(peRunDirs.length)),
      clipFact('final-summary present', fs.existsSync(peFinalSummaryPath) ? 'yes' : 'no'),
    ],
    [
      `--- latest saved summary (${peLatestSummaryPath ? rel(peLatestSummaryPath) : 'none'}) ---`,
      excerptText(peLatestSummary, 2500),
      '',
      '--- reports/prompt-evals/final-summary.md (excerpt) ---',
      excerptText(peFinalSummary, 2500),
    ].join('\n'),
    'ARTIFACT',
    'Live artifact content',
  );

  const invStarted = Date.now();
  const evidenceDirAbs = path.join(repo, 'evidence');
  const phaseCounts: Record<string, number> = {};
  for (const phase of ['phase0', 'phase1', 'phase2', 'phase3', 'phase4', 'phase5']) {
    phaseCounts[phase] = countFilesRecursive(path.join(evidenceDirAbs, phase));
  }
  const reportRoot = path.join(repo, 'reports');
  const reportEntries = fs.readdirSync(reportRoot, { withFileTypes: true });
  const reportFileCount = reportEntries.filter((entry) => entry.isFile()).length;
  const reportDirCount = reportEntries.filter((entry) => entry.isDirectory()).length;
  const envPresent = fs.existsSync(path.join(repo, '.env'));
  const dockerEnvPresent = fs.existsSync(path.join(repo, 'infra', 'ragflow', 'docker', '.env'));
  await captureFileClip(
    page,
    tourRunId,
    'J5 Live evidence & report inventory — phases 0–5, reports, secret stores',
    'evidence/phase0..phase5 + reports/ + .env presence (values never read)',
    invStarted,
    [
      clipFact('phase evidence files', Object.entries(phaseCounts).map(([key, value]) => `${key}:${value}`).join(', ')),
      clipFact('reports files / dirs', `${reportFileCount} / ${reportDirCount}`),
      clipFact('prompt-eval saved runs', String(peRunDirs.length)),
      clipFact('root .env', envPresent ? 'present (values not displayed)' : 'missing'),
      clipFact('docker .env', dockerEnvPresent ? 'present (values not displayed)' : 'missing'),
    ],
    JSON.stringify(
      {
        phase_evidence_files: phaseCounts,
        reports_files: reportFileCount,
        reports_dirs: reportDirCount,
        prompt_eval_runs: peRunDirs.length,
        env_present: envPresent,
        docker_env_present: dockerEnvPresent,
      },
      null,
      2,
    ),
  );

  const harnessStarted = Date.now();
  const e2eDir = path.join(repo, 'e2e');
  const harnessSteps: StreamStep[] = [
    { label: 'npx playwright --version', command: 'npx', args: ['playwright', '--version'], cwd: e2eDir },
    { label: 'npx allure --version', command: 'npx', args: ['allure', '--version'], cwd: e2eDir },
    {
      label: 'python3 -m py_compile e2e/scripts/publish_evidence.py',
      command: 'python3',
      args: ['-m', 'py_compile', 'e2e/scripts/publish_evidence.py'],
      cwd: repo,
    },
  ];
  const [playwrightVersion, allureVersion, publisherCompile] = await captureStreamingStepsClip(
    page,
    tourRunId,
    'J6 Live E2E harness — Playwright, Allure, publisher (live stream)',
    harnessSteps,
    120_000,
  );
  const pwOut = requireCommandOk(playwrightVersion, 'npx playwright --version');
  const allureOut = requireCommandOk(allureVersion, 'npx allure --version');
  requireCommandOk(publisherCompile, 'py_compile e2e/scripts/publish_evidence.py');
  const firstMatchingLine = (text: string, pattern: RegExp): string =>
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => pattern.test(line)) ?? '';
  const pwVersionText = firstMatchingLine(pwOut, /^Version\s+\S+/) || 'version command executed';
  const allureVersionText = firstMatchingLine(allureOut, /^\d+\.\d+\.\d+/) || 'version command executed';
  const packageJson = JSON.parse(fs.readFileSync(path.join(e2eDir, 'package.json'), 'utf8')) as JsonRecord;
  const devDeps = asRecord(packageJson.devDependencies);
  const helperEntries = fs
    .readdirSync(path.join(e2eDir, 'helpers'))
    .filter((name) => name.endsWith('.ts'))
    .sort();
  const specEntries = fs
    .readdirSync(path.join(e2eDir, 'specs'))
    .filter((name) => name.endsWith('.ts'))
    .sort();
  const playwrightConfigText = fs.readFileSync(path.join(e2eDir, 'playwright.config.ts'), 'utf8');
  const harnessCombined: CommandResult = {
    status: 0,
    durationMs: Date.now() - harnessStarted,
    commandLabel:
      'npx playwright --version + npx allure --version + python3 -m py_compile e2e/scripts/publish_evidence.py',
    output: [
      `$ npx playwright --version\n${pwVersionText}`,
      `$ npx allure --version\n${allureVersionText}`,
      '$ python3 -m py_compile e2e/scripts/publish_evidence.py\nexit 0',
      '',
      '--- e2e harness files ---',
      JSON.stringify(
        {
          devDependencies: devDeps,
          helpers: helperEntries,
          specs: specEntries,
          trace_off: playwrightConfigText.includes("trace: 'off'"),
          video_on: playwrightConfigText.includes("video: 'on'"),
        },
        null,
        2,
      ),
    ].join('\n\n'),
  };
  await captureCommandClip(
    page,
    tourRunId,
    'J6 Live E2E harness — Playwright, Allure, publisher',
    harnessCombined,
    [
      clipFact('Playwright', pwVersionText),
      clipFact('Allure', allureVersionText),
      clipFact('publisher compile', 'exit 0'),
      clipFact('helpers', helperEntries.join(', ')),
      clipFact('specs', specEntries.join(', ')),
      clipFact('video / trace', 'video on, trace off'),
    ],
  );

  const summaryFile = path.join(evidenceDir, 'run-summary.json');
  const finalRunSummary = JSON.parse(fs.readFileSync(summaryFile, 'utf8')) as JsonRecord;
  finalRunSummary.full_eval_report_json = fullEvalJsonRel;
  finalRunSummary.full_eval_report_md = fullEvalMdRel;
  finalRunSummary.full_eval_summary = fullEvalSummary;
  saveJson(evidenceDir, 'run-summary.json', finalRunSummary);
});
