import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { getRunId, loadPocEnv, requirePocEnv } from './poc-env.js';

const ROOT = process.cwd();
const env = loadPocEnv();
const BASE = requirePocEnv(env, 'RAGFLOW_API_BASE').replace(/\/+$/, '');
const API_KEY = requirePocEnv(env, 'RAGFLOW_API_KEY');
const CHAT_ID = requirePocEnv(env, 'RAGFLOW_CHAT_ID');
const DATASET_ID = requirePocEnv(env, 'RAGFLOW_DATASET_ID');
const CHAT_MODEL = env.RAGFLOW_CHAT_MODEL || 'openbmb/minicpm5-2b@Ollama';
const RUN_ID = getRunId();
const EVIDENCE_DIR = path.join(ROOT, 'evidence', 'phase6', RUN_ID);

type Browser = Parameters<Parameters<typeof test>[1]>[0]['browser'];
interface ApiCallRecord {
  step: string;
  method: string;
  url: string;
  status: number;
  file?: string;
}
const apiCalls: ApiCallRecord[] = [];
let currentStepKey = '';
async function lingerUi(browser: Browser, seconds: number): Promise<void> {
  await browser.evaluate(async (durationMs: number) => {
    const root = (document.scrollingElement || document.documentElement) as HTMLElement;
    const scrollables = [
      root,
      ...Array.from(document.querySelectorAll<HTMLElement>('*')),
    ].filter((el) => el && el.scrollHeight - el.clientHeight > 30).slice(0, 4);
    if (!scrollables.length) {
      await new Promise((resolve) => setTimeout(resolve, durationMs));
      return;
    }
    const started = performance.now();
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        const elapsed = performance.now() - started;
        if (elapsed >= durationMs) {
          clearInterval(timer);
          resolve();
          return;
        }
        const phase = (Math.sin((elapsed / durationMs) * Math.PI * 2 - Math.PI / 2) + 1) / 2;
        for (const el of scrollables) {
          const max = Math.max(0, el.scrollHeight - el.clientHeight);
          el.scrollTo({ top: Math.round(max * 0.75 * phase), behavior: 'instant' });
        }
      }, 60);
    });
  }, Math.round(seconds * 1000));
}
function saveJson(relativePath: string, value: unknown): void {
  const full = path.join(EVIDENCE_DIR, relativePath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function scrollLivePage(browser: Browser): Promise<void> {
  await lingerUi(browser, 1.8);
}

async function ensureLangfuseSession(browser: Browser, env: Record<string, string>): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const lfRes = await fetch('http://localhost:3000/api/auth/csrf');
    const csrf = (await lfRes.json() as { csrfToken: string }).csrfToken;
    const csrfCookies = lfRes.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');
    const loginRes = await fetch('http://localhost:3000/api/auth/callback/credentials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrfCookies },
      body: new URLSearchParams({
        csrfToken: csrf,
        email: requirePocEnv(env, 'LANGFUSE_INIT_USER_EMAIL'),
        password: requirePocEnv(env, 'LANGFUSE_INIT_USER_PASSWORD'),
        json: 'true',
        callbackUrl: 'http://localhost:3000/',
      }).toString(),
      redirect: 'manual',
    });
    if (loginRes.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 5000));
      continue;
    }
    await setCookieFromResponse(browser, loginRes, 'http://localhost:3000', 'next-auth.session-token');
    return;
  }
  throw new Error('Langfuse login rate-limited after 3 attempts');
}

async function visitUi(browser: Browser, url: string, waitMs = 1600): Promise<void> {
  await browser.goto(url);
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  await scrollLivePage(browser);
}

