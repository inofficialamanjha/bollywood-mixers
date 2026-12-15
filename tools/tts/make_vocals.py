"""Generate English vocal takes with an Indian/Hindi accent from a line spec.

Uses the Foundry resource with your Azure CLI login (Entra ID; key auth is off):
  - engine "gpt":    gpt-4o-mini-tts deployment, steered by the spec's "delivery" text
  - engine "speech": Azure Speech neural voices (en-IN / hi-IN) via SSML
Phrases are separated by a fixed pause (pause_ms) so tools/mix/make_translated.py can find them.

Usage:
  python tools/tts/make_vocals.py media/lines/<song>.json [--only take1,take2] [--check]

Takes are written to media/vocals/<id>/<take>.wav (24 kHz, 16-bit mono; gitignored).
--check transcribes each take and reports how closely it matches the English line.
"""

import argparse
import difflib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import wave
from pathlib import Path
from xml.sax.saxutils import escape

RESOURCE = os.environ.get("BM_FOUNDRY_RESOURCE", "jhaaman-hack-2026-foundry")
GPT_DEPLOYMENT = os.environ.get("BM_TTS_DEPLOYMENT", "gpt-4o-mini-tts")
GPT_API_VERSION = "2025-03-01-preview"
STT_API_VERSION = "2024-11-15"
SAMPLE_RATE = 24000
ROOT = Path(__file__).resolve().parents[2]


def get_token():
    az = "az.cmd" if os.name == "nt" else "az"
    result = subprocess.run(
        [az, "account", "get-access-token", "--resource", "https://cognitiveservices.azure.com",
         "--query", "accessToken", "-o", "tsv"],
        capture_output=True, text=True, check=True)
    return result.stdout.strip()


def post(url, headers, body, timeout=120):
    for attempt in range(3):
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.read()
        except urllib.error.HTTPError as err:
            if err.code in (429, 500, 502, 503) and attempt < 2:
                time.sleep(3 * 2 ** attempt)
                continue
            detail = err.read().decode(errors="replace")[:400]
            raise RuntimeError(f"HTTP {err.code} from {url.split('?')[0]}: {detail}") from None


def gpt_tts(token, take, line):
    # One request per phrase, joined with silence: the model's own pauses are too irregular
    # for the mixer to find the phrases reliably.
    url = (f"https://{RESOURCE}.openai.azure.com/openai/deployments/{GPT_DEPLOYMENT}"
           f"/audio/speech?api-version={GPT_API_VERSION}")
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    clips = []
    for phrase in line["english"]:
        body = {
            "model": GPT_DEPLOYMENT,
            "voice": take["voice"],
            "input": phrase,
            "instructions": line["delivery"],
            "response_format": "pcm",  # raw 24 kHz 16-bit mono; wrapped into a WAV below
        }
        clips.append(post(url, headers, json.dumps(body).encode()))
    return bytes(2 * (SAMPLE_RATE * take.get("pause_ms", 700) // 1000)).join(clips)


def speech_tts(token, take, line):
    voice = take["voice"]
    pause = f'<break time="{take.get("pause_ms", 700)}ms"/>'
    text = pause.join(escape(phrase) for phrase in line["english"])
    ssml = (f'<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="{voice[:5]}">'
            f'<voice name="{escape(voice)}"><prosody rate="{take.get("rate", "-20%")}">{text}</prosody>'
            f'</voice></speak>')
    url = f"https://{RESOURCE}.cognitiveservices.azure.com/tts/cognitiveservices/v1"
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm",
        "User-Agent": "bollywood-mixers",
    }
    return post(url, headers, ssml.encode())


def transcribe(token, path, locale="en-IN"):
    boundary = uuid.uuid4().hex
    definition = json.dumps({"locales": [locale]})
    body = b"".join([
        (f'--{boundary}\r\nContent-Disposition: form-data; name="definition"\r\n'
         f'Content-Type: application/json\r\n\r\n{definition}\r\n').encode(),
        (f'--{boundary}\r\nContent-Disposition: form-data; name="audio"; filename="{path.name}"\r\n'
         f'Content-Type: audio/wav\r\n\r\n').encode(),
        path.read_bytes(),
        f"\r\n--{boundary}--\r\n".encode(),
    ])
    url = (f"https://{RESOURCE}.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe"
           f"?api-version={STT_API_VERSION}")
    result = json.loads(post(url, {"Authorization": f"Bearer {token}",
                                   "Content-Type": f"multipart/form-data; boundary={boundary}"}, body))
    return " ".join(phrase["text"] for phrase in result.get("combinedPhrases", []))


def words(text):
    return re.findall(r"[a-z']+", text.lower().replace("\u2019", "'"))


def wav_seconds(path):
    with wave.open(str(path), "rb") as wav:
        return wav.getnframes() / wav.getframerate()


def main():
    parser = argparse.ArgumentParser(description="Generate Indian-accented English vocal takes.")
    parser.add_argument("spec", help="path to a media/lines/<song>.json spec")
    parser.add_argument("--only", help="comma-separated take names to (re)generate")
    parser.add_argument("--check", action="store_true", help="transcribe takes and score the match")
    args = parser.parse_args()

    line = json.loads(Path(args.spec).read_text(encoding="utf-8"))
    takes = line["takes"]
    if args.only:
        wanted = {name.strip() for name in args.only.split(",")}
        takes = [take for take in takes if take["name"] in wanted]
        if not takes:
            sys.exit(f"No takes named {sorted(wanted)} in {args.spec}")

    out_dir = ROOT / "media" / "vocals" / line["id"]
    out_dir.mkdir(parents=True, exist_ok=True)
    token = get_token()
    expected = words(" ".join(line["english"]))
    failed = 0

    for take in takes:
        path = out_dir / f'{take["name"]}.wav'
        try:
            if take["engine"] == "gpt":
                with wave.open(str(path), "wb") as wav:
                    wav.setnchannels(1)
                    wav.setsampwidth(2)
                    wav.setframerate(SAMPLE_RATE)
                    wav.writeframes(gpt_tts(token, take, line))
            elif take["engine"] == "speech":
                path.write_bytes(speech_tts(token, take, line))
            else:
                raise ValueError(f'unknown engine "{take["engine"]}"')

            report = f'{take["name"]:<26} {wav_seconds(path):5.1f}s'
            if args.check:
                heard = transcribe(token, path)
                score = difflib.SequenceMatcher(None, expected, words(heard)).ratio()
                report += f"  match {score:4.0%}  heard: {heard}"
            print(report, flush=True)
        except Exception as err:  # keep going so one bad voice doesn't block the rest
            failed += 1
            print(f'{take["name"]:<26} FAILED: {err}', file=sys.stderr, flush=True)

    print(f"\n{len(takes) - failed}/{len(takes)} takes in {out_dir.relative_to(ROOT)}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
