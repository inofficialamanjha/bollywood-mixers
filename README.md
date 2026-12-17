# Bollywood Mixers 🎶

A house-party game played over LAN. Teams hear a Bollywood song whose **Hindi vocals are replaced with English** while the original music stays, and they race to name the song.

## How a game works

The game is played as **KBC (Kaun Banega Crorepati) for Bollywood**. The host controls the server on the laptop, and each team's group leader plays from a phone.

- Guests split into **teams of about 5**. Each team joins the host's server from one phone. One team is enough to play.
- A game has **19 questions**, using all 19 playable songs and climbing KBC's money ladder from ₹1,000 to ₹7 Crore. Each question is the English translation of a famous song's lines, and teams have **30 seconds** to pick the song from **four options** on their phone.
- Among the teams that lock the right option, the order they locked in decides the points:

  | Order | Points |
  |---|---|
  | 1st | 3 |
  | 2nd | 2 |
  | 3rd | 1 |

- Each team has **five lifelines for the whole game**, each kind usable once and **at most one per question**:
  - **Audience Poll:** see anonymous percentages from other teams' locks so far; unavailable in a solo game or before another team locks.
  - **50:50:** two wrong options are removed.
  - **Expert Advice:** the best hint for the song. It always names the film.
  - **Pass:** take 3 points immediately and leave that question's 3/2/1 scoring.
  - **Double Dip:** lock a second, different option; either can be correct, timed by the correct lock.
- After each answer, Computer Ji (the TV) plays the song's real clip with the English lines as captions.
- After the 19th question, the team with the **most points wins** the ₹7 Crore. Equal points are decided by **lowest total response time**, not extra questions. A place is shared only when both points and exact total milliseconds match; join order breaks display ties.
- Each revealed round contributes its correct scoring lock's time, its first wrong lock's time, or the time Pass was used. Double Dip uses the correct lock, otherwise its first lock. No answer, being offline or not yet joined counts the full **30 seconds**; all times are capped at 30 seconds. Only revealed rounds enter the total. Round Results, phone scoreboards and the TV final scoreboard show times to two decimals.

The ladder has **19 rungs**: ₹1,000 · 2,000 · 3,000 · 5,000 · 10,000 · 20,000 · 40,000 · 80,000 · 1,60,000 · 3,20,000 · 6,40,000 · 12,50,000 · 25,00,000 · 50,00,000 · 75,00,000 · 1 Crore · 2 Crore · 5 Crore · 7 Crore. Q5 and Q10 remain milestones. There are no reserved songs or tie-breaker rounds.

This replaces the first idea, where teams typed guesses into a timestamped chat and the host ranked them 3/2/0.

## Status

- [x] Song shortlist: 40 songs + 1 demo → [`docs/song-shortlist.md`](docs/song-shortlist.md)
- [x] Demo vocal takes: six Indian-accent English takes of the *Kuch Kuch Hota Hai* hook (see [Media prep](#media-prep))
- [x] Demo translated song: the English line on the *Kuch Kuch Hota Hai* karaoke tune (see [Translated songs](#translated-songs))
- [x] 19 playable songs selected; each game shuffles all 19 into its main rounds
- [x] English hook lines for all 37 captured songs (the demo + 36 of the shortlist), kept as reference in `media/Karaoke/english-hooks.json`
- [ ] Game clips: a ~20-second clip per song, with the English of its lines on the audience screen → [`media/Karaoke/english-hooks.html`](media/Karaoke/english-hooks.html) (in progress; see [Game clips](#game-clips))
- [ ] Translated songs for the 19 main-round songs (kept locally, never committed)
- [x] Game, phase 1: the KBC poster, Start Server, teams joining from their phones, and Start Game (see [The game app](#the-game-app))
- [x] Game, phase II: the intro, timed questions, answer locks, reveal clips, standings between questions, the winner announcement and the final scoreboard, with rejoining, crash recovery and connectivity notices
- [x] Game, phase III: five once-per-game lifelines (one per question), phone Round Results and scoreboards, 19 main questions and total-time ranking
- [ ] Game, phase IV: a narrated demo walkthrough before Q1

## The game app

`game/` holds the game, built phase by phase. **Phase 1** is joining: the *KBC Bollywood Edition* poster with **Start Server**, a lobby that teams join from their phones, and **Start Game**. **Phase II** is the game itself: the KBC intro, each question with **Computer Ji Prashn Dikhaye** (the lines, four options and the 30-second clock), **Computer Ji Uttar Dikhaye** (the answer, then the real clip) and **Computer Ji Aagla Prashn**, and finally **Computer Ji Winner Ghoshit Kijiye** and the final scoreboard. **Phase III** adds the lifelines and live phone scoreboards; the game now runs all **19 questions**, ranking by score then total time. Q19's phone Round Results hides both totals until the TV winner reveal. More detail is in [`game/README.md`](game/README.md).

```powershell
cd game
npm ci      # once; needs Node.js 20+
npm start
```

- On the host laptop, open **http://localhost:3000**, put it on the TV, and select **Start Server**.
- Each team leader scans the QR code on the screen, or opens the Teams URL the server prints, on the same Wi-Fi.
- With at least one team in, select **Start Game**.
- If phones can't connect, allow Node through Windows Firewall on private networks.
- A team whose phone closes the browser reopens the same link and gets its team, score and answer back.
- The game is saved as it goes. If Node crashes, it restarts and resumes by itself; after a manual restart, the poster offers **Resume Game**. `npm test` runs the tests.
- The game sounds, intro video and reveal clips stay local and are never committed; see [Game clips](#game-clips).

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

**Game sounds.** `tools\sfx\cut_kbc_sounds.py` cuts the game's sounds out of two sources in `game/assets/`, the KBC sound pack `KBC Multiple Effects.mp3` and `7 Crore Winner Announcement.m4a`. It writes the sounds to `game/assets/`; they are never committed. Each cut follows the host's timings, trimmed to the silence around the sound, with a short fade at each end. The pack's level is kept as it is. The winner announcement is about 9 dB quieter, so it gets +9 dB to match.

| File | Cut from | Used for |
|---|---|---|
| `kbc-question-reveal.mp3` | Pack, 0:57.05–1:02.50 | **Computer Ji Prashn Dikhaye**, together with the 30-second clock |
| `kbc-answer-reveal.mp3` | Pack, 2:50.45–2:53.85 | **Computer Ji Uttar Dikhaye** |
| `kbc-winner.mp3` | Winner announcement, 0:17.00–0:31.10 | **Computer Ji Winner Ghoshit Kijiye**: a suspense tone, then a hit at 3.9 s that reveals the winning team, then applause |
| `kbc-general-tune.mp3` | Pack, 0:28.10–0:50.45 | Loops on the final scoreboard |

```powershell
python tools\sfx\cut_kbc_sounds.py                 # all of them
python tools\sfx\cut_kbc_sounds.py kbc-winner.mp3  # just one
```

## Repo notes

- `game/` holds the game app (Node.js, Express and Socket.IO). Its `assets/` and `reveal/` media are never committed.
- `docs/` holds game design docs, such as the song shortlist.
- `media/lines/` holds the per-song line specs. `media/Karaoke/` holds the game clips (never committed) and their English lines. `tools/` holds the media-prep scripts.
- `.ref/` holds a local copy of *Office Scribble*, used as the reference codebase. It is not tracked because it has its own git repo.
- Audio is **never committed**: song audio is copyrighted, and vocal takes can be regenerated. `.gitignore` blocks common audio and video formats.
