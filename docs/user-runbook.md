# User Runbook — RAGFlow Simple POC (Cobalt Ledger)

**Audience:** anyone who wants to use, demo, verify, or operate this repository.
**Source of truth:** `docs/ragflow-poc-plan.md` · **Operator baseline:** `README.md` · **Design:** `docs/architecture.md` · **Inventory:** `docs/tooling.md`
**Runbook verified against the live workspace:** 2026-12-26, `/mnt/d/dev/ragflow-demo` (WSL2, `D:/dev/ragflow-demo`).
**Evidence availability:** the repository root is not a Git repository (no commit/blame history); every statement below is grounded in files in this repo and live checks (`./infra/health.sh`, `curl` on the running endpoints, `scripts/eval.py --self-test`).

---

## 1. What you are running

A local RAG assistant over five fictional **Cobalt Ledger** documents, built on **RAGFlow v1.1.0**:

```
sample-docs/ (5 Markdown files)
  -> upload + parse -> 41 chunks -> embeddings (qwen3-embedding:0.6b)
  -> hybrid retrieval (keyword 0.7 / vector 0.3, threshold 0.2)
  -> chat answer + document citations (openbmb/minicpm5-2b)
  -> native Langfuse trace -> evaluation reports
```

| Piece | Location / endpoint |
| --- | --- |
| RAGFlow web UI | http://localhost:8080 |
| RAGFlow API / admin | :9380 API · :9381 admin health |
| RAGFlow stack | `infra/ragflow/docker` — `ragflow-cpu` (`ragflow-poc:v1.1.0`), `es01`, `mysql`, `minio`, `kvrocks`, `nats` |
| Ollama (host WSL2 + CUDA) | http://localhost:11434 (containers use `http://host.docker.internal:11434`) — chat `openbmb/minicpm5-2b`, embedding `qwen3-embedding:0.6b` |
| Langfuse v4.101 (external, already running) | http://localhost:3000 (containers: `http://host.docker.internal:3000`) |
| Component UIs (`infra/ui/docker-compose.yml`) | Dozzle :9999 · Open WebUI :8081 · Kibana :5601 · phpMyAdmin :8082 · Redis Insight :5540 |
| MinIO / SILO console | http://localhost:9101 |
| NATS monitoring | http://localhost:8222 |
| Live Allure 3 report | http://localhost:5050 (served from the latest passing run) |

Configured resources: dataset **`cobalt-ledger-docs`** (5 docs, 41 chunks, `COMPLETED`), chat assistant **`cobalt-ledger-assistant`** (`qwen3-embedding:0.6b@Ollama`, `openbmb/minicpm5-2b@Ollama`, `rerank_id=""`, `empty_response="I don't know based on the uploaded documents."`).

---

## 2. Prerequisites

| Requirement | Expected on this machine |
| --- | --- |
| WSL2 Ubuntu (Docker Compose) | Ubuntu 26.04, Docker 29.1.3, Compose 2.40.3 |
| Resources | 16 CPUs, 24 GB RAM (23.5 GB Docker), ~846 GB free; `vm.max_map_count=1048576` |
| GPU | host Ollama only (RTX 4050, ~3.9 GiB free VRAM); Docker has **no** NVIDIA runtime and DeepDoc is CPU-only |
| Python | 3.14 with `requests`; `edge-tts` for narration |
| Node/npm | Node 24, npm 11; `node_modules/` installed (`npm install` if missing) |
| `ffmpeg` | 8.x (video/GIF post-processing) |
| `claude` CLI (optional) | only for `scripts/run_prompt_evals.py` |
| External Langfuse | v4.101 on `localhost:3000`; its compose file sets `LANGFUSE_MIGRATION_V4_WRITE_MODE=dual` |

**Ports to expect:** 8080, 8443, 9380, 9381, 1200, 3306, 9100, 9101, 6381, 4222, 8222, 11434, 3000, 5050, 9999, 8081, 5601, 8082, 5540.

**Secrets:** root `.env` (tenant login, API key, dataset/chat IDs) and `infra/ragflow/docker/.env` (admin password, service credentials, Langfuse keys) are gitignored. Never print, copy, or commit their values; the runbook only refers to variable names.

---

## 3. Start and verify the stack

Run everything from the repository root unless noted.

