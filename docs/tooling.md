# Tooling and Components Inventory

**Repository:** `ragflow-demo` (RAGFlow v1.1.0 simple POC — Cobalt Ledger)
**Last reviewed:** 2026-12-25
**Source of truth:** `docs/ragflow-poc-plan.md`; operational baseline in `README.md`

This inventory lists every runtime component, script, fixture, evidence/report artifact,
and verification tool in the repository. External host services used by the POC are
included because the stack depends on them.

---

## 1. Runtime components

### 1.1 RAGFlow Docker Compose stack

| Component | Image / source | Role | Host port(s) | Notes |
| --- | --- | --- | --- | --- |
| `ragflow-cpu` | `ragflow-poc:v1.1.0` (from `infiniflow/ragflow:v1.1.0`) | Single Go service: web UI, REST API, admin API | `8080` web, `8443` HTTPS, `9380` API, `9381` admin | Patched Langfuse client; CPU-only by design |
| `es01` | `elasticsearch:8.11.3` | Document/chunk index and vector retrieval | `1200` | Healthy dependency |
| `mysql` | `mysql:8.0.40` | Users, tenants, datasets, documents, chats, model providers, Langfuse config | `3306` | Healthy dependency |
| `minio` | `pgsty/silo:RELEASE.2026-08-06T00-00-00Z` | Object storage for uploaded documents/artifacts | `9100`, console `9101` | Healthy dependency |
| `kvrocks` | `apache/kvrocks:2.16.0` | Redis-protocol cache/queue backing service | `6381` | Reports as `redis` in RAGFlow health |
| `nats` | `nats:2.14.2` | NATS JetStream event/message queue | `4222`, monitoring `8222` | Reports as `message_queue` in RAGFlow health |

RAGFlow checkout: `infra/ragflow` (v1.1.0, commit
`43ee1ef65c11b15f6979c7a487fed7cc47a3da98`). Compose file:
`infra/ragflow/docker/docker-compose.yml`; runtime secrets live only in the
gitignored `infra/ragflow/docker/.env`.

### 1.2 Host services

| Component | Location / endpoint | Role | Notes |
| --- | --- | --- | --- |
| Ollama (WSL2 + CUDA) | `http://host.docker.internal:11434` / `0.0.0.0:11434` | Model inference host | Docker has no NVIDIA runtime; RAGFlow stays CPU-only |
| Chat model | `openbmb/minicpm5-2b` (`openbmb/minicpm5-2b:latest`) | RAGFlow chat generation | Small model quality/variance is documented |
| Embedding model | `qwen3-embedding:0.6b` | Dataset embeddings | Fixed at dataset creation |
| Langfuse v4.101 | `http://localhost:3000`, containers `host.docker.internal:3000` | Native chat tracing backend | External stack `/d/dev/langfuse`; runs `LANGFUSE_MIGRATION_V4_WRITE_MODE=dual`; not owned by this repo |

### 1.3 Configured POC resources

| Resource | Value / location |
| --- | --- |
| RAGFlow API provider | `Ollama/default` (`http://host.docker.internal:11434`) |
| Dataset | `cobalt-ledger-docs`; `parse_type=1`, parser `general`, embedding `qwen3-embedding:0.6b@Ollama` |
| Sample corpus | `sample-docs/architecture.md`, `api-guide.md`, `deployment-procedure.md`, `operations-runbook.md`, `incident-response.md` — 5 Markdown docs, 41 chunks |
| Chat assistant | `cobalt-ledger-assistant`; `llm_id=openbmb/minicpm5-2b@Ollama`, threshold `0.2`, keyword weight `0.7`, top_n `5`, `empty_response="I don't know based on the uploaded documents."` |
| Reranker | None (`rerank_id=""`) |
| DeepDoc/PDF | Not exercised; all corpus docs are Markdown |

### 1.4 Runtime APIs and surfaces

