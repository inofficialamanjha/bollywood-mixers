"""Put an English vocal take onto a song's karaoke tune: the translated song.

Reads the "mix" section of a line spec (media/lines/<song>.json):
  tune           karaoke/instrumental file (anything ffmpeg reads, e.g. mp4)
  take           default take (made by tools/tts/make_vocals.py)
  output         where to write the translated song (MP3)
  clip           [start, end] seconds of the tune to keep
  fade           [fade-in, fade-out] seconds (optional, default [0.2, 1.5])
  placements     where each English phrase goes: {"phrase": i, "start": s, "end": e},
                 seconds on the tune's timeline (where the Hindi phrase was sung)
  vocal_gain_db  optional extra vocal level in dB (default 0)

Each take is split into its phrases at its pauses. Each phrase is time-stretched (pitch kept)
to fill its slot, the music ducks a little under the voice, and the clip is normalised to
-16 LUFS so every song plays at the same volume.

Usage:
  python tools/mix/make_translated.py media/lines/<song>.json [--take NAME] [--all-takes]

--all-takes also renders every take into "<output name> - takes/<take>.mp3" for comparison.
Needs ffmpeg with librubberband (e.g. `winget install Gyan.FFmpeg`).
"""

import argparse
import array
import glob
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RATE = 44100
TARGET_LUFS = -16
VOCAL_OVER_MUSIC_DB = 3      # speech level vs. the clip's average music level, before ducking
DUCK_BELOW_VOCAL_DB = 8      # sidechain threshold under the speech level: about 5 dB of ducking
SLOWEST, FASTEST = 1.3, 0.7  # how far a phrase may be stretched or squeezed to fill its slot


def find_ffmpeg():
    exe = os.environ.get("FFMPEG") or shutil.which("ffmpeg")
    if not exe:  # winget installs aren't on PATH until a new terminal is opened
        pattern = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft", "WinGet", "Packages",
                               "Gyan.FFmpeg*", "*", "bin", "ffmpeg.exe")
        exe = next(iter(sorted(glob.glob(pattern), reverse=True)), None)
    if not exe:
        sys.exit("ffmpeg not found: install it (winget install Gyan.FFmpeg) or set FFMPEG")
    return exe


def run(cmd):
    result = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode:
        raise RuntimeError(f"ffmpeg failed:\n{result.stderr[-1500:]}")
    return result.stderr


def rms_of(samples):
    return math.sqrt(sum(s * s for s in samples) / max(1, len(samples))) / 32768


def runs(flags):
    """[(value, start, end)] for each run of equal values."""
    out, start = [], 0
    for i in range(1, len(flags) + 1):
        if i == len(flags) or flags[i] != flags[start]:
            out.append((flags[start], start, i))
            start = i
    return out


