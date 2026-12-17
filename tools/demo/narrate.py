"""Synthesize/check stock Hindi narration, or import the host's own per-line WAVs."""

import argparse
import array
import hashlib
import json
import math
import re
import subprocess
import sys
import time
import unicodedata
import urllib.error
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

from common import (OUT, RATE, ROOT, clean_audio, digest, ffmpeg, load_script, quiet_spans,
                    read_wav, script_lines, silence, write_json, write_wav)

sys.path.insert(0, str(ROOT / "tools" / "tts"))
import make_vocals as mv  # noqa: E402

NUMBERS = {"एक": "1", "दो": "2", "तीन": "3", "चार": "4", "पांच": "5", "पाँच": "5",
           "छह": "6", "सात": "7", "आठ": "8", "नौ": "9", "दस": "10", "उन्नीस": "19",
           "तीस": "30", "पचास": "50", "शून्य": "0", "fifty": "50", "फिफ्टी": "50"}
ALIAS_GROUPS = {
    "advice": ("एडवाइस",), "audience": ("ऑडियंस", "ऑडिएंस"),
    "battery": ("बैटरी",), "bollywood": ("बॉलीवुड",), "box": ("बॉक्स",),
    "browser": ("ब्राउजर",), "button": ("बटन",), "computer": ("कंप्यूटर", "कम्प्यूटर"),
    "connection": ("कनेक्शन",), "cross": ("क्रॉस",), "dip": ("डिप",),
    "double": ("डबल",), "edition": ("एडिशन",), "english": ("इंग्लिश",),
    "expert": ("एक्सपर्ट",), "final": ("फाइनल",), "hint": ("हिंट",),
    "ji": ("जी",), "join": ("जॉइन", "ज्वाइन"), "के बी सी": ("kbc", "केबीसी"),
    "बी सी": ("बीसी",), "life": ("लाइफ",), "life line": ("lifeline", "lifelines", "लाइफलाइन", "लाइफलाइन्स"),
    "line": ("lines", "लाइन", "लाइन्स", "लाइंस"), "link": ("लिंक",),
    "lock": ("लॉक",), "locked": ("लॉक्ड",), "logo": ("लोगो", "लोगों"),
    "network": ("नेटवर्क",), "offline": ("ऑफलाइन",),
    "option": ("options", "ऑप्शन", "ऑप्शन्स", "ऑप्शंस", "ऑप्शन्ज"),
    "pass": ("पास",), "phone": ("phones", "फोन", "फोन्स"),
    "point": ("points", "पॉइंट", "पॉइंट्स", "पॉइण्ट्स"),
    "poll": ("पोल", "पॉल"), "pressure": ("प्रेशर",), "result": ("रिजल्ट",),
    "round": ("राउंड",), "score": ("स्कोर",), "score board": ("scoreboard", "स्कोरबोर्ड"),
    "board": ("बोर्ड",), "screen": ("स्क्रीन",),
    "second": ("seconds", "सेकंड", "सेकंड्स", "सेकेंड", "सेकेंड्स", "सेकण्ड्स"),
    "signal": ("सिग्नल",), "tap": ("टैप",), "team": ("teams", "टीम", "टीम्स"),
    "time": ("टाइम",), "total": ("टोटल",), "trophy": ("ट्रोफी",), "video": ("वीडियो",),
    "ये": ("यह",), "वो": ("वह",), "ना": ("न",), "कि": ("की",),
    "है": ("हैं",), "घुमा": ("घूमा",), "खत्म": ("खतम",), "चाहे": ("चाहें",),
    "कौन से": ("कौनसे",), "रुपये": ("रुपए",),
    "@1": ("पहली",), "@2": ("दूसरी",), "@3": ("तीसरी",),
    "@4": ("चौथी",), "@5": ("पांचवीं", "पांचवी", "5वी", "5वीं"),
    "#50 #50": ("फिफ्टीफिफ्टी",),
}
ALIASES = {variant: canonical.split() for canonical, variants in ALIAS_GROUPS.items()
           for variant in (canonical, *variants)}