| Surface | Endpoint / contract |
| --- | --- |
| RAGFlow web UI | `http://localhost:8080/` |
| Native chat SSE | `POST /api/v1/chat/completions` |
| RAGFlow API health | `GET /api/v1/system/healthz` |
| RAGFlow admin health | `GET :9381/healthz` |
| Ollama model listing | `GET http://localhost:11434/api/tags` |
| Dataset config | `GET /api/v1/datasets/{dataset_id}` |
| Documents/ingestion status | `GET /api/v1/datasets/{dataset_id}/documents` (`ingestion_status=COMPLETED` in v1.1.0) |
| Chat assistant config | `GET /api/v1/chats/{chat_id}` |
| Retrieval | `POST /api/v1/retrieval` (`knn_top_k=5`, threshold `0.2`, keyword weight `0.7`, `rerank_id=""`) |
| OpenAI-compatible chat | `POST /api/v1/openai/{chat_id}/chat/completions` (`stream=false`, `extra_body.reference=true`) |
| Langfuse health | `GET http://localhost:3000/api/public/health` |
| Langfuse trace detail | `GET /api/public/traces/{traceId}?fields=core,io,observations` |
| RAGFlow login | `POST /api/v1/auth/login` |
| RAGFlow patched tracing client | `internal/service/langfuse.go` → `POST /api/public/ingestion` (batch events `trace-create`, `span-create`, `generation-create/update`) |

---

## 2. Infrastructure and deployment tooling

| Tool / file | Purpose | Notes |
| --- | --- | --- |
| `infra/health.sh` | Live health gate: `docker ps` for 5 healthy dependencies + running `ragflow-cpu`, both health endpoints HTTP 200, restart check | Used by E2E global setup and shown live in evidence |
| `infra/ragflow.env.overrides` | Non-secret host-port/config overrides | `SVR_WEB_HTTP_PORT=8080`, `SVR_WEB_HTTPS_PORT=8443`, `KVROCKS_PORT=6381`, `MINIO_PORT=9100`, `MINIO_CONSOLE_PORT=9101`; no secrets |
| `infra/ragflow-poc.Dockerfile` | Build derived RAGFlow image from `ragflow-go-builder:poc` + `infiniflow/ragflow:v1.1.0` | Used to build `ragflow-poc:v1.1.0` |
| `infra/langfuse-v4.patch` | Diff for patched `internal/service/langfuse.go` | Required for Langfuse v4.101 `/api/public/ingestion` |
| `infra/ragflow/docker/docker-compose.yml` | Compose definition for the six RAGFlow services | `ragflow-cpu` + `es01` + `mysql` + `minio` + `kvrocks` + `nats` |
| `infra/ui/docker-compose.yml` | Persistent web UIs for headless services | Dozzle (Docker `:9999`), Open WebUI (Ollama `:8081`), Kibana (Elasticsearch `:5601`), phpMyAdmin (MySQL `:8082`), Redis Insight (Kvrocks `:5540`), joined to `docker_ragflow`; env from gitignored `infra/ragflow/docker/.env` |
| `infra/ragflow/docker/.env` | Gitignored runtime env (admin password, service credentials) | Never read into evidence/video; present-only checks |
| `/d/dev/langfuse/docker-compose.yml` | External Langfuse deployment | `LANGFUSE_MIGRATION_V4_WRITE_MODE=dual` |
| Root `.env` | Gitignored local POC credentials/IDs | `RAGFLOW_EMAIL`, `RAGFLOW_PASSWORD`, `RAGFLOW_API_KEY`, `RAGFLOW_SESSION_TOKEN`, `RAGFLOW_DATASET_ID`, `RAGFLOW_CHAT_ID`, etc.; never displayed |

---

## 3. Evaluation and prompt-quality tooling

