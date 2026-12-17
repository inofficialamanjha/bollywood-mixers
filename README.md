# Bollywood Mixers 🎶

A house-party game played over LAN. Teams hear a Bollywood song whose **Hindi vocals are replaced with English** while the original music stays, and they race to name the song.

## How a game works

The game is played as **KBC (Kaun Banega Crorepati) for Bollywood**. The host controls the server on the laptop, and each team's group leader plays from a phone.

- Guests split into **teams of about 5**. Each team joins the host's server from one phone.
- A game has **20 songs**. For each one, teams pick the song from **four options** on their phone.
- Among the teams that pick the right option, the order they pressed in decides the points:

  | Order | Points |
  |---|---|
  | 1st | 3 |
  | 2nd | 2 |
  | 3rd | 1 |

- Teams can use **lifelines**:
  - **Audience Poll:** see the answers the other teams submitted.
  - **50:50:** two wrong options are removed.
  - **Expert Advice:** the best hint for the song. It always names the film.
  - **2x:** an advantage rather than a lifeline. It doubles the team's score.
- After 20 songs, the team with the **most points wins**.

This replaces the first idea, where teams typed guesses into a timestamped chat and the host ranked them 3/2/0.

## Status

- [x] Song shortlist: 40 songs + 1 demo → [`docs/song-shortlist.md`](docs/song-shortlist.md)
- [x] Demo vocal takes: six Indian-accent English takes of the *Kuch Kuch Hota Hai* hook (see [Media prep](#media-prep))
- [x] Demo translated song: the English line on the *Kuch Kuch Hota Hai* karaoke tune (see [Translated songs](#translated-songs))
- [ ] Pick the final 20 and their running order
- [x] English hook lines for all 37 captured songs (the demo + 36 of the shortlist), kept as reference in `media/Karaoke/english-hooks.json`
- [ ] Game clips: a ~20-second clip per song, with the English of its lines on the audience screen → [`media/Karaoke/english-hooks.html`](media/Karaoke/english-hooks.html) (in progress; see [Game clips](#game-clips))
- [ ] Translated songs for the final 20 (kept locally, never committed)
- [x] Game, phase 1: the KBC poster, Start Server, teams joining from their phones, and Start Game (see [The game app](#the-game-app))
- [ ] Game, next phases: questions, lifelines, scoring and the winner

## Open decisions

- **Tie for the overall win:** the tie-break rule is still to be decided.

## The game app

`game/` holds the game, built phase by phase. **Phase 1** is joining: the *KBC Bollywood Edition* poster with **Start Server**, a lobby that teams join from their phones, and **Start Game**. More detail is in [`game/README.md`](game/README.md).

```powershell
cd game
npm ci      # once; needs Node.js 20+
npm start
```

- On the host laptop, open **http://localhost:3000**, put it on the TV, and select **Start Server**.
- Each team leader scans the QR code on the screen, or opens the Teams URL the server prints, on the same Wi-Fi.
- With at least 2 teams in, select **Start Game**.
- If phones can't connect, allow Node through Windows Firewall on private networks.
- Restarting the server clears the room. `npm test` runs the server tests.

## Media prep

English vocals are generated with text-to-speech on Azure AI Foundry, in an Indian/Hindi accent, and then placed on each song's tune.

- **Line specs** live in `media/lines/<song>.json`: the original Hindi hook, the English line split into phrases, delivery notes, and the voices ("takes") to try.
- **`tools/tts/make_vocals.py`** turns a spec into one WAV per take in `media/vocals/<song>/` (24 kHz, 16-bit mono). The WAVs are gitignored; rerun the script to regenerate them.

```powershell
az login   # once; the Foundry resource uses Entra ID because key auth is disabled
python tools\tts\make_vocals.py media\lines\kuch-kuch-hota-hai.json --check
python tools\tts\make_vocals.py media\lines\kuch-kuch-hota-hai.json --only gpt-ash-male
```

- `--check` transcribes each take and scores it against the English line. That catches garbled words but not the accent, so listen to the takes too.
- Two engines:
  - `gpt` uses the `gpt-4o-mini-tts` deployment, steered by the spec's `delivery` text, with one request per phrase.
  - `speech` uses Azure Speech en-IN and hi-IN neural voices via SSML. A take can set `rate` (default `-20%`).
- Every take puts a pause between phrases (`pause_ms`, default 700) so the mixer can find them.
- GPT voices vary from run to run and occasionally repeat or add words. If `--check` scores a take under 100%, regenerate it with `--only`.
- The script defaults to the `jhaaman-hack-2026-foundry` resource. Override it with `BM_FOUNDRY_RESOURCE`, and the TTS deployment with `BM_TTS_DEPLOYMENT`.
- Requirements: Python 3 (standard library only), the Azure CLI, and a data-plane role on the resource such as *Cognitive Services User*.

### Translated songs

**`tools/mix/make_translated.py`** puts a take onto the song's karaoke tune and writes the clip the game plays, as an MP3 (gitignored).

```powershell
python tools\mix\make_translated.py media\lines\kuch-kuch-hota-hai.json               # default take
python tools\mix\make_translated.py media\lines\kuch-kuch-hota-hai.json --take gpt-ash-male
python tools\mix\make_translated.py media\lines\kuch-kuch-hota-hai.json --all-takes   # also every take, to compare
```

- The demo writes `media/Translated/Kuch Kuch Hota Hai.mp3`. `--all-takes` adds `media/Translated/Kuch Kuch Hota Hai - takes/<take>.mp3`.
- The spec's `mix` section says what goes where:
  - `tune`: the karaoke file. `clip`: the `[start, end]` seconds of it to keep. `fade`: `[in, out]` seconds.
  - `placements`: where each English phrase goes, in seconds on the tune, covering the span where the Hindi phrase was sung.
  - `take`: the default take. `output`: where the MP3 goes. `vocal_gain_db` (optional): extra vocal level.
  - `original` and `original_offset` are for reference: the original song, and how many seconds later the same music plays in it than in the tune. The demo's placements came from lining the two up and finding where the singer's voice is.
- The take is split into phrases at its pauses. Each phrase is time-stretched to fill its slot, with pitch kept, at most 1.3× slower or 0.7× faster.
- The music ducks about 5 dB under the voice, and the clip is normalised to −16 LUFS so every song plays at the same volume.
- The English is spoken in rhythm over the tune, not sung.
- Requirements: ffmpeg with librubberband (`winget install Gyan.FFmpeg`). The script also finds a winget install that isn't on PATH yet, or you can set `FFMPEG`.

### Game clips

The game clips are about 20 seconds each and live in `media/Karaoke/` (video is never committed). While a clip plays, the room watches [`media/Karaoke/english-hooks.html`](media/Karaoke/english-hooks.html), the audience screen. It has one slide per clip, labelled "Song 1", "Song 2" and so on, showing only the English of the lines sung in that clip. It never shows a title, film, singer or Hindi, so it can't give the answer away.

- Open the page on the TV and press F11 for full screen.
- → , Space, Enter or Page Down goes to the next song; ←, Backspace or Page Up goes back; Home goes to the start. Type a song number to jump to it (0 for the start).
- The ‹ › buttons at the bottom do the same, and a link like `english-hooks.html#song-3` opens that song.

**Adding a clip.** In `media/Karaoke/english-hooks.json`, give the song's entry `clip` (the video's file name in `media/Karaoke/`) and `clip_no` (its number on the screen). Make its `lines` exactly the lines sung in the clip, one English line per Hindi line. Each line also keeps a `cue` (its opening Hindi words) and its `singer`; these are never shown. Then rebuild the page:

```powershell
python tools\hooks\build_hooks_html.py
```

- The build prints which song each number is, as the host's answer key.
- It warns when a `clip` file is missing and lists the videos in `media/Karaoke/` that have no lines yet.
- It stops with a message if a `clip_no` is missing or used twice.

The JSON also keeps English hook lines for the songs without a clip yet (37 captured in all: the demo + 36 of the shortlist). Its `not_captured` list names the shortlist songs with no video yet: Dhoom Machale, Kajra Re, Beedi and Badtameez Dil. When you capture one, add its song entry and take it off that list.

**Host outline.** [`media/Karaoke/Outline.html`](media/Karaoke/Outline.html) is the host's KBC sheet. For each clip it shows:

- the English lines;
- the four options, A to D;
- the answer;
- the two options left after 50:50;
- the Expert Advice hint, which always names the film.

The data is in `media/Karaoke/kbc-options.json`. Rebuild the page with `python tools\hooks\build_outline_html.py`.

**Reveal clips.** For the answer reveal, `tools\hooks\burn_captions.py` burns each clip's English lines into the video as bottom captions. It writes the result to `game/reveal/` under the same file name; those videos are never committed either.

The timings are in `media/Karaoke/captions.json`. Each song has a list of `[start, end, line]` entries: `start` and `end` are seconds into the clip, and `line` is the 1-based number of the line in that song's `lines`. Parts of a clip that have no English line, such as a title hook or chorus, stay uncaptioned.

```powershell
python tools\hooks\burn_captions.py              # every song in captions.json
python tools\hooks\burn_captions.py "Kesariya"   # only the titles given
```

It needs ffmpeg with libass; the winget build above has it.

## Repo notes

- `game/` holds the game app (Node.js, Express and Socket.IO). Its `assets/` and `reveal/` media are never committed.
- `docs/` holds game design docs, such as the song shortlist.
- `media/lines/` holds the per-song line specs. `media/Karaoke/` holds the game clips (never committed) and their English lines. `tools/` holds the media-prep scripts.
- `.ref/` holds a local copy of *Office Scribble*, used as the reference codebase. It is not tracked because it has its own git repo.
- Audio is **never committed**: song audio is copyrighted, and vocal takes can be regenerated. `.gitignore` blocks common audio and video formats.