async function showRawApiPage(
  browser: Browser,
  method: string,
  url: string,
  requestBody: unknown,
  authorization: string,
  saveAs?: string,
): Promise<void> {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: authorization,
      ...(requestBody ? { 'Content-Type': 'application/json' } : {}),
    },
    body: requestBody ? JSON.stringify(requestBody) : undefined,
  });
  if (response.status !== 200) throw new Error(`${method} ${url} returned HTTP ${response.status}`);
  let text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
    text = JSON.stringify(parsed, null, 2);
  } catch {
    // Non-JSON endpoints stay verbatim.
  }
  const file = saveAs && parsed !== null ? `api/${saveAs}.json` : undefined;
  if (file) saveJson(file, parsed);
  apiCalls.push({ step: currentStepKey, method, url, status: response.status, ...(file ? { file } : {}) });
  await browser.goto('about:blank');
  await browser.evaluate((raw: string) => {
    document.open();
    document.write(
      '<!doctype html><html><head><meta charset="utf-8"><title>Live API response</title><style>body{margin:0;padding:22px;background:#fff;color:#111;font-family:ui-monospace,Menlo,monospace;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}</style></head><body><pre id="raw"></pre></body></html>',
    );
    document.close();
    const pre = document.getElementById('raw');
    if (pre) pre.textContent = raw;
  }, `${method} ${url}\nHTTP ${response.status}\n\n${text}`);
  await scrollLivePage(browser);
}