| Tool / file | Role | Inputs / outputs |
| --- | --- | --- |
| `scripts/eval.py` | Phase 4 retrieval/chat evaluation runner | Reads `evaluations/questions.json`; calls live retrieval + OpenAI-compatible chat; writes `reports/eval-<UTC>.json` and `.md`; supports `--self-test` |
| `evaluations/questions.json` | Labeled evaluation set | 19 questions: 16 answerable, 3 unanswerable; expected documents/facts |
| `scripts/verify_prompts.py` | Deterministic static prompt/plan/skill verifier | Reads `docs/ragflow-poc-prompts.md`, `docs/ragflow-poc-plan.md`, both skill mirrors, `AGENTS.md`, `CLAUDE.md`; writes `reports/prompt-static-<hash>.{json,md}`; exits nonzero on failures |
| `scripts/run_prompt_evals.py` | Headless Claude Code prompt-execution eval harness | Reads `evals/prompt-evals.json`; disposable workspaces under `/tmp/ragflow-prompt-evals/`; deterministic graders; writes `reports/prompt-evals/<timestamp>/summary.{json,md}` |
| `evals/prompt-evals.json` | Prompt-eval scenario/grading config | 13 scenarios: normal, negative, boundary, adversarial; 2 configs, 3 runs/config, release gates |
| External requirement for prompt execution eval | `claude` CLI authenticated (`claude -p`, `--output-format json`) | Required only when running `scripts/run_prompt_evals.py` scenarios; not required for E2E |

---

## 4. E2E, video evidence, and reporting tooling

| Tool / file | Role | Notes |
| --- | --- | --- |
| `e2e.config.ts` | **Primary runner config (`e2e-inc/e2e`)** | Agent mode (`opencode.go/deepseek-v4.1-flash`), Chromium over CDP, `video: 'on'`, `timeout: 900000`, `@e2e-dev/html-reporter` |
| `tests/user-journey.e2e.ts` | **Primary live user-journey test** | `agent.act` steps + deterministic assertions/URLs, 24 steps including RAGFlow chunk detail, Kibana Discover, phpMyAdmin structure, Redis Insight Workbench, NATS connections, Langfuse OpenAPI/Swagger reference and live Allure 3 report, minimum dwell with genuine scroll/expansion only, `journey-timeline.json`, `api-calls.json`, live component UIs/consoles, live endpoint pages; no CLI footage |
| `tests/poc-env.ts` | Root/Docker `.env` loader for e2e runner | Loads RAGFlow/Langfuse/service env values in memory; never logs values |
| `scripts/publish_e2e_video.py` | Primary e2e evidence publisher | Copies `.e2e/results/**/video.webm` and HTML report into `evidence/phase6/<run-id>/e2e-artifacts/`; secret scan; rejects image files |
| `package.json` / `package-lock.json` | Root e2e dependencies/scripts | `e2e`, `@e2e-dev/web`, `@e2e-dev/html-reporter`, OpenCode SDKs; `npm run test:e2e` |
| `scripts/generate_allure_report.py` | Allure 3 report builder from primary run | Converts `journey-timeline.json` and `api-calls.json` into Allure 3 results (24 named journey steps, 11 nested API call steps with method/URL/status parameters and JSON response body attachments, plus video/SRT/run-summary/manifest attachments) and runs `e2e/node_modules/.bin/allure generate --clean` into `allure-report/` |
| `scripts/narrate_video.py` | Narrated/subtitled explainer generator | Aligns 24 connected narration segments to `journey-timeline.json`, burns in `narration.srt` and adds `edge-tts` neural voiceover (WSL2 `pip install --user --break-system-packages edge-tts`); Windows SAPI fallback; outputs `video.webm` (>5 min target) and preserves `video-silent.webm` |
| `e2e/package.json` / `package-lock.json` | Fallback Playwright harness dependencies | Playwright `1.66.1`, Allure `3.34.1`, `allure-playwright`; retained as fallback only |
| `e2e/playwright.config.ts` | Fallback Playwright config | 1 worker, timeout `600000ms`, `video: 'off'`, `screenshot: 'off'`, `trace: 'off'` (no CLI footage) |
| `e2e/global-setup.ts` | Fallback Playwright preconditions | Runs `infra/health.sh`, Ollama `/api/tags`, dataset/docs/chat API checks, Langfuse health |
| `e2e/specs/user-journey.spec.ts` | Fallback Playwright journey | Retained for comparison/fallback; fallback video disabled so no CLI footage is produced |
| `e2e/helpers/env.ts`, `types.ts`, `sse.ts`, `langfuse.ts`, `live-terminal.ts` | Fallback Playwright helpers | Env loading, JSON types, SSE parsing, Langfuse polling; terminal UI helper unused in video |
| `e2e/scripts/publish_evidence.py` | Fallback publisher/secret scanner | Copies Playwright HTML/Allure results; rejects images |

