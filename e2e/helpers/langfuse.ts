import { ChatData, referenceDocNames, referenceTotal } from './sse';
import { langfuseBase, requireEnv } from './env';
import { JsonRecord, asRecord, asString, isRecord } from './types';

function langfuseAuth(): string {
  const publicKey = requireEnv('LANGFUSE_PUBLIC_KEY');
  const secretKey = requireEnv('LANGFUSE_SECRET_KEY');
  return 'Basic ' + Buffer.from(`${publicKey}:${secretKey}`).toString('base64');
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

async function getJson(url: string, timeoutMs = 15000): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers: { Authorization: langfuseAuth() }, signal: controller.signal });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

export interface TraceVerification {
  trace: JsonRecord;
  generation: JsonRecord;
  traceId: string;
  userId: string;
  sessionId: string;
  model: string;
  usage: JsonRecord;
  input: JsonRecord;
  output: string;
  observationCount: number;
}

/**
 * Poll the real Langfuse API for a complete openai_chat trace created after
 * `sinceMs`, with sessionId == chat id and a `chat` GENERATION observation.
 */
export async function waitForLiveTrace(options: {
  sinceMs: number;
  sessionId: string;
  timeoutMs?: number;
}): Promise<TraceVerification> {
  const base = langfuseBase();
  const deadline = Date.now() + (options.timeoutMs ?? 45000);
  let lastError = 'no matching trace observed';

  while (Date.now() < deadline) {
    const list = await getJson(`${base}/api/public/traces?limit=20`);
    if (list.status === 200 && isRecord(list.body) && Array.isArray(list.body.data)) {
      const traces = list.body.data.filter(isRecord);
      const candidates = traces
        .filter((trace) => asString(trace.name) === 'openai_chat')
        .filter((trace) => asString(trace.sessionId) === options.sessionId)
        .filter((trace) => {
          const ts = Date.parse(asString(trace.timestamp));
          return Number.isFinite(ts) && ts >= options.sinceMs;
        })
        .sort((a, b) => Date.parse(asString(b.timestamp)) - Date.parse(asString(a.timestamp)));

      for (const trace of candidates) {
        const traceId = asString(trace.id);
        if (!traceId) continue;
        const detail = await getJson(
          `${base}/api/public/traces/${encodeURIComponent(traceId)}?fields=core,io,observations`,
        );
        if (detail.status !== 200 || !isRecord(detail.body)) continue;
        const observations = Array.isArray(detail.body.observations)
          ? detail.body.observations.filter(isRecord)
          : [];
        const generation = observations.find((item) => item.name === 'chat' && item.type === 'GENERATION');
        if (generation) {
          const usage = asRecord(generation.usage);
          const input = asRecord(generation.input);
          const outputValue = generation.output;
          return {
            trace: detail.body,
            generation,
            traceId,
            userId: asString(detail.body.userId),
            sessionId: asString(detail.body.sessionId),
            model: asString(generation.model),
            usage,
            input,
            output: typeof outputValue === 'string' ? outputValue : JSON.stringify(outputValue ?? ''),
            observationCount: observations.length,
          };
        }
      }
      lastError = `traces listed=${traces.length}, no complete openai_chat/chat generation yet`;
    } else {
      lastError = `Langfuse traces API HTTP ${list.status}`;
    }
    await delay(1000);
  }
  throw new Error(`Live Langfuse trace not available: ${lastError}`);
}

export function summarizeReference(reference: unknown): {
  total: number;
  documentNames: string[];
} {
  return {
    total: referenceTotal(reference),
    documentNames: referenceDocNames(reference),
  };
}

export type { ChatData };