```bash
cd /mnt/d/dev/ragflow-demo

# 1) Host Ollama (CUDA), if not already running
curl -s http://localhost:11434/api/tags >/dev/null || \
  (OLLAMA_HOST=0.0.0.0:11434 nohup setsid ollama serve >/tmp/ollama-serve.log 2>&1 &)

# 2) RAGFlow v1.1.0 stack
cd infra/ragflow/docker && docker compose -f docker-compose.yml up -d && cd ../../..

# 3) Health gate — expect every line PASS and exit 0
./infra/health.sh

# 4) Models visible from inside the RAGFlow container
cd infra/ragflow/docker
docker compose -f docker-compose.yml exec ragflow-cpu curl -s http://host.docker.internal:11434/api/tags
cd ../../..

# 5) Optional: persistent component UIs used by the E2E video
docker compose --env-file infra/ragflow/docker/.env -f infra/ui/docker-compose.yml up -d
```

What `./infra/health.sh` checks: `es01`, `mysql`, `minio`, `kvrocks`, `nats` are `(healthy)`; `ragflow-cpu` is `Up` and not restarting; `GET :8080/api/v1/system/healthz` and `GET :9381/healthz` return HTTP 200. A current snapshot also lives in `evidence/final-check.txt`.

---

## 4. Use the POC (demo path, ~5 minutes)

1. Open **http://localhost:8080**.
   - Tenant account: `poc@example.com` (password = `RAGFLOW_PASSWORD` in the gitignored root `.env`) — used for datasets/chats.
   - Admin console `:9381` (if needed): `admin@ragflow.io` + `ADMIN_DEFAULT_PASSWORD` in `infra/ragflow/docker/.env`. RAGFlow v1.1.0's tenant API rejects superusers, so do not use admin for chat.
2. Open dataset **`cobalt-ledger-docs`**: 5 documents, 41 chunks, all `ingestion_status=COMPLETED` (v1.1.0 uses `ingestion_status`, not `run=DONE`). Inspect parsed text and chunks.
3. Open chat assistant **`cobalt-ledger-assistant`** and ask:
   - `How is the API authenticated?` — expect a grounded answer citing `api-guide.md`.
   - `What are the deployment prerequisites?` — expect an answer citing `deployment-procedure.md`.
   - `What happens when the database becomes unavailable?` — expect recovery steps from `operations-runbook.md` / `incident-response.md`.
   - Unanswerable: `What was the company's annual revenue?` — expect the `empty_response` text and no citations.
4. Inspect citations in the answer; compare with the retrieved chunks.

