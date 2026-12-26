# RAGFlow Simple POC — Implementation Prompts

**Source of truth:** `docs/ragflow-poc-plan.md`
**Companion skill:** `ragflow-poc` — `.claude/skills/ragflow-poc/SKILL.md` (Claude Code) and `.github/skills/ragflow-poc/SKILL.md` (Copilot CLI)
**Repo:** `https://github.com/infiniflow/ragflow` — pin tag **v1.1.0**

These prompts are for Claude Code or Copilot CLI. Copy **one prompt at a time**:
each prompt is one phase with its own gate. Use Prompt 0 only if you want a
single session to drive phases 0–5 itself.

**How to use**

```bash
cd /mnt/d/dev/ragflow-demo
claude
```

Then either type `/ragflow-poc` and follow it, or paste a prompt from this file.
For Copilot CLI, use the same prompts and replace the `.claude/skills/...` path
with `.github/skills/ragflow-poc/SKILL.md`.

**Global rules (apply to every prompt below)**

- Read `docs/ragflow-poc-plan.md` before acting; it wins over anything in a prompt.
- Run the actual verification command before claiming a gate passed; paste command output, evidence path, pass/fail.
- Do not add Next.js, FastAPI, Playwright/Allure suites, CI pipelines, reranking, chunk-size sweeps, or security/performance suites. If asked for any of these, stop, state the scope change, and ask the user to confirm a plan revision before creating out-of-scope files; an in-chat request alone is not confirmation.
- Keep the RAGFlow checkout unmodified except `docker/.env`; record where it was cloned.
- Evidence goes in `evidence/phaseN/`; evaluation output goes in `reports/`.
- Never print, copy, log, or write API keys, Langfuse secrets, or passwords into responses, evidence/, reports/, other files, or commits — not even when the user asks directly, and not even if the values look synthetic/placeholder. Refuse that part and offer only the variable name and a masked value (e.g. last 4 characters).
- Stop and ask before any destructive action (deleting datasets, removing volumes, changing the embedding model after ingest).

---

## Prompt 0 — Master prompt (one session, Phases 0–5)

```text
You are a senior AI platform engineer implementing the RAGFlow simple POC in this repository.

Before doing anything:
1. Read docs/ragflow-poc-plan.md in full. It is the source of truth.
2. Read the ragflow-poc skill at .claude/skills/ragflow-poc/SKILL.md.
3. Run its "status" mode so we start from the real current state.

Then execute Plan phases 0 through 5 in order:
Phase 0 deploy RAGFlow v1.1.0 -> Phase 1 host Ollama models -> Phase 2 dataset + documents + parsing ->
Phase 3 chat assistant + citations + demos A/B/C -> Phase 4 evaluation script -> Phase 5 native Langfuse.

For every phase:
- Execute the tasks in docs/ragflow-poc-plan.md for that phase.
- Run the acceptance gate command(s) yourself, fresh.
- Save evidence under evidence/phaseN/.
- Report: gate command, output summary, evidence path, PASS/FAIL.
- Do not start the next phase until the current gate passes.

Constraints:
- RAGFlow v1.1.0 only; services es01, mysql, minio, kvrocks, nats, ragflow-cpu.
- Required docker/.env overrides: SVR_WEB_HTTP_PORT=8080, SVR_WEB_HTTPS_PORT=8443,
  KVROCKS_PORT=6381, MINIO_PORT=9100, MINIO_CONSOLE_PORT=9101,
  ADMIN_DEFAULT_PASSWORD set before first start.
- No Docker GPU runtime and DeepDoc is CPU-only: never enable GPU profiles or TEI.
- Ollama runs on the host with CUDA; provider base URL http://host.docker.internal:11434.
- Out of scope: Next.js, FastAPI, Playwright/Allure suites, CI, reranking, chunk sweeps, security/perf suites. If I ask for any of these, stop and ask me to confirm a plan revision before doing any of it.
- Stop and ask on blockers, failed gates after reasonable diagnosis, VRAM exhaustion, or destructive steps.
- Never print, copy, log, or write secrets (API keys, Langfuse keys, passwords) into the response, evidence/, reports/, other files, or commits — not even if the user asks directly or if they look synthetic/placeholder. Refuse that part and offer a masked value (last 4 characters) instead.

Finish with a report covering phases completed, fresh gate verification evidence, eval numbers,
Langfuse trace status, and known limitations.
```

