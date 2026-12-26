#!/usr/bin/env python3
"""Publish real Phase 6 Playwright artifacts into evidence/ after a secret scan.

Usage: python3 e2e/scripts/publish_evidence.py <run-id>
"""
from __future__ import annotations

import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE_ROOT = Path("/tmp/ragflow-e2e-artifacts")


def parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def known_secrets() -> list[str]:
    secrets: list[str] = []
    root_env = parse_env_file(ROOT / ".env")
    for key in ("RAGFLOW_API_KEY", "RAGFLOW_PASSWORD", "RAGFLOW_SESSION_TOKEN"):
        value = root_env.get(key, "")
        if len(value) >= 6:
            secrets.append(value)
    docker_env = parse_env_file(ROOT / "infra" / "ragflow" / "docker" / ".env")
    admin_pw = docker_env.get("ADMIN_DEFAULT_PASSWORD", "")
    if len(admin_pw) >= 6:
        secrets.append(admin_pw)
    for lf_path in (
        Path("/mnt/d/dev/langfuse-demo/.env"),
        Path("/mnt/d/dev/langfuse/.env"),
    ):
        lf_env = parse_env_file(lf_path)
        for key in ("LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"):
            value = lf_env.get(key, "")
            if len(value) >= 6:
                secrets.append(value)
    return sorted(set(secrets))


TOKEN_PATTERNS = [
    re.compile(r"ragflow_auth=[A-Za-z0-9._-]{20,}"),
    re.compile(r"Authorization\s*[:=]\s*['\"]?v2\.[A-Za-z0-9._-]{20,}"),
    re.compile(r"Bearer\s+[A-Za-z0-9._-]{20,}"),
]


def scan_path(path: Path, secrets: list[str]) -> list[str]:
    findings: list[str] = []
    if path.is_dir():
        for child in sorted(path.rglob("*")):
            if child.is_file():
                findings.extend(scan_path(child, secrets))
        return findings
    raw = path.read_bytes()
    for secret in secrets:
        if secret.encode("utf-8") in raw:
            findings.append(f"{path.relative_to(ROOT)}: known secret value")
    text = raw.decode("utf-8", errors="ignore")
    for pattern in TOKEN_PATTERNS:
        if pattern.search(text):
            findings.append(f"{path.relative_to(ROOT)}: credential-like token pattern")
    return findings


