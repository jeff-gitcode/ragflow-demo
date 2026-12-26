#!/usr/bin/env python3
"""Create a narrated, subtitled explainer WebM from a silent live evidence video.

Primary TTS: `edge-tts` neural voices installed in WSL2 (`pip install --user edge-tts`).
Fallback TTS: Windows SAPI (`Microsoft Zira Desktop`).
Subtitles are burned in with ffmpeg/libass. No screenshots or synthetic visuals
are added; the underlying footage is unchanged live video.
"""
from __future__ import annotations

import argparse
import asyncio
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

SEGMENTS = [
    (
        0.0,
        12.0,
        "Welcome to the Cobalt Ledger RAGFlow POC. The native chat UI answers a grounded question with citations, then refuses an off-domain question.",
    ),
    (12.0, 15.1, "RAGFlow home shows the dataset and assistant."),
    (15.1, 19.0, "MinIO SILO is the object storage console."),
    (19.0, 24.1, "Dozzle shows live Docker containers and logs."),
    (24.1, 28.1, "Open WebUI exposes Ollama chat and embedding models."),
    (28.1, 31.2, "Kibana shows Elasticsearch indexing and retrieval."),
    (31.2, 35.3, "phpMyAdmin shows MySQL metadata."),
    (35.3, 39.5, "Redis Insight shows Kvrocks cache and queue state."),
    (39.5, 43.5, "NATS monitoring shows JetStream message streams."),
    (43.5, 47.2, "Langfuse receives native RAGFlow chat traces."),
    (
        47.2,
        64.2,
        "The final live API pages show health, models, configuration, retrieval, chat, and trace detail. Footage is live from this run, with no screenshots or terminal recordings.",
    ),
]
NARRATION_BY_KEY = {
    "ragflow_documents": "We start in the native RAGFlow UI at localhost 8080. The operator opens the cobalt-ledger-docs knowledge base and checks the five Markdown sample documents, their parsing status, and the 41 parsed chunks that form the searchable index for this POC.",
    "ragflow_chunks": "Next we open the parsed chunks of api-guide.md inside RAGFlow. The eleven chunks created by the general parser are listed with their text and document metadata; these are the exact chunks the hybrid retriever ranks for the rate-limit question later in this journey.",
    "ragflow_assistant": "The same operator opens cobalt-ledger-assistant. It is bound to this dataset, uses qwen3-embedding 0.6b for retrieval, minicpm5-2b for generation, threshold 0.2, keyword weight 0.7, and top_n 5 for hybrid retrieval.",
    "ragflow_answer": "Now the knowledge consumer asks the rate-limit question in the live chat. RAGFlow returns 600 requests per minute and shows citation links to api-guide.md, proving the answer came from indexed documents rather than model memory. The highlighted reference links directly to the source chunk.",
    "retrieval_api": "To verify the retrieval path, we call the retrieval API with the same question and dataset ID. api-guide.md appears in the top five chunks, matching the citation shown in the chat. Chunk similarity and keyword rank are visible in this live API response.",
    "openai_api": "Next we call the OpenAI-compatible chat endpoint with the same chat assistant and reference equals true. It returns the same grounded answer and reference documents, and creates a native Langfuse trace. The response includes both the answer content and reference metadata for this exact request.",
    "langfuse_ui": "In the authenticated Langfuse UI, the tracing list shows native openai_chat traces from RAGFlow's built-in integration. The newest trace from this exact API call is still queued for the UI analytics view, so we verify its detail through the live public trace API next.",
    "langfuse_trace_api": "The live Langfuse public trace API returns the exact openai_chat trace created by the previous chat call. Its chat generation records model openbmb/minicpm5-2b, prompt input, output, and token counts, confirming native tracing without extra instrumentation.",
    "ragflow_refusal": "The consumer then asks an off-domain World Cup question in the same chat UI. RAGFlow returns the configured empty_response, I do not know based on the uploaded documents, with no fabricated answer. That setting is configured on cobalt-ledger-assistant to prevent off-domain guesses.",
    "refusal_retrieval": "The retrieval API for that off-domain question returns zero chunks, connecting the honest refusal directly to the absence of relevant indexed evidence. Zero chunks means the generation model receives no supporting context for this question, so the configured empty_response is the only grounded outcome.",
    "minio_ui": "Behind the dataset, the SILO object-storage console shows a bucket named with the same dataset ID. It holds the five uploaded Markdown files that fed parsing and chunking, and the bucket name matches the dataset ID shown earlier in RAGFlow. The file list is served directly from the MinIO-backed object store.",
    "dozzle_ui": "Dozzle shows the live Docker containers. In the ragflow-cpu logs, you can see the HTTP requests from this UI and API journey against the running RAGFlow v1.1.0 service. Dozzle reads the Docker daemon directly, so these log lines are live from this run.",
    "kibana_ui": "Kibana is the Elasticsearch UI. The ragflow index holds 41 documents, matching the 41 chunks reported by the dataset configuration, and backs hybrid keyword and vector retrieval. The document count matches the chunk count in the RAGFlow dataset view.",
    "kibana_discover": "Kibana Discover browses the same ragflow Elasticsearch index as documents. It shows the 41 parsed chunks with their timestamp and source fields behind the live retrieval and keyword search demonstrated earlier.",
    "phpmyadmin_ui": "phpMyAdmin shows the rag_flow MySQL database. Its document and tenant tables store the metadata for the same five documents, dataset, chat assistant, and Langfuse configuration. The document rows correspond to the five files visible in SILO and the RAGFlow document list.",
    "phpmyadmin_structure": "phpMyAdmin's table structure view shows the columns of rag_flow.document, including the document ID, dataset ID, name, and ingestion status. This metadata links the uploaded Markdown files to their parsed chunks and chat configuration.",
    "redisinsight_ui": "Redis Insight is preconfigured for Kvrocks, the Redis-protocol cache and queue backing service used by the Go RAGFlow process. It shows the live connection and database state, including the ragflow key namespace written by RAGFlow. The Kvrocks modules and key count are reported by the live connection.",
    "redisinsight_workbench": "Redis Insight Workbench is connected to Kvrocks over the Redis protocol and shows the command editor for the live cache and queue keys written by the Go RAGFlow process. Combined with the Browser view just shown, it confirms the cache layer is reachable.",
    "nats_ui": "The NATS monitoring console shows JetStream streams and connections. RAGFlow uses this message queue for ingestion and asynchronous event flow between services. JetStream metrics are served by the monitoring endpoint that this UI reads, including stream and consumer state for the running stack.",
    "nats_connections": "The NATS connections page shows active client connections and subscription counts for the running RAGFlow stack. Together with the JetStream view just shown, it confirms the message-queue path used for ingestion events.",
    "openwebui_ui": "Open WebUI is connected to host Ollama. It shows the same chat and embedding models used by this POC, served on CUDA from the WSL host to the CPU-only RAGFlow container. These model tags match the assistant configuration seen earlier.",
    "endpoint_pages": "Live API pages show health, Ollama model tags, dataset and chat configuration, documents, the Langfuse trace detail, and admin health. Every response is displayed live from this run, alongside the component UIs and subtitles, with no screenshots or terminal recordings.",
    "swagger_ui": "Alongside the live responses, Langfuse's OpenAPI and Swagger reference documents the public traces API used by this journey, including the traces/{traceId} path. The reference is served by the running Langfuse service itself, not a hand-drawn diagram.",
    "allure_ui": "Finally, the live Allure 3 report from the preceding automated E2E run proves the suite executed successfully: a passed test with its journey steps and evidence attachments. After this run finishes, its own report is regenerated with structured API call entries and response bodies.",
}