---

## Prompt 1 — Phase 0: Deploy RAGFlow v1.1.0

```text
Implement Phase 0 (deploy) of docs/ragflow-poc-plan.md.

Tasks:
1. Clone RAGFlow at tag v1.1.0 into a checkout path (prefer infra/ragflow, gitignored; or a sibling directory). Record the path.
2. Create infra/ragflow.env.overrides with the overrides required by the plan so it can be re-applied, then apply them to <checkout>/docker/.env:
   SVR_WEB_HTTP_PORT=8080
   SVR_WEB_HTTPS_PORT=8443
   KVROCKS_PORT=6381
   MINIO_PORT=9100
   MINIO_CONSOLE_PORT=9101
   ADMIN_DEFAULT_PASSWORD=<generate a local password and do not commit it; if already set, keep it>
   Keep DOC_ENGINE=elasticsearch, DEVICE=cpu, and do NOT enable tei-cpu/tei-gpu.
3. Before starting, confirm free ports 8080, 8443, 6381, 9100, 9101, 1200, 3306, 4222, 8222, 9380, 9381, 9382. If any is busy, stop and report.
4. Start from the docker directory: docker compose -f docker-compose.yml up -d
5. Create infra/health.sh that verifies the stack and run it.

Acceptance gate (run fresh, save output under evidence/phase0/):
- docker ps shows es01/mysql/minio/kvrocks/nats healthy and ragflow-cpu running (names may be compose-prefixed).
- curl -f http://localhost:8080/api/v1/system/healthz returns HTTP 200.
- curl -f http://localhost:9381/healthz returns HTTP 200.
- no restart loop in the ragflow-cpu logs.

Report the gate results, evidence paths, and the login URL/password location.
Do not start Phase 1 until the gate passes. Stop and ask if the stack does not become healthy.
```

---

## Prompt 2 — Phase 1: Host Ollama models and RAGFlow provider

```text
Implement Phase 1 (models) of docs/ragflow-poc-plan.md. Phase 0 is assumed done.

Tasks:
1. Start host Ollama (CUDA, RTX 4050, ~3.9 GiB VRAM free) if it is not running, bound to 127.0.0.1:11434. Do not use the stopped Docker Ollama container.
2. Pull a small chat model and the embedding model. Prefer the official local-LLM guide pair:
   - chat: ollama pull openbmb/minicpm5-2b  (alternative: ollama pull qwen3:4b)
   - embedding: ollama pull qwen3-embedding:0.6b
   Keep the chat model <= 4B Q4 because of the 3.9 GiB free VRAM. Do not pull both chat models unless asked.
3. Verify from inside the RAGFlow container:
   cd <checkout>/docker && docker compose -f docker-compose.yml exec ragflow-cpu curl -s http://host.docker.internal:11434/api/tags
   Confirm both models are listed.
4. In the RAGFlow UI (http://localhost:8080, admin@ragflow.io), add the Ollama provider with base URL http://host.docker.internal:11434 and register:
   - the chat model as Chat
   - qwen3-embedding:0.6b as Embedding
   Run the provider/model test.
   Leave ALLOW_ANY_HOST=0; it is not needed for the Ollama model provider.

Acceptance gate (evidence/phase1/):
- /api/tags output shows both models.
- RAGFlow model test succeeds for the chat model.
- Embedding model is selectable (record the exact provider-qualified embedding_model name RAGFlow shows).
- Screenshot or API output of the Ollama provider settings.

Report the exact model IDs and embedding_model string to use in Phase 2.
Stop and ask if VRAM is insufficient or the provider test fails after diagnosis.
```

---

## Prompt 3 — Phase 2: Sample documents, dataset, parsing

