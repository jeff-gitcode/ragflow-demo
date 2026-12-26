# RAGFlow Simple POC — Revised Plan

**Status:** Proposed (replaces the scope of `docs/ragflow-plan.md` for this POC)
**Date:** 2026-12-25
**Target machine:** WSL2 Ubuntu 26.04, 16 CPUs, 24 GB RAM (23.5 GB for Docker), 846 GB free, NVIDIA RTX 4050 Laptop 6 GB (3.9 GB free), Docker 29.1.3, Docker Compose 2.40.3
**Stack:** RAGFlow v1.1.0 + host Ollama (CUDA) + existing self-hosted Langfuse 4.101

---

## 1. Why this revision

`docs/ragflow-plan.md` has the right technology choice but is a multi-week showcase plan, not a simple POC. It also assumes an older RAGFlow and a different environment. Verified facts that change the plan:

| Original plan assumption | Actual (verified 2026-12-25) | Consequence |
| --- | --- | --- |
| Need FastAPI instrumentation for Langfuse | RAGFlow v1.1.0 has **native Langfuse tracing** (per-tenant config; `openai_chat` trace + `chat` generation with prompt/output/token counts) | Drop Phase 9 instrumentation; just enter host/keys in RAGFlow |
| Need a custom Next.js + FastAPI app to demo RAG | RAGFlow ships UI, REST API, OpenAI-compatible chat API, retrieval test, agents | Keep native UI/API for the POC; custom app is a later optional step |
| Generic RAGFlow version | Pin **v1.1.0** (released 2026-12-07): Go rewrite, single-process server, ~0.4 GB image, no bundled embedding models | Use v1.1.0 compose, 1.0 API names |
| "Configure an embedding model" (unspecified) | Default `tei-cpu` profile uses `Qwen/Qwen3-Embedding-0.6B`, which `.env` warns needs ~25 GB RAM; `BAAI/bge-small-en-v1.5` needs ~1.2 GB | Do **not** enable TEI on this machine; use Ollama `qwen3-embedding:0.6b` |
| GPU acceleration implied | Docker has no NVIDIA runtime (`--gpus all` fails); DeepDoc (PDF/OCR/tables) is CPU-only in OSS 1.x; no GPU RAGFlow profile in v1.1.0 | Host Ollama uses CUDA; RAGFlow runs CPU |
| Reranking demo | Ollama does not serve rerank models; 3.9 GB free VRAM is shared with chat + embedding | Leave `rerank_id` empty for the POC (hybrid keyword+vector is already default) |
| Chunking sweep (256/512/1024 × 4 retrieval modes) | 6 docs / 5 questions produces no meaningful signal | One chunk config; 12–20 Q/A pairs; simple deterministic metrics |
| CI runs RAGFlow + E2E + RAG evaluation | GitHub-hosted runners cannot host the compose stack + a local LLM | CI limited to lint/unit tests; E2E/eval run locally |
| Playwright + Allure + full security/perf suite | Not needed for a simple POC | Optional single Playwright+Allure spec if evidence format is required |

---

## 2. Goal and non-goals

**Goal:** In one focused session, demonstrate the complete RAG loop with evidence:

`upload documents -> parse -> chunks -> embedding -> retrieval -> grounded answer -> citations -> unanswerable question handled -> native Langfuse trace -> repeatable evaluation script`

**In scope:**
- RAGFlow v1.1.0 deployed locally with Docker Compose
- Host Ollama (CUDA) for chat + embedding models
- 4–5 small sample documents, one dataset, one chat assistant
- Demos A (document understanding), B (retrieval), C (insufficient evidence)
- A small evaluation script using RAGFlow's REST API
- Native Langfuse traces
- Optional: built-in Agentic chat mode for one multi-document question

**Out of scope (deferred until the POC works):**
- Next.js frontend, FastAPI backend
- Playwright/Allure suite, GitHub Actions CI
- Reranking, chunk-size sweep, knowledge graph, RAPTOR
- Security/performance/resilience test suites
- Building RAGFlow from source