def load_segments(timeline_path: Path | None, fallback_duration: float) -> list[tuple[float, float, str]]:
    if timeline_path and timeline_path.is_file():
        import json

        data = json.loads(timeline_path.read_text(encoding="utf-8"))
        out: list[tuple[float, float, str]] = []
        for entry in data.get("steps", []):
            key = str(entry.get("key", ""))
            text = NARRATION_BY_KEY.get(key)
            start = float(entry.get("start_s", 0))
            end = min(float(entry.get("end_s", fallback_duration)), fallback_duration)
            if text and end > start + 0.5:
                out.append((start, end, text))
        if out:
            return out
    return [(start, min(end, fallback_duration), text) for start, end, text in SEGMENTS if start < fallback_duration]


def srt_time(seconds: float) -> str:
    ms = int(round(seconds * 1000))
    hours, ms = divmod(ms, 3_600_000)
    minutes, ms = divmod(ms, 60_000)
    secs, ms = divmod(ms, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{ms:03d}"


def write_srt(segments: list[tuple[float, float, str]], path: Path) -> None:
    lines: list[str] = []
    for idx, (start, end, text) in enumerate(segments, 1):
        lines.extend([str(idx), f"{srt_time(start)} --> {srt_time(end)}", text, ""])
    path.write_text("\n".join(lines), encoding="utf-8")


def probe_duration(path: Path) -> float:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nw=1:nk=1",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return float(result.stdout.strip())


async def synthesize_edge(text: str, audio_path: Path, voice: str, rate: str) -> None:
    import edge_tts

    communicate = edge_tts.Communicate(text, voice=voice, rate=rate)
    await communicate.save(str(audio_path))


def synthesize_sapi(text: str, wav_path: Path, temp_dir: Path) -> None:
    text_file = temp_dir / "line.txt"
    text_file.write_text(text, encoding="utf-8")
    ps1 = temp_dir / "speak.ps1"
    ps1.write_text(
        "\n".join(
            [
                "Add-Type -AssemblyName System.Speech",
                "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
                "$s.SelectVoice('Microsoft Zira Desktop')",
                "$s.Rate = 1",
                "$s.SetOutputToWaveFile('" + str(wav_path).replace("'", "''") + "')",
                "$text = Get-Content -Raw -Encoding UTF8 '" + str(text_file).replace("'", "''") + "'",
                "$s.Speak($text)",
                "$s.SetOutputToNull()",
                "$s.Dispose()",
            ]
        )
        + "\n",
        encoding="utf-8",
    )
    subprocess.run(
        ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps1)],
        check=True,
        capture_output=True,
        text=True,
    )