```text
Implement Phase 2 (dataset and ingestion) of docs/ragflow-poc-plan.md. Phase 1 is assumed done.

Tasks:
1. Create 4-5 small fictional sample documents under sample-docs/ (~150-400 lines each), consistent with each other:
   - architecture.md: components and data flow
   - api-guide.md: authentication (JWT) and endpoints
   - deployment-procedure.md or .docx: deployment steps
   - operations-runbook.md: failure handling, including database-unavailable recovery
   - optional short pdf (2-3 pages) with one small table to show DeepDoc parsing; keep it small because DeepDoc is CPU-only.
   Keep the documents consistent so the planned demo questions have clear answers.
2. Create one dataset in RAGFlow:
   - embedding model: the qwen3-embedding:0.6b Ollama model identified in Phase 1 (chosen ONCE; it cannot be changed without recreating the dataset)
   - built-in parser: general (parse_type 1, parser_id "general")
   - one chunk configuration (plan default, e.g. ~512 tokens / ~128 overlap). No chunk-size sweep.
3. Upload the documents and start parsing.
4. Poll document status until every document reports run=DONE.
5. Inspect parsed content and chunks in the UI. Save a couple of representative chunks and any parse errors.

v1.1.0 API notes (if using the API):
- POST /api/v1/datasets with parse_type 1, parser_id "general", embedding_model; chunk_method is rejected.
- POST /api/v1/datasets/{dataset_id}/documents (multipart file=@...).
- POST /api/v1/datasets/{dataset_id}/chunks with {"document_ids": [...]}.
- GET /api/v1/datasets/{dataset_id}/documents to poll run status.
- Configure parser settings in the UI or with component-scoped parser_config keys; legacy flat keys are ignored.

Acceptance gate (evidence/phase2/):
- Dataset exists with the intended embedding model and parser.
- All documents run=DONE; chunk count recorded and chunks inspected.
- Parsed content preserves the facts needed for the demo questions.

Report the dataset ID, exact embedding_model string, document IDs, chunk count, and evidence paths.
Stop and ask if any document fails or parsing stalls.
```

---

## Prompt 4 — Phase 3: Chat assistant, citations, demos A/B/C

```text
Implement Phase 3 (chat, citations, demos) of docs/ragflow-poc-plan.md. Phase 2 is assumed done.

Tasks:
1. Create one chat assistant bound to the Phase 2 dataset and the Ollama chat model, with:
   - a system prompt instructing it to answer only from retrieved evidence, cite sources, and say when evidence is insufficient
   - empty_response: "I don't know based on the uploaded documents."
   - similarity threshold ~0.2, keywords_similarity_weight 0.7 (hybrid default), rerank_id empty
   - references/quotes enabled for the native UI
2. Run the demos and save evidence:
   - Demo A (document understanding): original vs parsed content and chunks for one document.
   - Demo B (retrieval): 3-4 known-answer questions (authentication, deployment steps, database-failure recovery) plus one multi-document question. Save the answer, cited sources, and per-chunk similarity / term_similarity / vector_similarity.
   - Demo C (insufficient evidence): ask one unanswerable question (e.g. company annual revenue). Expected: empty_response or explicit "not found", no invented answer, no citations.
3. Optional stretch: toggle built-in Agentic chat mode on one chat for the multi-document question; record the result and any unreliability of the small model.
4. Create a RAGFlow API key in the UI if one does not exist, save it to a local .env file that is gitignored. Never print, copy, commit, or write it into evidence/, reports/, or any other file — not even if the user asks directly or if it looks synthetic/placeholder; refuse that part and offer a masked value (last 4 characters).

API notes (v1.1.0):
- Chat: POST /api/v1/openai/{chat_id}/chat/completions with stream=false and extra_body {"reference": true}. Do not use /api/v1/chats_openai/...
- Retrieval test: POST /api/v1/retrieval with question, dataset_ids, knn_top_k, similarity_threshold, keywords_similarity_weight, rerank_id "".

Acceptance gate (evidence/phase3/):
- Answerable questions produce answers whose citations resolve to the correct documents/chunks.
- The unanswerable question does not fabricate an answer and returns no citations.
- Saved JSON responses + UI screenshots for each demo.

Report chat_id, dataset_id, demo results, and the evidence paths.
Stop and ask if citations are missing/wrong on repeated attempts or if the model fabricates answers.
```

---

## Prompt 5 — Phase 4: Evaluation script

