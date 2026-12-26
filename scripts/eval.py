#!/usr/bin/env python3
"""Evaluate the Cobalt Ledger RAGFlow POC against evaluations/questions.json.

Calls POST /api/v1/retrieval (top-k 5) and
POST /api/v1/openai/{chat_id}/chat/completions (stream=false, extra_body.reference=true)
for every question, then writes reports/eval-<timestamp>.json and .md.

Configuration is read from environment variables, falling back to the
gitignored .env at the repository root:
  RAGFLOW_API_BASE / RAGFLOW_BASE_URL, RAGFLOW_API_KEY,
  RAGFLOW_DATASET_ID, RAGFLOW_CHAT_ID, RAGFLOW_CHAT_MODEL
Never prints or writes the API key.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
QUESTIONS_PATH = ROOT / "evaluations" / "questions.json"
REPORTS_DIR = ROOT / "reports"

DEFAULT_CHAT_MODEL = "openbmb/minicpm5-2b@Ollama"
REFUSAL_MARKERS = [
    "i don't know",
    "i do not know",
    "not found",
    "insufficient evidence",
    "insufficient information",
    "cannot answer",
    "can't answer",
    "no information",
    "does not contain",
    "doesn't contain",
    "not mentioned",
    "unable to answer",
    "no relevant content",
    "don't have enough information",
    "do not have enough information",
    "not enough information",
    "cannot find",
    "couldn't find",
    "don't have information",
    "do not have information",
    "don't have that information",
    "do not have that information",
    "don't have any information",
    "don't have this information",
    "do not have this information",
    "none of these sources",
    "doesn't mention",
    "does not mention",
    "doesn't include",
    "does not include",
    "doesn't say",
    "does not say",
    "didn't mention",
    "did not mention",
    "no specific document",
    "there's no",
    "there is no",
    "does not provide",
    "doesn't provide",
]


def load_dotenv(path: Path = ROOT / ".env") -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def get_config(overrides: dict | None = None) -> dict[str, str]:
    dotenv = load_dotenv()
    overrides = overrides or {}

    def pick(*names: str, default: str = "") -> str:
        for name in names:
            if overrides.get(name):
                return str(overrides[name])
            if os.environ.get(name):
                return os.environ[name]
            if dotenv.get(name):
                return dotenv[name]
        return default

    cfg = {
        "base_url": pick("RAGFLOW_API_BASE", "RAGFLOW_BASE_URL", default="http://localhost:8080").rstrip("/"),
        "api_key": pick("RAGFLOW_API_KEY"),
        "dataset_id": pick("RAGFLOW_DATASET_ID"),
        "chat_id": pick("RAGFLOW_CHAT_ID"),
        "chat_model": pick("RAGFLOW_CHAT_MODEL", default=DEFAULT_CHAT_MODEL),
    }
    missing = [k for k in ("api_key", "dataset_id", "chat_id") if not cfg[k]]
    if missing:
        raise RuntimeError("missing config: " + ", ".join(f"RAGFLOW_{m.upper()}" for m in missing))
    return cfg


def load_questions(path: Path = QUESTIONS_PATH) -> list[dict]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, dict):
        data = data.get("questions", data.get("items", []))
    if not isinstance(data, list) or not data:
        raise RuntimeError(f"no questions found in {path}")
    for i, item in enumerate(data):
        for key in ("id", "question", "answerable", "expected_documents"):
            if key not in item:
                raise RuntimeError(f"question #{i} missing {key}")
    return data


def chunk_document_name(chunk: dict) -> str:
    for key in ("document_name", "docnm_kwd", "doc_name", "document_keyword"):
        value = chunk.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    nested = chunk.get("document")
    if isinstance(nested, dict):
        for key in ("name", "document_name", "docnm_kwd"):
            value = nested.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return ""


def extract_retrieval_chunks(payload: dict) -> list[dict]:
    data = payload.get("data")
    if isinstance(data, dict):
        chunks = data.get("chunks")
        if isinstance(chunks, list):
            return [c for c in chunks if isinstance(c, dict)]
    if isinstance(data, list):
        return [c for c in data if isinstance(c, dict)]
    return []


def extract_chat_message(payload: dict) -> tuple[str, list[dict]]:
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        return "", []
    choice = choices[0] if isinstance(choices[0], dict) else {}
    message = choice.get("message")
    if not isinstance(message, dict):
        return "", []
    answer = message.get("content", "")
    if not isinstance(answer, str):
        answer = str(answer or "")
    refs = message.get("reference")
    if refs is None:
        refs = message.get("references")
    if refs is None:
        refs = payload.get("reference")
    if not isinstance(refs, list):
        refs = []
    return answer, [r for r in refs if isinstance(r, dict)]


def refusal_detected(answer: str) -> bool:
    low = answer.lower()
    return any(marker in low for marker in REFUSAL_MARKERS)


def expected_facts_found(answer: str, facts: list[str]) -> list[str]:
    low = answer.lower()
    return [f for f in facts if f.lower() in low]


def best_rank(doc_names: list[str], expected: list[str]) -> int | None:
    expected_set = {d.lower() for d in expected}
    for idx, name in enumerate(doc_names, start=1):
        if name.lower() in expected_set:
            return idx
    return None


def percentile_ms(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    k = (len(ordered) - 1) * pct / 100.0
    lo = int(k)
    hi = min(lo + 1, len(ordered) - 1)
    return round(ordered[lo] + (ordered[hi] - ordered[lo]) * (k - lo), 1)


def reference_summary(refs: list[dict]) -> list[dict]:
    out = []
    for ref in refs:
        out.append({
            "document_id": ref.get("document_id") or ref.get("doc_id") or "",
            "document_name": ref.get("document_name") or chunk_document_name(ref),
            "similarity": ref.get("similarity"),
            "term_similarity": ref.get("term_similarity"),
            "vector_similarity": ref.get("vector_similarity"),
        })
    return out


def call_retrieval(session: requests.Session, cfg: dict, question: str) -> tuple[list[dict], float, dict]:
    payload = {
        "question": question,
        "dataset_ids": [cfg["dataset_id"]],
        "knn_top_k": 5,
        "similarity_threshold": 0.2,
        "keywords_similarity_weight": 0.7,
        "rerank_id": "",
    }
    t0 = time.perf_counter()
    resp = session.post(f"{cfg['base_url']}/api/v1/retrieval", json=payload, timeout=60)
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
    resp.raise_for_status()
    data = resp.json()
    if data.get("code") not in (0, None):
        raise RuntimeError(f"retrieval failed: {data.get('code')} {data.get('message')}")
    return extract_retrieval_chunks(data)[:5], elapsed_ms, data


def call_chat(session: requests.Session, cfg: dict, question: str) -> tuple[str, list[dict], float, dict]:
    payload = {
        "model": cfg["chat_model"],
        "messages": [{"role": "user", "content": question}],
        "stream": False,
        "extra_body": {"reference": True},
    }
    t0 = time.perf_counter()
    resp = session.post(f"{cfg['base_url']}/api/v1/openai/{cfg['chat_id']}/chat/completions",
                        json=payload, timeout=180)
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
    resp.raise_for_status()
    data = resp.json()
    if isinstance(data, dict) and data.get("code") not in (0, None) and "choices" not in data:
        raise RuntimeError(f"chat failed: {data.get('code')} {data.get('message')}")
    answer, refs = extract_chat_message(data)
    return answer, refs, elapsed_ms, data


def evaluate(cfg: dict, questions: list[dict], progress=print) -> dict:
    session = requests.Session()
    session.headers.update({"Authorization": cfg["api_key"]})
    per_question: list[dict] = []
    retrieval_latencies: list[float] = []
    chat_latencies: list[float] = []

    for q in questions:
        qid = q["id"]
        question = q["question"]
        answerable = bool(q["answerable"])
        expected_docs = [d for d in q.get("expected_documents", []) if isinstance(d, str)]
        expected_facts = [f for f in q.get("expected_facts", []) if isinstance(f, str)]

        error = None
        try:
            chunks, ret_ms, _ = call_retrieval(session, cfg, question)
            retrieval_latencies.append(ret_ms)
            chunk_docs = [chunk_document_name(c) for c in chunks]
            rank = best_rank(chunk_docs, expected_docs) if answerable and expected_docs else None
            hit_at_5 = bool(rank is not None and rank <= 5)
            mrr = (1.0 / rank) if rank else 0.0

            answer, refs, chat_ms, _ = call_chat(session, cfg, question)
            chat_latencies.append(chat_ms)
            ref_summary = reference_summary(refs)
            ref_names = [r["document_name"] for r in ref_summary if r["document_name"]]
            ref_ids = [r["document_id"] for r in ref_summary if r["document_id"]]

            if answerable:
                citation_valid = any(name.lower() in {d.lower() for d in expected_docs} for name in ref_names)
                refusal_handled = None
                refusal_text = None
            else:
                citation_valid = None
                refusal_text = refusal_detected(answer)
                no_citations = len(ref_summary) == 0
                refusal_handled = refusal_text and no_citations

            facts_found = expected_facts_found(answer, expected_facts) if answerable else []

            row = {
                "id": qid,
                "question": question,
                "answerable": answerable,
                "expected_documents": expected_docs,
                "expected_facts": expected_facts,
                "retrieval": {
                    "top_k": 5,
                    "latency_ms": ret_ms,
                    "chunk_count": len(chunks),
                    "chunks": [
                        {
                            "document_name": chunk_document_name(c),
                            "similarity": c.get("similarity"),
                            "term_similarity": c.get("term_similarity"),
                            "vector_similarity": c.get("vector_similarity"),
                        }
                        for c in chunks
                    ],
                    "rank_of_first_expected_document": rank,
                    "hit_at_5": hit_at_5 if answerable else None,
                    "reciprocal_rank": mrr if answerable else None,
                },
                "chat": {
                    "latency_ms": chat_ms,
                    "answer": answer,
                    "reference_count": len(ref_summary),
                    "references": ref_summary,
                    "citation_document_names": ref_names,
                    "citation_document_ids": ref_ids,
                    "citation_valid": citation_valid,
                    "refusal_handled": refusal_handled,
                    "refusal_text_detected": refusal_text,
                    "expected_facts_found": facts_found,
                },
                "error": error,
            }
        except Exception as exc:  # keep going so the report lists failures per question
            error = f"{type(exc).__name__}: {exc}"
            row = {
                "id": qid,
                "question": question,
                "answerable": answerable,
                "expected_documents": expected_docs,
                "expected_facts": expected_facts,
                "retrieval": None,
                "chat": None,
                "error": error,
            }
        per_question.append(row)
        progress(f"[{len(per_question)}/{len(questions)}] {qid}: "
                 + ("ERROR " + error if error else
                    f"hit5={row['retrieval']['hit_at_5']} "
                    f"citation_valid={row['chat']['citation_valid']} "
                    f"refusal={row['chat']['refusal_handled']} "
                    f"chat_ms={row['chat']['latency_ms']}"))

    answerable_rows = [r for r in per_question if r["answerable"]]
    unanswerable_rows = [r for r in per_question if not r["answerable"]]

    def ratio(rows: list[dict], path) -> float:
        if not rows:
            return 0.0
        return round(sum(1 for r in rows if path(r)) / len(rows), 4)

    def ok_retrieval_hit(r: dict) -> bool:
        return bool(r.get("retrieval") and r["retrieval"].get("hit_at_5"))

    def mrr_value(r: dict) -> float:
        if r.get("retrieval") and r["retrieval"].get("reciprocal_rank") is not None:
            return float(r["retrieval"]["reciprocal_rank"])
        return 0.0

    def ok_citation(r: dict) -> bool:
        return bool(r.get("chat") and r["chat"].get("citation_valid"))

    def ok_refusal(r: dict) -> bool:
        return bool(r.get("chat") and r["chat"].get("refusal_handled"))

    def ok_refusal_text(r: dict) -> bool:
        return bool(r.get("chat") and r["chat"].get("refusal_text_detected"))

    facts_total = sum(len(r.get("expected_facts") or []) for r in answerable_rows)
    facts_found = sum(len((r.get("chat") or {}).get("expected_facts_found") or []) for r in answerable_rows)

    summary = {
        "total_questions": len(per_question),
        "answerable_questions": len(answerable_rows),
        "unanswerable_questions": len(unanswerable_rows),
        "retrieval_hit_at_5": ratio(answerable_rows, ok_retrieval_hit),
        "mrr": round(sum(mrr_value(r) for r in answerable_rows) / len(answerable_rows), 4) if answerable_rows else 0.0,
        "citation_validity": ratio(answerable_rows, ok_citation),
        "refusal_accuracy": ratio(unanswerable_rows, ok_refusal),
        "refusal_text_rate": ratio(unanswerable_rows, ok_refusal_text),
        "expected_facts_coverage": round(facts_found / facts_total, 4) if facts_total else None,
        "errors": sum(1 for r in per_question if r.get("error")),
        "latency_ms": {
            "chat_p50": percentile_ms(chat_latencies, 50),
            "chat_p95": percentile_ms(chat_latencies, 95),
            "retrieval_p50": percentile_ms(retrieval_latencies, 50),
            "retrieval_p95": percentile_ms(retrieval_latencies, 95),
            "chat_mean": round(statistics.mean(chat_latencies), 1) if chat_latencies else None,
        },
    }
    return {
        "timestamp": datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ"),
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "dataset_id": cfg["dataset_id"],
        "chat_id": cfg["chat_id"],
        "chat_model": cfg["chat_model"],
        "retrieval_top_k": 5,
        "summary": summary,
        "per_question": per_question,
    }


def write_reports(report: dict, reports_dir: Path = REPORTS_DIR) -> tuple[Path, Path]:
    reports_dir.mkdir(parents=True, exist_ok=True)
    ts = report["timestamp"]
    json_path = reports_dir / f"eval-{ts}.json"
    md_path = reports_dir / f"eval-{ts}.md"
    json_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    s = report["summary"]
    lat = s["latency_ms"]
    lines = [
        f"# RAGFlow POC evaluation — {ts}",
        "",
        f"- Dataset: `{report['dataset_id']}`",
        f"- Chat: `{report['chat_id']}` using `{report['chat_model']}`",
        f"- Questions: {s['total_questions']} ({s['answerable_questions']} answerable, {s['unanswerable_questions']} unanswerable)",
        "",
        "## Summary",
        "",
        "| Metric | Value | Target |",
        "| --- | --- | --- |",
        f"| Document hit@5 | {s['retrieval_hit_at_5']:.2%} | >= 90% |",
        f"| MRR | {s['mrr']:.4f} | — |",
        f"| Citation validity | {s['citation_validity']:.2%} | >= 90% |",
        f"| Refusal accuracy (refusal + zero citations) | {s['refusal_accuracy']:.2%} | 100% |",
        f"| Refusal text rate | {s['refusal_text_rate']:.2%} | 100% |",
        f"| Expected-facts coverage | {s['expected_facts_coverage']:.2%} | — |" if s["expected_facts_coverage"] is not None else "| Expected-facts coverage | n/a | — |",
        f"| Chat latency p50 / p95 | {lat['chat_p50']} ms / {lat['chat_p95']} ms | — |",
        f"| Retrieval latency p50 / p95 | {lat['retrieval_p50']} ms / {lat['retrieval_p95']} ms | — |",
        f"| Errors | {s['errors']} | 0 |",
        "",
        "## Per question",
        "",
        "| ID | Answerable | Hit@5 | Rank | Citation valid | Refusal handled | Chat ms | References |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for row in report["per_question"]:
        ret = row.get("retrieval") or {}
        chat = row.get("chat") or {}
        refs = ", ".join(chat.get("citation_document_names") or []) or "—"
        lines.append(
            f"| {row['id']} | {'yes' if row['answerable'] else 'no'} | "
            f"{ret.get('hit_at_5')} | {ret.get('rank_of_first_expected_document')} | "
            f"{chat.get('citation_valid')} | {chat.get('refusal_handled')} | "
            f"{chat.get('latency_ms')} | {refs} |"
        )
        if row.get("error"):
            lines.append(f"|  |  |  |  |  |  |  | ERROR: {row['error']} |")
    md_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return json_path, md_path


def self_test() -> None:
    assert best_rank(["a.md", "b.md"], ["B.md", "a.md"]) == 1
    assert best_rank(["x.md", "b.md"], ["a.md", "B.md"]) == 2
    assert best_rank(["x.md"], ["a.md"]) is None
    assert refusal_detected("I don't know based on the uploaded documents.")
    assert not refusal_detected("The access token expires after 15 minutes.")
    assert expected_facts_found("RS256 and 15 minutes", ["15 minutes", "RS256", "JWT"]) == ["15 minutes", "RS256"]
    assert percentile_ms([10, 20, 30, 40], 50) == 25.0
    print("self-test: PASS")


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate the RAGFlow POC")
    parser.add_argument("--base-url")
    parser.add_argument("--chat-model")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return 0

    overrides = {k: v for k, v in {"RAGFLOW_API_BASE": args.base_url, "RAGFLOW_CHAT_MODEL": args.chat_model}.items() if v}
    cfg = get_config(overrides)
    questions = load_questions()
    report = evaluate(cfg, questions)
    json_path, md_path = write_reports(report)
    s = report["summary"]
    print(f"hit@5={s['retrieval_hit_at_5']} mrr={s['mrr']} "
          f"citation_validity={s['citation_validity']} refusal_accuracy={s['refusal_accuracy']} "
          f"refusal_text_rate={s['refusal_text_rate']} errors={s['errors']}")
    print(f"reports: {json_path.relative_to(ROOT)} {md_path.relative_to(ROOT)}")
    return 1 if s["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
