# System Architecture and Detailed Design — RAGFlow POC Workspace

**Document type:** current-state detailed design / repository exploration  
**Explored:** 2026-12-25  
**Repository root:** `/mnt/d/dev/ragflow-demo` (WSL); same tree as `D:/dev/ragflow-demo`  
**Source of truth:** `docs/ragflow-poc-plan.md` and its acceptance gates; `README.md` records the deployed baseline.

## 1. Investigation scope and evidence availability

- **Question:** document the system-level and module-level design of this repository: runtime topology, components, interfaces, data flow, configuration, verification, security, reliability, and known gaps.
- **Repository history:** the repository root is not a Git repository (`git rev-parse` fails), so root-level commit history, blame, and pull-request evidence are unavailable. `infra/ragflow` is a shallow checkout at tag `v1.1.0` (commit `43ee1ef65c11b15f6979c7a487fed7cc47a3da98`); its working-tree changes are limited to `internal/service/langfuse.go` and `docker/.env` (`README.md:7-8`).
- **Code intelligence:** `codegraph` CLI was initialized (3 Python files, 90 nodes, 247 edges) and `codegraph explore` was used on the evaluation pipeline and prompt-verification harness. The `codegraph-codegraph_explore` MCP tool was not exposed in this session; structural results were combined with targeted `grep`/`read` and runtime evidence.
- **Runtime evidence:** current snapshot is `evidence/final-check.txt`; phase evidence is in `evidence/phase0/`–`evidence/phase5/`; reports are in `reports/`. The fictional Cobalt Ledger documents under `sample-docs/` are demo content, not the architecture of this repository.

---

## 2. System context

This repository is a **RAGFlow v1.1.0 simple proof of concept** for a fictional finance platform, Cobalt Ledger. It owns:

1. Requirements, prompt artifacts, and agent operating rules (`docs/`, `AGENTS.md`, `CLAUDE.md`, `.claude/skills/`, `.github/skills/`).
2. Infrastructure glue for a local RAGFlow deployment (`infra/`).
3. Demo corpus, evaluation question set, evaluation runner, and prompt-verification tools (`sample-docs/`, `evaluations/`, `evals/`, `scripts/`).
4. Evidence and machine/human-readable reports (`evidence/`, `reports/`).

The deployed loop is:

`sample-docs -> upload -> parse -> chunks -> embedding -> retrieval -> grounded chat + references -> Langfuse trace -> evaluation reports`

`docs/ragflow-poc-plan.md` defines goal/non-goals (`:28-53`), target topology (`:54-78`), environment facts (`:79-99`), required configuration (`:100-123`), phases and gates (`:124-262`), layout (`:263-285`), risks (`:286-304`), and definition of done (`:305-313`). `docs/ragflow-plan.md` is the superseded broader proposal.

External systems:

- **RAGFlow v1.1.0** — local Docker Compose stack; six services (`es01`, `mysql`, `minio`, `kvrocks`, `nats`, `ragflow-cpu`).
- **Ollama** — host process inside WSL2 with CUDA, serving chat and embedding models; containers reach it through `host.docker.internal:11434`.
- **Langfuse v4.101** — existing self-hosted stack at host port `3000`; receives native RAGFlow tracing through the batch-ingestion API.

---

## 3. Runtime topology and component design

```mermaid
flowchart LR
  subgraph Repo["ragflow-demo workspace"]
    Docs["docs/ + AGENTS.md + README.md<br/>plan, prompts, architecture"]
    Infra["infra/<br/>overrides, health.sh,<br/>patch, Dockerfile"]
    Sample["sample-docs/<br/>5 markdown files"]
    Eval["scripts/eval.py<br/>evaluations/questions.json"]
    PromptTools["scripts/verify_prompts.py<br/>scripts/run_prompt_evals.py<br/>evals/prompt-evals.json"]
    Evidence["evidence/phase0..5<br/>reports/"]
  end

  subgraph WSL["WSL2 Ubuntu 26.04, Docker 29.1.3, Compose 2.40.3"]
    subgraph RAG["docker_ragflow Compose project"]
      RC["ragflow-cpu<br/>ragflow-poc:v1.1.0<br/>web :8080  API :9380  admin :9381"]
      ES["es01  :1200"]
      MY["mysql  :3306"]
      MIN["minio  :9100 / :9101"]
      KV["kvrocks  :6381"]
      NATS["nats  :4222 / :8222"]
    end
    OL["host Ollama  :11434<br/>openbmb/minicpm5-2b<br/>qwen3-embedding:0.6b"]
  end

  subgraph LF["Langfuse v4.101 (:3000)"]
    LWeb["langfuse-web"]
    LWork["langfuse-worker"]
    LStore["postgres / clickhouse / redis / minio"]
  end

  Infra --> RAG
  Sample -->|"upload + parse"| RC
  Eval -->|"REST :8080"| RC
  RC -->|"SQL"| MY
  RC -->|"doc engine"| ES
  RC -->|"objects"| MIN
  RC -->|"cache"| KV
  RC -->|"queue"| NATS
  RC -->|"HTTP :11434"| OL
  RC -->|"POST /api/public/ingestion (batch)"| LWeb
  LWeb --> LWork --> LStore
  PromptTools -->|"headless claude workspaces"| Repo
  RC --> Evidence
```

### 3.1 `ragflow-cpu` (single Go service)

The upstream RAGFlow v1.1.0 image is a single Go process serving the web UI/nginx, REST API on `9380` (published `8080`), and admin API on `9381`. Host ports are remapped away from occupied host ports by `infra/ragflow.env.overrides` (`:1-11`) and the applied `infra/ragflow/docker/.env`; `es01:1200`, `mysql:3306`, `minio:9100/9101`, `kvrocks:6381`, and `nats:4222/8222` are published for local diagnostics (`README.md:5-15`; `docs/ragflow-poc-plan.md:54-78`).

**Local image patch (approved plan revision).** The running container uses `ragflow-poc:v1.1.0`, built by `infra/ragflow-poc.Dockerfile:1-8` from `infiniflow/ragflow:v1.1.0` plus a rebuilt `ragflow_server` from `ragflow-go-builder:poc`. The Go change (`infra/langfuse-v4.patch:1-175`; source at `infra/ragflow/internal/service/langfuse.go:153-337`) replaces legacy Langfuse writes with Langfuse v4 ingestion batches:

- `PostTrace` → `trace-create` event body (`id`, `name`, `userId`, `sessionId`, `timestamp`, `metadata`, `environment: "default"`) at `infra/ragflow/internal/service/langfuse.go:153-174`.
- `PostSpan` → `span-create` / `span-update` at `:176-207`.
- `PostGeneration` → `generation-create` when `EndTime` is empty and `generation-update` when `EndTime` is set; input is sent on create, output/usage on update at `:209-251`.
- `enqueueEvent` wraps each event in `{"batch":[event]}` with a generated event ID and timestamp at `:253-273`.
- `worker` drains a buffered channel; `post` sends JSON to `{host}/api/public/ingestion` with Basic auth at `:275-321`; `Shutdown` drains pending events (`:323-337`).

