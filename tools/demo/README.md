# Narrated KBC walkthrough

The TV plays this local walkthrough after the intro and before Q1. Phones show
the rotating medallion and **Watch Computer Ji**. Nothing in the movie uses a
game song, a game option, or a reveal clip.

## One-time setup

Run from the repository root in PowerShell:

```powershell
npm ci --prefix game
npm ci --prefix tools\demo
az login
```

Requires Python 3.10+, Node 20+, Microsoft Edge, and ffmpeg with libx264/AAC.
No Python packages are needed. ffmpeg is found through `FFMPEG`, PATH, or the
winget `Gyan.FFmpeg` package, just like the caption-burning tool. The logged-in
Azure CLI identity must have access to the Foundry resource used by
`tools\tts\make_vocals.py`. `BM_FOUNDRY_RESOURCE` overrides its resource name.
Tokens are obtained in memory with Entra ID; no keys/tokens are written out.

## The three production commands

```powershell
python tools\demo\narrate.py
node tools\demo\capture.cjs
python tools\demo\build_demo.py
```

1. **Narrate:** splits every `say`/`caption` into matching sentences and refuses
   mismatched counts. Uses the named **stock** voice
   `hi-IN-Dhruv:MAI-Voice-2.1`, determined / +0%, with the script's per-line style
   overrides; the stock fallback is `hi-IN-MadhurNeural`. There is no voice
   cloning, person impersonation, or custom-voice endpoint. `--voice` accepts
   another named stock Microsoft neural/MAI voice.
   Raw TTS is cached by text + actual voice + style + rate; retakes additionally
   include their take number. Unchanged sentences do not incur synthesis calls
   on a rerun. Leading/trailing silence is trimmed, internal pauses are capped
   at `timing.maxPauseMs`, and configured sentence pauses are inserted.
   A line can override `timing.pauseAfterSentenceMs` with `pauseAfterSentenceMs`.
   Each cleaned sentence must pass the word-and-energy check below. Flagged
   sentences receive up to six primary-voice takes, including the original
   take 0, plus one final configured-stock-fallback take if needed.
   Both per-sentence and combined per-line 24 kHz mono WAVs are retained.