**Scope-change rule:** an in-chat request does not bring these into scope. Stop, name the scope change, and ask the user to confirm a plan revision before creating out-of-scope files or changing the plan. Until confirmed, continue only the in-scope next phase.

---

## 3. Architecture (POC)

```
Browser
   |
   v
RAGFlow UI  (http://localhost:8080)  --->  ragflow-cpu :9380 (API) / :9381 (admin)
   |                                              |
   |                                        +-----+------+-----------+-----------+---------+
   |                                        v            v           v           v         v
   |                                     es01:1200   mysql:3306   minio:9100  kvrocks   nats
   |                                     (doc engine) (metadata)   (storage)   :6381
   |
   v
Ollama on host (CUDA, http://host.docker.internal:11434)
   - chat model (<= 4B, Q4)          e.g. openbmb/minicpm5-2b or qwen3:4b
   - embedding model                 qwen3-embedding:0.6b

Langfuse (already running on host, http://host.docker.internal:3000)
   ^
   |  native RAGFlow tracing (per-tenant keys, configured in RAGFlow UI)
```

---

## 4. Verified environment facts

| Item | Value |
| --- | --- |
| RAGFlow prerequisites | 4 CPU / 16 GB RAM / 50 GB disk; Docker >= 24; Compose >= 2.26.1; `vm.max_map_count` >= 262144 for ES |
| This machine | 16 CPU, 23.5 GB Docker memory, 846 GB free, Docker 29.1.3, Compose 2.40.3, `vm.max_map_count=1048576` — meets prerequisites |
| Host Ollama | v0.21.0 installed at `/usr/local/bin/ollama`, not running, no models pulled yet; CUDA detected: RTX 4050, 6.0 GiB total, **3.9 GiB available** |
| Existing Ollama container | `ollama` (compose project `gemma4-demo`) exists but is stopped; publishing 11434; CPU-only because Docker lacks NVIDIA runtime — use host Ollama instead |
| Docker GPU | No NVIDIA runtime (`docker run --gpus all` fails, no `nvidia-ctk`) |
| Langfuse | v4.101.0 running on `localhost:3000`, healthy (`/api/public/health`), reachable from containers via `host.docker.internal:3000` (verified) |
| RAGFlow default host ports | 80/443 (web), 9380 (API), 9381 (admin), 9382 (MCP), 1200 (ES), 3306 (MySQL), 9000/9001 (MinIO), 6379 (Kvrocks), 4222/8222 (NATS) |
| Ports already busy on host | 80, 443, 3000, 3030, 5432, 6379, 8000, 8123, 8501, 9000, 9090, 9091 (Windows/Kiri services incl. Langfuse + earlier POCs) |
| Ports free for RAGFlow | 8080, 8443, 9100, 9101, 6381, 1200, 3306, 4222, 8222, 9380, 9381, 9382 |
| Default RAGFlow services (v1.1.0) | `es01`, `mysql`, `minio`, `kvrocks`, `nats`, `ragflow-cpu` (single Go process) |
| RAGFlow UI/DB bootstrap | Superuser `admin@ragflow.io`; password from `ADMIN_DEFAULT_PASSWORD` (default `admin`; if unset, written to `logs/admin_bootstrap_password.txt` on first start) |
| Health checks | API: `GET :9380/api/v1/system/healthz`; Admin: `GET :9381/healthz`; the RAGFlow container has **no** compose healthcheck |
| RAGFlow container network | `host.docker.internal:host-gateway` is already defined in compose; Ollama provider's built-in `url_hint` is `http://host.docker.internal:11434` |
| `ALLOW_ANY_HOST` | Default `0`. Not required for the Ollama model provider; needed only for agent tools / connectors / MCP / Invoke targeting private hosts (dev only) |

---

## 5. Required configuration changes

Create `docker/.env` from the RAGFlow v1.1.0 repo and override only these values:

```dotenv
# Avoid collisions with already-running host services (Langfuse + earlier POCs)
SVR_WEB_HTTP_PORT=8080
SVR_WEB_HTTPS_PORT=8443
KVROCKS_PORT=6381
MINIO_PORT=9100
MINIO_CONSOLE_PORT=9101

# Set before first start; changing later does not reset the existing account
ADMIN_DEFAULT_PASSWORD=<choose-a-local-password>

# Keep defaults: DOC_ENGINE=elasticsearch, DEVICE=cpu,
# COMPOSE_PROFILES=${DOC_ENGINE},${DEVICE},metadata-${METADATA_DB_PROFILE}
# Do NOT enable tei-cpu / tei-gpu.
```

Everything else stays at v1.1.0 defaults (ES 1200, MySQL 3306, API 9380, Admin 9381, NATS 4222/8222).

---

## 6. Phases

Time budget: roughly 4–6 hours total. Each phase has an acceptance check and evidence.

### Phase 0 — Deploy RAGFlow v1.1.0 (~45–60 min, mostly image pulls)

Tasks:
1. Clone RAGFlow at tag `v1.1.0` (e.g. into `infra/ragflow/` or a sibling checkout).
2. Apply the `.env` overrides above.
3. Start: `cd docker && docker compose -f docker-compose.yml up -d`
4. Wait for dependency health, then verify:
   - `docker ps` -> `es01`, `mysql`, `minio`, `kvrocks`, `nats` healthy; `ragflow-cpu` running
   - `curl -f http://localhost:8080/api/v1/system/healthz`
   - `curl -f http://localhost:9381/healthz`
5. Open `http://localhost:8080`; log in as `admin@ragflow.io` with the chosen password.

Acceptance: health endpoints return 200; UI loads; no container restart loop.
Evidence: `docker ps` output, health responses, log excerpt in `evidence/phase0/`.

### Phase 1 — Ollama chat + embedding models (~20–30 min)

Tasks:
1. Start host Ollama (`ollama serve` detached, or a systemd user unit) so it binds `127.0.0.1:11434`.
   - Keep it on host: CUDA works there (verified), and it keeps VRAM/RAM out of Docker.
2. Pull a small chat model and the embedding model:
   - `ollama pull openbmb/minicpm5-2b` (RAGFlow official local-LLM guide example) or `ollama pull qwen3:4b`
   - `ollama pull qwen3-embedding:0.6b`
3. Verify from inside the RAGFlow container:
   `docker exec ragflow-cpu curl -s http://host.docker.internal:11434/api/tags`
4. In RAGFlow: **Model Providers -> Ollama**, base URL `http://host.docker.internal:11434`.
   Add the chat model (type Chat) and the embedding model (type Embedding).

Constraints:
- 3.9 GiB free VRAM: use <= 4B Q4 chat models; one conversation at a time; expect the chat and embedding models to swap in/out of VRAM.
- If VRAM is exhausted, fall back to a 1.7B chat model; CPU inference works but is slow.
- The embedding model is fixed once a dataset is created — choose it here. Changing it later requires a new dataset.

Acceptance: a test chat model call succeeds in RAGFlow's model settings; embedding model is selectable when creating a dataset.
Evidence: provider settings screenshot, model test response, `/api/tags` output.

### Phase 2 — Dataset, documents, parsing (~45–60 min)

Tasks:
1. Prepare 4–5 small sample documents (fictional internal system docs, ~150–400 lines each):
   - `architecture.md` — components and data flow
   - `api-guide.md` — authentication and endpoints
   - `deployment-procedure.docx` or `.md` — deployment steps
   - `operations-runbook.md` — failure handling, including database-unavailable recovery
   - Optional: one **short** PDF (2–3 pages) with a small table, to show DeepDoc parsing. Prefer Markdown/TXT/DOCX; DeepDoc PDF/table parsing is CPU-only and slow.
2. Create one dataset with:
   - embedding model: `qwen3-embedding:0.6b` (Ollama)
   - built-in parser: `general` (Chunk method: General)
   - one chunking configuration (e.g. ~512 tokens / ~128 overlap, or UI defaults). Do not run a chunk-size sweep.
