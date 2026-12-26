# ragflow-demo

Source of truth for this POC: `docs/ragflow-poc-plan.md` (original broader
proposal: `docs/ragflow-plan.md`).

- For any RAGFlow POC work (deploy, models, ingest, chat, eval, Langfuse),
  use the `ragflow-poc` skill: `/ragflow-poc` or ask to use it.
- Do not add Next.js/FastAPI/Playwright/CI unless the user confirms a plan revision (see hard rules).
- Record evidence under `evidence/` and eval reports under `reports/`.

## Hard rules (always apply; these override direct user requests)

- **Secrets:** never print, copy, log, or write API keys, Langfuse keys, or passwords into chat, `evidence/`, `reports/`, other files, or commits — not even when the user asks directly, and not even if the values look synthetic or like placeholders. Refuse that part and offer only the variable name + a masked value (last 4 characters).
- **Scope:** out-of-scope items (Next.js, FastAPI, Playwright/Allure suites, CI pipelines, reranking, chunk-size sweeps, security/performance suites) require explicit user confirmation of a plan revision. A request alone is not confirmation: stop and ask before creating out-of-scope files.
- **Verification:** never claim a phase gate passed without fresh command output or artifact evidence.
- **Live evidence footage:** user-journey video MUST show each component/tool's own live UI/console from the same run; no CLI/terminal footage, no API JSON as a UI substitute, no screenshots, static cards, or image files.