2. **Capture:** launches the real Express/Socket.IO game and Edge
   (`playwright-core`, `channel: 'msedge'`) with five practice teams. It uses
   an isolated `KBC_DATA_DIR` inside `out\`, on a spare port **>= 3100**, never
   port 3000. Set `KBC_DEMO_PORT` to choose the first candidate port.
   The existing `createServer({ questionData })` seam supplies 19 uniquely
   identified copies of **only** `mockQuestion`, never the production pool.
   Before opening anything, the script fails closed if the mock title or any
   decoy matches a production title or an `options[i][0]` in
   `media\Karaoke\kbc-options.json` (case/punctuation/diacritic insensitive).
   No song video is requested; the mock clip path cannot name a real clip.
   Every scene is captured, including portrait/landscape phones, private
   lifeline effects, the real round board, and HTML points/time cards.
   Final scenes restore an illustrative, valid **practice-only** save to avoid
   waiting through 19 real-time clocks; the two leaders share points but have
   different total times.
3. **Build:** makes frame-aligned, slowly zooming 1920×1080 / 30 fps scenes with
   highlights, progressive card/phone variants, and crossfades. The narration
   is levelled; the tune bed uses `bedGainDb`, an additional
   `duckUnderVoiceDb` under each spoken sentence with smooth attack/release,
   and the real sound cues use `cueGainDb`. A limiter prevents clipping.
   `--jobs 1` reduces encoder load.
   The captured top-right “KBC · HOW TO PLAY” kicker is removed before zooming
   or crossfading either image: the player's HTML heading is the only label.
   Top-left scene titles stay intact. Unchanged rendered segments are cached.
   The builder refuses stale/missing quality checks, unresolved flags, or WAVs
   whose bytes have changed since their check.

Outputs (all gitignored):

| File | Purpose |
|---|---|
| `game\assets\kbc-demo.mp4` | H.264 + AAC, 1080p30, faststart |
| `game\assets\kbc-demo.vtt` | One precisely timed Hinglish cue per spoken sentence |
| `game\assets\kbc-demo.json` | Duration and `{ id, title, start }` chapters |
| `tools\demo\out\narration.json` | WAVs, durations, actual voices, selected takes and word/energy checks |
| `tools\demo\out\narration-report.json` | All attempted takes, selected retakes, trims and unresolved flags |
| `tools\demo\out\narration-audit.json` | Cached checks of the current sentence WAVs (`--audit`) |
| `tools\demo\out\narration-verification.json` | Independent fresh transcription/check of every final sentence (`--verify`) |
| `tools\demo\out\scenes.json` | Complete, verified scene inventory |
| `tools\demo\out\timeline.json` | Sample-accurate voice/caption positions and frame-aligned scenes |
| `tools\demo\out\build-report.json` | Codec, duration, caption count and measured audio levels |

Keep the cache to make edits inexpensive; `out\` can otherwise be deleted and
rebuilt. Disposable game data and browser profiles are removed even on failure.
The game's runtime dependencies do not change, and no cloud connection is
needed at game night.

## Narration quality and retakes

Azure Fast Transcription's `phrases[].words[]` offsets/durations are retained,
not just its combined transcript. Monotonic token alignment finds extra words
before, inside or after the script, including repeated words. Normalization
accepts spelling/transliteration equivalents such as lock/लॉक, team/टीम,
options/ऑप्शन्स, Pass/पास, lifelines/लाइफ लाइन्स and scoreboard/स्कोर बोर्ड.
Numbers and numbered lifelines are key words: “उन्नीस” cannot pass as “उन्हीं”.
Only a small set of Hindi function words may be missing; extra words are never
ignored. Recall and precision remain in the report for inspection.

A separate 10 ms RMS envelope checks for untranscribed speech outside the
recognized word intervals, allowing 160 ms of timestamp uncertainty on either
side. A burst needs a span of at least 160 ms, 120 ms of voiced frames, and
peak RMS of at least 420 (16-bit PCM); the quiet/voiced boundary is RMS 210.
An isolated region is re-transcribed when an otherwise matching transcript
appears to have inaccurate timestamps. Only exact nearby token matches can
refine timing, and refinements must not expose another speech burst, even a
short repeated word. Silence alone is not evidence of babble: a correctly
recognized final word after a pause, such as “चौथी … पास”, is valid.

Take 0 retains its original cache identity and audio. Retakes add the take
number to the identity and replace Hindi sentence-ending danda with ASCII
periods for synthesis; the script and captions do not change. The first take
without extras, missing key words or unexplained energy wins. `--max-takes N`
sets a total limit from 1 to 7 (default 7: primary takes 0–5, fallback take 6).
The last allowed retake uses the configured stock fallback voice if all earlier
takes failed. If all fail, the tool can cut *only* leading/trailing
extras inside a quiet gap, then re-check the trimmed WAV; it never cuts around
interior extras or missing words. Raw takes and sample-exact trim boundaries
are retained. Otherwise it keeps the best take, lists it as flagged, and exits
nonzero rather than silently accepting it.

Normal reruns reuse audio and transcription caches deterministically. Inspect
the current output without synthesis, then perform a fresh check before
publishing:

```powershell
python tools\demo\narrate.py --audit
python tools\demo\narrate.py --verify
```

`--verify` bypasses the transcription cache for **every** final sentence WAV
(and any regional confirmation), records each audio SHA-256, and exits nonzero
if anything remains flagged. Its report must say `passed: true` and
`flagged: []`. If verification finds a new problem, rerun narration and verify
again before building. Keep `out\cache\` for repeatable take selection.

## Host-recorded narration

Record **your own** voice, one WAV per line key, e.g. `swagat-1.wav`,
`lifelines-8.wav`, `aarambh-2.wav`. Follow the `say` sentences, leaving at least
1 second of quiet at sentence boundaries; keep other pauses below 1 second.
PCM WAVs at other sample rates/channel counts are converted automatically.
The importer requires exactly the expected number of clear sentence breaks,
trims and caps silence, checks the recordings with the same transcription
process, and rebuilds exact sentence timings. It refuses ambiguous or missing
boundaries rather than guessing from word counts and misaligning captions.

Only these two commands need rerunning; existing captures are reused:

```powershell
python tools\demo\narrate.py --recordings .\my-demo-recordings
python tools\demo\build_demo.py
```

## Playback and checks

- **Computer Ji Rukiye** pauses; **Computer Ji Aage Badhe** resumes; the
  inapplicable button dims. **Khel Ka Aarambh** stops the movie and readies Q1.
- Seek with the slider or chapter ticks. Hover/drag shows the chapter name.
- Double ← / PageUp: back 10 s; double → / PageDown: forward 10 s, within
  **400 ms**. A single press never seeks. Space plays/pauses, C toggles captions,
  M mutes. A seek shows a centred ripple. Buttons blur so Space cannot
  accidentally start the game.
- Captions start on, with custom volume/mute controls. Controls hide after
  3 seconds of playback and return with the mouse/keyboard; paused controls
  stay visible.
- Host refresh restores position for the same game/playback run. Crash recovery
  or explicit **Resume Game** creates a fresh playback run and restarts the
  walkthrough. Finishing the video readies Q1 automatically.

Run `npm test` in `game\` for lifecycle, persistence, media and spoiler-guard
regressions, plus synthetic narration-detector cases when Python is available.
For visual QA use Edge and another isolated practice server, never
the live port/save. Check both 1920×1080 and 1280×720, a 390×844 demo phone,
every chapter start, caption alignment, the audio report, all four clicker keys,
Space after button clicks, refresh, controls and completion.