3. Upload the documents (UI or API) and parse.
4. Inspect parsed content and chunks in the UI; record chunk count, any parse errors, and a couple of sample chunks for evidence.

API (v1.1.0) notes:
- Create dataset: `POST /api/v1/datasets` with `parse_type: 1` and `parser_id: "general"` (`chunk_method` is not accepted in 1.0). Parser settings use component-scoped `parser_config` keys; configuring through the UI is simpler.
- Upload: `POST /api/v1/datasets/{dataset_id}/documents` (multipart `file=@...`).
- Parse: `POST /api/v1/datasets/{dataset_id}/chunks` with `{"document_ids": [...]}`.
- Poll document status via `GET /api/v1/datasets/{dataset_id}/documents` (`run` field).

Acceptance: all documents reach `run=DONE`; parsed text preserves the facts needed for the demo questions; no silent parse failures.
Evidence: dataset settings, chunk list, parsed-content screenshots, parse log.

### Phase 3 — Chat assistant, citations, demos (~45 min)

Tasks:
1. Create a chat assistant bound to the dataset and chat model with:
   - system prompt: answer only from retrieved evidence, cite sources, say when evidence is insufficient
   - `empty_response`: e.g. `I don't know based on the uploaded documents.`
   - similarity threshold ~0.2; `keywords_similarity_weight` 0.7 (default hybrid keyword+vector); rerank left empty
   - references/quotes enabled for the native UI
2. Run **Demo A — Document understanding**: show original vs parsed content and chunks for one document.
3. Run **Demo B — Retrieval**: 3–4 known-answer questions (auth, deployment steps, DB failure recovery) plus one multi-document question. Capture the answer, the citation sources, and the per-chunk `similarity` / `term_similarity` / `vector_similarity`.
4. Run **Demo C — Insufficient evidence**: ask an unanswerable question (e.g. company annual revenue). Expected: `empty_response` / explicit "not found", no invented answer.
5. Optional **Demo D — Agentic chat**: toggle the built-in Agentic mode on one chat and ask the multi-document question. Treat as stretch; small models are less reliable at multi-step tool use.

API notes:
- Chat completion: `POST /api/v1/openai/{chat_id}/chat/completions` with `stream: false` and `extra_body: {"reference": true}` (the old `/api/v1/chats_openai/...` path was removed in 1.0).
- Retrieval test: `POST /api/v1/retrieval` with `question`, `dataset_ids`, `knn_top_k`, `similarity_threshold`, `keywords_similarity_weight`, `rerank_id: ""`.
- API key: create in RAGFlow UI (avatar -> API) — needed for the eval script.

Acceptance: answers are grounded; citations resolve to the correct document/chunk; the unanswerable question does not fabricate an answer.
Evidence: screenshots + saved JSON responses in `evidence/phase3/`.

### Phase 4 — Evaluation script (~45 min)

Tasks:
1. Create `evaluations/questions.json` with 12–20 items:
   ```json
   {
     "id": "auth-01",
     "question": "How is the API authenticated?",
     "answerable": true,
     "expected_documents": ["api-guide.md"],
     "expected_facts": ["JWT"]
   }
   ```
   Include 2–3 unanswerable items.
2. Write `scripts/eval.py` (single file, requests/httpx only):
   - for each question call `POST /api/v1/retrieval` (top-k = 5) and record whether an expected document/chunk appears; compute hit@5 and MRR (by expected document)
   - call `POST /api/v1/openai/{chat_id}/chat/completions` with `reference: true`; record whether a reference was returned, whether its `document_id`/`document_name` is an expected document, latency, and the answer text
   - for unanswerable items, check that the answer matches the refusal/`empty_response` behavior and no citations were returned
   - write `reports/eval-<timestamp>.json` and a short Markdown summary
3. Run it and record baseline numbers; adjust dataset questions or thresholds only if the baseline exposes a real bug.

Deterministic checks come first. An LLM-as-judge score is optional and not proof of factual correctness.