### Live visual evidence policy — UI only, zero CLI footage

- User-journey visual evidence MUST show the **actual tool/component UI or native interface** from the same run:
  - **RAGFlow UI** (`http://localhost:8080`): live welcome/home and chat journey.
  - **MinIO / SILO Console** (`http://localhost:9101`): live console UI.
  - **Langfuse UI** (`http://localhost:3000`): live trace UI when reachable.
  - **NATS monitoring** (`http://localhost:8222`): live monitoring UI.
  - **Docker / Ollama / Elasticsearch / MySQL / Kvrocks**: Dozzle, Open WebUI, Kibana, phpMyAdmin, Redis Insight.
- **No command-line/terminal footage anywhere in the user-journey video**, even when labeled. CLI stdout and API JSON are never substitutes for component UI.
- No screenshots or PNG/JPG/WebP files are saved as substitutes for footage:
  Playwright `screenshot: 'off'` and `video: 'off'`; e2e publisher rejects image files; passing e2e runs do not call `screen.screenshot()`.
- Repo scripts (`scripts/eval.py`, `verify_prompts.py`, publisher) run outside the video; their report artifacts are published separately.
- Secrets (`.env`, Langfuse keys, passwords) are never displayed in video/evidence.
- Langfuse UI analytics lags trace ingestion on this host: the public trace API returns the exact freshly created `openai_chat` trace, while the UI tracing list shows earlier ingested traces. Show both live views and state the lag truthfully; never show a "Trace not found" detail page as evidence.
- Documented UI limits (intentional, not defects): Langfuse trace detail lags ingestion ~18 min so exact fresh trace is verified via public trace API; Open WebUI chat is not used because RAGFlow native chat is under test; Langfuse Sessions/Scores/Prompts/Datasets are out of POC scope; RAGFlow admin `:9381` has no interactive web UI in v1.1.0.
- Kibana Discover requires a one-time saved `ragflow_*` data view with **no time field** (`timeFieldName: ""`) created via `POST /api/saved_objects/index-pattern/ragflow-view`; with `create_time` as time field the default "Last 15 minutes" window excludes the Dec 25 indexed chunks and Discover shows "No results match your search criteria". The test asserts 41 indexed documents are visible.
- Generate the Allure 3 report for a published primary run with `python3 scripts/generate_allure_report.py <run-id>`; output lands in `evidence/phase6/<run-id>/allure-report/`.
- To prove the automated E2E suite executed successfully inside the video, show the live OpenAPI/Swagger reference (`http://localhost:3000/api/docs`, served by Langfuse — RAGFlow v1.1.0 has no built-in Swagger UI) alongside the live Allure 3 report served from the last passing run (`python3 -m http.server 5050 --bind 127.0.0.1 --directory evidence/phase6/<last-run>/allure-report`). Narrate that the current run's Allure report is regenerated from its timeline after the video finishes.
- For final evidence, verify recorded frames against the narration (cached `agent.act` replay can pass without restoring UI state), and check `ffprobe` duration (>300 s) plus audio (`volumedetect`); narrated slots come from `journey-timeline.json`, with minimum dwell and only genuine scrolling or UI expansion — never artificial page translation or bobbing.

---

## 5. Docs, prompts, skills, and agent rules

