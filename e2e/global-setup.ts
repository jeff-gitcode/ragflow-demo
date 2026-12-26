import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { apiBase, evidenceRoot, langfuseBase, loadEnv, repoRoot, requireEnv, runId } from './helpers/env';
import { JsonRecord, asRecord, asString, isRecord } from './helpers/types';

function writeJson(filePath: string, value: unknown): void {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function recordsFrom(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export default async function globalSetup(): Promise<void> {
  loadEnv();
  const evidence = evidenceRoot();
  const setupDir = path.join(evidence, 'setup');
  fs.mkdirSync(setupDir, { recursive: true });

  try {
    const repo = repoRoot();

    // 1) Live stack health gate.
    const health = spawnSync('bash', ['infra/health.sh'], { cwd: repo, encoding: 'utf8', timeout: 60_000 });
    const healthOutput = `${health.stdout || ''}${health.stderr || ''}`;
    fs.writeFileSync(path.join(setupDir, 'health.log'), healthOutput, 'utf8');
    if (health.status !== 0) {
      throw new Error(`infra/health.sh failed with exit ${health.status}`);
    }

    // 2) Real Ollama models from inside the ragflow-cpu container.
    const tags = spawnSync(
      'docker',
      ['compose', '-f', 'docker-compose.yml', 'exec', '-T', 'ragflow-cpu', 'curl', '-sS', 'http://host.docker.internal:11434/api/tags'],
      { cwd: path.join(repo, 'infra', 'ragflow', 'docker'), encoding: 'utf8', timeout: 30_000, input: '' },
    );
    if (tags.status !== 0) {
      throw new Error(`Ollama /api/tags check from ragflow-cpu failed with exit ${tags.status}`);
    }
    fs.writeFileSync(path.join(setupDir, 'ollama-tags.json'), tags.stdout || '', 'utf8');
    let tagsJson: unknown;
    try {
      tagsJson = JSON.parse(tags.stdout || '');
    } catch {
      throw new Error('Ollama /api/tags returned invalid JSON');
    }
    const models = recordsFrom(isRecord(tagsJson) ? tagsJson.models : undefined);
    const modelNames = models.map((model) => asString(model.name)).filter(Boolean);
    for (const required of ['qwen3-embedding:0.6b', 'openbmb/minicpm5-2b:latest']) {
      if (!modelNames.includes(required)) {
        throw new Error(`Required Ollama model missing: ${required}`);
      }
    }

    // 3) Live RAGFlow API state: dataset, documents, chat assistant.
    const base = apiBase();
    const apiKey = requireEnv('RAGFLOW_API_KEY');
    const datasetId = requireEnv('RAGFLOW_DATASET_ID');
    const chatId = requireEnv('RAGFLOW_CHAT_ID');
    const headers = { Authorization: apiKey };

    const datasetResponse = await fetch(`${base}/api/v1/datasets/${encodeURIComponent(datasetId)}`, { headers });
    if (!datasetResponse.ok) throw new Error(`Dataset API failed: HTTP ${datasetResponse.status}`);
    const datasetJson: unknown = await datasetResponse.json();
    if (!isRecord(datasetJson) || datasetJson.code !== 0 || !isRecord(datasetJson.data)) {
      throw new Error('Dataset API returned an unexpected payload');
    }
    const dataset = datasetJson.data;
    if (asString(dataset.embedding_model) !== 'qwen3-embedding:0.6b@Ollama') {
      throw new Error(`Unexpected dataset embedding model: ${asString(dataset.embedding_model)}`);
    }
    if (asString(dataset.parser_id) !== 'general') {
      throw new Error(`Unexpected dataset parser: ${asString(dataset.parser_id)}`);
    }

    const documentsResponse = await fetch(`${base}/api/v1/datasets/${encodeURIComponent(datasetId)}/documents`, { headers });
    if (!documentsResponse.ok) throw new Error(`Documents API failed: HTTP ${documentsResponse.status}`);
    const documentsJson: unknown = await documentsResponse.json();
    if (!isRecord(documentsJson) || documentsJson.code !== 0) {
      throw new Error('Documents API returned an unexpected payload');
    }
    const documentData = asRecord(documentsJson.data);
    const documents = recordsFrom(documentData.docs);
    if (documents.length < 5) {
      throw new Error(`Expected at least 5 live documents, found ${documents.length}`);
    }
    const incomplete = documents.filter((doc) => asString(doc.ingestion_status) !== 'COMPLETED');
    if (incomplete.length > 0) {
      throw new Error(`Documents not COMPLETED: ${incomplete.map((doc) => asString(doc.name)).join(', ')}`);
    }

    const chatResponse = await fetch(`${base}/api/v1/chats/${encodeURIComponent(chatId)}`, { headers });
    if (!chatResponse.ok) throw new Error(`Chat API failed: HTTP ${chatResponse.status}`);
    const chatJson: unknown = await chatResponse.json();
    if (!isRecord(chatJson) || chatJson.code !== 0 || !isRecord(chatJson.data)) {
      throw new Error('Chat API returned an unexpected payload');
    }
    const chat = chatJson.data;
    if (asString(chat.llm_id) !== 'openbmb/minicpm5-2b@Ollama') {
      throw new Error(`Unexpected chat llm_id: ${asString(chat.llm_id)}`);
    }

    // 4) Live Langfuse reachability from the test host.
    const langfuseResponse = await fetch(`${langfuseBase()}/api/public/health`);
    if (!langfuseResponse.ok) throw new Error(`Langfuse health failed: HTTP ${langfuseResponse.status}`);
    const langfuseHealth: unknown = await langfuseResponse.json();
    if (!isRecord(langfuseHealth) || asString(langfuseHealth.status) !== 'OK') {
      throw new Error('Langfuse health did not report status OK');
    }

    const preconditions = {
      timestamp: new Date().toISOString(),
      health_exit: health.status,
      ollama_models: modelNames,
      dataset: {
        id: datasetId,
        name: asString(dataset.name),
        parser_id: asString(dataset.parser_id),
        embedding_model: asString(dataset.embedding_model),
        document_count: typeof dataset.document_count === 'number' ? dataset.document_count : documents.length,
        chunk_count: typeof dataset.chunk_count === 'number' ? dataset.chunk_count : null,
      },
      documents: documents.map((doc) => ({
        name: asString(doc.name),
        ingestion_status: asString(doc.ingestion_status),
        chunk_count: typeof doc.chunk_count === 'number' ? doc.chunk_count : 0,
      })),
      chat: {
        id: chatId,
        name: asString(chat.name),
        llm_id: asString(chat.llm_id),
        similarity_threshold: chat.similarity_threshold,
        keywords_similarity_weight: chat.keywords_similarity_weight,
        top_n: chat.top_n,
        rerank_id: chat.rerank_id,
        do_refer: chat.do_refer,
      },
      langfuse: {
        health_status: langfuseResponse.status,
        version: asString(langfuseHealth.version),
      },
    };
    writeJson(path.join(setupDir, 'preconditions.json'), preconditions);
    console.log(`J1 live preconditions PASS (evidence/phase6/${runId()}/setup/)`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fs.writeFileSync(path.join(setupDir, 'failure.txt'), `${message}\n`, 'utf8');
    throw error;
  }
}