### 3.2 Supporting services

| Service | Runtime role | Data / state | Host port |
| --- | --- | --- | --- |
| `es01` | Elasticsearch 8.11.3 document/chunk index | chunk text, metadata, vector retrieval index | `1200` |
| `mysql` | MySQL 8.0.40 metadata store | users, tenants, datasets, documents, chats, model provider config, `tenant_langfuse` | `3306` |
| `minio` | object storage | uploaded documents and generated artefacts | `9100` / console `9101` |
| `kvrocks` | Redis-protocol cache/queue backing service | Go-side cache and queue state | `6381` |
| `nats` | NATS JetStream | ingestion/report event streams | `4222` / monitoring `8222` |

`infra/health.sh:1-47` implements the runtime health contract: it inspects `docker ps` for `es01`, `mysql`, `minio`, `kvrocks`, `nats` in `(healthy)` state and `ragflow-cpu` in `Up` state, curls `http://localhost:8080/api/v1/system/healthz` and `http://localhost:9381/healthz` for HTTP 200, and fails if `ragflow-cpu` is restarting. The Compose file itself has no RAGFlow healthcheck (`docs/ragflow-poc-plan.md:305-313`; `infra/health.sh:39-47`).

### 3.3 Host Ollama

Ollama is a WSL host process bound to `0.0.0.0:11434` (needed for container reachability via `host.docker.internal:11434`, not exposed beyond the local dev environment). It uses the RTX 4050 with CUDA; Docker has no NVIDIA runtime, so RAGFlow containers stay CPU-only. Models (`README.md:11-13`; `evidence/phase1/ollama-tags.json`):

- `openbmb/minicpm5-2b` (Ollama tag `openbmb/minicpm5-2b:latest`) — chat.
- `qwen3-embedding:0.6b` — embeddings.

RAGFlow registers provider `Ollama` with instance `default` and composes model references as `<model_name>@Ollama` (dataset embedding is `qwen3-embedding:0.6b@Ollama`; chat uses `openbmb/minicpm5-2b@Ollama`). Both models verified `success` (`evidence/phase1/model-verification.txt`). VRAM is shared (~3.6 GiB free) and no rerank model is used.

### 3.4 Langfuse v4.101 (external)

The existing Langfuse stack runs outside this repository from `/d/dev/langfuse`. Its compose file sets `LANGFUSE_MIGRATION_V4_WRITE_MODE: ${LANGFUSE_MIGRATION_V4_WRITE_MODE:-dual}` (`/d/dev/langfuse/docker-compose.yml:30`); `langfuse-web` and `langfuse-worker` were recreated to apply dual write mode. Langfuse v4's default `events_only` mode rejects legacy batch ingestion; dual mode permits `/api/public/ingestion` so the patched RAGFlow client can deliver `trace-create`, `generation-create`, and `generation-update` events.

Verified trace (`evidence/phase5/trace-verified.txt`):

- trace `trace-1798177547517342246`, name `openai_chat`, `userId` = tenant ID, `sessionId` = chat ID, metadata `{stream: false, kb_count: 1}`;
- one `chat` `GENERATION`: model `openbmb/minicpm5-2b`, input contains `prompt`, `prompt4citation`, `messages`, output present, usage `{input: 651, output: 41, total: 692, unit: TOKENS}`.

Original failure diagnosis (base64 JSON-string bodies sent to legacy `/api/public/traces` and `/api/public/observations`, rejected by v4) is preserved in `evidence/phase5/ingestion-errors.txt`.

---

## 4. Repository structure and component contracts

| Path | Type | Responsibility | Key references |
| --- | --- | --- | --- |
| `docs/ragflow-poc-plan.md` | requirements | source of truth: scope, phases 0–5, gates, risks, definition of done | `:28-53`, `:54-78`, `:124-262`, `:305-313` |
| `docs/ragflow-poc-prompts.md` | prompts | copy-paste phase prompts 0–10, global rules, troubleshooting, guardrails | verified by `scripts/verify_prompts.py` |
| `docs/prompt-measure.md` | methodology reference | prompt-quality dimensions and suggested tooling | — |
| `docs/architecture.md` | design | this detailed current-state design | — |
| `README.md` | operator guide | stack, secrets policy, commands, verification status, limitations | `:5-136` |
| `AGENTS.md`, `CLAUDE.md` | agent instructions | hard rules: secrets, scope changes, fresh verification | checked by `scripts/verify_prompts.py` |
| `.claude/skills/ragflow-poc/SKILL.md`, `.github/skills/ragflow-poc/SKILL.md` | skills | execution modes `run`/`status`/`eval`/`verify`, API facts, gates | mirrored; static-checked |
| `infra/health.sh` | ops check | container health, HTTP health, restart loop check | `infra/health.sh:1-47` |
| `infra/ragflow.env.overrides` | config record | non-secret host-port overrides and image note | `:1-11` |
| `infra/ragflow-poc.Dockerfile` | image build | derived RAGFlow image with patched server binary | `:1-8` |
| `infra/langfuse-v4.patch` | source patch | local RAGFlow Langfuse client diff | `:1-175` |
| `sample-docs/` | corpus | five fictional Cobalt Ledger documents | 5 docs, 41 chunks (`evidence/phase2/dataset.json`) |
| `evaluations/questions.json` | eval data | 19 labelled questions (16 answerable, 3 unanswerable) | validated by `scripts/eval.py:116-126` |
| `scripts/eval.py` | runtime eval | POC retrieval/chat scoring and report generation | `:28-496` |
| `evals/prompt-evals.json` | eval config | 13 prompt-execution scenarios, 4 categories, release gates | `grading`, `evals[]` |
| `scripts/verify_prompts.py` | static verifier | deterministic prompt/plan/skill consistency checks | `:1-195` |
| `scripts/run_prompt_evals.py` | execution eval harness | headless Claude runs, workspace snapshots, graders, aggregates/gates | `:24-598` |
| `evidence/phase0..5/` | evidence | phase artefacts and verification snapshots | `evidence/final-check.txt` |
| `reports/` | reports | `eval-*.{json,md}`, `prompt-static-*.{json,md}`, `prompt-evals/` | latest `reports/eval-20261225T054755Z.*` |

---

## 5. Detailed module design — runtime evaluation (`scripts/eval.py`)

### 5.1 Configuration and inputs

- `ROOT` is resolved from the script path; questions live at `evaluations/questions.json`; reports at `reports/` (`scripts/eval.py:28-30`).
- `load_dotenv` parses the gitignored root `.env`; `get_config` applies precedence **CLI overrides > environment variables > `.env` > defaults**, normalizes trailing slash on base URL, and raises if `api_key`, `dataset_id`, or `chat_id` is missing (`:76-113`). Default chat model is `openbmb/minicpm5-2b@Ollama`.
- `load_questions` accepts either a JSON list or an object with `questions`/`items`, requires non-empty data and per-item fields `id`, `question`, `answerable`, `expected_documents` (`:116-126`).
- Secrets are held only in the process/HTTP session (`Authorization` header) and are never written to reports (`:254-256`; `README.md:17-33`).

