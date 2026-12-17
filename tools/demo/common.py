"""Shared, dependency-free audio and timing helpers for the demo production tools."""

import array
import glob
import hashlib
import json
import math
import os
import re
import shutil
import sys
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
SCRIPT = HERE / "demo-script.json"
RATE = 24000
FPS = 30


def load_script():
    return json.loads(SCRIPT.read_text(encoding="utf-8"))


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def write_json(path, value):
    temporary = path.with_suffix(path.suffix + ".new")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def ffmpeg():
    found = os.environ.get("FFMPEG") or shutil.which("ffmpeg")
    if not found:
        hits = glob.glob(os.path.expandvars(
            r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*\*\bin\ffmpeg.exe"))
        found = hits[0] if hits else None
    if not found:
        raise RuntimeError("ffmpeg not found: set FFMPEG or install the Gyan.FFmpeg winget package")
    return found


def ffprobe():
    return str(Path(ffmpeg()).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe"))


def sentences(text):
    text = re.sub(r"\.{2,}", "…", text.strip())
    return [part.strip() for part in re.findall(r".+?(?:[।.!?](?=\s|$)|$)", text, re.S) if part.strip()]


def script_lines(data):
    for chapter in data["chapters"]:
        for index, line in enumerate(chapter["lines"], 1):
            spoken, captions = sentences(line["say"]), sentences(line["caption"])
            key = f'{chapter["id"]}-{index}'
            if len(spoken) != len(captions):
                raise ValueError(f"{key}: say/caption sentence counts differ ({len(spoken)}/{len(captions)})")
            yield chapter, key, line, list(zip(spoken, captions))


def read_wav(path):
    with wave.open(str(path), "rb") as wav:
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate(), wav.getcomptype()) != (1, 2, RATE, "NONE"):
            raise ValueError(f"{path.name}: expected uncompressed 24 kHz, 16-bit mono WAV")
        samples = array.array("h", wav.readframes(wav.getnframes()))
    if sys.byteorder != "little":
        samples.byteswap()
    return samples


def write_wav(path, samples):
    data = array.array("h", samples)
    if sys.byteorder != "little":
        data.byteswap()
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        wav.writeframes(data.tobytes())


def silence(ms):
    return array.array("h", [0]) * round(RATE * ms / 1000)


def quiet_spans(samples, threshold=210):
    window = RATE // 100
    spans = []
    start = None
    for at in range(0, len(samples), window):
        frame = samples[at:at + window]
        quiet = math.sqrt(sum(value * value for value in frame) / max(1, len(frame))) < threshold
        if quiet and start is None:
            start = at
        if not quiet and start is not None:
            spans.append((start, at))
            start = None
    if start is not None:
        spans.append((start, len(samples)))
    return spans


def clean_audio(samples, max_pause_ms):
    spans = quiet_spans(samples)
    if not samples or (len(spans) == 1 and spans[0] == (0, len(samples))):
        raise ValueError("The recording contains no audible speech")
    pad = round(RATE * .04)
    first = max(0, spans[0][1] - pad) if spans and spans[0][0] == 0 else 0
    last = min(len(samples), spans[-1][0] + pad) if spans and spans[-1][1] == len(samples) else len(samples)
    removed_edges = (first + len(samples) - last) / RATE
    samples = samples[first:last]
    limit = round(RATE * max_pause_ms / 1000)
    result = array.array("h")
    at = 0
    capped = 0
    for start, end in quiet_spans(samples):
        if end - start <= limit:
            continue
        result.extend(samples[at:start + limit // 2])
        at = end - (limit - limit // 2)
        capped += end - start - limit
    result.extend(samples[at:])
    return result, round(removed_edges, 3), round(capped / RATE, 3)


def plan(data, narration):
    """Keep scene cuts on video frames; captions/voice retain sample-accurate offsets."""
    known = {line["key"]: line for line in narration["lines"]}
    timing = data["timing"]
    cursor = 0
    lines, cues, chapters = [], [], []
    all_lines = list(script_lines(data))
    for index, (chapter, key, spec, pairs) in enumerate(all_lines):
        line = known[key]
        if len(line["sentences"]) != len(pairs) or any(
                sentence["say"] != pair[0] or sentence["caption"] != pair[1]
                for sentence, pair in zip(line["sentences"], pairs)):
            raise ValueError(f"{key}: narration is stale; run narrate.py again")
        first = index == 0
        last = index == len(all_lines) - 1
        chapter_end = last or all_lines[index + 1][0]["id"] != chapter["id"]
        if first or all_lines[index - 1][0]["id"] != chapter["id"]:
            chapters.append({"id": chapter["id"], "title": chapter["title"], "start": cursor / RATE})
        voice_at = cursor + round(RATE * timing["leadInMs"] / 1000) * first
        position = voice_at
        spans = []
        for number, sentence in enumerate(line["sentences"]):
            count = sentence["samples"]
            spans.append({**sentence, "start": position / RATE, "end": (position + count) / RATE})
            position += count
            if number < len(line["sentences"]) - 1:
                position += round(RATE * spec.get(
                    "pauseAfterSentenceMs", timing["pauseAfterSentenceMs"]) / 1000)
        position += round(RATE * (timing["pauseAfterLineMs"] +
                                 timing["pauseAfterChapterMs"] * chapter_end +
                                 timing["tailMs"] * last) / 1000)
        frames = math.ceil((position - cursor) / (RATE // FPS))
        end = cursor + frames * (RATE // FPS)
        lines.append({"key": key, "chapter": chapter["id"], "title": chapter["title"],
                      "scene": spec["scene"], "start": cursor / RATE, "voiceStart": voice_at / RATE,
                      "end": end / RATE, "frames": frames, "sentences": spans})
        if spec.get("cue"):
            cues.append({"id": spec["cue"], "start": voice_at / RATE})
        cursor = end
    return {"duration": cursor / RATE, "chapters": chapters, "lines": lines, "cues": cues}