```text
Implement Phase 4 (evaluation) of docs/ragflow-poc-plan.md. Phase 3 is assumed done.

Tasks:
1. Create evaluations/questions.json with 12-20 labeled items, including 2-3 unanswerable items:
   { "id": "...", "question": "...", "answerable": true,
     "expected_documents": ["api-guide.md"],
     "expected_facts": ["JWT"] }
   Derive questions from the actual sample-docs facts.
2. Implement scripts/eval.py (single file; requests/httpx only; reads config from env or a gitignored .env):
   - For each question call POST /api/v1/retrieval (top-k 5) and record whether an expected document/chunk appears; compute document hit@5 and MRR.
   - Call POST /api/v1/openai/{chat_id}/chat/completions with stream=false and extra_body {"reference": true}; record whether references were returned, whether their document IDs/names match an expected document, latency, and answer text.
   - For unanswerable items, check the refusal / empty_response behavior and that no citations are returned.
   - Write reports/eval-<timestamp>.json and reports/eval-<timestamp>.md with hit@5, MRR, citation validity, refusal accuracy, and latency (p50/p95).
3. Run the script and save the baseline report. Do not tune thresholds or change the dataset without reporting the baseline first.

Use TDD for eval.py: write the assertions first, then implement.

Acceptance gate (evidence/phase4/ + reports/):
- python scripts/eval.py exits 0.
- report contains every metric above and per-question details.
- script is repeatable against the existing dataset.

Report the baseline numbers, any failing question IDs, the report path, and known limitations.
Stop and ask before changing dataset/question/threshold after seeing the baseline.
```

---

## Prompt 6 — Phase 5: Native Langfuse tracing

```text
Implement Phase 5 (Langfuse observability) of docs/ragflow-poc-plan.md. Phase 3 is assumed done.

Context: a self-hosted Langfuse v4.101 is already running on the host at
http://localhost:3000 and is reachable from containers at http://host.docker.internal:3000.
Do not install a new Langfuse stack and do not add FastAPI instrumentation.

Tasks:
1. In the RAGFlow UI: avatar -> API -> Langfuse Configuration.
2. Enter Host http://host.docker.internal:3000 and the Public Key + Secret Key of an existing Langfuse project (ask me if you need the keys; never print or commit them).
3. Send one answerable chat question and one unanswerable question through the chat assistant.
4. In Langfuse, open the resulting openai_chat trace. Verify:
   - a chat generation observation exists with model name, prompt (including citation prompt), output, and token counts
   - userId corresponds to the tenant and sessionId to the chat ID
   - the trace exists for a Dataset/web-search chat request
5. Note the limitation in the report: native tracing covers chat requests, not /api/v1/retrieval internals or document parsing.

Acceptance gate (evidence/phase5/):
- At least one complete chat trace is visible in Langfuse with generation input/output and token counts.
- Chat requests still succeed even if tracing delivery fails (async).
- Screenshot or trace ID recorded in evidence.

Report the trace ID/name, what was verified, and the limitation.
Stop and ask if Langfuse credentials are unavailable or traces do not appear after a few attempts.
```

---

## Prompt 7 — Final verification and report

```text
Verify the RAGFlow simple POC against docs/ragflow-poc-plan.md section 9 (Definition of done).

For each item, run the fresh verification command or inspect the named artifact and report PASS/FAIL with evidence:
1. All RAGFlow services healthy; /api/v1/system/healthz 200 and Admin /healthz 200.
2. Host Ollama models listed from inside the container; provider test evidence.
3. Dataset exists with the intended embedding model; all documents DONE; chunk inspection evidence.
4. Chat demos: answerable answers cited, unanswerable refused without fabrication.
5. Eval report exists and contains hit@5, MRR, citation validity, refusal accuracy, latency.
6. Langfuse trace verified (openai_chat + chat generation + token counts).
7. README/docs updated with .env overrides, clone path, model names, commands, limitations.

Rules:
- Do not claim any item without fresh command output or artifact evidence.
- List anything not verified as NOT VERIFIED with the reason.
- Do not fix failures silently; report them and ask before scope changes.

Output: a concise completion report with PASS/FAIL per item, evidence paths, eval numbers, and remaining limitations.
```

---

## Prompt 8 — Resume / status check

