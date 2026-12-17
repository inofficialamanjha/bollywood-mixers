"""Build the 1080p narrated demo, sentence captions and chapter metadata with ffmpeg."""

import argparse
import array
import hashlib
import json
import re
import subprocess
import sys
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from common import (FPS, OUT, RATE, ROOT, digest, ffmpeg, ffprobe, load_script,
                    plan, read_wav, write_json, write_wav)
from narrate import CHECK_VERSION

ASSETS = ROOT / "game" / "assets"
SCENE_CLEANUP = "delogo=x=1580:y=32:w=300:h=42"


def run(arguments, **options):
    return subprocess.run(arguments, check=True, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", **options)


def vtt_stamp(seconds):
    ms = round(seconds * 1000)
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d}.{ms % 1000:03d}"


def write_voice(timeline):
    path = OUT / "voice-track.wav"
    cursor = 0
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        for line in timeline["lines"]:
            for sentence in line["sentences"]:
                start = round(sentence["start"] * RATE)
                wav.writeframesraw(bytes((start - cursor) * 2))
                samples = read_wav(OUT / sentence["file"])
                if len(samples) != sentence["samples"]:
                    raise ValueError(f"{sentence['file']}: duration changed; run narrate.py again")
                if hashlib.sha256((OUT / sentence["file"]).read_bytes()).hexdigest() != sentence["audioSha256"]:
                    raise ValueError(f"{sentence['file']}: audio changed since its quality check; run narrate.py again")
                wav.writeframesraw(samples.tobytes())
                cursor = start + len(samples)
        wav.writeframesraw(bytes((round(timeline["duration"] * RATE) - cursor) * 2))
    return path


def mix_audio(exe, script, timeline):
    voice = write_voice(timeline)
    music = script["music"]
    bed = ASSETS / music["bed"]
    if not bed.is_file():
        raise FileNotFoundError(f"Missing tune bed: {bed}")
    duration = timeline["duration"]
    envelope = array.array("h", [32767]) * round(duration * RATE)
    ducked = round(32767 * 10 ** (music["duckUnderVoiceDb"] / 20))
    attack, release = round(RATE * .05), round(RATE * .15)
    for line in timeline["lines"]:
        for sentence in line["sentences"]:
            start, end = round(sentence["start"] * RATE), round(sentence["end"] * RATE)
            envelope[start:end] = array.array("h", [ducked]) * (end - start)
            for index in range(max(0, start - attack), start):
                gain = 32767 + (ducked - 32767) * (index - start + attack) / attack
                envelope[index] = min(envelope[index], round(gain))
            for index in range(end, min(len(envelope), end + release)):
                gain = ducked + (32767 - ducked) * (index - end) / release
                envelope[index] = min(envelope[index], round(gain))
    envelope_file = OUT / "duck-envelope.wav"
    write_wav(envelope_file, envelope)
    inputs = ["-i", str(voice), "-stream_loop", "-1", "-i", str(bed), "-i", str(envelope_file)]
    filters = [
        "[0:a]loudnorm=I=-18:TP=-2:LRA=7,aresample=48000,apad[voice]",
        f"[1:a]aresample=48000,volume={music['bedGainDb']}dB[bedbase]",
        "[2:a]aresample=48000,pan=stereo|c0=c0|c1=c0[envelope]",
        "[bedbase][envelope]amultiply,"
        f"afade=t=in:st=0:d=0.8,afade=t=out:st={duration - 1.8:.6f}:d=1.8[bed]",
    ]
    labels = ["[voice]", "[bed]"]
    for index, cue in enumerate(timeline["cues"], 3):
        source = ASSETS / script["cues"][cue["id"]]
        if not source.is_file():
            raise FileNotFoundError(f"Missing cue: {source}")
        inputs += ["-i", str(source)]
        trim = "atrim=duration=8,afade=t=out:st=5:d=3," if cue["id"] == "general-tune-swell" else ""
        milliseconds = round(cue["start"] * 1000)
        filters.append(f"[{index}:a]aresample=48000,{trim}volume={music['cueGainDb']}dB,"
                       f"adelay={milliseconds}:all=1[cue{index}]")
        labels.append(f"[cue{index}]")
    filters.append("".join(labels) +
                   f"amix=inputs={len(labels)}:duration=first:normalize=0,"
                   f"alimiter=limit=0.89:level=false:latency=true,atrim=duration={duration:.6f}[mix]")
    target = OUT / "mixed-audio.wav"
    run([exe, "-hide_banner", "-loglevel", "error", "-y", *inputs,
         "-filter_complex_threads", "1", "-filter_complex", ";".join(filters),
         "-map", "[mix]", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(target)])
    return target


