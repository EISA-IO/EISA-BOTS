#!/usr/bin/env python3
"""Self-contained Whisper captioning for the AI Video Editor skill.

Primary engine: the real ggml-org/whisper.cpp CLI, built from source with
Eisa Bots' own bundled portable GCC + CMake (runtime/video-editor/toolchain)
since the OS ships no compiler. Falls back to faster-whisper (--engine fw)
for languages beyond the bundled English model, or if the compiled binary
is ever missing.

Usage: whisper-transcribe <media file> [--model base.en] [--srt out.srt] [--engine cpp|fw]
"""
import argparse
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
VIDEO_EDITOR = os.path.normpath(os.path.join(HERE, "..", "..", "..", "runtime", "video-editor"))
WHISPER_CLI = os.path.join(VIDEO_EDITOR, "whisper.cpp", "build", "bin", "whisper-cli.exe" if os.name == "nt" else "whisper-cli")
MODELS_DIR = os.path.join(VIDEO_EDITOR, "whisper.cpp", "models")
NATIVE_EXTS = {".wav", ".mp3", ".flac", ".ogg"}


def ensure_wav(media: str, tmp_dir: str) -> str:
    """whisper.cpp reads wav/mp3/flac/ogg directly; anything else (mp4, mov...) gets demuxed first."""
    ext = os.path.splitext(media)[1].lower()
    if ext in NATIVE_EXTS:
        return media
    out = os.path.join(tmp_dir, "audio.wav")
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", media, "-vn", "-ac", "1", "-ar", "16000", out],
        check=True,
    )
    return out


def run_cpp(media: str, model: str, srt: str | None, txt: str | None) -> int:
    model_path = model if os.path.isabs(model) else os.path.join(MODELS_DIR, f"ggml-{model}.bin")
    if not os.path.isfile(model_path):
        print(f"error: model not found: {model_path}", file=sys.stderr)
        print("download one with: curl -L -o <path> https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-<name>.bin", file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory() as tmp:
        wav = ensure_wav(media, tmp)
        args = [WHISPER_CLI, "-m", model_path, "-f", wav]
        out_base = os.path.join(tmp, "out")
        if srt:
            args += ["-osrt", "-of", out_base]
        if txt:
            args += ["-otxt", "-of", out_base]
        result = subprocess.run(args)
        if srt and os.path.isfile(out_base + ".srt"):
            os.replace(out_base + ".srt", srt)
            print(f"SRT written: {srt}", file=sys.stderr)
        if txt and os.path.isfile(out_base + ".txt"):
            os.replace(out_base + ".txt", txt)
            print(f"Transcript written: {txt}", file=sys.stderr)
        return result.returncode


def format_timestamp(seconds: float) -> str:
    ms = round(seconds * 1000)
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def run_faster_whisper(media: str, model: str, srt: str | None, txt: str | None) -> int:
    sys.path.insert(0, os.path.normpath(os.path.join(HERE, "..", "..", ".local", "lib", "faster-whisper")))
    from faster_whisper import WhisperModel

    fw_model = model.replace(".en", "")  # faster-whisper names models without the .en suffix split
    wm = WhisperModel(fw_model, device="cpu", compute_type="int8")
    segments, _ = wm.transcribe(media, vad_filter=True)
    srt_lines, txt_lines = [], []
    for i, seg in enumerate(segments, start=1):
        text = seg.text.strip()
        txt_lines.append(text)
        srt_lines.append(f"{i}\n{format_timestamp(seg.start)} --> {format_timestamp(seg.end)}\n{text}\n")
        print(f"[{seg.start:7.2f} -> {seg.end:7.2f}] {text}")
    if srt:
        open(srt, "w", encoding="utf-8").write("\n".join(srt_lines))
        print(f"SRT written: {srt}", file=sys.stderr)
    if txt:
        open(txt, "w", encoding="utf-8").write(" ".join(txt_lines))
        print(f"Transcript written: {txt}", file=sys.stderr)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("media", help="Audio or video file to transcribe")
    parser.add_argument("--model", default="base.en", help="whisper.cpp: tiny.en, base.en, small.en... (default: base.en)")
    parser.add_argument("--srt", help="Write SRT captions to this file")
    parser.add_argument("--txt", help="Write plain transcript to this file")
    parser.add_argument("--engine", choices=["cpp", "fw"], default="cpp",
                         help="cpp = compiled whisper.cpp (default, English models bundled); "
                              "fw = faster-whisper (use for other languages or larger models)")
    args = parser.parse_args()

    if args.engine == "cpp" and os.path.isfile(WHISPER_CLI):
        return run_cpp(args.media, args.model, args.srt, args.txt)
    return run_faster_whisper(args.media, args.model, args.srt, args.txt)


if __name__ == "__main__":
    raise SystemExit(main())
