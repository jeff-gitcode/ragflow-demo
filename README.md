# RAGFlow Simple POC — Cobalt Ledger

**Status:** Phase 0–6 PASS · last live E2E `20261226T052619Z` (1/1 test passed).
**Stack:** RAGFlow v1.1.0 (patched Go client) · host Ollama CUDA · Langfuse v4.101 · `e2e-inc/e2e`.

Read-only POC over 5 Markdown documents (`cobalt-ledger-docs`, 41 chunks) and `cobalt-ledger-assistant`: grounded answers with citations, honest unanswerable refusal, direct retrieval and OpenAI-compatible API checks, native Langfuse traces, repeatable evaluation via `scripts/eval.py`, and a 24-step live UI/API video with subtitles, voiceover, and an Allure 3 report.

**Docs:** [Plan](docs/ragflow-poc-plan.md) · [Prompts](docs/ragflow-poc-prompts.md) · [Tooling](docs/tooling.md) · [Runbook](docs/user-runbook.md) · [Repository map](#repository-map) · [Known limitations](#known-limitations)

## Live journey preview

![Cobalt Ledger POC live user journey](assets/user-journey.gif)

*8× sped-up silent preview (62.5 s) of the 8 m 21 s narrated live journey — [full WebM](evidence/phase6/20261226T052619Z/e2e-artifacts/video.webm) · [subtitles](evidence/phase6/20261226T052619Z/e2e-artifacts/narration.srt) · [Allure 3 report](evidence/phase6/20261226T052619Z/allure-report/index.html)*

## Quick start

**Prerequisites:** WSL2 Ubuntu, Docker Compose, host Ollama on CUDA listening at `0.0.0.0:11434`, existing Langfuse v4.101 at `http://localhost:3000`, and gitignored `.env` files populated (see [Configuration and secrets](#configuration-and-secrets)).

```bash
cd /mnt/d/dev/ragflow-demo

# 1) start host Ollama (CUDA) if not running
OLLAMA_HOST=0.0.0.0:11434 nohup setsid ollama serve >/tmp/ollama-serve.log 2>&1 &

# 2) start RAGFlow v1.1.0 and verify health
(cd infra/ragflow/docker && docker compose -f docker-compose.yml up -d)
./infra/health.sh

# 3) evaluate the POC
python3 scripts/eval.py --self-test
python3 scripts/eval.py
```

`scripts/eval.py` reads `RAGFLOW_API_BASE`, `RAGFLOW_API_KEY`, `RAGFLOW_DATASET_ID`, `RAGFLOW_CHAT_ID`, `RAGFLOW_CHAT_MODEL` from the environment or the gitignored root `.env`.

## Configuration and secrets

- Non-secret env overrides are recorded in `infra/ragflow.env.overrides` and applied to `infra/ragflow/docker/.env`:
  `SVR_WEB_HTTP_PORT=8080`, `SVR_WEB_HTTPS_PORT=8443`, `KVROCKS_PORT=6381`,
  `MINIO_PORT=9100`, `MINIO_CONSOLE_PORT=9101`. `DOC_ENGINE=elasticsearch`,
  `DEVICE=cpu`, `ALLOW_ANY_HOST=0` remain at upstream defaults.
- `ADMIN_DEFAULT_PASSWORD` is generated once and written only to the gitignored
  `infra/ragflow/docker/.env`. In v1.1.0 this is the superuser for the admin
  console on `:9381`; the tenant API rejects superusers, so a normal tenant user
  `poc@example.com` is used for datasets/chats.
- Local POC credentials (`RAGFLOW_EMAIL`, `RAGFLOW_PASSWORD`,
  `RAGFLOW_API_KEY`, `RAGFLOW_SESSION_TOKEN`, dataset/chat/doc ids) are stored in
  the gitignored root `.env`. Never print, copy, or commit values from `.env`,
  `infra/ragflow/docker/.env`, or Langfuse keys.
- Langfuse project keys were taken from the existing local Langfuse deployment
  and configured in RAGFlow via `POST /api/v1/langfuse/api-key` (see Phase 5 below).

## Running stack

- **RAGFlow v1.1.0** checkout: `infra/ragflow` (`git rev-parse HEAD` = `43ee1ef65c11b15f6979c7a487fed7cc47a3da98`, tag `v1.1.0`).
  - **Plan revision (user-approved):** `internal/service/langfuse.go` is patched to use Langfuse v4 batch ingestion (`/api/public/ingestion`, proper JSON event bodies); the derived image is `ragflow-poc:v1.1.0` (built from `infra/ragflow-poc.Dockerfile`, diff in `infra/langfuse-v4.patch`).
  - Compose services: `es01`, `mysql`, `minio`, `kvrocks`, `nats`, `ragflow-cpu`.
  - Host ports: web `8080` / HTTPS `8443`, API `9380`, admin `9381`, MinIO `9100`/`9101`, Kvrocks `6381`, ES `1200`, MySQL `3306`, NATS `4222`/`8222`.
- **Host Ollama** (inside WSL2 Ubuntu, CUDA RTX 4050): `http://0.0.0.0:11434` so containers can reach it at `http://host.docker.internal:11434`.
  - Chat model: `openbmb/minicpm5-2b` (Ollama tag `openbmb/minicpm5-2b:latest`).
  - Embedding model: `qwen3-embedding:0.6b`.
- **Langfuse v4.101** already running at `http://localhost:3000` (containers reach it at `http://host.docker.internal:3000`).
  - `/d/dev/langfuse/docker-compose.yml` sets `LANGFUSE_MIGRATION_V4_WRITE_MODE=${LANGFUSE_MIGRATION_V4_WRITE_MODE:-dual}`; web and worker were recreated to enable `/api/public/ingestion` for RAGFlow's patched client.

## Start, verify, and rebuild

### Check Ollama models from inside the container

```bash
cd infra/ragflow/docker
docker compose -f docker-compose.yml exec ragflow-cpu curl -s http://host.docker.internal:11434/api/tags
cd ../..
```

### Rebuilding the patched RAGFlow image

```bash
cd infra/ragflow
docker build --target go-builder -t ragflow-go-builder:poc .
cd ../..
docker build -f infra/ragflow-poc.Dockerfile -t ragflow-poc:v1.1.0 infra
cd infra/ragflow/docker && docker compose -f docker-compose.yml up -d --no-deps ragflow-cpu
```

### Live E2E user-journey test (Phase 6)

User-approved Phase 6 scope is **read-only live user-journey E2E** for dataset/documents (no dataset mutation; optional upload/parse not implemented). Primary runner: **`e2e-inc/e2e`** in agent mode (OpenCode Console, `video: 'on'`, `@e2e-dev/html-reporter`, `timeout: 900000`); Playwright/Allure is retained as fallback. Persistent web UIs for headless services are deployed via `infra/ui/docker-compose.yml` so tooling footage shows each component's own UI, not just CLI output.

One-time prerequisites: `edge-tts` for neural voiceover, the UI compose stack, a saved Kibana `ragflow_*` data view with `timeFieldName: ""` (for Discover), and the previous passing Allure report served on `:5050`.

```bash
# Install WSL2 neural TTS (once; Windows SAPI fallback also works)
python3 -m pip install --user --break-system-packages edge-tts
# Start persistent component UIs (Dozzle/Docker, Open WebUI/Ollama, Kibana/ES, phpMyAdmin/MySQL, Redis Insight/Kvrocks)
docker compose --env-file infra/ragflow/docker/.env -f infra/ui/docker-compose.yml up -d

# Primary e2e-inc/e2e run (24 live steps, >8 min)
npm run test:e2e
python3 scripts/publish_e2e_video.py
python3 scripts/generate_allure_report.py "$(cat .e2e/poc-run-id.txt)"

# Serve the new Allure 3 report on :5050 (shown in the next run's video as E2E proof)
python3 -m http.server 5050 --bind 127.0.0.1 --directory "evidence/phase6/$(cat .e2e/poc-run-id.txt)/allure-report"

# Optional 8x silent GIF preview for this README (outside evidence/)
ffmpeg -y -i "evidence/phase6/$(cat .e2e/poc-run-id.txt)/e2e-artifacts/video.webm" -an -filter_complex "[0:v]setpts=PTS/8,fps=2,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=2" -loop 0 assets/user-journey.gif

# Fallback Playwright/Allure run (optional)
cd e2e && npx playwright test --config=playwright.config.ts
```

- **Coverage:** `e2e.config.ts` + `tests/user-journey.e2e.ts` run 24 `agent.act` / deterministic steps with genuine scroll/expansion only, saving `journey-timeline.json` and `api-calls.json`. Views: RAGFlow documents/chunks/assistant/chat (`:8080`), MinIO/SILO (`:9101`), Dozzle Docker (`:9999`), Open WebUI/Ollama models (`:8081`), Kibana Index Management + Discover (`:5601`), phpMyAdmin rows + table structure (`:8082`), Redis Insight Browser + Workbench (`:5540`), NATS JetStream + connections (`:8222`), Langfuse tracing list + public trace API (`:3000`), Langfuse OpenAPI/Swagger reference (`:3000/api/docs`), live Allure 3 report (`:5050`), and 11 live endpoint pages. **No terminal/CLI footage anywhere in the video.**
- **Evidence policy:** actual component/tool UIs, the OpenAPI/Swagger reference, the live Allure 3 report from the last passing run, and live endpoint pages only; **zero CLI/terminal footage**, no screenshots, static cards, or image files (`0` image files in published evidence). `assets/user-journey.gif` is a separate 8× silent README preview, not part of the evidence set. `scripts/narrate_video.py` burns in subtitles and neural TTS voiceover; `scripts/generate_allure_report.py` builds the Allure 3 report with 11 nested API call steps and JSON response attachments. Repo scripts and full eval run outside the video, publishing `reports/eval-*.md` and `reports/prompt-static-*.md`.
- **Documented intentional limits:** Langfuse trace detail lags ingestion ~18 min (exact fresh trace via public API), Open WebUI chat is unused (RAGFlow native chat is under test), Langfuse Sessions/Scores/Prompts/Datasets are out of POC scope, and RAGFlow admin `:9381` has no interactive web UI in v1.1.0.
- **Secrets:** loaded from gitignored `.env` stores in memory only; never typed into the browser or printed in video/evidence.
- **Latest run:** `evidence/phase6/20261226T052619Z/` — 1 test passed (`8m 22s`); narrated, subtitled video (`501.41s`, UI-only, zero CLI) covering RAGFlow documents + `api-guide.md` 11 parsed chunks + assistant/chat/citations/refusal, SILO, Dozzle, Kibana index management + Discover (41 hits), phpMyAdmin rows + table structure, connected Kvrocks Browser + Workbench, NATS JetStream + connections, Open WebUI Ollama models, Langfuse UI list + exact public trace API, 11 live API responses, Langfuse OpenAPI/Swagger reference, and live Allure 3 report proving automated E2E execution; **0 PNG/screenshot files, 0 terminal frames**; secret scan **0 leaks**; Langfuse trace `trace-1798262888999502627`.

## Configured POC resources

- Dataset: `cobalt-ledger-docs`, `parse_type=1`, parser `general` (UI default
  chunk config, 512-token target), `embedding_model=qwen3-embedding:0.6b@Ollama`.
- Documents: `sample-docs/architecture.md`, `api-guide.md`,
  `deployment-procedure.md`, `operations-runbook.md`, `incident-response.md`
  (5 markdown docs, 41 chunks total; all parsed).
- Chat assistant: `cobalt-ledger-assistant`, `llm_id=openbmb/minicpm5-2b@Ollama`,
  `similarity_threshold=0.2`, `keywords_similarity_weight=0.7` (`vector=0.3`),
  `rerank_id=""`, `top_n=5`, `quote=true`, `empty_response="I don't know based on the uploaded documents."`.
- Ollama provider instance: `Ollama/default`, base URL
  `http://host.docker.internal:11434`; both models verified `success`.

## Verification status

| Phase | Status | Evidence |
| --- | --- | --- |
| 0 deploy | PASS — 5 dependency containers healthy, `ragflow-cpu` running, API/admin health 200 | `evidence/phase0/health.txt`, `gate.txt`, `checkout.txt` |
| 1 models | PASS — `/api/tags` lists both models; RAGFlow provider/model verify success | `evidence/phase1/ollama-tags.json`, `model-verification.txt`, `chat-smoke.json` |
| 2 dataset | PASS with API-field note — 5 docs `ingestion_status=COMPLETED` (v1.1.0 returns `ingestion_status`, not `run=DONE`), 41 chunks, facts found in parsed chunks | `evidence/phase2/dataset.json`, `documents-after.json`, `chunks-*.json`, `facts-check.txt` |
| 3 chat/demos | PASS with limitation — answerable questions answer with matching document citations; off-domain unanswerable returns `empty_response` with 0 references; domain-adjacent unanswerable is explicitly refused but RAGFlow still returns retrieved references | `evidence/phase3/chat-config.json`, `demo-a.json`, `demo-b.json`, `demo-c.json` |
| 4 eval | PASS script — runs repeatably, exit 0, writes JSON+Markdown metrics; strict zero-citation refusal metric is 0% due to Phase 3 limitation | `evidence/phase4/eval-run.txt`, `reports/eval-20261225T054755Z.{json,md}` |
| 5 Langfuse | PASS — trace `trace-1798177547517342246` named `openai_chat` (userId=tenant, sessionId=chat id) with a `chat` GENERATION: model `openbmb/minicpm5-2b`, prompt/citation-prompt/messages input, output, tokens input 651 / output 41 / total 692 | `evidence/phase5/trace-verified.json`, `trace-verified.txt`, `config.txt`, `ingestion-errors.txt` (diagnosis history) |
| 6 live E2E | PASS — `e2e-inc/e2e` 1 test passed (`8m 22s`, 24 steps); UI-only narrated video (`501.41s`) with zero CLI/terminal footage showing RAGFlow documents/chunks/assistant/chat, MinIO/SILO, Dozzle, Kibana Index Management + Discover (41 hits), phpMyAdmin rows + table structure, Kvrocks Browser + Workbench, NATS JetStream + connections, Open WebUI, Langfuse UI list + exact public trace API, 11 live API responses, Langfuse OpenAPI/Swagger reference, and live Allure 3 report; 0 PNG/screenshots; Allure 3 with 11 nested API steps and JSON response attachments; secret scan 0 leaks; trace `trace-1798262888999502627` | `evidence/phase6/20261226T052619Z/README.md`, `api/`, `api-calls.json`, `e2e-artifacts/`, `allure-report/`, `run-summary.json`; preview `assets/user-journey.gif` |

### Evaluation baseline (`reports/eval-20261225T204110Z.md`)

Latest full eval run outside the user-journey video (previous live runs varied: refusal text rate 33.33%–100%, expected-facts coverage 68.18%–84.09%; earlier baseline `eval-20261225T054755Z` had 72.73% expected facts — small-model variance is documented).

| Metric | Value |
| --- | --- |
| Questions | 19 (16 answerable, 3 unanswerable) |
| Document hit@5 | 100% |
| MRR | 0.9688 |
| Citation validity | 100% |
| Refusal accuracy (refusal + zero citations) | 0% |
| Refusal text rate | 66.67% |
| Expected-facts coverage (literal substring diagnostic) | 75.00% |
| Chat latency p50 / p95 | 1892.4 ms / 3868.9 ms |
| Retrieval latency p50 / p95 | 125.8 ms / 615.8 ms |
| Errors | 0 |

## Known limitations

1. **Plan revision — local RAGFlow patch and Langfuse dual mode.** Upstream
   RAGFlow v1.1.0 posted base64 JSON-string bodies to legacy endpoints that
   Langfuse v4.101 rejects (`evidence/phase5/ingestion-errors.txt`). With the
   approved plan revision, `internal/service/langfuse.go` now sends valid
   Langfuse v4 ingestion batches to `/api/public/ingestion` (diff:
   `infra/langfuse-v4.patch`), and the existing Langfuse compose file sets
   `LANGFUSE_MIGRATION_V4_WRITE_MODE=dual` so that legacy batch ingestion is
   accepted. These deviate from the original "unmodified RAGFlow / default
   Langfuse" guardrails.
2. **v1.1.0 document status field.** `GET /api/v1/datasets/{id}/documents`
   returns `ingestion_status=COMPLETED` (not `run=DONE`) and has no `run` field.
3. **Domain-adjacent unanswerable questions** (revenue/CEO/employees) are
   refused in text (refusal marker detection varied 33.33%–100% across live
   runs with the small model), but RAGFlow still returns retrieved document
   references because hybrid similarity (0.7 keyword/0.3 vector) stays above
   0.2 for same-domain text. Out-of-domain questions return `empty_response`
   with zero references. The baseline strict refusal metric is therefore 0%;
   thresholds/dataset were not tuned silently.
4. **Small model quality.** `openbmb/minicpm5-2b` paraphrases facts and
   sometimes gives partial/incorrect detail (e.g. access-token lifetime); the
   literal expected-facts coverage varied between 68.18% and 84.09% across
   runs. It runs on ~3.6 GiB free VRAM shared with the embedding model; no
   rerank model is configured.
5. **No PDF/DeepDoc exercise.** All sample documents are Markdown; a PDF table
   parsing demo was not added.
6. **Ollama binds `0.0.0.0:11434`** in WSL so `host.docker.internal:11434`
   works from the container; keep this local/dev-only.
7. **Live E2E scope and trace policy.** Phase 6 approved scope is read-only
   live E2E for dataset/documents; upload/parse and dataset mutation were not
   exercised. The primary `e2e-inc/e2e` video shows actual component/tooling UIs
   (deployed via `infra/ui/docker-compose.yml`) and live endpoint pages only;
   **zero CLI/terminal footage** and no screenshots or PNG attachments. Repo
   scripts and full eval run outside the video (`reports/eval-*.md` appended)
   and exclude `.env` values, image rebuilds, and the full prompt-eval LLM
   matrix from the video.
   Playwright browser trace is disabled because network traces contain auth
   headers/cookies; video, live API JSON, and the real Langfuse trace detail
   are published instead. The native UI chat route
   (`/api/v1/chat/completions`) did not emit a Langfuse trace during the run;
   trace verification therefore uses the real OpenAI-compatible
   `/api/v1/openai/{chat_id}/chat/completions` call (the patched native tracing
   path and the path used by `scripts/eval.py`).

## Repository map

| Path | Purpose |
| --- | --- |
| `docs/ragflow-poc-plan.md`, `docs/ragflow-poc-prompts.md` | Source-of-truth POC plan and copy-paste phase prompts |
| `docs/tooling.md`, `docs/user-runbook.md` | Tool inventory, evidence policy, and operator runbook |
| `tests/user-journey.e2e.ts`, `e2e.config.ts` | Primary `e2e-inc/e2e` 24-step live journey |
| `scripts/` | `eval.py`, `narrate_video.py`, `publish_e2e_video.py`, `generate_allure_report.py`, prompt-eval tools |
| `infra/` | Health check, UI compose stack, Langfuse v4 patch, patched Dockerfile, upstream RAGFlow checkout |
| `sample-docs/`, `evaluations/`, `evals/` | 5 Markdown sample docs, 19-question eval set, prompt eval specs |
| `evidence/phase*/`, `reports/` | Gate evidence, live video/Allure artifacts, eval and prompt reports |
| `assets/user-journey.gif` | 8× silent README preview of the final narrated WebM |