FUNCTION_WORDS = set("है का के कि को में पर से ने तो ये वो और या".split())
CHECK_VERSION = "words-energy-v1"


def stock_voice(name):
    if not re.fullmatch(r"[a-z]{2}-[A-Z]{2}-[A-Za-z0-9]+(?:Neural|:MAI-Voice-[\d.]+)", name):
        raise ValueError("Use a named stock Microsoft neural/MAI voice, never a custom/cloned voice")
    return name


def ssml(text, voice, style, rate, locale):
    body = escape(text)
    if style:
        body = f"<mstts:express-as style={quoteattr(style)}>{body}</mstts:express-as>"
    return ('<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" '
            'xmlns:mstts="https://www.w3.org/2001/mstts" '
            f'xml:lang={quoteattr(locale)}><voice name={quoteattr(voice)}>'
            f'<prosody rate={quoteattr(rate)}>{body}</prosody></voice></speak>')


def synth(token, text, voice, style, rate, locale):
    return mv.post(
        f"https://{mv.RESOURCE}.cognitiveservices.azure.com/tts/cognitiveservices/v1",
        {"Authorization": f"Bearer {token}", "Content-Type": "application/ssml+xml",
         "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm", "User-Agent": "kbc-demo"},
        ssml(text, voice, style, rate, locale).encode(),
    )


def network_retry(callback):
    for attempt in range(3):
        try:
            return callback()
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def fast_transcribe(token, path, locale, *, fresh=False):
    audio = path.read_bytes()
    identity = {"sha256": hashlib.sha256(audio).hexdigest(),
                "locale": locale, "apiVersion": mv.STT_API_VERSION}
    cache = OUT / "cache" / f"words-{digest(identity)}.json"
    cache.parent.mkdir(parents=True, exist_ok=True)
    if cache.exists() and not fresh:
        return json.loads(cache.read_text(encoding="utf-8"))
    boundary = uuid.uuid4().hex
    definition = json.dumps({"locales": [locale], "profanityFilterMode": "None"})
    body = b"".join([
        (f'--{boundary}\r\nContent-Disposition: form-data; name="definition"\r\n'
         f'Content-Type: application/json\r\n\r\n{definition}\r\n').encode(),
        (f'--{boundary}\r\nContent-Disposition: form-data; name="audio"; filename="{path.name}"\r\n'
         'Content-Type: audio/wav\r\n\r\n').encode(),
        audio, f"\r\n--{boundary}--\r\n".encode(),
    ])
    url = (f"https://{mv.RESOURCE}.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe"
           f"?api-version={mv.STT_API_VERSION}")
    response = json.loads(network_retry(lambda: mv.post(
        url, {"Authorization": f"Bearer {token}",
              "Content-Type": f"multipart/form-data; boundary={boundary}"}, body)))
    if any(phrase.get("text") and not phrase.get("words") for phrase in response.get("phrases", [])):
        raise ValueError("Fast transcription returned text without required word timestamps")
    write_json(cache, response)
    return response