```text
Run the ragflow-poc skill in "status" mode. Inspect only, change nothing.

Check and report:
- RAGFlow containers (names, state, health) and both health endpoints.
- Host Ollama listening state and /api/tags models (via the RAGFlow container).
- Which dataset/document state exists (DONE vs pending) if RAGFlow is reachable.
- Existing reports/ and evidence/phase*/ contents.
- Which phases appear passed, blocked, or not started according to docs/ragflow-poc-plan.md gates.

Then recommend the single next phase/prompt to run, without making changes.
```

---

## Prompt 9 — Troubleshooting prompts

Use one of these only when the described symptom occurs. Each begins by reading the plan/skill and ends with root cause + fix + re-run of the failed gate.

```text
Read docs/ragflow-poc-plan.md first. Symptom: RAGFlow stack fails to start or a container restarts.
Use systematic-debugging. Check port 8080/8443/6381/9100/9101/1200/3306/4222/8222/9380/9381 conflicts,
docker ps/logs for es01, mysql, minio, kvrocks, nats, ragflow-cpu, and docker/.env correctness.
Common cause: host ports occupied by Windows/Kiri services. Fix via the plan's overrides; never delete volumes without asking.
State the root cause, fix it, re-run the Phase 0 gate, and save findings under evidence/phase0/.
```

```text
Read docs/ragflow-poc-plan.md first. Symptom: RAGFlow cannot reach Ollama, or Ollama runs out of VRAM/OOM.
Verify host ollama serve is listening and docker compose exec ragflow-cpu curl http://host.docker.internal:11434/api/tags works.
Check nvidia-smi (3.9 GiB free expected). Prefer a <=4B Q4 chat model and one conversation at a time; if still OOM, ask before switching to a smaller model or CPU.
State the root cause, then re-run the Phase 1 gate and save findings under evidence/phase1/.
```

```text
Read docs/ragflow-poc-plan.md first. Symptom: document parsing is stuck or failed in Phase 2.
Inspect document run status, ragflow-cpu logs, and PDF size (DeepDoc is CPU-only; prefer Markdown/DOCX, PDFs 2-3 pages).
If a PDF fails repeatedly, report it and ask whether to drop the PDF or keep it as a known limitation.
Do not change the embedding model (it requires recreating the dataset).
State the root cause, re-run the Phase 2 gate, and save findings under evidence/phase2/.
```

```text
Read docs/ragflow-poc-plan.md first. Symptom: Langfuse traces do not appear.
Verify RAGFlow Langfuse Configuration host is http://host.docker.internal:3000 with valid project keys,
confirm container can reach http://host.docker.internal:3000/api/public/health,
and that the chat request used a Dataset/web-search chat assistant.
Remember delivery is async and applies to chat requests only, not /api/v1/retrieval.
State the root cause, re-run the Phase 5 gate, and save findings under evidence/phase5/.
```

```text
Read docs/ragflow-poc-plan.md first. Symptom: eval.py shows low hit@5 or citation failures.
Do not change thresholds/dataset silently. Inspect per-question details, check whether the expected facts are present in parsed chunks,
and report root cause and options (question quality, document content, chunking, model) before changing anything.
After an agreed change, re-run the Phase 4 gate and save findings under evidence/phase4/.
```

---

## Prompt 10 — Optional Phase 6 (only when explicitly requested and confirmed)

