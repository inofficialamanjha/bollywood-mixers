"""Burn the English lines into the game clips as bottom captions, for the answer reveal.

Usage: python tools/hooks/burn_captions.py [title ...]
Reads media/Karaoke/english-hooks.json (lines and clip file) and media/Karaoke/captions.json
({"songs": {title: [[start, end, line number], ...]}}), and writes game/reveal/<clip>,
re-encoding the video and copying the audio. With titles, only those songs are done.
Needs ffmpeg with libass: the FFMPEG env var, PATH, or the winget Gyan.FFmpeg install.
"""
import glob
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
KARAOKE = ROOT / "media" / "Karaoke"
OUT = ROOT / "game" / "reveal"

HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,Segoe UI,46,&H00FFFFFF,&H00FFFFFF,&H00000000,&H99000000,-1,0,0,0,100,100,0,0,1,3,1.5,2,90,90,42,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def ffmpeg():
    found = os.environ.get("FFMPEG") or shutil.which("ffmpeg")
    if not found:
        hits = glob.glob(os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*\*\bin\ffmpeg.exe"))
        found = hits[0] if hits else None
    if not found:
        sys.exit("ffmpeg not found: set FFMPEG or put it on PATH")
    return found


def stamp(t):
    cs = round(t * 100)
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


def ass_text(s):
    return s.replace("\\", "\\\\").replace("{", "(").replace("}", ")").replace("\n", " ")


def build_ass(song, spans):
    lines = song["lines"]
    events, last = [], 0.0
    for start, end, no in spans:
        if not 1 <= no <= len(lines):
            sys.exit(f"{song['title']}: there's no line {no}")
        if not 0 <= start < end or start < last:
            sys.exit(f"{song['title']}: span {start}-{end} is out of order")
        last = end
        events.append(f"Dialogue: 0,{stamp(start)},{stamp(end)},Caption,,0,0,0,,{ass_text(lines[no - 1]['en'])}")
    return HEADER + "\n".join(events) + "\n"


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    songs = {s["title"]: s for s in json.loads((KARAOKE / "english-hooks.json").read_text(encoding="utf-8"))["songs"]}
    timing = json.loads((KARAOKE / "captions.json").read_text(encoding="utf-8"))["songs"]
    unknown = [t for t in timing if t not in songs or not songs[t].get("clip")]
    if unknown:
        sys.exit(f"captions.json has songs without a clip: {', '.join(unknown)}")
    pick = sys.argv[1:] or sorted(timing, key=lambda t: songs[t]["clip_no"])
    missing = [t for t in pick if t not in timing]
    if missing:
        sys.exit(f"no caption timings for: {', '.join(missing)}")
    untimed = [s["title"] for s in songs.values() if s.get("clip") and s["title"] not in timing]

    exe = ffmpeg()
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for title in pick:
            song = songs[title]
            (pathlib.Path(tmp) / "cap.ass").write_text(build_ass(song, timing[title]), encoding="utf-8")
            dst = OUT / song["clip"]
            # Run inside the temp folder so the filter gets a plain relative path (no drive colon to escape).
            subprocess.run(
                [exe, "-v", "error", "-y", "-i", str(KARAOKE / song["clip"]), "-vf", "ass=cap.ass",
                 "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
                 "-c:a", "copy", "-movflags", "+faststart", str(dst)],
                cwd=tmp, check=True,
            )
            print(f"Song {song['clip_no']}: {title} -> {dst.relative_to(ROOT)}")
    if untimed:
        print(f"clips with no caption timings yet: {', '.join(untimed)}")


if __name__ == "__main__":
    main()