def split_phrases(path, count):
    """Find the phrases in a take at its pauses.

    Returns ([(start, end, lead, tail)], speech_rms): start/end bound each phrase's voiced audio in
    seconds, lead/tail are the quiet margins kept around it so soft consonants aren't cut off.
    """
    with wave.open(str(path), "rb") as wav:
        if wav.getsampwidth() != 2 or wav.getnchannels() != 1:
            raise ValueError(f"{path.name}: expected a 16-bit mono WAV")
        rate = wav.getframerate()
        samples = array.array("h", wav.readframes(wav.getnframes()))
    hop = rate // 100  # 10 ms frames
    rms = [rms_of(samples[i:i + hop]) for i in range(0, len(samples) - hop + 1, hop)]
    threshold = max(0.003, 0.08 * sorted(rms)[int(len(rms) * 0.95)])
    voiced = [r > threshold for r in rms]
    for value, a, b in runs(voiced):
        if value and b - a < 5:  # clicks and breaths, not speech
            voiced[a:b] = [False] * (b - a)
    speech = [(a, b) for value, a, b in runs(voiced) if value]
    if not speech:
        raise ValueError(f"{path.name}: no speech found")

    pauses = sorted(range(len(speech) - 1), key=lambda k: speech[k + 1][0] - speech[k][1], reverse=True)
    pauses = sorted(pauses[:count - 1])
    if len(pauses) < count - 1 or any(speech[k + 1][0] - speech[k][1] < 12 for k in pauses):
        raise ValueError(f"{path.name}: can't find {count - 1} clear pauses (120 ms+) between the phrases")
    starts = [0] + [k + 1 for k in pauses]
    ends = pauses + [len(speech) - 1]
    bounds = [(speech[s][0], speech[e][1]) for s, e in zip(starts, ends)]

    phrases = []
    for k, (a, b) in enumerate(bounds):
        before = a - bounds[k - 1][1] if k else 2 * a
        after = bounds[k + 1][0] - b if k + 1 < len(bounds) else 2 * (len(rms) - b)
        lead, tail = min(10, before // 2), min(10, after // 2)  # up to 100 ms
        phrases.append(tuple(frames * hop / rate for frames in (a, b, lead, tail)))
    loud = [r for r, v in zip(rms, voiced) if v]
    return phrases, math.sqrt(sum(r * r for r in loud) / len(loud))


def music_rms(ffmpeg, tune, start, end):
    raw = subprocess.run([ffmpeg, "-v", "error", "-ss", str(start), "-t", str(end - start), "-i", str(tune),
                          "-vn", "-ac", "2", "-f", "s16le", "-"], capture_output=True, check=True).stdout
    return rms_of(array.array("h", raw))


def build_graph(mix, phrases, gain_db, threshold):
    start, end = mix["clip"]
    length = end - start
    fade_in, fade_out = mix.get("fade", [0.2, 1.5])
    placements = sorted(mix["placements"], key=lambda p: p["start"])
    graph = [f"[0:a]atrim=start={start}:end={end},asetpts=PTS-STARTPTS,"
             f"aresample={RATE},aformat=sample_fmts=fltp:channel_layouts=stereo[music]",
             f"[1:a]highpass=f=80,volume={gain_db:.2f}dB,asplit={len(placements)}"
             + "".join(f"[t{k}]" for k in range(len(placements)))]
    stretches = []
    for k, place in enumerate(placements):
        a, b, lead, tail = phrases[place["phrase"]]
        next_start = placements[k + 1]["start"] if k + 1 < len(placements) else end
        room = next_start - place["start"] - 0.05
        if room <= 0:
            raise ValueError(f"placement at {place['start']}s overlaps the next one")
        stretch = min(SLOWEST, max(FASTEST, min(place["end"] - place["start"], room) / (b - a)))
        stretch = min(stretch, room / (b - a))  # never run into the next phrase
        stretches.append(stretch)
        delay = max(0.0, place["start"] - start - lead * stretch)
        graph.append(f"[t{k}]atrim=start={a - lead:.3f}:end={b + tail:.3f},asetpts=PTS-STARTPTS,"
                     f"rubberband=tempo={1 / stretch:.4f}:transients=mixed:pitchq=quality,"
                     f"aresample={RATE},pan=stereo|c0=c0|c1=c0,"
                     f"adelay=delays={round(delay * RATE)}S:all=1[v{k}]")
    graph.append("".join(f"[v{k}]" for k in range(len(placements)))
                 + f"amix=inputs={len(placements)}:normalize=0,apad=whole_dur={length:.3f},asplit=2[sc][vox]")
    graph.append(f"[music][sc]sidechaincompress=threshold={threshold:.5f}:ratio=3:attack=20:release=400[ducked]")
    graph.append(f"[ducked][vox]amix=inputs=2:normalize=0:duration=first,"
                 f"afade=t=in:d={fade_in},afade=t=out:st={length - fade_out:.3f}:d={fade_out}[out]")
    return ";".join(graph), stretches


def render(ffmpeg, spec, take_name, out_path, music_level):
    mix = spec["mix"]
    if not any(take["name"] == take_name for take in spec["takes"]):
        raise ValueError(f'no take named "{take_name}" in the spec')
    take_wav = ROOT / "media" / "vocals" / spec["id"] / f"{take_name}.wav"
    if not take_wav.exists():
        raise FileNotFoundError(f"{take_wav.relative_to(ROOT)} is missing: run tools/tts/make_vocals.py first")

    phrases, speech_level = split_phrases(take_wav, len(spec["english"]))
    letters = [sum(ch.isalpha() for ch in text) for text in spec["english"]]
    lengths = [b - a for a, b, _, _ in phrases]
    odd = [str(k + 1) for k in range(len(phrases))
           if not 0.5 <= (lengths[k] / sum(lengths)) / (letters[k] / sum(letters)) <= 2]
    if odd:  # usually a pause inside a phrase, so the phrases are cut in the wrong places
        print(f"{take_name:<26} warning: phrase {', '.join(odd)} is oddly long or short for its words; "
              f"check that the take pauses only between phrases", file=sys.stderr, flush=True)
    vocal_level = music_level * 10 ** ((VOCAL_OVER_MUSIC_DB + mix.get("vocal_gain_db", 0)) / 20)
    gain_db = 20 * math.log10(vocal_level / speech_level)
    threshold = min(1.0, max(0.001, vocal_level * 10 ** (-DUCK_BELOW_VOCAL_DB / 20)))
    graph, stretches = build_graph(mix, phrases, gain_db, threshold)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        mixed = Path(tmp) / "mix.wav"
        run([ffmpeg, "-y", "-v", "error", "-i", str(ROOT / mix["tune"]), "-i", str(take_wav),
             "-filter_complex", graph, "-map", "[out]", "-c:a", "pcm_f32le", str(mixed)])
        norm = f"loudnorm=I={TARGET_LUFS}:TP=-1.5:LRA=11"
        log = run([ffmpeg, "-hide_banner", "-i", str(mixed), "-af", f"{norm}:print_format=json", "-f", "null", "-"])
        measured = json.loads(log[log.rindex("{"):log.rindex("}") + 1])
        run([ffmpeg, "-y", "-v", "error", "-i", str(mixed), "-af",
             f"{norm}:measured_I={measured['input_i']}:measured_TP={measured['input_tp']}"
             f":measured_LRA={measured['input_lra']}:measured_thresh={measured['input_thresh']}"
             f":offset={measured['target_offset']}:linear=true",
             "-ar", str(RATE), "-c:a", "libmp3lame", "-b:a", "192k", str(out_path)])

    seconds = mix["clip"][1] - mix["clip"][0]
    print(f"{take_name:<26} -> {out_path.relative_to(ROOT)}  ({seconds:.1f}s, voice {gain_db:+.1f} dB, "
          f"fit {' '.join(f'x{s:.2f}' for s in stretches)})", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Mix an English vocal take onto the karaoke tune.")
    parser.add_argument("spec", help='path to a media/lines/<song>.json spec with a "mix" section')
    parser.add_argument("--take", help="take to use instead of the spec's mix.take")
    parser.add_argument("--all-takes", action="store_true", help="also render every take for comparison")
    args = parser.parse_args()

    spec = json.loads(Path(args.spec).read_text(encoding="utf-8"))
    mix = spec["mix"]
    tune = ROOT / mix["tune"]
    if not tune.exists():
        sys.exit(f"Tune not found: {tune}")
    ffmpeg = find_ffmpeg()
    level = music_rms(ffmpeg, tune, *mix["clip"])
    output = ROOT / mix["output"]

    jobs = [(args.take or mix["take"], output)]
    if args.all_takes:
        folder = output.parent / f"{output.stem} - takes"
        jobs += [(take["name"], folder / f"{take['name']}.mp3") for take in spec["takes"]]
    failed = 0
    for take_name, out_path in jobs:
        try:
            render(ffmpeg, spec, take_name, out_path, level)
        except Exception as err:  # keep going so one bad take doesn't block the rest
            failed += 1
            print(f"{take_name:<26} FAILED: {err}", file=sys.stderr, flush=True)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