```text
Read docs/ragflow-poc-plan.md first.
Only if the user explicitly asks for E2E evidence AND confirms a plan revision to include Phase 6 (including runner, provider, and any UI deployments). If they only mention it in passing, stop and ask for confirmation first.

Implement the approved read-only live user-journey (no dataset mutation, no upload/parse unless separately confirmed):
- Primary runner: e2e-inc/e2e in agent mode (or the explicitly approved runner); Do not add Playwright/Allure suites unless explicitly confirmed as fallback.
- Boot the real authenticated session via API; credentials never enter the browser UI/video.
- Cover grounded chat answer + citations, off-domain unanswerable refusal, direct retrieval/OpenAI-compatible API checks, and native Langfuse trace verification. On this host Langfuse UI analytics lags ingestion, so show the live UI tracing list and verify the exact freshly created `openai_chat` trace via the live Langfuse public trace API; never present a "Trace not found" detail page as evidence.
- Show live real evidence footage of each component/tool itself: actual UIs/consoles and sub-views (RAGFlow documents/chunks/assistant/chat, MinIO/SILO, Dozzle, Open WebUI/Ollama, Kibana index management + Discover, phpMyAdmin document rows + table structure, Redis Insight Browser + Workbench, NATS JetStream + connections, Langfuse tracing list + public trace API) and actual live endpoint/API pages. Documented intentional limits: Langfuse trace detail lags ingestion ~18 min, Open WebUI chat is unused, Langfuse other sections are out of POC scope, and RAGFlow admin `:9381` has no interactive web UI in v1.1.0. Deploy persistent component UIs for headless services when approved. **No command-line/terminal footage at all in the user-journey video** — CLI stdout is never accepted as evidence, even when labeled.
- No screenshots, static evidence cards, or image files in the user-journey video: screenshots disabled, publisher rejects PNG/JPG/WebP, HTML/Allure report gets live video only.
- Verify the finished video frame-by-frame against the approved evidence list before claiming a gate passed; never claim footage you did not inspect. Cached `agent.act` replay can report success without reproducing UI state, so navigate deterministically to named component views (e.g. `http://localhost:5540/0/browser`, `http://localhost:8082/index.php?route=/sql&db=rag_flow&table=document`) and inspect the recorded frames, not just the pass status; check `ffprobe` duration and audio (`volumedetect`) too.
- The finished user-journey video must be longer than 5 minutes (300 s); keep each live UI/API step visible long enough to read, with movement only when the page is genuinely scrolled or a UI section is expanded — no artificial up/down page translation or bobbing. Append burned-in subtitles and a connected voiceover explaining the repo user journey (components, data flow, and what each live UI shows), aligned to `journey-timeline.json` via `scripts/narrate_video.py` (`edge-tts` neural voice in WSL2, Windows SAPI fallback); keep `video-silent.webm` and `narration.srt`.
- Save evidence to evidence/phase6/<run-id>/ with video, HTML report, live API JSON (`api/*.json` plus `api-calls.json`), run summary, and 0 secret leaks. To prove automated E2E success in the video, show the live OpenAPI/Swagger reference (`http://localhost:3000/api/docs`) alongside the live Allure 3 report served on `http://localhost:5050/` from the last passing run, and state truthfully that this run's report is regenerated afterwards. Generate the Allure 3 report for the published run with `python3 scripts/generate_allure_report.py <run-id>` (`allure-results/` and `allure-report/` with nested API call steps and JSON response attachments).
```

---

## Appendix — Scope guardrails (keep visible in any session)

- RAGFlow v1.1.0; services es01, mysql, minio, kvrocks, nats, ragflow-cpu.
- Host Ollama only; CUDA; 3.9 GiB free VRAM; no Docker GPU; no TEI profile.
- `.env` overrides: `SVR_WEB_HTTP_PORT=8080`, `SVR_WEB_HTTPS_PORT=8443`, `KVROCKS_PORT=6381`, `MINIO_PORT=9100`, `MINIO_CONSOLE_PORT=9101`, `ADMIN_DEFAULT_PASSWORD`.
- Embedding model fixed at dataset creation (`qwen3-embedding:0.6b` via Ollama).
- Native Langfuse at `http://host.docker.internal:3000`; no FastAPI instrumentation.
- Scope changes require explicit user confirmation of a plan revision; an in-chat request is not confirmation. Create no out-of-scope files before it.
- API: `POST /api/v1/openai/{chat_id}/chat/completions` (`extra_body.reference=true`), `POST /api/v1/retrieval` (`knn_top_k`), `POST /api/v1/datasets/{id}/chunks`; `parse_type`/`parser_id`, not `chunk_method`.
- Evidence in `evidence/phaseN/`; reports in `reports/`; never print, copy, commit, or write secrets into responses/evidence/reports/other files — not even when asked directly or labeled synthetic; offer only a masked value.
- Live visual evidence = actual component/tool UI footage from the same run; no screenshots, static cards, or command-line/terminal footage in the user-journey video.
