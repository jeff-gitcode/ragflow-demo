#!/usr/bin/env python3
"""Publish an e2e-inc/e2e live user-journey video and report into evidence/.

Usage: python3 scripts/publish_e2e_video.py
"""
from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RUN_ID_FILE = ROOT / ".e2e" / "poc-run-id.txt"
E2E_RESULTS = ROOT / ".e2e" / "results"
E2E_REPORT = ROOT / "evidence" / "e2e-report.html"


def load_publisher():
    path = ROOT / "e2e" / "scripts" / "publish_evidence.py"
    spec = importlib.util.spec_from_file_location("playwright_publisher", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main() -> int:
    if not RUN_ID_FILE.is_file():
        print("missing .e2e/poc-run-id.txt; run npx e2e run first", file=sys.stderr)
        return 1
    run_id = RUN_ID_FILE.read_text(encoding="utf-8").strip()
    evidence = ROOT / "evidence" / "phase6" / run_id
    if not evidence.is_dir():
        print(f"missing evidence directory {evidence}", file=sys.stderr)
        return 1

    videos = sorted(E2E_RESULTS.rglob("video*.webm")) if E2E_RESULTS.is_dir() else []
    if not videos:
        print("no e2e video.webm found under .e2e/results", file=sys.stderr)
        return 1
    video = max(videos, key=lambda p: p.stat().st_mtime)
    out_dir = evidence / "e2e-artifacts"
    out_dir.mkdir(parents=True, exist_ok=True)
    silent_video = out_dir / "video-silent.webm"
    shutil.copy2(video, silent_video)
    narrated_video = out_dir / "video.webm"
    srt_path = out_dir / "narration.srt"
    subprocess.run(
        [
            sys.executable,
            str(ROOT / "scripts" / "narrate_video.py"),
            str(silent_video),
            "--output-video",
            str(narrated_video),
            "--srt",
            str(srt_path),
            "--timeline",
            str(evidence / "journey-timeline.json"),
        ],
        check=True,
    )
    if E2E_REPORT.is_file():
        shutil.copy2(E2E_REPORT, out_dir / "report.html")

    publisher = load_publisher()
    findings = publisher.scan_path(evidence, publisher.known_secrets())
    images = [
        p.relative_to(ROOT).as_posix()
        for p in evidence.rglob("*")
        if p.is_file() and p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
    ]
    if images:
        print("screenshot/image files found in evidence:", file=sys.stderr)
        for item in images[:20]:
            print("  " + item, file=sys.stderr)
        return 1
    if findings:
        print("SECRET SCAN FAILED; remove/move evidence and fix:", file=sys.stderr)
        for finding in findings[:20]:
            print("  " + finding, file=sys.stderr)
        return 1

    summary = json.loads((evidence / "run-summary.json").read_text(encoding="utf-8"))
    lines = [
        f"# Phase 6 e2e-inc/e2e Live User-Journey Evidence — {run_id}",
        "",
        "Runner: `npx e2e run` (agent mode, OpenCode Console; Playwright/Allure retained as fallback)",
        "",
        f"- Run ID: `{run_id}`",
        f"- Langfuse trace: `{summary.get('langfuse_trace_id', '')}`",
        "- Narrated video: `e2e-artifacts/video.webm` (live UI + component UIs/consoles + live endpoint pages with burned-in subtitles and neural TTS voiceover; zero CLI/terminal footage, no screenshots)",
        "- Silent source: `e2e-artifacts/video-silent.webm`; subtitles: `e2e-artifacts/narration.srt`",
        "- HTML report: `e2e-artifacts/report.html`",
        "- API JSON: `api/*.json`",
        "- Summary: `run-summary.json`",
        "",
        "Secret scan: 0 leaks. Image/screenshot files: 0.",
        "",
    ]
    (evidence / "README.md").write_text("\n".join(lines), encoding="utf-8")
    print(f"published e2e evidence/phase6/{run_id} (secret scan: 0 leaks, images: 0)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