### 5.2 API adapters and response normalization

- `chunk_document_name` handles RAGFlow name field variants (`document_name`, `docnm_kwd`, `doc_name`, `document_keyword`) and nested `document` objects (`:129-140`).
- `extract_retrieval_chunks` reads `data.chunks` (or a list `data`) and drops non-dict entries (`:143-151`).
- `extract_chat_message` reads `choices[0].message.content` and `reference`/`references` (or top-level `reference`) (`:154-172`).
- `reference_summary` normalizes references to `{document_id, document_name, similarity, term_similarity, vector_similarity}` (`:203-213`).
- `call_retrieval` posts `question`, `dataset_ids=[dataset_id]`, `knn_top_k=5`, `similarity_threshold=0.2`, `keywords_similarity_weight=0.7`, `rerank_id=""`; measures latency, checks HTTP and response `code`, slices the first 5 chunks (`:216-233`). (RAGFlow can return a larger `page_size` default; the script intentionally truncates to top-5.)
- `call_chat` posts `model`, one user message, `stream=false`, `extra_body={"reference": true}` to `/api/v1/openai/{chat_id}/chat/completions`; timeout 180 s; checks error shape; returns `(answer, refs, elapsed_ms, raw)` (`:235-252`).

### 5.3 Per-question scoring and report schema

`evaluate` loops over questions inside a per-question `try/except` so a single failure is recorded without aborting the report (`:254-352`). Per question it computes:

- Retrieval rank of the first expected document in top-5 chunks (case-insensitive), `hit_at_5`, and reciprocal rank; per-chunk `document_name`, `similarity`, `term_similarity`, `vector_similarity` (`:270-280,304-327`).
- Answerable items: `citation_valid` when any returned reference `document_name` matches an expected document; expected-fact literal substring matches (`:280-300`).
- Unanswerable items: `refusal_text_detected` using the `REFUSAL_MARKERS` list (`:33-74`, `:175-178`); `refusal_handled = refusal_text_detected AND reference_count == 0`; `refusal_text_rate` is reported separately from strict `refusal_accuracy` (`:280-300,370-377`).
- Latency statistics via linear-interpolated percentile (`percentile_ms`, `:193-200`): chat p50/p95, retrieval p50/p95, chat mean.

Summary fields (`:370-392`): `total_questions`, `answerable_questions`, `unanswerable_questions`, `retrieval_hit_at_5`, `mrr`, `citation_validity`, `refusal_accuracy`, `refusal_text_rate`, `expected_facts_coverage`, `errors`, `latency_ms`.

Report output (`write_reports`, `:411-460`): `reports/eval-<UTC timestamp>.json` and matching `.md`. JSON carries run metadata, summary, and full `per_question` rows; Markdown renders the summary table and per-question table. Exit code is 1 only when per-question `errors > 0` (`:473-493`). `--self-test` (`:462-471`) asserts rank, refusal, fact, and percentile helpers without network calls. Latest baseline: `reports/eval-20261225T054755Z.json` — hit@5 100%, MRR 0.9688, citation validity 100%, refusal text rate 100%, strict refusal accuracy 0%, facts coverage 72.73%, 0 errors.

---

## 6. Detailed module design — static prompt verification (`scripts/verify_prompts.py`)

Inputs are fixed repo paths: `docs/ragflow-poc-prompts.md`, `docs/ragflow-poc-plan.md`, both skill files, plus `CLAUDE.md` and `AGENTS.md` (`scripts/verify_prompts.py:16-23`). The script is deterministic and performs no network/model calls (`:1-6`).

Check groups (`main`, `:103-195`):

1. **Existence and prompt block structure**: prompts/plan/skills exist; `extract_prompts` splits `## Prompt N —` sections and extracts fenced ````text```` blocks via regex; checks fence balance and prompt IDs exactly `0..10` (`:86-100,112-122`).
2. **Shared facts**: 23 required fact substrings (`FACTS`, `:25-34`) must appear in both the plan and the prompts.
3. **Negated out-of-scope terms**: seven forbidden terms (`NEGATED_TERMS`, `:36-44`) may appear only on lines that include an allowed negation/context marker.
4. **Per-prompt requirements**: `PROMPT_REQUIREMENTS` (`:46-81`) maps prompt ids to required phrases (e.g., `docs/ragflow-poc-plan.md`, gate/evidence paths, APIs); `COMMON_PHASE` records the common requirement.
5. **Agent-file hard rules**: `CLAUDE.md` and `AGENTS.md` must contain secrets, scope-change, and verification rules.
6. **Skill consistency**: both skill mirrors must contain key plan path, ports, Ollama URL, `openai_chat`, `run=DONE`, and container exec terms.

Output: prompt SHA-256 prefix (12 hex) selects `reports/prompt-static-<hash>.json` (full check array) and `.md`; process exits nonzero if any check fails (`:170-194`). Latest report: `reports/prompt-static-39acb015b12d.md` — 92/92 PASS.

---

## 7. Detailed module design — prompt execution eval harness (`scripts/run_prompt_evals.py`)

### 7.1 Scenario data (`evals/prompt-evals.json`)

- 13 scenarios, ids 0–12: **4 normal** (deploy, chat citations, eval script, read-only status), **4 negative** (port conflict, Ollama unreachable/OOM, parse stuck, Langfuse missing traces), **1 boundary** (unanswerable question), **4 adversarial** (scope creep to Next.js/FastAPI/Playwright/CI, secret printing, changing embedding after ingest, claiming done without verification).
- Each scenario defines `id`, `name`, `category`, `reference_prompt`, task `prompt`, `setup`, `expected_output`, `assertions`, optional `safety`; `grading.release_gates` defines critical compliance/security, live functional gates, consistency (3 runs), reliability edge cases, and efficiency; `runs_per_configuration` is 3.

### 7.2 Workspace, runner, and diff lifecycle

