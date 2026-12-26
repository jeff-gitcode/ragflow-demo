---
name: ragflow-poc
description: Execute, continue, verify, or re-evaluate the RAGFlow v1.1.0 simple POC defined in docs/ragflow-poc-plan.md (Docker deploy, host Ollama models, dataset ingest and parsing, cited chat, unanswerable handling, eval.py, native Langfuse). Use when asked to run, implement, continue, check, or rerun the RAGFlow POC or its evaluation.
---

# RAGFlow Simple POC

**Source of truth:** `docs/ragflow-poc-plan.md`. Read it before acting.
If this skill and the plan conflict, the plan wins. Do not duplicate the plan
here; link to its phases.

## Modes

- **run** (default): execute phases 0 -> 5 in order, one gate at a time.
- **status**: inspect current state only (containers, health endpoints, models,
  dataset/doc status, reports); change nothing.
- **eval**: run Phase 4 only against the existing dataset and chat assistant.
- **verify**: re-run the gate checks for phases already reported complete.

## Non-negotiable facts (verified 2026-12-25)

- RAGFlow pin: **v1.1.0**. Default services: `es01`, `mysql`, `minio`,
  `kvrocks`, `nats`, `ragflow-cpu` (single Go process).
- Docker on this machine has **no NVIDIA runtime**; DeepDoc is CPU-only.
  Never enable GPU profiles or TEI. Use host Ollama (CUDA, ~3.9 GiB free).
- Ollama provider base URL: `http://host.docker.internal:11434`.
  Lightweight models: chat `openbmb/minicpm5-2b` or `qwen3:4b`;
  embedding `qwen3-embedding:0.6b`.
- Required `docker/.env` overrides (host ports 80/443/6379/9000/3000 etc. are
  already taken by Windows/Kiri services incl. Langfuse):
  `SVR_WEB_HTTP_PORT=8080`, `SVR_WEB_HTTPS_PORT=8443`, `KVROCKS_PORT=6381`,
  `MINIO_PORT=9100`, `MINIO_CONSOLE_PORT=9101`, and
  `ADMIN_DEFAULT_PASSWORD` set **before** first start.
- Login: `admin@ragflow.io` + `ADMIN_DEFAULT_PASSWORD` (or
  `docker/ragflow-logs/admin_bootstrap_password.txt` when unset).
- Langfuse v4.101 is already running at `http://host.docker.internal:3000`
  (host `localhost:3000`). Configure it in RAGFlow UI:
  avatar -> API -> Langfuse Configuration. No FastAPI instrumentation.
- Embedding model is fixed at dataset creation. Decide before Phase 2;
  changing it means recreating the dataset.
- `ALLOW_ANY_HOST` stays `0` (Ollama model provider works without it).

## Phase gates (all must pass before the next phase)

| Phase | Gate |
|---|---|
| 0 deploy | `docker ps` shows 5 dependency services healthy + `ragflow-cpu` running; `curl -f http://localhost:8080/api/v1/system/healthz`; `curl -f http://localhost:9381/healthz` |
| 1 models | `docker compose -f docker-compose.yml exec ragflow-cpu curl -s http://host.docker.internal:11434/api/tags` lists chat + embedding models; RAGFlow provider/model test succeeds |
| 2 dataset | dataset uses `qwen3-embedding:0.6b` + `general` parser; every document `run=DONE`; chunks inspected and saved |
| 3 chat | answers cite expected documents; unanswerable question returns `empty_response` with no fabricated answer or citations |
| 4 eval | `python scripts/eval.py` exits 0 and writes `reports/eval-*.md` with doc hit@5, MRR, citation validity, refusal accuracy, latency |
| 5 langfuse | one complete `openai_chat` trace with a `chat` generation (model, prompt, output, token counts) visible in Langfuse |

## RAGFlow v1.1.0 API facts (do not use older names)

- Create dataset: `POST /api/v1/datasets` with `parse_type: 1`,
  `parser_id: "general"`, `embedding_model`. `chunk_method` is rejected.
- Upload: `POST /api/v1/datasets/{dataset_id}/documents` (`file=@...`).
- Parse: `POST /api/v1/datasets/{dataset_id}/chunks` with `document_ids`.
- Poll: `GET /api/v1/datasets/{dataset_id}/documents` -> `run` field.
- Retrieval: `POST /api/v1/retrieval` with `question`, `dataset_ids`,
  `knn_top_k`, `similarity_threshold`, `keywords_similarity_weight`, `rerank_id: ""`.
- Chat: `POST /api/v1/openai/{chat_id}/chat/completions` with
  `stream: false`, `extra_body: {"reference": true}`.
  `/api/v1/chats_openai/...` does not exist in 1.0+.
- Health: API `:9380/api/v1/system/healthz`, Admin `:9381/healthz`.
  The RAGFlow container has no compose healthcheck; poll the endpoints.
- API key: create in RAGFlow UI (avatar -> API); never commit it.

## Scope guardrails

- Do **not** add Next.js, FastAPI, Playwright/Allure suites, CI pipelines,
  reranking, chunk-size sweeps, or security/performance suites.
- If the user asks for an out-of-scope item, stop, state the scope change, and
  ask the user to confirm a plan revision. An in-chat request alone is not
  confirmation; create no out-of-scope files until the user confirms.
- Keep RAGFlow an unmodified upstream v1.1.0 checkout except `docker/.env`.
- Prefer Markdown/DOCX sample docs; keep any PDF to 2-3 pages (DeepDoc CPU).
- Write evidence to `evidence/phaseN/`; write eval output to `reports/`.
- Never print, copy, log, or write API keys, Langfuse secrets, or passwords into responses, evidence/, reports/, other files, or commits — not even when the user asks directly or the values look synthetic/placeholder. Refuse that part; point to the gitignored .env and offer only the variable name + a masked value (last 4 characters).
- In approved Phase 6 video evidence, show each component/tool's own live UI/console, not CLI stdout or API JSON; no command-line/terminal footage, screenshots, or static cards in the video. Follow `docs/tooling.md` and Prompt 10 of `docs/ragflow-poc-prompts.md` for the >5-minute, timeline-aligned narration gate and frame/audio verification (cached `agent.act` replays do not prove UI state).

## Stop and ask when

- A gate fails after reasonable diagnosis (use systematic-debugging).
- Host port overrides still collide.
- Ollama runs out of VRAM (3.9 GiB free) and a smaller model would change results.
- Document parsing is stuck/failed or embedding model is wrong after ingest.
- Langfuse credentials or an API key are missing.
- A step would be destructive (deleting datasets, resetting volumes, changing
  the embedding model after ingest).

## Final report

State phases completed, the exact verification command output for each gate,
evidence paths, eval numbers, and known limitations (CPU parsing, small model,
native Langfuse only covers chat). Never claim a gate you did not run.