async function waitForLiveTrace(sinceMs: number, timeoutMs = 45_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const auth = `Basic ${Buffer.from(
    `${requirePocEnv(env, 'LANGFUSE_PUBLIC_KEY')}:${requirePocEnv(env, 'LANGFUSE_SECRET_KEY')}`,
  ).toString('base64')}`;
  while (Date.now() < deadline) {
    const response = await fetch('http://localhost:3000/api/public/traces?limit=20', {
      headers: { Authorization: auth },
    });
    if (response.ok) {
      const body = await response.json() as { data?: Array<Record<string, unknown>> };
      const candidates = (body.data ?? [])
        .filter((item) => item.name === 'openai_chat' && item.sessionId === CHAT_ID)
        .filter((item) => Date.parse(String(item.timestamp)) >= sinceMs)
        .sort((a, b) => Date.parse(String(b.timestamp)) - Date.parse(String(a.timestamp)));
      for (const candidate of candidates) {
        const traceId = String(candidate.id ?? '');
        const detail = await fetch(
          `http://localhost:3000/api/public/traces/${encodeURIComponent(traceId)}?fields=core,io,observations`,
          { headers: { Authorization: auth } },
        );
        if (!detail.ok) continue;
        const detailJson = await detail.json() as { observations?: Array<Record<string, unknown>> };
        const generation = (detailJson.observations ?? []).find(
          (obs) => obs.name === 'chat' && obs.type === 'GENERATION',
        );
        if (generation) {
          saveJson('api/langfuse-trace.json', { trace_id: traceId, session_id: CHAT_ID, generation });
          return traceId;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error('Live Langfuse trace did not appear');
}

async function setCookieFromResponse(
  browser: Browser,
  response: Response,
  origin: string,
  name: string,
): Promise<void> {
  const cookies = response.headers.getSetCookie ? response.headers.getSetCookie().join('; ') : response.headers.get('set-cookie') || '';
  const match = new RegExp(`${name}=([^;]+)`).exec(cookies);
  if (!match) throw new Error(`Missing ${name} cookie from ${origin}`);
  await browser.setCookies([{ url: origin, name, value: match[1] }]);
}

test('Cobalt Ledger POC connected live user journey', async ({ app, agent, screen, browser }) => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.mkdirSync(path.join(ROOT, '.e2e'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, '.e2e', 'poc-run-id.txt'), `${RUN_ID}\n`, 'utf8');
  const testStart = Date.now();
  const timeline: TimelineStep[] = [];
  const step = async (key: string, fn: () => Promise<void>, minDurationS = 20): Promise<void> => {
    currentStepKey = key;
    const startMs = Date.now();
    const start_s = (startMs - testStart) / 1000;
    await fn();
    const elapsedS = (Date.now() - startMs) / 1000;
    if (elapsedS < minDurationS) {
      await lingerUi(browser, minDurationS - elapsedS);
    }
    timeline.push({ key, start_s, end_s: (Date.now() - testStart) / 1000 });
  };

  // Boot real authenticated RAGFlow session without typing secrets into UI.
  const loginResponse = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: requirePocEnv(env, 'RAGFLOW_EMAIL'),
      password: Buffer.from(requirePocEnv(env, 'RAGFLOW_PASSWORD'), 'utf8').toString('base64'),
    }),
  });
  if (!loginResponse.ok) throw new Error(`RAGFlow login failed: HTTP ${loginResponse.status}`);
  const authorization = loginResponse.headers.get('authorization') || '';
  const cookieMatch = /ragflow_auth=([^;]+)/.exec(loginResponse.headers.get('set-cookie') || '');
  if (!authorization || !cookieMatch) throw new Error('RAGFlow login missing authorization or cookie');
  await browser.setCookies([{ url: BASE, name: 'ragflow_auth', value: cookieMatch[1] }]);
  await browser.addInitScript(
    (session: { authorization: string; userInfo: string; origin: string }) => {
      try {
        if (location.origin !== session.origin) return;
        window.localStorage.setItem('Authorization', session.authorization);
        window.localStorage.setItem('token', session.authorization);
        window.localStorage.setItem('userInfo', session.userInfo);
      } catch {
        // Ignore opaque document storage errors.
      }
    },
    { authorization, userInfo: JSON.stringify({ name: 'POC Operator' }), origin: BASE },
  );
  await app.open('/');

  // === Journey A: dataset -> assistant -> grounded answer -> matching APIs -> trace -> refusal ===
  const answerQuestion = 'What is the Cobalt Ledger request rate limit per access token?';

  await step('ragflow_documents', async () => {
    await agent.act('open the cobalt-ledger-docs knowledge base and show its parsed documents list');
    await expect(screen.getByText('architecture.md', { exact: false }).first()).toBeVisible();
  });

  await step('ragflow_chunks', async () => {
    const docsRes = await fetch(`${BASE}/api/v1/datasets/${DATASET_ID}/documents`, {
      headers: { Authorization: API_KEY },
    });
    if (!docsRes.ok) throw new Error(`Documents API failed: HTTP ${docsRes.status}`);
    const docsJson = await docsRes.json() as { data?: { docs?: Array<{ id: string; name: string }> } };
    const docId = docsJson.data?.docs?.find((doc) => doc.name === 'api-guide.md')?.id;
    if (!docId) throw new Error('api-guide.md not found in dataset documents');
    await visitUi(browser, `${BASE}/chunk/parsed/chunks?id=${DATASET_ID}&doc_id=${docId}`, 2600);
  });

  await step('ragflow_assistant', async () => {
    await agent.act('open the cobalt-ledger-assistant configuration and show its retrieval settings');
    await new Promise((resolve) => setTimeout(resolve, 1200));
  });

  await step('ragflow_answer', async () => {
    await agent.act('open a new chat with cobalt-ledger-assistant and ask "What is the Cobalt Ledger request rate limit per access token?"');
    await expect(screen.getByText('600 requests per minute', { exact: false }).first()).toBeVisible();
    await expect(browser.locator('a').filter({ hasText: /^\[\d+\]$/ }).first()).toBeVisible();
  });

  await step('retrieval_api', async () => {
    await showRawApiPage(
      browser,
      'POST',
      `${BASE}/api/v1/retrieval`,
      {
        question: answerQuestion,
        dataset_ids: [DATASET_ID],
        knn_top_k: 5,
        similarity_threshold: 0.2,
        keywords_similarity_weight: 0.7,
        rerank_id: '',
      },
      `Bearer ${API_KEY}`,
      'retrieval',
    );
  });

  let traceId = '';
  await step('openai_api', async () => {
    const openaiStarted = Date.now();
    const chatRes = await fetch(`${BASE}/api/v1/openai/${CHAT_ID}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: CHAT_MODEL,
        messages: [{ role: 'user', content: answerQuestion }],
        stream: false,
        extra_body: { reference: true },
      }),
    });
    if (!chatRes.ok) throw new Error(`OpenAI-compatible chat failed: HTTP ${chatRes.status}`);
    const chatJson = await chatRes.json();
    saveJson('api/chat-openai-answerable.json', chatJson);
    await showRawApiPage(
      browser,
      'POST',
      `${BASE}/api/v1/openai/${CHAT_ID}/chat/completions`,
      {
        model: CHAT_MODEL,
        messages: [{ role: 'user', content: answerQuestion }],
        stream: false,
        extra_body: { reference: true },
      },
      `Bearer ${API_KEY}`,
      'chat-openai-answerable',
    );
    traceId = await waitForLiveTrace(openaiStarted - 2000);
  });
  await step('langfuse_ui', async () => {
    await ensureLangfuseSession(browser, env);
    await visitUi(browser, 'http://localhost:3000/project/crewai-demo/traces', 2600);
  });
  await step('langfuse_trace_api', async () => {
    const auth = `Basic ${Buffer.from(`${requirePocEnv(env, 'LANGFUSE_PUBLIC_KEY')}:${requirePocEnv(env, 'LANGFUSE_SECRET_KEY')}`).toString('base64')}`;
    await showRawApiPage(
      browser,
      'GET',
      `http://localhost:3000/api/public/traces/${encodeURIComponent(traceId)}?fields=core,io,observations`,
      null,
      auth,
      'langfuse-trace-detail',
    );
  });

  await step('ragflow_refusal', async () => {
    await agent.act('open a new chat with cobalt-ledger-assistant and ask "Who won the 1998 FIFA World Cup?"');
    await expect(
      screen.getByText("I don't know based on the uploaded documents.", { exact: false }).first(),
    ).toBeVisible();
  });

  await step('refusal_retrieval', async () => {
    await showRawApiPage(
      browser,
      'POST',
      `${BASE}/api/v1/retrieval`,
      {
        question: 'Who won the 1998 FIFA World Cup?',
        dataset_ids: [DATASET_ID],
        knn_top_k: 5,
        similarity_threshold: 0.2,
        keywords_similarity_weight: 0.7,
        rerank_id: '',
      },
      `Bearer ${API_KEY}`,
      'retrieval-refusal',
    );
  });

  // === Journey B: the same dataset/chat/trace in underlying component UIs ===
  await step('minio_ui', async () => {
    const minioRes = await fetch('http://localhost:9101/api/v1/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accessKey: requirePocEnv(env, 'MINIO_USER'),
        secretKey: requirePocEnv(env, 'MINIO_PASSWORD'),
      }),
    });
    await setCookieFromResponse(browser, minioRes, 'http://localhost:9101', 'token');
    await visitUi(browser, `http://localhost:9101/buckets/${DATASET_ID}/browse`, 2400);
  });

  await step('dozzle_ui', async () => {
    await visitUi(browser, 'http://localhost:9999/', 1600);
    await agent.act('open the ragflow-cpu container in Dozzle and show its live logs');
  });

  await step('kibana_ui', async () => {
    const kibanaLogin = await fetch('http://localhost:5601/internal/security/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'kbn-xsrf': 'true' },
      body: JSON.stringify({
        providerType: 'basic',
        providerName: 'basic',
        currentURL: '/app/home',
        params: { username: 'elastic', password: requirePocEnv(env, 'ELASTIC_PASSWORD') },
      }),
    });
    await setCookieFromResponse(browser, kibanaLogin, 'http://localhost:5601', 'sid');
    await visitUi(browser, 'http://localhost:5601/app/management/data/index_management/indices', 2800);
  });

  await step('kibana_discover', async () => {
    await visitUi(browser, 'http://localhost:5601/app/discover', 2600);
    const body = await browser.evaluate(() => document.body.innerText);
    if (!body.includes('41')) throw new Error('Kibana Discover did not show 41 indexed documents');
  });
  await step('phpmyadmin_ui', async () => {
    await visitUi(browser, 'http://localhost:8082/index.php?route=/sql&db=rag_flow&table=document', 2000);
  });

  await step('phpmyadmin_structure', async () => {
    await visitUi(browser, 'http://localhost:8082/index.php?route=/table/structure&db=rag_flow&table=document', 2000);
  });

  await step('redisinsight_ui', async () => {
    await visitUi(browser, 'http://localhost:5540/0/browser', 2800);
    await browser.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) =>
        /i agree|accept/i.test(b.textContent || ''),
      );
      if (btn) (btn as HTMLButtonElement).click();
    });
    await visitUi(browser, 'http://localhost:5540/0/browser', 1800);
  });

  await step('redisinsight_workbench', async () => {
    await visitUi(browser, 'http://localhost:5540/0/workbench', 2400);
  });

  await step('nats_ui', async () => {
    await visitUi(browser, 'http://localhost:8222/jsz', 1400);
  });

  await step('nats_connections', async () => {
    await visitUi(browser, 'http://localhost:8222/connz', 1400);
  });

  await step('openwebui_ui', async () => {
    await visitUi(browser, 'http://localhost:8081/', 1800);
    await agent.act('dismiss any welcome dialog in Open WebUI and show the Ollama models list');
  });

  await step('endpoint_pages', async () => {
    const endpointNames = [
      'endpoint-ragflow-healthz',
      'endpoint-admin-healthz',
      'endpoint-ollama-tags',
      'endpoint-dataset',
      'endpoint-documents',
      'endpoint-chat',
      'endpoint-langfuse-trace',
    ];
    let idx = 0;
    for (const url of [
      `${BASE}/api/v1/system/healthz`,
      'http://localhost:9381/healthz',
      'http://localhost:11434/api/tags',
      `${BASE}/api/v1/datasets/${DATASET_ID}`,
      `${BASE}/api/v1/datasets/${DATASET_ID}/documents`,
      `${BASE}/api/v1/chats/${CHAT_ID}`,
      `http://localhost:3000/api/public/traces/${encodeURIComponent(traceId)}?fields=core,io,observations`,
    ]) {
      const auth = url.startsWith('http://localhost:3000')
        ? `Basic ${Buffer.from(`${requirePocEnv(env, 'LANGFUSE_PUBLIC_KEY')}:${requirePocEnv(env, 'LANGFUSE_SECRET_KEY')}`).toString('base64')}`
        : url.startsWith(BASE)
          ? `Bearer ${API_KEY}`
          : '';
      await showRawApiPage(browser, 'GET', url, null, auth, endpointNames[idx++]);
    }
  }, 30);

  await step('swagger_ui', async () => {
    await visitUi(browser, 'http://localhost:3000/api/docs', 2600);
  });

  await step('allure_ui', async () => {
    await visitUi(browser, 'http://localhost:5050/', 2600);
    await agent.act('show the passed automated E2E test and its steps in the Allure report');
  });

  saveJson('api-calls.json', { run_id: RUN_ID, calls: apiCalls });
  saveJson('journey-timeline.json', {
    run_id: RUN_ID,
    duration_s: (Date.now() - testStart) / 1000,
    steps: timeline,
  });
  saveJson('run-summary.json', {
    run_id: RUN_ID,
    runner: 'e2e-inc/e2e (agent mode, OpenCode Console)',
    chat_id: CHAT_ID,
    dataset_id: DATASET_ID,
    langfuse_trace_id: traceId,
    connected_journey: timeline.map((item) => item.key),
  });
});
