import { JsonRecord, asRecord, asString, isRecord } from './types';

export type ChatData = JsonRecord;

/** Extract non-empty `data` objects from a native RAGFlow chat SSE stream. */
export function parseChatSse(raw: string): ChatData[] {
  const events: ChatData[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const parsed: unknown = JSON.parse(payload);
      if (!isRecord(parsed)) continue;
      const data = parsed.data;
      if (isRecord(data) && Object.keys(data).length > 0) {
        events.push(data);
      }
    } catch {
      // Ignore non-JSON keepalive/data lines.
    }
  }
  return events;
}

export function finalChatData(events: ChatData[]): ChatData | undefined {
  const final = [...events].reverse().find((event) => event.final === true);
  return final || events[events.length - 1];
}

export function chatAnswer(events: ChatData[], final?: ChatData): string {
  if (final) {
    const finalAnswer = asString(final.answer);
    if (finalAnswer) return finalAnswer;
  }
  return events
    .filter((event) => event.final !== true)
    .map((event) => asString(event.answer))
    .join('');
}

export function chunkDocumentName(chunk: unknown): string {
  const record = asRecord(chunk);
  for (const key of ['document_name', 'docnm_kwd', 'doc_name', 'document_keyword', 'doc_keyword']) {
    const value = asString(record[key]).trim();
    if (value) return value;
  }
  return '';
}

export function referenceDocNames(reference: unknown): string[] {
  const names = new Set<string>();
  const docKeys = ['document_name', 'docnm_kwd', 'doc_name', 'document_keyword', 'doc_keyword'];

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!isRecord(value)) return;
    for (const key of docKeys) {
      const candidate = asString(value[key]).trim();
      if (candidate && /\.(md|pdf|docx|txt)$/i.test(candidate)) {
        names.add(candidate);
      }
    }
    for (const child of Object.values(value)) visit(child);
  };

  visit(reference);
  return [...names].sort();
}

export function referenceTotal(reference: unknown): number {
  if (!isRecord(reference)) {
    return Array.isArray(reference) ? reference.length : 0;
  }
  if (typeof reference.total === 'number') return reference.total;
  if (Array.isArray(reference.chunks)) return reference.chunks.length;
  return 0;
}