| File / path | Purpose |
| --- | --- |
| `README.md` | Operator guide: running stack, commands, verification status, latest evidence, limitations |
| `docs/ragflow-poc-plan.md` | Source of truth: scope, phases 0–6 (Phase 6 approved revision), gates, risks, definition of done |
| `docs/ragflow-poc-prompts.md` | Copy-paste implementation prompts 0–10, global rules, troubleshooting, guardrails |
| `docs/ragflow-plan.md` | Original broader proposal (superseded for POC scope) |
| `docs/architecture.md` | Current-state architecture and module design |
| `docs/prompt-measure.md` | Prompt quality/effectiveness measurement guidance |
| `docs/e2e-user-journey-prompt.md` | Phase 6 E2E implementation prompt and scope confirmation procedure |
| `docs/tooling.md` | This tooling and component inventory |
| `AGENTS.md` | Always-applied repo hard rules: secrets, scope changes, verification, live evidence footage |
| `CLAUDE.md` | Claude Code mirror of repo rules and skill pointer |
| `.claude/skills/ragflow-poc/SKILL.md` | Claude skill: run/status/eval/verify modes, facts, API contracts, guardrails |
| `.github/skills/ragflow-poc/SKILL.md` | Copilot mirror of the same skill (must remain identical) |

---

## 6. Evidence, reports, and generated artifacts

| Path | Contents |
| --- | --- |
| `evidence/phase0/` | Deploy gate: `health.txt`, `gate.txt`, `checkout.txt`, `compose-up.log`, history |
| `evidence/phase1/` | Models: `ollama-tags.json`, `model-verification.txt`, `chat-smoke.json` |
| `evidence/phase2/` | Dataset/ingestion: dataset/documents/upload JSON, chunk dumps, `facts-check.txt` |
| `evidence/phase3/` | Chat/demos: chat config, demo JSON, smoke retrieval/chat JSON |
| `evidence/phase4/` | Eval command output: `eval-run.txt` |
| `evidence/phase5/` | Langfuse trace verification, config, ingestion diagnosis history |
| `evidence/phase6/<run-id>/` | Live E2E run: `e2e-artifacts/video.webm`, `e2e-artifacts/report.html`, `api/*.json`, `run-summary.json`, fallback `playwright-artifacts/`, `allure-report/`, `allure-results/`, `playwright-report/`, `setup/`, generated `README.md` |
| `evidence/final-check.txt` | Latest runtime/status snapshot |
| `reports/eval-<UTC>.{json,md}` | Runtime evaluation metrics and per-question details |
| `reports/prompt-static-<hash>.{json,md}` | Static prompt verification report |
| `reports/prompt-evals/<UTC>/` | Prompt-execution eval workspaces/results/summaries |
| `reports/prompt-evals/final-summary.md` | Pilot prompt-evaluation summary |

---

## 7. External tools and environment dependencies

| Tool | Purpose in this repo |
| --- | --- |
| WSL2 Ubuntu 26.04 | Host environment for Docker, Ollama, Node/Python tooling |
| Docker 29.1.3 + Docker Compose 2.40.3 | Runs RAGFlow stack and container-side checks |
| Node.js / npm (`npx`) | Runs primary `e2e-inc/e2e` runner and fallback Playwright harness |
| Python 3 (`python3`) | Runs `scripts/eval.py`, `verify_prompts.py`, `run_prompt_evals.py` (with `requests`), publishers, `http.server` preview when needed |
| Ollama (CUDA) | Serves chat + embedding models on `:11434` |
| Langfuse v4.101 | Receives native RAGFlow traces via `/api/public/ingestion` |
| OpenCode Console (`opencode.go/deepseek-v4.1-flash`) | Model provider for `e2e` `agent.act` steps |
| Claude CLI (`claude -p`) | Only for headless prompt-execution eval scenarios in `scripts/run_prompt_evals.py` |
| `ffmpeg`/`ffprobe` (audit only) | Used manually to verify video duration/frames/freezes; not required by the repo pipeline |

---

## 8. Scope boundaries and non-components

Not part of this repository/runtime: Next.js, FastAPI, CI pipelines, Chromium GPU in
Docker, TEI, reranking, chunk-size sweeps, PDF/DeepDoc demo, Agentic-mode demo, or
security/performance suites. Out-of-scope changes require explicit plan-revision
confirmation; Phase 6 `e2e-inc/e2e` primary runner, Playwright/Allure fallback, and
the Langfuse v4 patch are user-approved revisions recorded in `docs/ragflow-poc-plan.md`
and `README.md`.