def synthesize(text: str, audio_path: Path, temp_dir: Path, voice: str, rate: str) -> None:
    try:
        asyncio.run(synthesize_edge(text, audio_path, voice, rate))
        return
    except Exception as exc:
        print(f"edge-tts unavailable ({exc}); using Windows SAPI fallback", file=sys.stderr)
    synthesize_sapi(text, audio_path, temp_dir)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input_video", type=Path)
    parser.add_argument("--output-video", type=Path)
    parser.add_argument("--srt", type=Path)
    parser.add_argument("--timeline", type=Path)
    parser.add_argument("--voice", default="en-US-JennyNeural")
    parser.add_argument("--rate", default="+0%")
    args = parser.parse_args()

    input_video = args.input_video.resolve()
    if not input_video.is_file():
        print(f"input video not found: {input_video}", file=sys.stderr)
        return 1
    output_video = (args.output_video or input_video.with_name("video-narrated.webm")).resolve()
    srt_path = (args.srt or input_video.with_name("narration.srt")).resolve()
    duration = probe_duration(input_video)
    segments = load_segments(args.timeline.resolve() if args.timeline else None, duration)
    write_srt(segments, srt_path)

    with tempfile.TemporaryDirectory(prefix="ragflow-narration-") as tmp:
        temp_dir = Path(tmp)
        audio_files: list[Path] = []
        for idx, (start, end, text) in enumerate(segments, 1):
            audio_path = temp_dir / f"seg-{idx:02d}.mp3"
            synthesize(text, audio_path, temp_dir, args.voice, args.rate)
            if not audio_path.is_file() or audio_path.stat().st_size == 0:
                audio_path = temp_dir / f"seg-{idx:02d}.wav"
            audio_files.append(audio_path)
            seg_len = probe_duration(audio_path)
            slot = end - start
            if seg_len > slot + 0.5:
                print(f"warning: segment {idx} audio {seg_len:.1f}s > slot {slot:.1f}s", file=sys.stderr)

        inputs: list[str] = []
        filters: list[str] = []
        for idx, ((start, _end, _text), audio_path) in enumerate(zip(segments, audio_files)):
            inputs.extend(["-i", str(audio_path)])
            delay_ms = int(round(start * 1000))
            filters.append(f"[{idx + 1}:a]adelay={delay_ms}|{delay_ms}[a{idx}]")
        mix_inputs = "".join(f"[a{idx}]" for idx in range(len(audio_files)))
        filters.append(
            f"{mix_inputs}amix=inputs={len(audio_files)}:duration=longest:normalize=0,"
            f"apad=pad_dur={max(1.0, duration)}[voice]"
        )
        srt_escaped = str(srt_path).replace("\\", "/").replace(":", "\\:")
        filters.append(
            f"[0:v]subtitles='{srt_escaped}':force_style='FontName=DejaVu Sans,FontSize=12,"
            "PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BackColour=&H90000000,"
            "BorderStyle=3,Outline=1,Shadow=0,Alignment=2,MarginV=12'[v]"
        )
        filter_complex = ";".join(filters)
        output_video.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-i",
                str(input_video),
                *inputs,
                "-filter_complex",
                filter_complex,
                "-map",
                "[v]",
                "-map",
                "[voice]",
                "-t",
                f"{duration:.3f}",
                "-c:v",
                "libvpx-vp9",
                "-b:v",
                "0",
                "-crf",
                "32",
                "-c:a",
                "libopus",
                "-b:a",
                "96k",
                str(output_video),
            ],
            check=True,
        )

    print(f"narrated video: {output_video}")
    print(f"subtitles: {srt_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