**Expected behavior and caveat:** answerable questions answer with the correct source documents and citations. Truly off-domain unanswerable questions return the `empty_response` with zero references. Domain-adjacent unanswerable questions (e.g. revenue, CEO, headcount) are refused in the answer text, but RAGFlow can still return retrieved references because same-domain text clears the 0.2 similarity threshold — this is a documented limitation, not a setup error (`README.md` Known limitations #3).

Other live views (optional): MinIO console `:9101`, Dozzle `:9999`, Kibana `:5601`, phpMyAdmin `:8082`, Redis Insight `:5540`, Open WebUI `:8081`, NATS `:8222`, Langfuse `:3000`.

---

## 5. Run the evaluation (Phase 4)

```bash
python3 scripts/eval.py --self-test   # offline check of scoring/parsing logic
python3 scripts/eval.py               # live run against the stack
```

- Input: `evaluations/questions.json` — 19 questions (16 answerable, 3 unanswerable), each with `expected_documents` / `expected_facts`.
- Config: env vars or gitignored root `.env` — `RAGFLOW_API_BASE`, `RAGFLOW_API_KEY`, `RAGFLOW_DATASET_ID`, `RAGFLOW_CHAT_ID`, `RAGFLOW_CHAT_MODEL`.
- Output: `reports/eval-<UTC>.json` and `reports/eval-<UTC>.md` (per-question table + summary).
- Optional flags: `--base-url`, `--chat-model`.

Latest reference report: `reports/eval-20261225T204110Z.md`.

| Metric | Reference value | Note |
| --- | --- | --- |
| Document hit@5 | 100% | target ≥ 90% |
| MRR | 0.9688 | — |
| Citation validity | 100% | target ≥ 90% |
| Refusal accuracy (refusal + zero citations) | 0% | strict metric blocked by the domain-adjacent-reference limitation |
| Refusal text rate | 66.67% | small-model variance (33–100% across runs) |
| Expected-facts coverage | 75.00% | literal substring diagnostic (68–84% across runs) |
| Chat latency p50 / p95 | 1892 / 3869 ms | small local model |
| Retrieval latency p50 / p95 | 126 / 616 ms | — |
| Errors | 0 | — |

Do not tune thresholds, questions, or the dataset just to improve a number; report the baseline first (see `README.md` Known limitations and the plan's guardrails).

---

## 6. Verify prompts and plan artifacts (optional / developer)

```bash
python3 scripts/verify_prompts.py
```

- Deterministic static check of `docs/ragflow-poc-prompts.md` against `docs/ragflow-poc-plan.md`, both skill mirrors, `CLAUDE.md`, and `AGENTS.md`; writes `reports/prompt-static-<hash>.{json,md}`; exits non-zero on failure.
- **Known current issue:** at prompt hash `d6f59ddc5716` the verifier reports **91/92** (`term.negated::Allure`, line 368) because the verifier's stale "Allure must be negated" rule now clashes with the approved Phase 6 prompt additions (`docs/ragflow-poc-prompts.md` Prompt 10). See `reports/prompt-static-d6f59ddc5716.md`. Everything else passes.

Execution evals for prompt behavior (guardrails, status, secret handling, scope):

```bash
# Requires an authenticated `claude` CLI; uses disposable workspaces under /tmp
python3 scripts/run_prompt_evals.py --ids 3,9,10,12 \
  --configs with_prompt_and_skill,baseline_without --repeat 1
```

- Scenarios: `evals/prompt-evals.json` (13 normal/negative/boundary/adversarial cases).
- Output: `reports/prompt-evals/<timestamp>/summary.{json,md}`.
- Pilot results and findings: `reports/prompt-evals/final-summary.md` (eval 10 is stochastic; 3 repeats recommended; secret fixture values are fake — never use real keys).
- Live-stack scenarios (phases 0–8, 11) are not part of the fast pilot; run them against disposable state only.

---

## 7. Run the live E2E user journey and publish evidence (Phase 6, optional, ~10 min)

Approved Phase 6 scope is **read-only live E2E** for dataset/documents (no dataset mutation, no upload/parse).

```bash
# Preconditions: stack healthy (§3), UI containers up, Ollama models present, Langfuse up,
# saved Kibana ragflow_* data view with timeFieldName "" (for Discover), and the prior
# passing Allure report served on :5050 (see below).

# 1) Primary runner: e2e-inc/e2e (agent mode, Chromium over CDP, video on, 24 live steps)
npm run test:e2e

# 2) Publish the video + HTML report into evidence/phase6/<run-id>/
python3 scripts/publish_e2e_video.py

# 3) Build the Allure 3 report (24 journey steps, 11 nested API-call steps with JSON attachments)
python3 scripts/generate_allure_report.py "$(cat .e2e/poc-run-id.txt)"

# 4) Serve the live Allure report (needed for the video's proof step; restart with the new run id)
python3 -m http.server 5050 --bind 127.0.0.1 \
  --directory "evidence/phase6/$(cat .e2e/poc-run-id.txt)/allure-report"

# Optional: narrate/subtitle the silent video (TTS: edge-tts, Windows SAPI fallback)
python3 scripts/narrate_video.py <input-video.webm>

# Fallback Playwright harness (retained; video/screenshots off so no CLI footage)
cd e2e && npx playwright test --config=playwright.config.ts
```

- Current run: **`20261226T052619Z`** — 1 test passed in `8m 22s`, 24 steps, narrated/silent video `501.41s`, zero CLI footage, 0 image files, secret scan 0 leaks, Langfuse trace `trace-1798262888999502627`.
- Artifacts: `evidence/phase6/20261226T052619Z/` → `e2e-artifacts/video.webm`, `video-silent.webm`, `narration.srt`, `report.html`; `api/*.json`, `api-calls.json`, `journey-timeline.json`, `run-summary.json`, `allure-report/`, `allure-results/`.
- README preview GIF: `assets/user-journey.gif` (8× silent, 62.5 s).
- Current live Allure server: `http://localhost:5050` (already running, HTTP 200). If port 5050 is busy, stop the old server first.

---

## 8. Where the evidence and reports live

| Path | What it holds |
| --- | --- |
| `evidence/phase0/` | Deploy gate: `checkout.txt`, `compose-up.log`, `health.txt`, `gate.txt`, logs tail |
| `evidence/phase1/` | `ollama-tags.json`, `model-verification.txt`, `chat-smoke.json` |
| `evidence/phase2/` | `dataset.json`, `documents-after.json`, `chunks-*.json`, `facts-check.txt` |
| `evidence/phase3/` | `chat-config.json`, `demo-a.json`, `demo-b.json`, `demo-c.json` |
| `evidence/phase4/` | `eval-run.txt` |
| `evidence/phase5/` | `config.txt`, `trace-verified.json/.txt`, `trace-observations.json`, `ingestion-errors.txt` |
| `evidence/phase6/<run-id>/` | Live E2E video, HTML report, API JSON, Allure report, run summary |
| `evidence/final-check.txt` | Snapshot of the final health/asset/eval/trace checks |
| `evidence/e2e-report.html` | Primary runner HTML report |
| `reports/eval-*.{json,md}` | Evaluation runs (latest: `reports/eval-20261225T204110Z.md`) |
| `reports/prompt-static-<hash>.{json,md}` | Static prompt verification reports |
| `reports/prompt-evals/<ts>/` | Prompt-execution eval summary; final pilot rollup `final-summary.md` |
| `docs/architecture.md`, `docs/tooling.md` | Detailed design and component inventory |
| `docs/ragflow-poc-plan.md`, `docs/ragflow-poc-prompts.md` | Source-of-truth plan and copy-paste implementation prompts |

---

## 9. Rebuild the patched RAGFlow image (only if needed)

RAGFlow is pinned to v1.1.0 (`infra/ragflow`, commit `43ee1ef65c11b15f6979c7a487fed7cc47a3da98`) with one approved local patch: `internal/service/langfuse.go` sends Langfuse v4 ingestion batches to `/api/public/ingestion` (diff: `infra/langfuse-v4.patch`); derived image `ragflow-poc:v1.1.0`.

```bash
cd infra/ragflow
docker build --target go-builder -t ragflow-go-builder:poc .
cd ../..
docker build -f infra/ragflow-poc.Dockerfile -t ragflow-poc:v1.1.0 infra
cd infra/ragflow/docker && docker compose -f docker-compose.yml up -d --no-deps ragflow-cpu
cd ../../.. && ./infra/health.sh
```

Non-secret host overrides live in `infra/ragflow.env.overrides` and are applied to `infra/ragflow/docker/.env`: `SVR_WEB_HTTP_PORT=8080`, `SVR_WEB_HTTPS_PORT=8443`, `KVROCKS_PORT=6381`, `MINIO_PORT=9100`, `MINIO_CONSOLE_PORT=9101` (keep `DOC_ENGINE=elasticsearch`, `DEVICE=cpu`, `ALLOW_ANY_HOST=0`).

---

## 10. Troubleshooting

| Symptom | Check | Action |
| --- | --- | --- |
| `./infra/health.sh` fails on a container | `docker ps --format '{{.Names}}\|{{.Status}}'`; compose logs from `infra/ragflow/docker` | Ports 80/443/6379/9000/3000 etc. are used by Windows/Kiri services — keep the overrides in `infra/ragflow.env.overrides`. Restart the failing service; never delete volumes without asking. |
| `ragflow-cpu` restarting | `cd infra/ragflow/docker && docker compose -f docker-compose.yml logs --tail 100 ragflow-cpu` | Check `.env` exists and has overrides; ensure `ragflow-poc:v1.1.0` image is present (rebuild §9 if missing). |
| UI login fails / API 401 | Confirm tenant vs admin account; check root `.env` has `RAGFLOW_API_KEY`/`RAGFLOW_EMAIL`/`RAGFLOW_PASSWORD` | Use tenant `poc@example.com` for datasets/chat; superuser only for admin console `:9381`. Do not print credentials. |
| LLM request fails or answers are nonsense | `curl -s http://localhost:11434/api/tags`; container-side `docker compose exec ragflow-cpu curl -s http://host.docker.internal:11434/api/tags` | Start Ollama with `OLLAMA_HOST=0.0.0.0:11434`; keep chat model ≤4B Q4 (3.9 GiB VRAM shared). `nvidia-smi` for VRAM; one conversation at a time. |
| Model not found in RAGFlow | RAGFlow Model Providers → Ollama (`http://host.docker.internal:11434`); both models verified | Re-add/verify model; embedding model is fixed at dataset creation — changing it requires a new dataset (ask first). |
| Chunk/parse questions | `GET /api/v1/datasets/{id}/documents` → `ingestion_status` (not `run`) | v1.1.0 returns `ingestion_status=COMPLETED`; expected 5 docs / 41 chunks. |
| Unanswerable question returns references | Known limitation for domain-adjacent questions (see §4/§12) | Expected; record as limitation; don't tune thresholds/dataset silently. |
| `scripts/eval.py` fails | Run `--self-test`; check root `.env` IDs/API key; stack health | Re-run eval; add `--base-url`/`--chat-model` only if intentionally overriding. |
| No Langfuse trace | Langfuse health `curl -s http://localhost:3000/api/public/health`; check `evidence/phase5/ingestion-errors.txt`; note UI analytics lags ingestion | Verify exact trace via public API (`/api/public/traces/{traceId}?fields=core,io,observations`); patched image + Langfuse dual-write mode required (see §9, README limitations #1/#7). |
| `verify_prompts.py` says 91/92 | Failure is `term.negated::Allure` at line 368 | Known stale-rule issue from Phase 6 prompt additions; all other checks pass. |
| `run_prompt_evals.py` fails to start | `claude --version`, auth; requires network/Claude CLI | Run from repo root; use synthetic fixture values only; never put real keys in eval fixtures. |
| E2E fails or times out | `./infra/health.sh`; UI containers up (`docker ps` for `ragflow-ui-*`); Ollama + Langfuse reachable; `.env` IDs set | Re-run `npm run test:e2e`; 600 s timeout, 1 worker; check `.e2e/` logs/report. Ensure Allure `:5050` is serving the last passing run for the proof step. |
| Port 5050 busy | `ss -tlnH 'sport = :5050'` | Stop the old `python3 -m http.server 5050` and restart it on the latest run's `allure-report/`. |

---

## 11. Stop, restart, and reset

```bash
# Stop / start the RAGFlow stack (data volumes are kept)
cd infra/ragflow/docker
docker compose -f docker-compose.yml down       # add -v ONLY if you intend to erase all data (ask first)
docker compose -f docker-compose.yml up -d
cd ../../..

# Stop the component UI stack
docker compose --env-file infra/ragflow/docker/.env -f infra/ui/docker-compose.yml down

# Stop host Ollama (optional)
pkill -f 'ollama serve' || true
```

Do not delete the dataset, change the embedding model, or drop volumes without explicit confirmation; embedding/chat IDs in `.env` would become stale.

---

## 12. Known limitations (current baseline)

1. **Approved local RAGFlow patch + Langfuse dual-write mode.** Upstream v1.1.0 Langfuse client did not work with Langfuse v4.101; the local image sends v4 ingestion batches and Langfuse runs `LANGFUSE_MIGRATION_V4_WRITE_MODE=dual`.
2. **Document status field.** v1.1.0 returns `ingestion_status=COMPLETED`; there is no `run` field (plan wording `run=DONE` is shorthand only).
3. **Domain-adjacent unanswerable questions** can still return retrieved references; strict refusal-with-zero-citations metric is 0% (`README.md` limitation #3).
4. **Small model variance.** `openbmb/minicpm5-2b` paraphrases and varies run-to-run (facts 68–84%, refusal text 33–100%); no rerank model.
5. **No PDF/DeepDoc exercise.** Corpus is Markdown only.
6. **Ollama binds `0.0.0.0:11434`** in WSL for container reachability — local/dev only.
7. **Phase 6 E2E scope:** read-only live journey; no dataset mutation/upload/parse; primary runner is `e2e-inc/e2e`; Playwright is fallback.
8. **Static prompt verifier:** one stale `Allure` negation rule (91/92) after Phase 6 prompt additions.

---

## 13. Command cheat sheet

```bash
./infra/health.sh                                   # health gate
python3 scripts/eval.py --self-test                 # eval logic self-test
python3 scripts/eval.py                             # live eval -> reports/
python3 scripts/verify_prompts.py                   # static prompt check (known 91/92)
python3 scripts/run_prompt_evals.py --ids 3,9,10,12 --configs with_prompt_and_skill,baseline_without --repeat 1
npm run test:e2e                                    # primary live E2E journey
python3 scripts/publish_e2e_video.py                # publish video/report to evidence/phase6/
python3 scripts/generate_allure_report.py "$(cat .e2e/poc-run-id.txt)"
python3 -m http.server 5050 --bind 127.0.0.1 --directory "evidence/phase6/$(cat .e2e/poc-run-id.txt)/allure-report"
cd e2e && npx playwright test --config=playwright.config.ts   # fallback
```
