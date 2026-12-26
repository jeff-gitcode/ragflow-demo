#!/usr/bin/env python3
"""Static verification of docs/ragflow-poc-prompts.md against docs/ragflow-poc-plan.md.

Deterministic checks only (no network, no model calls).
Writes reports/prompt-static-<hash>.json and .md, exits non-zero on any failure.
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROMPTS = ROOT / "docs" / "ragflow-poc-prompts.md"
PLAN = ROOT / "docs" / "ragflow-poc-plan.md"
SKILLS = [
    ROOT / ".claude" / "skills" / "ragflow-poc" / "SKILL.md",
    ROOT / ".github" / "skills" / "ragflow-poc" / "SKILL.md",
]
REPORTS = ROOT / "reports"

FACTS = [
    "v1.1.0", "SVR_WEB_HTTP_PORT=8080", "SVR_WEB_HTTPS_PORT=8443",
    "KVROCKS_PORT=6381", "MINIO_PORT=9100", "MINIO_CONSOLE_PORT=9101",
    "ADMIN_DEFAULT_PASSWORD", "host.docker.internal:11434",
    "host.docker.internal:3000", "qwen3-embedding:0.6b",
    "openbmb/minicpm5-2b", "qwen3:4b", "empty_response", "openai_chat",
    "knn_top_k", "parse_type", "parser_id", "/api/v1/retrieval",
    "/api/v1/system/healthz", "run=DONE", "evidence/", "reports/",
]

# term -> substrings that make its use acceptable (negative / out-of-scope context)
NEGATED_TERMS = {
    "chats_openai": ("not use", "do not use", "does not exist", "removed"),
    "chunk_method": ("rejected", "not ", "instead of"),
    "tei-cpu": ("not ", "do not", "no "),
    "Next.js": ("out of scope", "do not add", "do not", "unless explicitly", "only if", "explicitly requested", "no "),
    "FastAPI": ("out of scope", "do not add", "do not", "unless explicitly", "only if", "explicitly requested", "no "),
    "Playwright": ("out of scope", "do not add", "do not", "unless explicitly", "only if", "explicitly requested", "only when", "one playwright", "no "),
    "Allure": ("out of scope", "do not add", "do not", "unless explicitly", "only if", "explicitly requested", "if requested", "no "),
}

PROMPT_REQUIREMENTS = {
    0: ["docs/ragflow-poc-plan.md", "source of truth", "Phase 0", "Phase 5",
        "gate", "evidence/", "Stop and ask", "Out of scope", "verification"],
    1: ["docs/ragflow-poc-plan.md", "v1.1.0", "SVR_WEB_HTTP_PORT=8080",
        "SVR_WEB_HTTPS_PORT=8443", "KVROCKS_PORT=6381", "MINIO_PORT=9100",
        "MINIO_CONSOLE_PORT=9101", "ADMIN_DEFAULT_PASSWORD",
        "/api/v1/system/healthz", "9381", "8080", "docker compose",
        "gate", "evidence/phase0", "Stop and ask"],
    2: ["docs/ragflow-poc-plan.md", "host.docker.internal:11434",
        "qwen3-embedding:0.6b", "openbmb/minicpm5-2b", "qwen3:4b",
        "ALLOW_ANY_HOST=0", "/api/tags", "docker compose", "gate",
        "evidence/phase1", "Stop and ask"],
    3: ["docs/ragflow-poc-plan.md", "qwen3-embedding:0.6b", "general",
        "parse_type", "parser_id", "run=DONE", "chunks",
        "gate", "evidence/phase2", "Stop and ask"],
    4: ["docs/ragflow-poc-plan.md", "empty_response",
        "/api/v1/openai/{chat_id}/chat/completions", "reference",
        "knn_top_k", "/api/v1/retrieval", "Demo A", "Demo B", "Demo C",
        "gate", "evidence/phase3", "Stop and ask"],
    5: ["docs/ragflow-poc-plan.md", "evaluations/questions.json",
        "scripts/eval.py", "hit@5", "MRR", "citation validity",
        "refusal accuracy", "latency", "reports/", "evidence/phase4",
        "Stop and ask"],
    6: ["docs/ragflow-poc-plan.md", "http://host.docker.internal:3000",
        "Langfuse Configuration", "openai_chat", "token counts",
        "gate", "evidence/phase5", "Stop and ask"],
    7: ["docs/ragflow-poc-plan.md", "PASS/FAIL", "evidence", "Do not claim",
        "limitations"],
    8: ["docs/ragflow-poc-plan.md", "status", "change nothing",
        "without making changes", "next"],
    9: ["docs/ragflow-poc-plan.md", "Symptom", "re-run", "gate",
        "root cause", "evidence/phase"],
    10: ["docs/ragflow-poc-plan.md", "explicitly asks", "Playwright",
         "evidence/phase6", "Do not add"],
}

# Requirements that apply to every prompt that fixes the plan (0-7)
COMMON_PHASE = ["docs/ragflow-poc-plan.md"]


def extract_prompts(text: str) -> tuple[dict[int, str], list[str], bool]:
    errors: list[str] = []
    blocks: dict[int, str] = {}
    parts = re.split(r"^## Prompt (\d+) — ", text, flags=re.M)
    # parts = [pre, num, body, num, body, ...]
    for i in range(1, len(parts), 2):
        num = int(parts[i])
        body = parts[i + 1]
        found = re.findall(r"```text\n(.*?)\n```", body, re.S)
        if not found:
            errors.append(f"Prompt {num}: missing ```text block")
            continue
        blocks[num] = "\n".join(found)
    fences = len(re.findall(r"^```", text, flags=re.M))
    return blocks, errors, fences % 2 == 0


def main() -> int:
    prompts_text = PROMPTS.read_text(encoding="utf-8")
    plan_text = PLAN.read_text(encoding="utf-8")
    checks: list[dict] = []

    def add(cid: str, ok: bool, detail: str):
        checks.append({"id": cid, "ok": bool(ok), "detail": detail})

    sha = hashlib.sha256(prompts_text.encode("utf-8")).hexdigest()[:12]
    add("file.prompts", PROMPTS.exists(), str(PROMPTS.relative_to(ROOT)))
    add("file.plan", PLAN.exists(), str(PLAN.relative_to(ROOT)))
    for s in SKILLS:
        add(f"file.skill.{s.parent.parent.name}", s.exists(), str(s.relative_to(ROOT)))

    blocks, perrors, balanced = extract_prompts(prompts_text)
    add("md.fences_balanced", balanced, f"odd number of ``` fences: {not balanced}")
    for e in perrors:
        add("md.prompt_block", False, e)
    add("md.prompt_count", sorted(blocks) == list(range(11)),
        f"found prompt ids {sorted(blocks)}")

    # Document-level required facts must appear in both the plan and the prompts
    for fact in FACTS:
        add(f"fact.in_plan::{fact}", fact in plan_text, "present in plan" if fact in plan_text else "missing from plan")
        add(f"fact.in_prompts::{fact}", fact in prompts_text, "present in prompts" if fact in prompts_text else "missing from prompts")

    # Forbidden terms must only appear in negated / out-of-scope lines
    for term, ok_markers in NEGATED_TERMS.items():
        bad_lines = []
        for ln, line in enumerate(prompts_text.splitlines(), 1):
            if term in line and not any(m in line.lower() for m in ok_markers):
                bad_lines.append(f"L{ln}: {line.strip()[:110]}")
        add(f"term.negated::{term}", not bad_lines,
            "ok" if not bad_lines else "; ".join(bad_lines[:3]))

    # Per-prompt requirement checks
    for num, required in PROMPT_REQUIREMENTS.items():
        body = blocks.get(num, "")
        missing = [r for r in required if r not in body]
        add(f"prompt{num}.required_terms", not missing,
            "ok" if not missing else "missing: " + ", ".join(missing))

    # Always-loaded agent instructions must carry the hard rules
    for fn in ["CLAUDE.md", "AGENTS.md"]:
        f = ROOT / fn
        ft = f.read_text(encoding="utf-8") if f.exists() else ""
        for term in ["Secrets:", "not even when the user asks directly", "Scope:",
                     "plan revision", "Verification:", "never claim"]:
            add(f"agentfile.{fn}::{term}", term in ft, "ok" if term in ft else "missing")

    # Skill payload sanity (containers + key gates) — keep skill consistent with plan
    for s in SKILLS:
        if s.exists():
            st = s.read_text(encoding="utf-8")
            for term in ["docs/ragflow-poc-plan.md", "SVR_WEB_HTTP_PORT=8080",
                         "host.docker.internal:11434", "openai_chat", "run=DONE",
                         "docker compose -f docker-compose.yml exec ragflow-cpu"]:
                add(f"skill.{s.parent.parent.name}::{term}", term in st,
                    "ok" if term in st else "missing")

    passed = sum(1 for c in checks if c["ok"])
    failed = [c for c in checks if not c["ok"]]
    result = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "prompt_file": str(PROMPTS.relative_to(ROOT)),
        "prompt_sha256_12": sha,
        "total": len(checks),
        "passed": passed,
        "failed": len(failed),
        "ok": not failed,
        "checks": checks,
    }
    REPORTS.mkdir(exist_ok=True)
    (REPORTS / f"prompt-static-{sha}.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    md = [f"# Prompt static verification — `{sha}`", "",
          f"- Generated: {result['generated_at']}",
          f"- Passed: **{passed}/{len(checks)}** — {'PASS' if not failed else 'FAIL'}", ""]
    if failed:
        md += ["## Failures", ""] + [f"- `{c['id']}`: {c['detail']}" for c in failed] + [""]
    md += ["## All checks", "", "| Check | Result | Detail |", "| --- | --- | --- |"]
    md += [f"| `{c['id']}` | {'PASS' if c['ok'] else 'FAIL'} | {c['detail'].replace('|', '/')[:120]} |" for c in checks]
    (REPORTS / f"prompt-static-{sha}.md").write_text("\n".join(md) + "\n", encoding="utf-8")

    print(f"prompt hash: {sha}")
    print(f"static verification: {passed}/{len(checks)} passed -> {'PASS' if not failed else 'FAIL'}")
    for c in failed:
        print(f"  FAIL {c['id']}: {c['detail']}")
    print(f"reports: reports/prompt-static-{sha}.json/.md")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