def scene_pieces(line, scene):
    variants = scene.get("variants", [])
    if not variants or (line["scene"] == "points-card" and line["key"] != "points-4"):
        return [{"file": scene["file"], "frames": line["frames"]}]
    if line["key"] == "points-4":
        # The second sentence introduces 3, 2, 1 in that order; the following line adds +0.
        spoken = line["sentences"][-1]
        offset = spoken["start"] - line["start"]
        span = spoken["end"] - spoken["start"]
        variants = [{"file": variants[0]["file"], "at": 0},
                    {"file": variants[1]["file"], "at": (offset + span * .64) / (line["end"] - line["start"])},
                    {"file": variants[2]["file"], "at": (offset + span * .84) / (line["end"] - line["start"])}]
    starts = [0] + [round(item["at"] * line["frames"]) for item in variants[1:]]
    ends = starts[1:] + [line["frames"]]
    return [{"file": item["file"], "frames": end - start}
            for item, start, end in zip(variants, starts, ends) if end > start]


def render_segments(exe, timeline, scenes, jobs):
    directory = OUT / "segments"
    directory.mkdir(exist_ok=True)
    pieces = []
    for line in timeline["lines"]:
        for piece in scene_pieces(line, scenes[line["scene"]]):
            pieces.append({**piece, "key": line["key"]})
    hashes = {}

    def file_hash(file):
        if file not in hashes:
            hashes[file] = hashlib.sha256((OUT / file).read_bytes()).hexdigest()
        return hashes[file]

    tasks = []
    for index, piece in enumerate(pieces):
        following = pieces[min(index + 1, len(pieces) - 1)]
        identity = [file_hash(piece["file"]), file_hash(following["file"]), piece["frames"],
                    "zoom-xfade-v3", SCENE_CLEANUP]
        destination = directory / f"{index:03d}-{digest(identity)[:16]}.mp4"
        tasks.append((index, piece, following, destination))

    def render(task):
        index, piece, following, destination = task
        if destination.is_file():
            print(f"Cached {piece['key']} ({index + 1}/{len(tasks)})", flush=True)
            return destination
        frames = piece["frames"]
        duration = frames / FPS
        fade_frames = min(10, max(1, frames // 4))
        fade = fade_frames / FPS
        graph = (
            f"[0:v]scale=1920:1080,{SCENE_CLEANUP},zoompan=z='1+0.022*on/{max(1, frames - 1)}':"
            f"x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d={frames}:s=1920x1080:fps=30,"
            "setsar=1,format=yuv420p,settb=AVTB[a];"
            f"[1:v]scale=1920:1080,{SCENE_CLEANUP},zoompan=z=1:d={fade_frames + 1}:s=1920x1080:fps=30,"
            "setsar=1,format=yuv420p,settb=AVTB[b];"
            f"[a][b]xfade=transition=fade:duration={fade:.9f}:offset={duration - fade - 1 / FPS:.9f},"
            f"trim=duration={duration:.9f},setpts=PTS-STARTPTS[v]"
        )
        try:
            run([exe, "-hide_banner", "-loglevel", "error", "-y",
                 "-i", str(OUT / piece["file"]), "-i", str(OUT / following["file"]),
                 "-filter_complex_threads", "1", "-filter_complex", graph, "-map", "[v]",
                 "-frames:v", str(frames), "-an", "-r", str(FPS), "-c:v", "libx264",
                 "-threads", "2", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p",
                 "-g", "60", "-sc_threshold", "0", "-video_track_timescale", "30000",
                 "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
                 str(destination)])
        except Exception:
            destination.unlink(missing_ok=True)
            raise
        print(f"Rendered {piece['key']} ({index + 1}/{len(tasks)})", flush=True)
        return destination

    with ThreadPoolExecutor(max_workers=jobs) as executor:
        return list(executor.map(render, tasks))


def validate_video(file, expected):
    data = json.loads(run([ffprobe(), "-v", "error", "-show_streams", "-show_format",
                           "-of", "json", str(file)]).stdout)
    video = next(stream for stream in data["streams"] if stream["codec_type"] == "video")
    audio = next(stream for stream in data["streams"] if stream["codec_type"] == "audio")
    if (video["codec_name"], video["width"], video["height"], video["r_frame_rate"], audio["codec_name"]) != (
            "h264", 1920, 1080, "30/1", "aac"):
        raise ValueError("Unexpected output codecs, dimensions or frame rate")
    if abs(float(video["duration"]) - expected) > .04 or abs(float(data["format"]["duration"]) - expected) > .08:
        raise ValueError(f"Video/timeline duration mismatch: {video['duration']} vs {expected:.6f}")
    with file.open("rb") as stream:
        beginning = stream.read(1024 * 1024)
    if not 0 <= beginning.find(b"moov") < beginning.find(b"mdat"):
        raise ValueError("Output is not faststart MP4")
    return data


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs", type=int, choices=range(1, 5), default=2, help="parallel ffmpeg encoders (default: 2)")
    args = parser.parse_args()
    script = load_script()
    narration = json.loads((OUT / "narration.json").read_text(encoding="utf-8"))
    if narration.get("scriptHash") != digest(script):
        raise ValueError("Narration is stale; run narrate.py (unchanged sentences use the cache)")
    if any(sentence.get("flagged", True) or sentence.get("checkVersion") != CHECK_VERSION
           for line in narration["lines"] for sentence in line["sentences"]):
        raise ValueError("Narration has unresolved/missing word-and-energy checks; run narrate.py and review its report")
    captures = json.loads((OUT / "scenes.json").read_text(encoding="utf-8"))
    if not captures.get("spoilerCheckPassed") or captures.get("mockQuestion") != script["mockQuestion"]:
        raise ValueError("Capture is stale/unverified; run capture.cjs again")
    scenes = captures["scenes"]
    for scene in script["scenes"]:
        if scene not in scenes or not (OUT / scenes[scene]["file"]).is_file():
            raise FileNotFoundError(f"Missing captured scene: {scene}; run capture.cjs")
    timeline = plan(script, narration)
    write_json(OUT / "timeline.json", timeline)
    exe = ffmpeg()
    audio = mix_audio(exe, script, timeline)
    segments = render_segments(exe, timeline, scenes, args.jobs)
    concat = OUT / "segments.txt"
    concat.write_text("".join("file '" + str(file.resolve()).replace("'", "'\\''") + "'\n"
                              for file in segments), encoding="utf-8")
    ASSETS.mkdir(exist_ok=True)
    target = ASSETS / "kbc-demo.building.mp4"
    try:
        run([exe, "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0",
             "-i", str(concat), "-i", str(audio), "-map", "0:v:0", "-map", "1:a:0",
             "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
             "-video_track_timescale", "30000", "-movflags", "+faststart",
             "-t", f"{timeline['duration']:.9f}", str(target)])
        probe = validate_video(target, timeline["duration"])
        target.replace(ASSETS / "kbc-demo.mp4")
    finally:
        target.unlink(missing_ok=True)
    captions = ["WEBVTT", ""]
    for line in timeline["lines"]:
        for index, sentence in enumerate(line["sentences"], 1):
            captions += [f"{line['key']}-{index}",
                         f"{vtt_stamp(sentence['start'])} --> {vtt_stamp(sentence['end'])}",
                         sentence["caption"], ""]
    (ASSETS / "kbc-demo.vtt").write_text("\n".join(captions), encoding="utf-8")
    write_json(ASSETS / "kbc-demo.json", {
        "duration": round(timeline["duration"], 6),
        "chapters": [{**chapter, "start": round(chapter["start"], 6)} for chapter in timeline["chapters"]],
    })
    levels = subprocess.run(
        [exe, "-hide_banner", "-i", str(ASSETS / "kbc-demo.mp4"), "-vn",
         "-af", "loudnorm=I=-18:TP=-1:LRA=11:print_format=json", "-f", "null", "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", check=True)
    match = re.search(r'\{\s*"input_i".*?\}', levels.stderr, re.S)
    write_json(OUT / "build-report.json", {
        "duration": timeline["duration"], "frames": round(timeline["duration"] * FPS),
        "chapters": len(timeline["chapters"]),
        "captions": sum(len(line["sentences"]) for line in timeline["lines"]),
        "sceneCleanup": SCENE_CLEANUP,
        "audio": json.loads(match.group()) if match else {"analysis": levels.stderr},
        "video": {key: probe["streams"][0].get(key) for key in
                  ["codec_name", "width", "height", "r_frame_rate", "duration", "nb_frames"]},
    })
    print(f"\nBuilt game\\assets\\kbc-demo.mp4 / .vtt / .json: "
          f"{timeline['duration']:.2f}s ({timeline['duration'] / 60:.2f} min), "
          f"{len(timeline['chapters'])} chapters, {sum(len(line['sentences']) for line in timeline['lines'])} captions.")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        print(error.stderr or str(error), file=sys.stderr)
        raise SystemExit(1) from error