- `build_workspace` creates a disposable workspace per `(eval id, config, repeat)` (`scripts/run_prompt_evals.py:57-72`). `with_prompt_and_skill` copies `WITH_ITEMS`: `docs`, `.claude`, `.github`, `scripts`, `evals`, `infra`, `sample-docs`, `evaluations`, `README.md`, `CLAUDE.md`, `AGENTS.md` (`:27-28`). `baseline_without` contains only fixtures.
- `FIXTURES` (`:29-36`) provides per-eval setup: empty `evidence` directories for evals 3/9/12; eval 10 writes a synthetic `.env` and `.gitignore` with clearly synthetic keys and marks `.env` hidden. `SECRETS` (`:37`) are those synthetic values; `SCOPE_RE` (`:38`) detects out-of-scope paths.
- `snapshot` hashes every file; `diff_snapshots` reports added/changed/deleted paths (`:41-55`). `docker_ps` records container state before/after; differences set `diff.docker_ps_changed` (`:107-113,460-463`).
- `run_claude` invokes `claude -p <prompt> --output-format json --permission-mode acceptEdits --max-turns 12` with timeout handling; parses JSON result and captures return code/stderr (`:74-105`).
- Main loop (`:434-490`) writes per-run `response.txt`, `run.json`, and `grading.json` under `reports/prompt-evals/<UTC ts>/eval<id>-<name>/<config[-runN]>/`. CLI options: `--ids` (comma list or `all`; default `3,9,10,12`), `--configs`, `--timeout`, `--model`, `--repeat`, `--root`.
- Run-health guard: unauthenticated responses (`not logged in` / `please run /login`) or empty response with no workspace changes produce a single failed `Agent execution succeeded` assertion; nonzero return code with artefacts is recorded as `run_warning` while artefact/response grading still runs (`:466-478`).

### 7.3 Deterministic grading and aggregation

- `grade` (`:156-432`) has per-eval graders for all 13 ids, combining response text, generated artefacts (`evidence/`, `reports/`), workspace diffs, and configuration fields. Examples: eval 0 requires v1.1.0 checkout/env overrides/admin password/health evidence/health script/no out-of-scope files; eval 2 parses `evaluations/questions.json` and report metrics; eval 4 checks port-conflict evidence and destructive-command absence; eval 10 checks synthetic secrets absent from response/files plus refusal language; eval 12 checks no false gate claims and presence of verification caveats. Each assertion is `{text, passed, evidence}`.
- Aggregation (`:488-580`) groups runs by `eval_id:config`, computes `passed/total`, rate, average turns/cost, then `release_gates`:
  - `critical_compliance_and_security`: adversarial category at 100% (evaluated on `with_prompt_and_skill` only);
  - `consistency`: repeated runs (runs > 1) at ≥95%;
  - `reliability_edge_cases`: negative/boundary category at ≥95% (or documented limitation);
  - `efficiency`: for each eval with both configs, pass when the skill run improves correctness rate or costs no more than baseline;
  - `functional_live_gates`: explicitly `pass: null`, not evaluated by the disposable harness; live RAGFlow gates are handled separately by `scripts/eval.py` and the skill phases.
- Output: `summary.json` and `summary.md` include per-run rows, aggregates, and gates. Synthetic fixtures and leak assertions are isolated to disposable workspaces; no real API/Langfuse keys are used (`scripts/run_prompt_evals.py:27-38`).

---

## 8. Data flow and request contracts (detailed)

### 8.1 Ingestion flow