def normalized_tokens(text):
    text = unicodedata.normalize("NFD", text.lower()).replace("\u093c", "").replace("\u0901", "\u0902")
    text = "".join(str(unicodedata.decimal(char)) if char.isdecimal() else char for char in text)
    text = re.sub(r"(?<=\d),(?=\d)", "", text)
    text = re.sub(r"₹\s*(\d+)", r"\1 रुपये", text)
    tokens = re.findall(r"\d+(?:वीं|वी)?|[a-z]+|[\u0900-\u0963\u0966-\u097f]+", text)
    result = []
    for token in tokens:
        if token in NUMBERS:
            result.append("#" + NUMBERS[token])
        elif token.isdecimal():
            if int(token) >= 1000 and int(token) % 1000 == 0:
                result.extend(["#" + str(int(token) // 1000), "हजार"])
            else:
                result.append("#" + str(int(token)))
        else:
            result.extend(ALIASES.get(token, [token]))
    return result


def align_tokens(wanted, actual):
    lengths = [[0] * (len(actual) + 1) for _ in range(len(wanted) + 1)]
    for left in range(len(wanted) - 1, -1, -1):
        for right in range(len(actual) - 1, -1, -1):
            lengths[left][right] = (1 + lengths[left + 1][right + 1] if wanted[left] == actual[right]
                                   else max(lengths[left + 1][right], lengths[left][right + 1]))
    left = right = 0
    matched = []
    while left < len(wanted) and right < len(actual):
        if wanted[left] == actual[right]:
            matched.append((left, right))
            left += 1
            right += 1
        elif lengths[left + 1][right] > lengths[left][right + 1]:
            left += 1
        else:
            right += 1
    return matched


def recall(said, heard):
    wanted, actual = normalized_tokens(said), normalized_tokens(heard)
    matched = align_tokens(wanted, actual)
    included = {left for left, _right in matched}
    return (round(len(matched) / max(1, len(wanted)), 3),
            [word for index, word in enumerate(wanted) if index not in included])


def unexplained_energy(samples, words, *, minimum_span_ms=160, minimum_voiced_ms=120):
    window = RATE // 100
    intervals = sorted((max(0, word["offsetMilliseconds"] - 160),
                        word["offsetMilliseconds"] + word["durationMilliseconds"] + 160)
                       for word in words)
    index = 0
    bursts = []
    current = None
    for at in range(0, len(samples), window):
        frame = samples[at:at + window]
        start, end = at * 1000 / RATE, (at + len(frame)) * 1000 / RATE
        middle = (start + end) / 2
        while index < len(intervals) and intervals[index][1] < middle:
            index += 1
        covered = index < len(intervals) and intervals[index][0] <= middle <= intervals[index][1]
        rms = math.sqrt(sum(value * value for value in frame) / max(1, len(frame)))
        if not covered and rms >= 210:
            if current is None or start - current["end"] > 60:
                current = {"start": start, "end": end, "voicedMs": end - start, "peakRms": rms}
                bursts.append(current)
            else:
                current["end"] = end
                current["voicedMs"] += end - start
                current["peakRms"] = max(current["peakRms"], rms)
    return [{key: round(value, 2) for key, value in burst.items()}
            for burst in bursts
            if burst["end"] - burst["start"] >= minimum_span_ms and
            burst["voicedMs"] >= minimum_voiced_ms and burst["peakRms"] >= 420]


def check_speech(say, samples, response):
    words = sorted((word for phrase in response.get("phrases", []) for word in phrase.get("words", [])),
                   key=lambda word: word["offsetMilliseconds"])
    actual = []
    for index, word in enumerate(words):
        for value in normalized_tokens(word["text"]):
            actual.append({"token": value, "word": index})
    wanted = normalized_tokens(say)
    matches = align_tokens(wanted, [word["token"] for word in actual])
    matched_left, matched_right = {left for left, _right in matches}, {right for _left, right in matches}
    missing = [word for index, word in enumerate(wanted) if index not in matched_left]
    missing_keys = [word for word in missing if word not in FUNCTION_WORDS]
    matched_words = sorted({actual[right]["word"] for _left, right in matches})
    extras = []
    for index in sorted({word["word"] for at, word in enumerate(actual) if at not in matched_right}):
        word = words[index]
        where = ("before-script" if matched_words and index < matched_words[0] else
                 "after-script" if matched_words and index > matched_words[-1] else "inside-script")
        extras.append({"text": word["text"], "start": word["offsetMilliseconds"],
                       "end": word["offsetMilliseconds"] + word["durationMilliseconds"], "where": where})
    energy = unexplained_energy(samples, words)
    span = ([words[matched_words[0]]["offsetMilliseconds"],
             words[matched_words[-1]]["offsetMilliseconds"] + words[matched_words[-1]]["durationMilliseconds"]]
            if matched_words else None)
    return {"checkVersion": CHECK_VERSION, "heard": " ".join(word["text"] for word in words),
            "recall": round(len(matches) / max(1, len(wanted)), 3),
            "precision": round(len(matches) / max(1, len(actual)), 3),
            "missing": missing, "missingKeyWords": missing_keys, "extraWords": extras,
            "unexplainedEnergy": energy, "matchedSpanMs": span,
            "firstWordEndMs": (words[matched_words[0]]["offsetMilliseconds"] +
                               words[matched_words[0]]["durationMilliseconds"]) if matched_words else None,
            "lastWordStartMs": words[matched_words[-1]]["offsetMilliseconds"] if matched_words else None,
            "flagged": bool(extras or missing_keys or energy or not matched_words)}


def split_recording(samples, pairs, key):
    if len(pairs) == 1:
        return [samples]
    gaps = [(start, end) for start, end in quiet_spans(samples)
            if start > RATE * .1 and end < len(samples) - RATE * .1 and end - start >= RATE]
    if len(gaps) != len(pairs) - 1:
        raise ValueError(f"{key}: expected {len(pairs) - 1} sentence breaks of at least 1 second, "
                         f"found {len(gaps)}; keep other pauses below 1 second")
    boundaries = [0, *((start + end) // 2 for start, end in gaps), len(samples)]
    return [samples[start:end] for start, end in zip(boundaries, boundaries[1:])]


def inspect_audio(token, path, say, locale, *, fresh=False):
    samples = read_wav(path)
    response = fast_transcribe(token, path, locale, fresh=fresh)
    quality = check_speech(say, samples, response)
    refinements = []
    if quality["extraWords"] or quality["missingKeyWords"]:
        return {**quality, "timingRefinements": refinements}
    words = sorted((dict(word) for phrase in response.get("phrases", []) for word in phrase.get("words", [])),
                   key=lambda word: word["offsetMilliseconds"])
    previous_energy = unexplained_energy(samples, words, minimum_span_ms=60, minimum_voiced_ms=60)
    for region in quality["unexplainedEnergy"]:
        first = max(0, round((region["start"] - 160) * RATE / 1000))
        last = min(len(samples), round((region["end"] + 160) * RATE / 1000))
        target = OUT / "cache" / f"region-{digest(samples[first:last].tolist())}.wav"
        write_wav(target, samples[first:last])
        regional = fast_transcribe(token, target, locale, fresh=fresh)
        local = [dict(word) for phrase in regional.get("phrases", []) for word in phrase.get("words", [])]
        tokens = [value for word in local for value in normalized_tokens(word["text"])]
        if not tokens:
            continue
        before = [index for index, word in enumerate(words)
                  if word["offsetMilliseconds"] + word["durationMilliseconds"] <= region["start"]][-2:]
        after = [index for index, word in enumerate(words) if word["offsetMilliseconds"] >= region["end"]][:2]
        nearby = sorted(set(before + after))
        candidates = [(left, right) for left in nearby for right in nearby if right >= left and
                      [value for word in words[left:right + 1] for value in normalized_tokens(word["text"])] == tokens]
        if not candidates:
            continue
        left, right = min(candidates, key=lambda span: abs(
            (words[span[0]]["offsetMilliseconds"] +
             words[span[1]]["offsetMilliseconds"] + words[span[1]]["durationMilliseconds"]) / 2 -
            (region["start"] + region["end"]) / 2))
        for word in local:
            word["offsetMilliseconds"] += first * 1000 / RATE
        if len(local) == right - left + 1:
            for original, revised in zip(words[left:right + 1], local):
                old_start = original["offsetMilliseconds"]
                old_end = old_start + original["durationMilliseconds"]
                new_start = revised["offsetMilliseconds"]
                new_end = new_start + revised["durationMilliseconds"]
                bridge = samples[round(min(old_end, new_end) * RATE / 1000):
                                 round(max(old_start, new_start) * RATE / 1000)]
                # Never explain a second burst across a real pause as the same word.
                if max((end - start for start, end in quiet_spans(bridge)), default=0) < RATE * .2:
                    revised["offsetMilliseconds"] = min(old_start, new_start)
                    revised["durationMilliseconds"] = max(old_end, new_end) - revised["offsetMilliseconds"]
        revised = words[:left] + local + words[right + 1:]
        revised_energy = unexplained_energy(samples, revised, minimum_span_ms=60, minimum_voiced_ms=60)
        # A timestamp correction must not hide an earlier rendition of the same word.
        if any(not any(burst["start"] >= previous["start"] - 60 and
                       burst["end"] <= previous["end"] + 60 for previous in previous_energy)
               for burst in revised_energy):
            continue
        checked = check_speech(say, samples, {"phrases": [{"words": revised}]})
        if (not checked["extraWords"] and not checked["missingKeyWords"] and
                sum(item["voicedMs"] for item in checked["unexplainedEnergy"]) <
                sum(item["voicedMs"] for item in quality["unexplainedEnergy"])):
            words = sorted(revised, key=lambda word: word["offsetMilliseconds"])
            previous_energy = revised_energy
            quality = checked
            refinements.append({"regionMs": [region["start"], region["end"]],
                                "heard": " ".join(word["text"] for word in local)})
    return {**quality, "timingRefinements": refinements}


def take_identity(say, voice, style, rate, take):
    identity = {"text": say.replace("।", ".") if take else say,
                "voice": voice, "style": style, "rate": rate}
    if take:
        identity["take"] = take
    return identity


def quality_rank(take):
    return (take["flagged"], sum(word.startswith(("#", "@")) for word in take["missingKeyWords"]),
            len(take["extraWords"]) + len(take["missingKeyWords"]),
            sum(region["voicedMs"] for region in take["unexplainedEnergy"]),
            1 - take["recall"], take["take"])


def trim_edges(token, source, say, locale, max_pause):
    span = source["matchedSpanMs"]
    if (not span or source["missingKeyWords"] or
            any(word["where"] == "inside-script" for word in source["extraWords"]) or
            any(region["start"] > span[0] + 160 and region["end"] < span[1] - 160
                for region in source["unexplainedEnergy"])):
        return None
    path = OUT / source["file"]
    samples = read_wav(path)
    gaps = [(start, end) for start, end in quiet_spans(samples) if end - start >= RATE * .08]
    head = [word["end"] for word in source["extraWords"] if word["where"] == "before-script"]
    head += [region["end"] for region in source["unexplainedEnergy"] if region["end"] <= span[0] + 160]
    tail = [word["start"] for word in source["extraWords"] if word["where"] == "after-script"]
    tail += [region["start"] for region in source["unexplainedEnergy"] if region["start"] >= span[1] - 160]
    first, last = 0, len(samples)
    if head:
        available = [(start, end) for start, end in gaps
                     if start * 1000 / RATE >= max(head) - 160 and
                     end * 1000 / RATE <= source["firstWordEndMs"]]
        if not available:
            return None
        first = sum(available[0]) // 2
    if tail:
        available = [(start, end) for start, end in gaps
                     if start * 1000 / RATE >= source["lastWordStartMs"] and
                     end * 1000 / RATE <= min(tail) + 160]
        if not available:
            return None
        last = sum(available[-1]) // 2
    if first >= last or (first == 0 and last == len(samples)):
        return None
    cleaned, _edges, _capped = clean_audio(samples[first:last], max_pause)
    target = path.with_name(f"{path.stem}-edge-{first}-{last}.wav")
    write_wav(target, cleaned)
    quality = inspect_audio(token, target, say, locale)
    return {**source, **quality, "file": str(target.relative_to(OUT)),
            "samples": len(cleaned), "seconds": len(cleaned) / RATE,
            "audioSha256": hashlib.sha256(target.read_bytes()).hexdigest(),
            "trim": {"startSample": first, "endSample": last, "sourceFile": source["file"]}}


def audit_existing(token, locale, *, fresh):
    manifest = json.loads((OUT / "narration.json").read_text(encoding="utf-8"))
    jobs = [(f"{line['key']}-{number}", sentence) for line in manifest["lines"]
            for number, sentence in enumerate(line["sentences"], 1)]

    def inspect(job):
        key, sentence = job
        path = OUT / sentence["file"]
        quality = inspect_audio(token, path, sentence["say"], locale, fresh=fresh)
        print(f"{key:<18} {'CHECK' if quality['flagged'] else 'clean'}", flush=True)
        return {"id": key, "file": sentence["file"], "take": sentence.get("take", 0),
                "audioSha256": hashlib.sha256(path.read_bytes()).hexdigest(), **quality}

    with ThreadPoolExecutor(max_workers=4) as executor:
        rows = list(executor.map(inspect, jobs))
    flagged = [row["id"] for row in rows if row["flagged"]]
    name = "narration-verification.json" if fresh else "narration-audit.json"
    write_json(OUT / name, {"checkVersion": CHECK_VERSION, "freshTranscription": fresh,
                          "sentences": rows, "flagged": flagged, "passed": not flagged})
    print(f"\n{len(rows)} sentences checked; {len(flagged)} still flagged. tools\\demo\\out\\{name}")
    return bool(flagged)


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="backslashreplace")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--voice", help="named stock Microsoft voice; defaults to demo-script.json")
    parser.add_argument("--recordings", type=Path, help="host's own recordings: one <chapter>-<line>.wav per line")
    parser.add_argument("--max-takes", type=int, choices=range(1, 8), default=7,
                        help="maximum takes including original 0 (default: six primary takes plus one stock fallback)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--audit", action="store_true", help="check existing sentence WAVs without synthesis")
    mode.add_argument("--verify", action="store_true", help="freshly transcribe every final sentence WAV, without synthesis")
    args = parser.parse_args()
    data = load_script()
    jobs = list(script_lines(data))
    voice = {**data["voice"]}
    if args.voice:
        voice["name"] = args.voice
    stock_voice(voice["name"])
    stock_voice(voice["fallback"])
    cache = OUT / "cache"
    cache.mkdir(parents=True, exist_ok=True)
    token = mv.get_token()
    if args.audit or args.verify:
        return audit_existing(token, voice["locale"], fresh=args.verify)
    max_pause = data["timing"]["maxPauseMs"]

    def sentence_job(key, number, say, caption, line, recorded=None):
        style = line.get("style", voice.get("style"))
        attempts = []
        for take in range(args.max_takes if recorded is None else 1):
            selected = voice["name"]
            identity = None
            raw = recorded
            if recorded is None:
                candidates = list(dict.fromkeys([voice["name"], voice["fallback"]]))
                if take and take == args.max_takes - 1:
                    candidates = [voice["fallback"]]
                identities = {candidate: take_identity(say, candidate, style if candidate == voice["name"] else None,
                                                       voice["rate"], take) for candidate in candidates}
                cached = [candidate for candidate in candidates
                          if (cache / f"{digest(identities[candidate])}.wav").is_file()]
                candidates = cached + [candidate for candidate in candidates if candidate not in cached]
                for at, candidate in enumerate(candidates):
                    selected = candidate
                    identity = identities[candidate]
                    raw_path = cache / f"{digest(identity)}.wav"
                    try:
                        if not raw_path.exists():
                            payload = network_retry(lambda: synth(
                                token, identity["text"], candidate, identity["style"], voice["rate"], voice["locale"]))
                            temporary = raw_path.with_suffix(".wav.new")
                            temporary.write_bytes(payload)
                            temporary.replace(raw_path)
                        raw = read_wav(raw_path)
                        break
                    except Exception as error:
                        if at == len(candidates) - 1:
                            raise
                        print(f"{key}-{number}: {error}; trying stock {candidates[at + 1]}", flush=True)
                hashed = digest(identity)
            else:
                selected = "host-recording"
                hashed = digest({"recording": digest(recorded.tolist()), "text": say})
            cleaned, _edges, capped = clean_audio(raw, max_pause)
            prepared = cache / f"{hashed}-clean-{digest([max_pause, 'trim-v1'])[:12]}.wav"
            write_wav(prepared, cleaned)
            quality = inspect_audio(token, prepared, say, voice["locale"])
            attempt = {"take": take, "voice": selected, "cacheKey": hashed,
                       "ttsText": identity["text"] if identity else say,
                       "file": str(prepared.relative_to(OUT)), "samples": len(cleaned),
                       "seconds": round(len(cleaned) / RATE, 6), "cappedSilenceSeconds": capped,
                       "audioSha256": hashlib.sha256(prepared.read_bytes()).hexdigest(),
                       **quality}
            attempts.append(attempt)
            if not quality["flagged"]:
                break
            print(f"{key}-{number} take {take}: CHECK "
                  f"extras={[word['text'] for word in quality['extraWords']]} "
                  f"missing={quality['missingKeyWords']} energy={len(quality['unexplainedEnergy'])}", flush=True)
        selected = min(attempts, key=quality_rank)
        if selected["flagged"]:
            for attempt in sorted(attempts, key=quality_rank):
                trimmed = trim_edges(token, attempt, say, voice["locale"], max_pause)
                if trimmed:
                    attempts.append(trimmed)
                    if not trimmed["flagged"]:
                        selected = trimmed
                        break
            else:
                selected = min(attempts, key=quality_rank)
        path = OUT / f"{key}-{number}.wav"
        write_wav(path, read_wav(OUT / selected["file"]))
        return {**selected, "file": path.name, "say": say, "caption": caption, "attempts": attempts}

    def line_job(job):
        chapter, key, line, pairs = job
        recorded = [None] * len(pairs)
        if args.recordings:
            source = args.recordings / f"{key}.wav"
            if not source.is_file():
                raise FileNotFoundError(f"Missing host recording: {source}")
            converted = OUT / f"{key}-import.wav"
            try:
                subprocess.run([ffmpeg(), "-v", "error", "-y", "-i", str(source),
                                "-ar", str(RATE), "-ac", "1", "-c:a", "pcm_s16le", str(converted)], check=True)
                recorded = split_recording(read_wav(converted), pairs, key)
            finally:
                converted.unlink(missing_ok=True)
        rows = [sentence_job(key, index, say, caption, line, sample)
                for index, ((say, caption), sample) in enumerate(zip(pairs, recorded), 1)]
        joined = array.array("h")
        for index, row in enumerate(rows):
            if index:
                joined.extend(silence(line.get(
                    "pauseAfterSentenceMs", data["timing"]["pauseAfterSentenceMs"])))
            joined.extend(read_wav(OUT / row["file"]))
        write_wav(OUT / f"{key}.wav", joined)
        flagged = [index for index, row in enumerate(rows, 1) if row["flagged"]]
        print(f"{key:<15} {len(joined) / RATE:6.2f}s  recall "
              f"{min(row['recall'] for row in rows):.0%}" +
              (f"  CHECK sentences {flagged}" if flagged else ""), flush=True)
        return {"key": key, "chapter": chapter["id"], "scene": line["scene"], "file": f"{key}.wav",
                "seconds": len(joined) / RATE, "sentences": rows}

    with ThreadPoolExecutor(max_workers=4) as executor:
        lines = list(executor.map(line_job, jobs))
    manifest = {"version": 2, "checkVersion": CHECK_VERSION, "scriptHash": digest(data), "voice": voice,
                "source": "host-recordings" if args.recordings else "stock-microsoft-voice",
                "timing": data["timing"], "lines": lines}
    write_json(OUT / "narration.json", manifest)
    from common import plan
    timeline = plan(data, manifest)
    flags = sum(row["flagged"] for line in lines for row in line["sentences"])
    rows = [{"id": f"{line['key']}-{number}", **sentence}
            for line in lines for number, sentence in enumerate(line["sentences"], 1)]
    write_json(OUT / "narration-report.json", {
        "checkVersion": CHECK_VERSION, "duration": timeline["duration"], "maxTakes": args.max_takes,
        "retakes": [{"id": row["id"], "take": row["take"], "voice": row["voice"],
                     **({"trim": row["trim"]} if row.get("trim") else {})}
                    for row in rows if row["take"] or row.get("trim")],
        "flagged": [row["id"] for row in rows if row["flagged"]], "sentences": rows,
    })
    print(f"\n{len(lines)} lines, {sum(len(line['sentences']) for line in lines)} sentences; "
          f"{timeline['duration']:.2f}s ({timeline['duration'] / 60:.2f} min). "
          f"{flags} quality flags in tools\\demo\\out\\narration-report.json.")
    return bool(flags)


if __name__ == "__main__":
    raise SystemExit(main())