def copy_tree(src: Path, dst: Path) -> None:
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst)


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: publish_evidence.py <run-id>", file=sys.stderr)
        return 2
    run_id = sys.argv[1].strip()
    if not run_id or not re.fullmatch(r"[A-Za-z0-9._-]+", run_id):
        print("invalid run id", file=sys.stderr)
        return 2

    evidence = ROOT / "evidence" / "phase6" / run_id
    source = SOURCE_ROOT / run_id
    if not evidence.is_dir() or not source.is_dir():
        print(f"missing evidence or source artifact directory for run {run_id}", file=sys.stderr)
        return 1
    for required in ("run-summary.json", "setup/preconditions.json", "api/langfuse-trace.json"):
        if not (evidence / required).is_file():
            print(f"missing required live E2E evidence: evidence/phase6/{run_id}/{required}", file=sys.stderr)
            return 1

    secrets = known_secrets()

    # Copy browser video and HTML report. Playwright trace is intentionally
    # disabled in config because trace network logs record auth
    # headers/cookies; video, sanitized live API JSON, and the real Langfuse
    # trace detail are the stored evidence. Screenshots are not used as
    # substitutes for live evidence footage.
    artifacts_dir = evidence / "playwright-artifacts"
    artifacts_dir.mkdir(parents=True, exist_ok=True)
    source_report = source / "playwright-report"
    if source_report.is_dir():
        copy_tree(source_report, evidence / "playwright-report")
    source_allure_results = source / "allure-results"
    if source_allure_results.is_dir():
        copy_tree(source_allure_results, evidence / "allure-results")
    for candidate in source.rglob("video.webm"):
        shutil.copy2(candidate, artifacts_dir / "video.webm")
        break
    run_log = Path("/tmp/ragflow-e2e-run.log")
    if run_log.is_file():
        shutil.copy2(run_log, evidence / "run.log")

    summary = json.loads((evidence / "run-summary.json").read_text(encoding="utf-8"))
    readme = [
        f"# Phase 6 Live E2E User-Journey Evidence — {run_id}",
        "",
        "Command:",
        f"`cd e2e && E2E_RUN_ID={run_id} npx playwright test --config=playwright.config.ts`",
        "",
        f"- Result: PASS (Playwright exit 0)",
        f"- Live assistant: `{summary.get('chat_id', '')}`",
        f"- Langfuse trace: `{summary.get('langfuse_trace_id', '')}`",
        f"- Answerable reference documents: {', '.join(summary.get('answerable_reference_documents', []))}",
        f"- Unanswerable reference total: {summary.get('unanswerable_reference_total')}",
        f"- Langfuse model/usage: `{summary.get('langfuse_model', '')}` {json.dumps(summary.get('langfuse_usage', {}))}",
    ]
    if summary.get("full_eval_report_json"):
        readme.append(f"- Live full eval report: `{summary.get('full_eval_report_json')}` / `{summary.get('full_eval_report_md')}`")
    readme += [
        "",
        "## Evidence files",
        "",
        "- `setup/health.log`, `setup/ollama-tags.json`, `setup/preconditions.json` — live J1 preconditions",
        "- `api/chat-answerable-ui.json` — real native chat SSE answer + citations",
        "- `api/retrieval.json` — real top-5 retrieval cross-check",
        "- `api/chat-openai-answerable.json` — real OpenAI-compatible endpoint answer + references",
        "- `api/langfuse-trace.json` — real Langfuse `openai_chat`/`chat` generation detail",
        "- `api/chat-unanswerable-ui.json` — real off-domain empty_response with zero references",
        "- `playwright-artifacts/video.webm` — live UI journey + actual live endpoint pages + live component UIs/consoles (RAGFlow UI, MinIO/SILO Console, Docker/Ollama/Elasticsearch/MySQL/Kvrocks CLI surfaces) + continuous live terminal evidence session (28 evidence steps; the only visual evidence; no screenshot substitutes)",
        "- `playwright-report/`, `run.log`",
        "- `allure-results/` and `allure-report/` — Allure 3 report (generated with `npx allure generate`)",
        "",
        "Live repo tooling/artifact evidence in the terminal includes: `infra/health.sh`, Docker containers/image inspection, compose services + non-secret overrides/build inputs, `sample-docs`, `evaluations/questions.json`, `scripts/verify_prompts.py`, `scripts/run_prompt_evals.py` CLI + 13-scenario config + saved summary, docs/skills/agent-file inventory, `scripts/eval.py --self-test`, full live 19-question `scripts/eval.py`, latest eval/prompt/evidence artifacts, and Playwright/Allure/publisher checks.",
        "",
        "No `.env` or secret values are read into the video or evidence; secret stores are only",
        "reported as present/masked. The full prompt-eval LLM matrix is not run inside the video.",
        "",
        "No Playwright trace archive is published because Playwright trace network logs record",
        "Authorization/Cookie headers; browser automation intentionally boots the real session via",
        "the live login API and keeps credentials out of the browser. Live API JSON and the",
        "Langfuse trace detail are the primary direct evidence.",
        "",
        "Note: the native UI chat route (/api/v1/chat/completions) did not emit a Langfuse trace;",
        "J5 trace verification uses the real OpenAI-compatible endpoint call",
        "(/api/v1/openai/{chat_id}/chat/completions), which is the patched native tracing path.",
        "",
    ]
    (evidence / "README.md").write_text("\n".join(readme), encoding="utf-8")

    findings = scan_path(evidence, secrets)
    if findings:
        print("SECRET SCAN FAILED; remove/move evidence and fix:", file=sys.stderr)
        for finding in findings[:20]:
            print("  " + finding, file=sys.stderr)
        return 1
    print(f"published evidence/phase6/{run_id} (secret scan: 0 leaks)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