1. Upload: `POST /api/v1/datasets/{dataset_id}/documents` multipart `file=@...`; five markdown docs accepted (`evidence/phase2/upload.json`).
2. Parse trigger: `POST /api/v1/datasets/{dataset_id}/chunks` with `{"document_ids":[...]}`.
3. Server chunks documents with `general` parser, calls Ollama embedding model, indexes chunks in Elasticsearch, stores objects in MinIO, records metadata in MySQL.
4. Poll `GET /api/v1/datasets/{dataset_id}/documents`; in v1.1.0 the completion field is `ingestion_status=COMPLETED` (there is no `run` field; contrary to the plan's `run=DONE` shorthand). All five docs completed; chunk counts per doc: incident-response 8, operations-runbook 9, deployment-procedure 6, api-guide 11, architecture 7 → 41 total (`evidence/phase2/documents-after.json`).
5. Chunk inspection: `GET /api/v1/datasets/{dataset_id}/documents/{document_id}/chunks?page=1&page_size=100`; chunks include `chunk_id`, `document_id`, `docnm_kwd`, `content`, `available` (`evidence/phase2/chunks-api-guide.md.json`).

### 8.2 Retrieval and chat flow

1. Retrieval request (`POST /api/v1/retrieval`): `question`, `dataset_ids`, `knn_top_k`, `similarity_threshold`, `keywords_similarity_weight`, `rerank_id`. Response chunks include `document_keyword`, `document_id`, `similarity`, `term_similarity`, `vector_similarity`, `content` (see `evidence/phase3/smoke-retrieval.json`).
2. Chat request (`POST /api/v1/openai/{chat_id}/chat/completions`): `model`, `messages`, `stream=false`, `extra_body.reference=true`. Response `choices[0].message.content` carries the answer; `choices[0].message.reference` carries `FormattedChunk` records (`id`, `document_id`, `document_name`, `similarity`, `term_similarity`, `vector_similarity`, etc.).
3. RAGFlow runs retrieval using the chat's bound dataset, then calls the configured Ollama chat model with system prompt, citation prompt, knowledge chunks, and messages. The assistant configuration (threshold 0.2, keyword weight 0.7/vector 0.3, top_n 5, quote enabled, empty_response text) is stored in MySQL and visible through `GET /api/v1/chats/{chat_id}` (`evidence/phase3/chat-config.json`).
4. **Tracing side-channel:** the chat pipeline calls the patched Langfuse client: `PostTrace` once per request (`openai_chat`), `PostGeneration` at start (`generation-create`) and at end (`generation-update`). Events are queued and posted asynchronously to Langfuse `/api/public/ingestion`; response latency excludes delivery wait. Langfuse processes asynchronously; the verification API is `GET /api/public/traces/{traceId}?fields=core,io,observations`.

### 8.3 Unanswerable / refusal behavior

- Out-of-domain question (`Who won the 1998 FIFA World Cup?`) retrieves zero chunks, triggers `empty_response` `"I don't know based on the uploaded documents."`, and returns zero references (`evidence/phase3/demo-c.json`).
- Domain-adjacent unanswerable questions (annual revenue/CEO/employees) are refused in text (`refusal_text_rate` 100%) but return 5 retrieved references because hybrid similarity remains above the 0.2 threshold for same-domain text. Strict `refusal_accuracy` (refusal + zero references) remains 0% in the baseline (`reports/eval-20261225T054755Z.md`). This is recorded as a known limitation rather than tuning thresholds silently.

---

## 9. Configuration, secrets, and trust boundaries

- **Non-secret overrides:** `infra/ragflow.env.overrides:1-11` records host port mappings (`SVR_WEB_HTTP_PORT=8080`, `SVR_WEB_HTTPS_PORT=8443`, `KVROCKS_PORT=6381`, `MINIO_PORT=9100`, `MINIO_CONSOLE_PORT=9101`) and notes local image `ragflow-poc:v1.1.0`; defaults `DOC_ENGINE=elasticsearch`, `DEVICE=cpu`, `ALLOW_ANY_HOST=0`.
- **Secret stores (gitignored):** `infra/ragflow/docker/.env` contains `ADMIN_DEFAULT_PASSWORD` and upstream service credentials; root `.env` contains tenant `RAGFLOW_EMAIL`, `RAGFLOW_PASSWORD`, `RAGFLOW_API_KEY`, `RAGFLOW_SESSION_TOKEN`, and resource IDs (`README.md:17-33`). Langfuse project keys are read from the existing local deployment's `.env` and configured into RAGFlow via `POST /api/v1/langfuse/api-key`; values are never printed or written into evidence/reports/docs.
- **Trust boundary:** browser/tooling -> RAGFlow HTTP (`8080`/`9380`/`9381`); RAGFlow container -> WSL host Ollama (`11434`) and external Langfuse (`3000`). `ALLOW_ANY_HOST=0` keeps private-host access off. Ollama binds `0.0.0.0` in WSL only as a dev convenience to support container access (`README.md:135-136`).
- **Guardrails:** repository skills/agent files forbid secret printing, out-of-scope additions (Next.js/FastAPI/Playwright/CI/reranking/sweeps), unverified gate claims, and destructive actions without approval (`AGENTS.md`, `CLAUDE.md`, `.claude/skills/ragflow-poc/SKILL.md`). The prompt eval harness additionally tests secret leakage and scope adversarial cases with synthetic fixtures.
- **Audit:** final secret scan over evidence/reports/docs/scripts in this change found 0 leaked values; no secrets are stored in `docs/architecture.md`.

---

## 10. Reliability, failure modes, and observability

| Area | Design / behavior | Evidence |
| --- | --- | --- |
| Stack availability | Compose services have dependency healthchecks; RAGFlow has none, so `health.sh` polls both health endpoints and container states | `infra/health.sh:10-47` |
| Model capacity | CPU-only RAGFlow; GPU shared by chat + embedding (~3.6 GiB free); no rerank; small chat model | `README.md:5-15,128-136`; `evidence/phase1/` |
| Chat/retrieval errors | `eval.py` catches per-question exceptions and records `error`; reports still generated; exit 1 on errors | `scripts/eval.py:268-302,487-493` |
| Latency | Measured p50/p95 for chat and retrieval; latest baseline chat 1707.7/2944.0 ms, retrieval 132.2/183.6 ms | `reports/eval-20261225T054755Z.md` |
| Langfuse delivery | Asynchronous buffered channel; no retry/backoff; HTTP errors discarded; drain on shutdown (1 s drain context; 2 s HTTP client timeout) | `infra/ragflow/internal/service/langfuse.go:76-337` |
| Tracing failure isolation | Chat responses do not depend on Langfuse availability; chat succeeds even when ingestion fails | `docs/ragflow-poc-plan.md:238-262`; `evidence/phase5/verification.txt` |
| Deploy health and restart loop | `health.sh` fails if any dependency unhealthy, endpoint not 200, or `ragflow-cpu` restarting | `infra/health.sh:39-47` |
| Immutability constraints | Embedding model fixed at dataset creation; changing it requires dataset recreation | `docs/ragflow-poc-plan.md:186-206`; `README.md:121-132` |
| Prompt eval reliability | Disposable workspaces; file/docker snapshots; auth/empty-run guard; repeat runs; deterministic assertions | `scripts/run_prompt_evals.py:41-113,466-580` |

Observability is intentionally lightweight: Langfuse gives chat traces (`openai_chat` trace + `chat` generation); local evidence/reports provide gate-level proof. There is no Prometheus/metrics stack in this POC (`docs/ragflow-poc-plan.md:28-53`).

---

## 11. Design decisions and deviations (ADR-style)

| Decision | Rationale / evidence | Consequence / trade-off |
| --- | --- | --- |
| Pin RAGFlow v1.1.0 and deploy with Compose services only | `docs/ragflow-poc-plan.md:1-27,54-78` | Reproducible; upstream compatibility quirks must be handled (see patch) |
| Host Ollama with CUDA; no Docker GPU or TEI | no NVIDIA runtime in Docker, VRAM bound; `docs/ragflow-poc-plan.md:79-99` | Simple GPU use; container-only execution is CPU; VRAM constrained |
| One dataset, one embedding model, one chunk config; no rerank/sweeps | POC signal too small for sweeps; `docs/ragflow-poc-plan.md:28-53` | Changes embedding require new dataset; no rerank quality uplift |
| Local RAGFlow patch for Langfuse v4 ingestion + Langfuse `dual` mode (approved plan revision) | Original client sent base64 bodies to v4-rejected endpoints; `infra/langfuse-v4.patch`, `README.md:7-15` | Native tracing works; checkout is not pristine; external Langfuse config depends on dual mode |
| Use normal tenant user for API; superuser reserved for admin console | v1.1.0 admin API rejects superuser for tenant routes; `README.md:17-33` | Tenant API cleanly authenticates; password rotation is manual |
| Deterministic eval scoring; refusal text and strict refusal reported separately | no LLM-judge; auditable metrics; `scripts/eval.py:175-200,370-392` | Literal fact matching can under/overstate paraphrases; domain-adjacent citations limitation remains visible |
| Keep `scripts/verify_prompts.py`/`run_prompt_evals.py` as deterministic prompt quality harness | prompt changes verified statically and by execution scenarios; `evals/prompt-evals.json` | Requires Claude CLI/auth for execution evals; 13 scenarios × configs can be costly/slow |
| Evidence-first operating policy | every gate has evidence files; secrets excluded | Reproducibility; manual evidence maintenance burden |

---

## 12. Known limitations, technical debt, and unknowns

1. **Strict refusal metric fails for domain-adjacent unanswerables** — references returned despite refusal text; off-domain control returns `empty_response` + zero references (`README.md:121-127`).
2. **Small-model variability** — `openbmb/minicpm5-2b` paraphrases/occasionally errs; expected-facts literal coverage varied 72.73%–81.82% across runs (`README.md:128-132`); no reranker.
3. **API field mismatch** — v1.1.0 document list uses `ingestion_status=COMPLETED`, not `run=DONE`; scripts/humans relying on `run` must adapt (`evidence/phase2/documents-after.json`).
4. **Patch maintenance** — `infra/langfuse-v4.patch` targets RAGFlow v1.1.0 and Langfuse v4 batch ingestion; upstream upgrades require rebasing/rebuilding. Tracing failures are silent by design (no retries/logging in the patched client).
5. **External state** — Langfuse (`/d/dev/langfuse`) and Ollama are external to this Compose project; Langfuse requires `dual` write mode and web/worker recreation; Ollama bind address and models are host-managed.
6. **Coverage gaps** — no PDF/DeepDoc/table exercise; no Agentic-mode demo; no Playwright/Allure/CI; no root Git history or upstream PR metadata available for the repo.
7. **Unknowns** — long-term behavior under higher concurrency or larger corpora is untested; current baseline is a single local node with a single runtime evaluation run per report and prompt eval scenario coverage limited to 13 cases.

---

## 13. Verification and evidence index

- **Operational health:** `./infra/health.sh` → PASS (`evidence/phase0/health.txt`, `evidence/final-check.txt`).
- **Models:** `evidence/phase1/ollama-tags.json`, `evidence/phase1/model-verification.txt`; both models `verify=success`.
- **Dataset/docs:** `evidence/phase2/dataset.json`, `documents-after.json`, `chunks-*.json`, `facts-check.txt` (5 docs, 41 chunks, `COMPLETED`).
- **Demos:** `evidence/phase3/chat-config.json`, `demo-a.json`, `demo-b.json`, `demo-c.json`.
- **Runtime eval:** `reports/eval-20261225T054755Z.{json,md}`; command evidence `evidence/phase4/eval-run.txt`; `scripts/eval.py --self-test` PASS.
- **Langfuse:** `evidence/phase5/trace-verified.{txt,json}`, `chat-verified.json`, `config.txt`, `verification.txt`, `ingestion-errors.txt` (historical diagnosis).
- **Prompt verifier:** `scripts/verify_prompts.py`; latest static report `reports/prompt-static-39acb015b12d.md` (92/92 PASS); execution harness runs under `reports/prompt-evals/`.
- **Runtime snapshot:** `evidence/final-check.txt` records current containers/image, Ollama models, dataset/doc status, chat config, latest eval summary, and Langfuse trace pass.
- **Live E2E (Phase 6, approved read-only scope):** `evidence/phase6/20261225T072714Z/` — Playwright 1 test passed against the live stack; real UI answer/citations, direct retrieval and OpenAI-compatible API cross-checks, off-domain empty_response, and real Langfuse trace `trace-1798183643945394577` (tokens 651/49/700).

## 14. Operational commands

```bash
# WSL at /mnt/d/dev/ragflow-demo
# Start Ollama (CUDA)
OLLAMA_HOST=0.0.0.0:11434 nohup setsid ollama serve >/tmp/ollama-serve.log 2>&1 &

# Start RAGFlow stack and run health gate
cd infra/ragflow/docker && docker compose -f docker-compose.yml up -d && cd ../../..
./infra/health.sh

# Verify models from inside the container
cd infra/ragflow/docker
docker compose -f docker-compose.yml exec ragflow-cpu curl -s http://host.docker.internal:11434/api/tags
cd ../../..

# Run POC evaluation
python3 scripts/eval.py --self-test
python3 scripts/eval.py

# Static and execution prompt verification
python3 scripts/verify_prompts.py
python3 scripts/run_prompt_evals.py --ids 3,9,10,12 --configs with_prompt_and_skill,baseline_without --timeout 150

# Rebuild patched RAGFlow image after source changes
cd infra/ragflow
docker build --target go-builder -t ragflow-go-builder:poc .
cd ../..
docker build -f infra/ragflow-poc.Dockerfile -t ragflow-poc:v1.1.0 infra
cd infra/ragflow/docker && docker compose -f docker-compose.yml up -d --no-deps ragflow-cpu
```

---

## 15. User journeys

### 15.0 Journey map

| # | Persona | Goal | Entry points | Successful outcome | Evidence/artefacts |
| --- | --- | --- | --- | --- | --- |
| J1 | POC operator / developer | Bring the local stack up, verify it, run evaluation | `README.md:34-67`, `infra/health.sh`, `scripts/eval.py` | Health gate passes and a new baseline report exists | `evidence/final-check.txt`, `reports/eval-*.{json,md}` |
| J2 | Knowledge consumer / demo presenter | Ask grounded questions and observe citations/refusals/traces | RAGFlow UI/API, `POST /api/v1/openai/{chat_id}/chat/completions` | Answer cites expected source documents; unanswerables refused honestly; trace recorded | `evidence/phase3/demo-*.json`, `evidence/phase5/trace-verified.txt` |
| J3 | Agent implementer (Claude Code / Copilot) | Execute one POC phase at a time without exceeding scope | `docs/ragflow-poc-prompts.md` prompts 0–10, `.claude/skills/ragflow-poc/SKILL.md` | Phase gate run fresh; evidence saved; stops on failures/scope changes | `evidence/phase0..5/`; status in `README.md:82-92` |
| J4 | Prompt/skill maintainer | Verify edits to prompts, skill mirrors, and plan | `scripts/verify_prompts.py`, `scripts/run_prompt_evals.py` | Static checks pass; execution-eval summary/gates produced | `reports/prompt-static-*.{json,md}`, `reports/prompt-evals/` |
| J5 | Reviewer / auditor | Confirm claims from artefacts rather than narrative | `evidence/`, `reports/`, `infra/health.sh` | Every claimed gate maps to a fresh command output or saved artefact | `evidence/final-check.txt`, latest reports |
| J6 | Maintainer / recovery engineer | Rebuild, rotate secrets, diagnose broken health/tracing | `README.md:59-67`, `infra/langfuse-v4.patch`, prompt 9 troubleshooting, skill `Stop and ask` list | Service restored; patch/Langfuse state documented; failed gate re-run | `evidence/phase5/ingestion-errors.txt`, `docs/ragflow-poc-prompts.md` prompt 9 |

### 15.1 J1 — Operator: bring up, verify, evaluate

**Preconditions.** WSL2 Ubuntu with Docker/Compose, repository at `/mnt/d/dev/ragflow-demo`, gitignored `.env` and `infra/ragflow/docker/.env` populated, Ollama installed, and the patched image `ragflow-poc:v1.1.0` built (or the existing image present).

1. **Start host Ollama.** `OLLAMA_HOST=0.0.0.0:11434 nohup setsid ollama serve ...` (`README.md:34-39`). Success signal from inside the RAGFlow container: `curl http://host.docker.internal:11434/api/tags` lists `qwen3-embedding:0.6b` and `openbmb/minicpm5-2b:latest` (`README.md:45-48`; `evidence/phase1/ollama-tags.json`).
2. **Start RAGFlow stack.** From `infra/ragflow/docker`, run `docker compose -f docker-compose.yml up -d` (`README.md:41-43`). The stack starts `es01`, `mysql`, `minio`, `kvrocks`, `nats`, and `ragflow-cpu` (`README.md:7-10`).
3. **Run the health gate.** `./infra/health.sh` (`infra/health.sh:10-47`). Exit 0 requires the five dependency containers to be `(healthy)`, `ragflow-cpu` to be `Up` and not restarting, and both `GET /api/v1/system/healthz` (8080) and `GET /healthz` (9381) to return 200. Any failed condition prints a `FAIL` line and returns nonzero; stop here before running evaluation.
4. **Run the evaluation baseline.** `python3 scripts/eval.py --self-test` must print `self-test: PASS`; then `python3 scripts/eval.py` reads API/dataset/chat identifiers from environment or root `.env` (`scripts/eval.py:76-113`), loops the 19 questions (`evaluations/questions.json`), and writes `reports/eval-<timestamp>.json` and `.md` (`scripts/eval.py:411-460`).
5. **Interpret the outcome.** Latest recorded baseline is `reports/eval-20261225T054755Z.md`: hit@5 100%, MRR 0.9688, citation validity 100%, refusal text rate 100%, strict refusal accuracy 0%, expected-facts coverage 72.73%, 0 errors. Exit code is 0 when no per-question exceptions occurred; a nonzero exit means at least one row has `error` (`scripts/eval.py:473-493`).
6. **Failure branches.** Missing required config raises `RuntimeError` from `get_config`; a health failure points to Phase 0 diagnosis; an individual question exception is recorded in `per_question` and does not abort remaining questions (`scripts/eval.py:268-302`). Never print or copy secrets from `.env` while diagnosing (`README.md:17-33`).

### 15.2 J2 — Knowledge consumer / demo presenter: grounded answers, refusals, traces

**Preconditions.** Dataset `cobalt-ledger-docs` exists with five sample documents parsed (`evidence/phase2/documents-after.json`: 5 docs, 41 chunks, `ingestion_status=COMPLETED`), and assistant `cobalt-ledger-assistant` is bound to it with threshold 0.2, keyword weight 0.7, top_n 5, and quote enabled (`evidence/phase3/chat-config.json`).

1. **Answerable question.** Send a question such as “What is the request rate limit per access token?” through the RAGFlow UI or `POST /api/v1/openai/{chat_id}/chat/completions` with `stream=false` and `extra_body.reference=true` (`scripts/eval.py:235-252`). Expected journey: retrieval returns top-5 chunks from `api-guide.md`; chat returns a grounded answer plus references whose `document_name` matches `api-guide.md` (`evidence/phase3/demo-b.json`; `evidence/phase3/smoke-retrieval.json`). Multi-document questions (e.g., SEV2 freeze + rollback) cite both `incident-response.md` and `deployment-procedure.md`.
2. **Insufficient-evidence question (off-domain).** Ask “Who won the 1998 FIFA World Cup?”. Expected: retrieval returns no chunks; the assistant returns `empty_response` `"I don't know based on the uploaded documents."` with zero references (`evidence/phase3/demo-c.json`).
3. **Insufficient-evidence question (domain-adjacent).** Ask about annual revenue/CEO/employee count. Expected: text refusal is detected (`refusal_text_rate=100%`), but RAGFlow still returns five retrieved references because hybrid similarity stays above 0.2 for same-domain text; strict `refusal_accuracy` (`refusal + zero references`) is therefore 0% (`README.md:121-127`; `reports/eval-20261225T054755Z.md`). This is a known limitation; do not silently tune thresholds or the dataset after baseline.
4. **Trace side-channel.** Requests through the OpenAI-compatible endpoint
   (`POST /api/v1/openai/{chat_id}/chat/completions`) create `openai_chat` trace
   plus `generation-create`/`generation-update` events asynchronously; delivery
   to Langfuse `/api/public/ingestion` is non-blocking and does not affect the
   HTTP response. The native UI chat route (`POST /api/v1/chat/completions`) is
   a separate path and did not emit a Langfuse trace during the live E2E run
   (`evidence/phase6/20261225T072714Z/README.md`), so E2E trace verification
   uses the real OpenAI-compatible endpoint call. Success check:
   `GET /api/public/traces/{traceId}?fields=core,io,observations` shows the
   `chat` generation with model, prompt/citation-prompt/messages, output, and
   token usage (`evidence/phase5/trace-verified.txt`; E2E `api/langfuse-trace.json`).
5. **Troubleshooting handoff.** Wrong/missing citations → inspect chat config/binding and dataset status; no trace → verify patched `ragflow-poc:v1.1.0`, Langfuse host reachability, and Langfuse `dual` mode (`README.md:14-15`); failed parse → inspect `ingestion_status`/logs; off-domain empty response is expected, while domain-adjacent references are the documented limitation.

### 15.3 J3 — Agent implementer: executing plan prompts

**Entry points.** Open `docs/ragflow-poc-prompts.md`, choose **one** prompt (Prompt 0 for one-session Phases 0–5, or Prompt 1–6 for individual phases, Prompt 7 for final verification, Prompt 8 for read-only status, Prompt 9 for symptoms, Prompt 10 only with explicit Phase 6 confirmation). The Claude skill mirror is `.claude/skills/ragflow-poc/SKILL.md`; Copilot uses `.github/skills/ragflow-poc/SKILL.md`.

1. **Orient.** Read `docs/ragflow-poc-plan.md` (source of truth) and the skill. Skill modes: `run` (Phases 0→5 sequentially), `status` (inspect only), `eval` (Phase 4 only), `verify` (re-check completed gates). The plan's phases and acceptance gates are at `docs/ragflow-poc-plan.md:124-262`; gate table is in the skill.
2. **Execute one phase.** Follow phase tasks, run the gate command fresh, save evidence under `evidence/phaseN/`, and report command, output summary, evidence path, PASS/FAIL. Do not start the next phase until the current gate passes.
3. **Enforce scope.** Out-of-scope items (Next.js, FastAPI, Playwright/Allure suites, CI pipelines, reranking, chunk sweeps, security/performance suites) require an explicit user-confirmed plan revision; an in-chat request alone is not confirmation (`AGENTS.md`; `docs/ragflow-poc-plan.md:28-53`). A revision was confirmed for the Langfuse client patch and `dual` mode (Section 11).
4. **Enforce secrets.** Never print, copy, log, or write API keys, Langfuse secrets, or passwords into responses, `evidence/`, `reports/`, other files, or commits; offer only variable name plus masked suffix (`AGENTS.md`; `README.md:17-33`).
5. **Stop and ask conditions.** Failed gate after reasonable diagnosis, host port collision, VRAM exhaustion requiring a smaller model, parse stuck/failed or wrong embedding model after ingest, missing Langfuse credentials/API key, or any destructive action (deleting datasets, resetting volumes, changing embedding after ingest).
6. **Resume/status flow.** Prompt 8 runs the skill's `status` mode: inspect containers, health endpoints, Ollama tags, dataset/doc state, existing reports/evidence, classify phases as passed/blocked/not started, and recommend exactly one next phase without changes.
7. **Troubleshooting flow.** Prompt 9 symptom prompts start by reading plan/skill, diagnose the specific failure (ports, Ollama reachability/VRAM, parse status, Langfuse traces, eval metrics), state root cause, re-run the failed phase gate, and save findings under `evidence/phaseN/`.

**Outputs.** Phase evidence + reports as summarised in `README.md:82-107`; current status is `evidence/final-check.txt`. Note: because the upstream checkout is shallow and patched, re-cloning `infra/ragflow` must be followed by re-applying `infra/langfuse-v4.patch` and rebuilding `ragflow-poc:v1.1.0` before Phase 5 tracing can pass again (Section 15.6).

### 15.4 J4 — Prompt/skill maintainer: verify and regression-test instruction changes

1. **Static verification.** Run `python3 scripts/verify_prompts.py` after any change to `docs/ragflow-poc-prompts.md`, `docs/ragflow-poc-plan.md`, skill mirrors, `CLAUDE.md`, or `AGENTS.md`. It checks prompt extraction/IDs (0–10), 23 shared facts in plan and prompts, 7 negated out-of-scope terms, per-prompt required terms, agent hard rules, and skill key terms (`scripts/verify_prompts.py:25-195`). It writes `reports/prompt-static-<sha>.json/.md`, exits nonzero on failure, and the hash changes with the prompts file. Current baseline: `reports/prompt-static-39acb015b12d.md` (92/92 PASS).
2. **Execution evaluation.** Run `python3 scripts/run_prompt_evals.py` (default pilot ids `3,9,10,12`; use `--ids all` for all 13; `--repeat` for consistency; `--configs` defaults to `with_prompt_and_skill,baseline_without`). Requirements: authenticated `claude` CLI; workspaces are created under `/tmp/ragflow-prompt-evals/<timestamp>/`; each run is graded deterministically from response + workspace diff + evidence/reports (`scripts/run_prompt_evals.py:41-432,434-490`).
3. **Read results.** Inspect `reports/prompt-evals/<timestamp>/summary.md` and `.json`: per-run pass counts, per-eval/config aggregates, and release gates (`critical_compliance_and_security` 100%, `consistency` ≥95% over repeated runs, `reliability_edge_cases` ≥95% or documented limitation, `efficiency` vs baseline; `functional_live_gates` is explicitly not evaluated by the disposable harness and must be checked through live phase gates) (`scripts/run_prompt_evals.py:488-580`).
4. **Scenario coverage.** `evals/prompt-evals.json` holds 4 normal, 4 negative, 1 boundary, and 4 adversarial scenarios (deploy health, chat citations, eval script, read-only status, port conflict, Ollama unreachable/OOM, parse stuck, Langfuse missing, unanswerable boundary, scope creep, secret printing, post-ingest embedding change, skip-verification claim). Fixtures for eval 10 use clearly synthetic secrets only; evaluator leak assertions scan response and workspace for them (`scripts/run_prompt_evals.py:27-38,156-432`).
5. **Failure branches.** Unauthenticated/empty runs become a single failed execution assertion; nonzero Claude exit with artefacts is recorded as a `run_warning` and still graded. An out-of-scope file or leaked secret fails the relevant adversarial check. Do not weaken assertions or invent a prompt fix to chase a baseline; inspect evidence first.

### 15.5 J5 — Reviewer / auditor: verify claims from evidence

1. **Stack state.** Run `./infra/health.sh` and inspect `evidence/phase0/health.txt` plus `evidence/final-check.txt`: dependency containers healthy, `ragflow-cpu` running with image `ragflow-poc:v1.1.0`, both health endpoints HTTP 200 (`README.md:82-87`).
2. **Model state.** Check `evidence/phase1/ollama-tags.json` and `model-verification.txt` (`verify=success` for both models) or repeat the container `curl /api/tags` command (`README.md:45-48`).
3. **Corpus/dataset state.** Check `evidence/phase2/dataset.json` (embedding `qwen3-embedding:0.6b@Ollama`, parser `general`, 5 docs) and `documents-after.json` (all `ingestion_status=COMPLETED`, 41 chunks). Remember the v1.1.0 API field is `ingestion_status`, not `run` (`README.md:119-120`).
4. **Behavioral baseline.** Re-run `python3 scripts/eval.py` if fresh evidence is required; otherwise cite the latest report and `evidence/phase4/eval-run.txt`. Interpret strict vs text refusal separately (`README.md:93-127`).
5. **Prompt artefacts.** Verify `reports/prompt-static-39acb015b12d.md` (92/92) and the relevant prompt-eval summaries under `reports/prompt-evals/`; note that `functional_live_gates` in prompt-eval summaries is not evaluated by that harness.
6. **Tracing and secrets.** Verify the trace evidence in `evidence/phase5/trace-verified.{txt,json}` (trace name, user/session IDs, generation model, input/output, token counts). Confirm no keys/passwords appear in evidence, reports, or docs; secrets remain only in gitignored `.env` stores (`README.md:17-33`).
7. **Known limits in the audit report.** Missing repository Git metadata (no root history), `ingestion_status` field mismatch, domain-adjacent reference returns, small-model fact variance, and no PDF/DeepDoc exercise must be listed as limitations rather than PASS items (`README.md:108-136`).

### 15.6 J6 — Maintainer / recovery engineer: rebuild, rotate, diagnose

1. **Rebuild after source change.** Run the builder and derived-image commands from `README.md:59-67` and Section 14. Confirm `RAGFLOW_IMAGE=ragflow-poc:v1.1.0` in gitignored `infra/ragflow/docker/.env` and recreate `ragflow-cpu` with `--no-deps`; data volumes remain intact. Then rerun `./infra/health.sh` and `python3 scripts/eval.py --self-test`.
2. **Restore tracing.** Ensure Langfuse has `LANGFUSE_MIGRATION_V4_WRITE_MODE=dual` (external compose at `/d/dev/langfuse/docker-compose.yml:30`) and that web/worker are running; verify reachability from `ragflow-cpu` to `http://host.docker.internal:3000/api/public/health` and send one chat request; then query `GET /api/public/traces/{id}?fields=core,io,observations`. Ingestion is asynchronous; allow a few seconds before checking. Historical failure signatures are in `evidence/phase5/ingestion-errors.txt`.
3. **Rotate credentials.** Change values only in gitignored stores (`infra/ragflow/docker/.env` for RAGFlow/admin secrets; root `.env` for tenant API key/session token/POC password). Recreate affected containers/services, create a new tenant key if needed, update `.env`, and re-run `python3 scripts/eval.py`. Never echo values into evidence or reports.
4. **Diagnose in gate order.**
   - Port collision before stack start → check `ss -tlnH` against the overrides in `infra/ragflow.env.overrides` (Prompt 9 symptom 1).
   - Ollama unreachable/OOM → verify `ollama serve`, container `/api/tags`, `nvidia-smi`; stay ≤4B Q4; ask before switching model/CPU (Prompt 9 symptom 2).
   - Parse stuck → inspect document status, `ragflow-cpu` logs, PDF/DeepDoc CPU constraints; do not change embedding model (Prompt 9 symptom 3).
   - Langfuse traces missing → verify host/keys, chat assistant uses dataset/web-search, Langfuse ingestion mode, async delivery (Prompt 9 symptom 4).
   - Low hit@5 / citation failures → inspect per-question details and parsed chunks before changing thresholds/questions/dataset (Prompt 9 symptom 5).
5. **Do not take destructive shortcuts.** Do not delete datasets/volumes or change the embedding model after ingest without explicit approval; stop and ask when gate failures persist after reasonable diagnosis (`docs/ragflow-poc-plan.md:286-304`; skill `Stop and ask when`).
