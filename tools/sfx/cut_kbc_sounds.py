"""Cut the game's KBC sounds out of the KBC sound pack and the 7 Crore winner announcement.

Usage: python tools/sfx/cut_kbc_sounds.py [file ...]
Reads the sources in game/assets/ and writes one mp3 per entry in SOUNDS to game/assets/ (gitignored, like the
sources); name files to cut only those. Each cut gets a short fade in and out so it doesn't click. The pack's level
is kept as is (about -14 LUFS, like the intro); the winner announcement is about 9 dB quieter, so it gets +9 dB.
Needs ffmpeg: the FFMPEG env var, PATH, or the winget Gyan.FFmpeg install.
"""
import glob
import os
import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
ASSETS = ROOT / "game" / "assets"
PACK = "KBC Multiple Effects.mp3"
WINNER = "7 Crore Winner Announcement.m4a"

# (file, source, start s, end s, fade in s, fade out s, gain dB, use)
SOUNDS = [
    ("kbc-general-tune.mp3", PACK, 28.10, 50.45, 0.01, 0.05, 0,
     "KBC general tune, 0:28-0:50 (loops on the final scoreboard)"),
    ("kbc-question-reveal.mp3", PACK, 57.05, 62.50, 0.04, 0.06, 0,
     "question reveal, 0:57.05-1:03 (Computer Ji Prashn Dikhaye)"),
    ("kbc-answer-reveal.mp3", PACK, 170.45, 173.85, 0.01, 0.06, 0,
     "answer reveal tune, 2:50-2:54 (Computer Ji Uttar Dikhaye)"),
    # A held suspense tone, then a hit at 3.9 s (20.9 s in the source) that reveals the winning team, then applause.
    ("kbc-winner.mp3", WINNER, 17.00, 31.10, 0.05, 0.40, 9,
     "winner reveal, 0:17 to the end (Computer Ji Winner Ghoshit Kijiye)"),
]


def ffmpeg():
    found = os.environ.get("FFMPEG") or shutil.which("ffmpeg")
    if not found:
        hits = glob.glob(os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*\*\bin\ffmpeg.exe"))
        found = hits[0] if hits else None
    if not found:
        sys.exit("ffmpeg not found: set FFMPEG or put it on PATH")
    return found


def main():
    wanted = set(sys.argv[1:])
    unknown = wanted - {s[0] for s in SOUNDS}
    if unknown:
        sys.exit(f"Unknown sound(s): {', '.join(sorted(unknown))}")
    todo = [s for s in SOUNDS if not wanted or s[0] in wanted]
    missing = sorted({s[1] for s in todo if not (ASSETS / s[1]).exists()})
    if missing:
        sys.exit(f"Source(s) not found in {ASSETS}: {', '.join(missing)}")
    exe = ffmpeg()
    for name, source, start, end, fade_in, fade_out, gain, use in todo:
        length = end - start
        chain = f"atrim=start={start}:end={end},asetpts=PTS-STARTPTS,"
        if gain:
            chain += f"volume={gain}dB,"
        chain += f"afade=t=in:st=0:d={fade_in},afade=t=out:st={length - fade_out:.3f}:d={fade_out}"
        out = ASSETS / name
        subprocess.run([exe, "-y", "-v", "error", "-i", str(ASSETS / source), "-map_metadata", "-1", "-af", chain,
                        "-c:a", "libmp3lame", "-q:a", "2", str(out)], check=True)
        print(f"{name}  {length:.2f}s  {use}")


if __name__ == "__main__":
    main()
