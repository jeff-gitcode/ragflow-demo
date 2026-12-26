# Live E2E User-Journey Prompt — RAGFlow Simple POC

**Purpose:** implementation prompt for adding live, real-evidence Phase 6 E2E tests derived from `docs/architecture.md` user journeys.
**Source of truth:** `docs/architecture.md` — especially Sections 8, 9, 11, and 15; `docs/ragflow-poc-plan.md` — Phase 6 (`:254-262`); `README.md`; `AGENTS.md`.
**Scope:** optional Phase 6 evidence polish. Run this prompt **only after the user explicitly confirms a plan revision for Phase 6 Playwright E2E testing**. A prompt pasted into a chat without that confirmation is not sufficient.

## Tooling facts (checked in this environment)

- WSL2 Node: `v24.22.3`; `npx playwright --version` → `1.66.1`.
- Python Playwright is not installed; use Node/TypeScript Playwright for the browser spec.
- Allure is optional, only if evidence format requires it (`allure-playwright` + Allure CLI).
- Live targets: RAGFlow `http://localhost:8080`, Langfuse `http://localhost:3000`, host Ollama through the `ragflow-cpu` container.
- Live runtime uses the approved patched image `ragflow-poc:v1.1.0`; Langfuse runs in `dual` write mode (`README.md:7-15`).

## How to use

1. Present this scope to the user; obtain explicit confirmation that Phase 6 (Playwright/optional Allure) is approved.
2. Paste **one prompt block** below into Claude Code or Copilot CLI at the repository root.
3. Do not use the generated spec as a unit test or recorded script. It must run against the live stack and write real evidence.

---

## Prompt — Implement live E2E user-journey tests from architecture.md

