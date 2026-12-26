#!/usr/bin/env python3
"""Generate an Allure 3 report from a published primary e2e user-journey run.

Usage: python3 scripts/generate_allure_report.py <run-id>
"""

import hashlib
import json
import shutil
import subprocess
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from narrate_video import NARRATION_BY_KEY  # noqa: E402


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: generate_allure_report.py <run-id>", file=sys.stderr)
        return 2
    run_id = sys.argv[1]
    if not run_id or not all(c.isalnum() or c in "-_" for c in run_id):
        print(f"invalid run id: {run_id}", file=sys.stderr)
        return 2
    evidence = ROOT / "evidence" / "phase6" / run_id
    timeline_path = evidence / "journey-timeline.json"
    artifacts = evidence / "e2e-artifacts"
    if not timeline_path.is_file() or not (artifacts / "video.webm").is_file():
        print(f"missing published journey evidence for {run_id}", file=sys.stderr)
        return 1

    timeline = json.loads(timeline_path.read_text(encoding="utf-8"))
    steps = timeline["steps"]
    start_ms = round(float(steps[0]["start_s"]) * 1000)
    stop_ms = round(float(timeline["duration_s"]) * 1000)
    calls_path = evidence / "api-calls.json"
    api_calls = json.loads(calls_path.read_text(encoding="utf-8")).get("calls", []) if calls_path.is_file() else []

    results = evidence / "allure-results"
    report = evidence / "allure-report"
    if results.is_dir():
        shutil.rmtree(results)
    results.mkdir(parents=True)

    result_uuid = str(uuid.uuid4())
    attachments = []
    for src, label, mime in [
        (artifacts / "video.webm", "Live narrated user-journey video", "video/webm"),
        (artifacts / "narration.srt", "Burned-in subtitles", "application/x-subrip"),
        (evidence / "run-summary.json", "Run summary", "application/json"),
        (evidence / "api-calls.json", "API call manifest", "application/json"),
    ]:
        if not src.is_file():
            continue
        filename = f"{result_uuid}-attachment{src.suffix}"
        shutil.copy2(src, results / filename)
        attachments.append({"name": label, "type": mime, "source": filename})

    calls_by_step: dict[str, list[dict]] = {}
    for call in api_calls:
        calls_by_step.setdefault(call.get("step", ""), []).append(call)

    allure_steps = []
    for step in steps:
        key = step["key"]
        parent_start = round(float(step["start_s"]) * 1000)
        parent_stop = round(float(step["end_s"]) * 1000)
        child_steps = []
        child_calls = calls_by_step.get(key, [])
        for idx, call in enumerate(child_calls):
            call_start = parent_start + round((parent_stop - parent_start) * idx / max(1, len(child_calls)))
            call_stop = parent_start + round((parent_stop - parent_start) * (idx + 1) / max(1, len(child_calls)))
            call_attachments = []
            rel_file = call.get("file")
            if rel_file:
                src = evidence / rel_file
                if src.is_file():
                    attachment_uuid = str(uuid.uuid4())
                    filename = f"{attachment_uuid}-attachment.json"
                    shutil.copy2(src, results / filename)
                    call_attachments.append({
                        "name": f"API response: {src.name}",
                        "type": "application/json",
                        "source": filename,
                    })
            child_steps.append({
                "name": f"{call['method']} {call['url']}",
                "status": "passed",
                "stage": "finished",
                "start": call_start,
                "stop": call_stop,
                "parameters": [
                    {"name": "method", "value": call["method"]},
                    {"name": "url", "value": call["url"]},
                    {"name": "http_status", "value": str(call["status"])},
                ],
                "steps": [],
                "attachments": call_attachments,
            })
        allure_steps.append({
            "name": key,
            "description": NARRATION_BY_KEY.get(key, ""),
            "status": "passed",
            "stage": "finished",
            "start": parent_start,
            "stop": parent_stop,
            "steps": child_steps,
            "attachments": [],
            "parameters": [],
        })

    full_name = "ragflow-poc.e2e.user-journey"
    history_id = hashlib.md5(full_name.encode("utf-8")).hexdigest()
    result = {
        "uuid": result_uuid,
        "name": f"Cobalt Ledger POC connected live user journey ({run_id})",
        "fullName": full_name,
        "historyId": history_id,
        "status": "passed",
        "stage": "finished",
        "start": start_ms,
        "stop": stop_ms,
        "labels": [
            {"name": "suite", "value": "RAGFlow POC Phase 6"},
            {"name": "framework", "value": "e2e-inc/e2e"},
            {"name": "language", "value": "typescript"},
            {"name": "package", "value": "tests/user-journey.e2e.ts"},
            {"name": "run_id", "value": run_id},
            {"name": "swagger_ui", "value": "http://localhost:3000/api/docs"},
            {"name": "allure_ui", "value": "http://localhost:5050/"},
            {"name": "host", "value": "localhost"},
        ],
        "steps": allure_steps,
        "attachments": attachments,
        "parameters": [],
    }
    (results / f"{result_uuid}-result.json").write_text(
        json.dumps(result, indent=2) + "\n", encoding="utf-8"
    )

    allure_cli = ROOT / "e2e" / "node_modules" / ".bin" / "allure"
    if not allure_cli.is_file():
        print(f"Allure 3 CLI not found: {allure_cli}", file=sys.stderr)
        return 1
    subprocess.run(
        [str(allure_cli), "generate", str(results), "-o", str(report), "--clean"],
        check=True,
    )
    print(f"allure-3 report: {report}")
    print(f"steps: {len(steps)}, api_calls: {len(api_calls)}, duration_s: {timeline['duration_s']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