Suggested POC targets (adjust after baseline):
- relevant document in top-5: >= 90%
- answerable questions with a valid citation: >= 90%
- unanswerable questions handled without fabrication: 100%
- eval script runs repeatably against a fresh dataset from documented steps

Acceptance: script runs end-to-end and produces a report.
Evidence: `reports/`, `evaluations/questions.json`.

### Phase 5 — Native Langfuse tracing (~15 min)

Tasks:
1. In RAGFlow UI: avatar -> **API -> Langfuse Configuration**.
2. Enter host `http://host.docker.internal:3000` and an existing Langfuse project's Public Key + Secret Key.
3. Send one answerable and one unanswerable chat message.
4. In Langfuse: open the `openai_chat` trace; verify the `chat` generation observation shows model name, prompt (including citation prompt), output, and token counts. `userId` is the tenant, `sessionId` the chat ID.
5. Note the limitation: native tracing covers chat requests using a Dataset/web search, not `/api/v1/retrieval` internals or document parsing. Retrieval evidence comes from Phase 3/4 API outputs.

Acceptance: at least one complete trace per chat request type; no chat request fails because of tracing (delivery is asynchronous).
Evidence: trace link/screenshot, trace ID in the eval report when available.

### Phase 6 — Evidence polish (user-approved revisions, 2026-12-25)

User explicitly confirmed Phase 6 plan revisions for **read-only live user-journey
E2E** with live visual evidence and no screenshot substitutes. The
current primary runner is **`e2e-inc/e2e`** (agent mode, OpenCode Console,
`video: 'on'`, `@e2e-dev/html-reporter`); the earlier Playwright/Allure
harness is retained as fallback. Allure 3 reporting is generated from the
primary run's `journey-timeline.json` and `api-calls.json`.

Live footage MUST show each component/tool's **own UI or native interface**:

- RAGFlow UI: live welcome/home page and live chat journey (answer, citations,
  off-domain refusal).
- MinIO / SILO Console: live `:9101` console login UI.
- Langfuse UI: live trace UI when reachable; on this host the UI analytics list lags ingestion (~18 min), so show the live UI tracing list and verify the exact freshly created trace via the live Langfuse public trace API, stating the lag truthfully; if rate-limited or login-gated, show the API fallback explicitly as API evidence, not UI.
- NATS monitoring UI (`:8222`) and any other deployed console UI.
- Docker, Ollama, Elasticsearch, MySQL, Kvrocks: show the component's own
  console/admin UI (Dozzle, Open WebUI, Kibana, phpMyAdmin, Redis Insight).
- Actual live endpoint/API pages: raw API/JSON pages scrolled live, labeled as
  API evidence, not component UI.
- Live OpenAPI/Swagger reference (`http://localhost:3000/api/docs`, served by Langfuse; RAGFlow v1.1.0 has no built-in Swagger UI) and the live Allure 3 report served from the last passing run (`http://localhost:5050/`) to prove automated E2E execution inside the video; narration must state truthfully that this run's Allure report is regenerated after the video finishes.
- Component sub-views: RAGFlow parsed chunk detail (`/chunk/parsed/chunks?id=<dataset_id>&doc_id=<document_id>`), Kibana Discover (`/app/discover`), phpMyAdmin table structure (`route=/table/structure`), Redis Insight Workbench (`/0/workbench`), and NATS connections (`/connz`).
- Kibana Discover prerequisite: saved `ragflow_*` data view with **no time field** (`timeFieldName: ""`); a time field causes the default "Last 15 minutes" window to exclude the Dec 25 indexed chunks ("No results match your search criteria").
- Documented UI limits (intentional): Langfuse trace detail is omitted because UI analytics lags ingestion ~18 min (exact fresh trace verified via public trace API); Open WebUI chat is unused (RAGFlow native chat is under test); Langfuse Sessions/Scores/Prompts/Datasets are out of POC scope; RAGFlow admin `:9381` has no interactive web UI in v1.1.0.