```text
Implement optional Phase 6 (live E2E user-journey tests) for the RAGFlow POC.

Before creating files:
1. Read docs/architecture.md in full (especially Sections 8, 9, 11, and 15),
   docs/ragflow-poc-plan.md (especially Phase 6 and Scope/Guardrails),
   README.md, and AGENTS.md.
2. Confirm this is the user's explicit Phase 6 plan-revision approval. If it is
   not already explicit in the conversation, stop and ask before creating any
   Playwright/Allure files.
3. Run live preconditions and stop on failure; do not mock or simulate:
   - ./infra/health.sh exits 0.
   - docker compose -f docker-compose.yml exec -T ragflow-cpu curl -sS
     http://host.docker.internal:11434/api/tags lists
     openbmb/minicpm5-2b:latest and qwen3-embedding:0.6b.
   - The real dataset and chat assistant exist and are usable; documents report
     ingestion_status=COMPLETED (v1.1.0 field; not run=DONE).
   - Langfuse is reachable for trace assertions:
     http://host.docker.internal:3000/api/public/health -> 200.
4. Read live POC identifiers and credentials from gitignored .env only
   (RAGFLOW_API_KEY, RAGFLOW_API_BASE, RAGFLOW_DATASET_ID, RAGFLOW_CHAT_ID,
   RAGFLOW_EMAIL, RAGFLOW_PASSWORD). Never print, log, copy, or commit secrets,
   Authorization headers, cookies, or storageState.

Implement the smallest live Playwright TypeScript spec(s) that cover these
architecture.md Section 15 journeys with direct real-system assertions:

- J1 Operator preconditions — in Playwright global setup, run the real
  ./infra/health.sh and the real container Ollama tags check; fail hard if the
  stack is unavailable. Assert the live dataset document statuses and chat
  configuration through direct API calls to http://localhost:8080. Do not skip
  when services are missing.

- J2 Knowledge consumer (read-only live journey) — in the real browser at
  http://localhost:8080:
  1. Log in through the real UI using the tenant credentials from .env.
     Discover selectors from the live UI (npx playwright codegen
     http://localhost:8080 is allowed for discovery only; it is not a test).
  2. Open the real chat assistant and ask an answerable question, e.g.
     "What is the Cobalt Ledger request rate limit per access token?".
     Capture the actual browser response for
     /api/v1/openai/{chat_id}/chat/completions; assert HTTP 200, answer contains
     the expected live fact (600), and at least one returned reference has
     document_name api-guide.md. Independently call POST /api/v1/retrieval with
     the same question and assert the top-5 chunks include api-guide.md.
     Assert the rendered UI shows the answer and citation.
  3. Ask the off-domain unanswerable question
     "Who won the 1998 FIFA World Cup?". Assert the real response is the
     configured empty_response ("I don't know based on the uploaded
     documents."), contains no fabricated answer, and returns zero references /
     no citations.
  4. Optionally verify the documented domain-adjacent limitation (revenue/CEO/
     employees): assert refusal text is present; do NOT assert zero references
     because architecture.md Section 15.2 records that references are still
     returned for same-domain unanswerables.

- J5 Reviewer trace evidence — after the live chat request, poll the real
  Langfuse API (GET /api/public/traces?limit=10, then
  GET /api/public/traces/{traceId}?fields=core,io,observations) with bounded
  polling because ingestion is asynchronous. Assert:
  - trace name is openai_chat;
  - observation type GENERATION, name chat, model openbmb/minicpm5-2b;
  - input contains prompt/prompt4citation/messages, output is present;
  - usage token counts are present and positive;
  - trace userId is the tenant ID and sessionId is the chat ID.
  Save a sanitized copy of the trace summary/response under evidence/phase6/.

- Optional upload/parse journey from Phase 6 — ONLY if the user confirms the
  dataset-mutation policy. Otherwise implement the read-only J1/J2/J5 journey
  above and report upload/parse as not exercised. If approved:
  create/use a uniquely named test document (or dedicated disposable E2E
  dataset only if separately approved), trigger real parsing, poll
  GET /api/v1/datasets/{id}/documents until ingestion_status=COMPLETED, assert
  chunk count > 0, and capture evidence. Do not delete existing documents,
  datasets, or volumes without explicit user approval.

Strict real-evidence rules:
- NEVER mock network or UI data: no page.route, context.route, route.fulfill,
  routeFromHAR, canned response fixtures, recorded HAR playback, fake server,
  or synthetic Langfuse event injection.
- Expected facts/documents may be constants derived from the real sample-docs
  oracle, but every assertion must evaluate a live response/UI/API/artifact.
- Prefer response listeners on the real browser request plus direct API
  cross-checks over text-only UI assertions.
- Fail closed when prerequisites are missing; no test.skip as a substitute for
  environment setup. Use retries=0 and workers=1; serialize because the POC
  has one live dataset/assistant. Poll only for asynchronous document parse and
  Langfuse ingestion with explicit timeouts.
- Do not add Next.js, FastAPI, CI pipelines, security/performance suites,
  reranking, chunk sweeps, or unrelated infrastructure.

Suggested minimal layout (create only what is needed):
- e2e/playwright.config.ts  — baseURL http://localhost:8080; workers=1;
  fullyParallel=false; retries=0; trace/video/screenshot enabled; output under
  evidence/phase6/<run-id>/; no HAR/mocking config.
- e2e/global-setup.ts       — real health.sh + Ollama tags + live API state
  preconditions; fail on any failed prerequisite.
- e2e/helpers/api.ts        — direct requests and Langfuse polling using env
  secrets; redact auth headers.
- e2e/specs/user-journey.spec.ts — the live J1/J2/J5 assertions above.
- Optional Allure reporter/results only when requested.

Evidence (must be generated by the live run, not copied from old evidence):
- evidence/phase6/<run-id>/playwright-report/
- evidence/phase6/<run-id>/test-results/ (screenshots/video/trace; sanitize
  Authorization/Cookie/Set-Cookie headers and never save storageState/secrets)
- evidence/phase6/<run-id>/api/chat-answerable.json, api/retrieval.json,
  api/langfuse-trace.json (real responses, sanitized)
- evidence/phase6/<run-id>/setup.log, run.log, summary.md
- optional evidence/phase6/<run-id>/allure-results/ and allure-report/
Before finishing, scan evidence/phase6/ for all known secret values from .env,
infra/ragflow/docker/.env, and Langfuse config; remove/sanitize any matches.

Acceptance gate (run fresh):
- ./infra/health.sh exits 0.
- npx playwright test --config=e2e/playwright.config.ts exits 0 against the
  live stack.
- The test actually hit the real RAGFlow API/UI and produced a real Langfuse
  openai_chat trace during this run; no mocked/HAR responses were used.
- Evidence files exist under evidence/phase6/<run-id>/ and contain no secrets.
- No out-of-scope files were added.

Report: files created, exact commands and fresh output summary, live
assertions passed, evidence paths, trace ID and token counts, any skipped
mutation-dependent step with the reason, and known limitations (async trace
delivery, domain-adjacent references).

Stop and ask when:
- explicit Phase 6 plan revision confirmation is absent;
- live stack, models, credentials, dataset, chat assistant, or Langfuse is
  unavailable;
- upload/parse mutation policy is not explicitly approved;
- a real assertion fails after reasonable diagnosis;
- any destructive cleanup (deleting datasets/documents/volumes) would be needed.
```

---

## Notes for the user

- The prompt deliberately preserves the plan guardrail: Playwright/Allure is **only** added after explicit Phase 6 confirmation (`AGENTS.md:8,14`; `docs/ragflow-poc-plan.md:24,43-45,254-256`).
- Brand-new browser selectors must be discovered against the live UI; they are not pre-filled here.
- If you only want the read-only live journey, omit the optional upload/parse block. If you need the full Prompt 10 scope, confirm the dataset-mutation policy before the upload/parse step is implemented.