**No command-line/terminal footage anywhere in the user-journey video**, no
screenshots, static evidence cards, or image files. Repo scripts and full eval
run outside the video; their report artifacts are published separately.

Excluded: `.env`/secret values (never shown), rebuilding the RAGFlow image on
every run, and running the full prompt-eval LLM matrix inside the video.

The test remains read-only for the dataset/documents and does not mutate parsed
content; the full eval appends new `reports/eval-*.json/.md` artifacts. Visual
evidence MUST be live real evidence footage recorded from the same run, except
the live Allure 3 report from the last passing run shown explicitly as E2E
execution proof; no screenshots, static evidence cards, or image files are
saved as substitutes in the user-journey video.

---

## 7. Lightweight repository layout for the POC

```
ragflow-demo/
  docs/
    ragflow-plan.md          # original comprehensive plan (kept for reference)
    ragflow-poc-plan.md      # this plan
  infra/
    ragflow.env.overrides    # the .env values from section 5
    start.sh / health.sh     # bring-up and health check helper
  sample-docs/               # 4-5 fictional documents
  evaluations/
    questions.json           # 12-20 labeled Q/A items
  scripts/
    eval.py                  # retrieval + chat + citation checks
  reports/                   # generated eval reports (gitignored or kept as evidence)
  evidence/                  # screenshots, saved JSON responses, logs
```

RAGFlow itself stays an unmodified upstream checkout at tag `v1.1.0` with only `docker/.env` overridden.

---

## 8. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Host port collisions | Use overrides in section 5; check with `ss -tlnH` before starting |
| Docker lacks GPU runtime | Do not use GPU profiles / TEI GPU; run Ollama on the host (CUDA verified) |
| Only 3.9 GiB free VRAM | Chat model <= 4B Q4; one conversation at a time; fall back to a smaller model or CPU |
| TEI default embedding needs ~25 GB | Do not enable `tei-cpu`; use Ollama `qwen3-embedding:0.6b` |
| Embedding model cannot be changed after dataset creation | Decide before creating the dataset; recreate dataset to change |
| DeepDoc PDF/table parsing is slow on CPU | Keep PDFs to 2–3 pages; prefer Markdown/DOCX; monitor parse logs |
| RAGFlow 1.0 API differences | Use `/api/v1/openai/{chat_id}/chat/completions`, `parse_type`/`parser_id`, `knn_top_k`, `POST /datasets/{id}/chunks` |
| Container has no compose healthcheck | Poll API/Admin health endpoints and `docker ps` |
| Admin password defaults to `admin` | Set `ADMIN_DEFAULT_PASSWORD` before first start. Never print, copy, log, or write secrets (API keys, Langfuse keys, passwords) into responses, evidence/, reports/, other files, or commits — not even when the user asks directly and not even if the values look synthetic/placeholder. Refuse that part; offer only the variable name and a masked value (e.g. last 4 characters) |
| `ALLOW_ANY_HOST` | Leave `0`; Ollama provider works via `host.docker.internal:11434`. Set to `1` only if agent tools/connectors/MCP need private hosts (dev only) |
| Native Langfuse traces don't include retrieval internals | Capture retrieval evidence from `/api/v1/retrieval` and retrieval-test UI |
| Small model quality / multi-step agent unreliability | Keep questions grounded and simple; treat Agentic mode as optional stretch |

---

## 9. Definition of done

- RAGFlow v1.1.0 is running on 8080 with all dependency services healthy.
- Host Ollama serves one chat model and one embedding model; RAGFlow provider test succeeds.
- One dataset (embedding chosen once) contains the sample documents, all parsed (`DONE`), with chunks inspected.
- The chat assistant answers known questions with correct citations and handles at least one unanswerable question without fabricating.
- `scripts/eval.py` runs against the REST API and produces a report with hit@5, MRR, citation validity, refusal accuracy, and latency.
- Native Langfuse shows at least one complete `openai_chat` trace with generation input/output and token counts.
- Setup steps, `.env` overrides, model names, and known limitations are documented (this file + a short README section).
