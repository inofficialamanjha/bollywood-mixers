# KBC · Bollywood Edition

Phase II: LAN joining, the intro, 16 timed questions, final answer locks, reveal videos, phone standings, a winner announcement, and the final scoreboard. No lifelines, 2x, or tie-breaker gameplay.

## Run a game night

Requires Node.js 20+ and npm. From this directory:

```powershell
npm ci
npm start
```

1. On the host laptop, open **http://localhost:3000** and put that window on the TV (1920×1080; also scales to 1280×720).
2. Select **Start Server** to open the room. This button opens the lobby; `npm start` starts Node itself.
3. Team leaders scan the QR code or open the printed **Teams URL**, using the same Wi-Fi. Each team uses one phone and a name of up to 24 characters.
4. With at least **one connected team**, select **Start Game**.

Up to 12 teams can join, including during the game. A phone's device ID, team name and game ID are kept in local storage: reopening the same browser automatically reclaims the team, score and locked answer. A different game only prefills the name; it never creates a team automatically. Another phone can reclaim a name only once that team is offline. For another tab on the same device, the newest tab wins.

Disconnected lobby teams are dimmed for 15 seconds before removal; Start Game drops any remaining offline lobby teams. Once the game starts, disconnected teams remain listed and can rejoin; the host can finish even if every phone disconnects. The newest localhost host tab controls the studio; older tabs stop all media and offer **Use this tab**.

All fonts, scripts, graphics, and media are local. Internet is needed to install npm dependencies, **not** to run the game.

## Flow and controls

- **Start Game** plays the intro on the TV. Phones show the rotating KBC medallion. If autoplay is blocked, select the centred **▶**.
- After the intro, Q1 is ready. The TV displays the ladder, question number and amount, but no lines or options.
- **Computer Ji Prashn Dikhaye** reveals the English lines and four song-name options. Both TV and phones show a **30-second** circular clock. The server accepts an additional **500 ms of network grace**, then sends time-up.
- Phones: **single tap** to select (cyan); **two taps on the same option within 350 ms** to lock (orange). A lock is final. A keyboard user can select and then lock using Enter or Space.
- At server time-up, phone options freeze and the clock is replaced with the rotating medallion. No answer or correctness data is sent yet.
- **Computer Ji Uttar Dikhaye** publishes the correct option, animates it green on the TV, and colours phone options green/red. After five seconds, phones show team standings. A phone reloading during this phase goes straight to standings.
- Select **▶ Play Video** inside the correct option. The reveal plays full-screen with sound. Finishing or skipping it enables **Computer Ji Aagla Prashn** at the bottom. The correct option returns to its own slot.
- Q2–Q16 ready screens keep phone standings visible until the next question. Q5 and Q10 are marked as milestones on the TV ladder.
- After Q16's reveal colours, phones show the rotating medallion and **Eyes on the big screen**, not standings. The final bottom button is **Computer Ji Winner Ghoshit Kijiye**.
- The announcement shows **₹7 Crore**, then the winning name(s) on the music's hit (audio position ≥3.85 seconds). One second after the audio ends, it opens **Final Scoreboard**. Equal scores share a place (1, 1, 3); ties use join order for display. Phones then show the final places.
- **Hidden Esc controls (host only):** skip the intro, close a reveal video as watched, or skip the winner celebration. Esc does not bypass a question's timer.
- **Q (host):** toggle the current Teams URL and QR code during the game; Q or Esc closes the overlay. The URL and QR update when the LAN IP changes.

The phone's network bars remain visible throughout the game. Pings run every two seconds; a phone with no fresh ping for five seconds drops to one bar. During intro through the final answer, the TV shows two-second low-connectivity/disconnection notices (maximum three; 20-second cooldown per team **and notice kind**). A disconnect still appears after a low-signal notice; only repeats of the same kind are suppressed. Engine.IO heartbeats use a five-second interval/eight-second timeout. Returning to a phone tab, going online or restoring the page requests a fresh clock anchor when connected, or connects only when the socket is inactive; an in-progress connection/backoff stays with the Manager.

The clock audio plays at **0.35** volume and is allowed to finish its time-up sting; **Uttar Dikhaye** stops it. A host reload during a question seeks the clock audio to the elapsed question time if autoplay is allowed. A reload during an answer restores the green option and whether the video was watched. A reload during the winner phase replays the celebration. The general tune loops **only** on the final scoreboard, at **0.75** volume; if autoplay is blocked, the first click or key starts it.

## Recovery

Every game mutation is queued to an atomic save (temporary file, then rename; Windows file-lock retries). The default is **`%LOCALAPPDATA%\KBC Bollywood\game.json`**, outside OneDrive/the repository; if LocalAppData is unavailable, the OS temporary directory is used. Set `KBC_DATA_DIR` to override the directory. Save errors are logged without terminating play.

`npm start` runs a supervisor: a crash restarts Node and automatically resumes the save. It gives up after five crashes within 60 seconds, and does not restart a clean exit, Ctrl+C or an occupied port. A busy port prints a single actionable message and exits with code 98.

On a **manual restart**, an unfinished game that already started offers **Resume Game** on the poster. **Start Server** asks before discarding that save. Finished scoreboards are not offered for manual resume. Restored teams begin offline and rebind by device ID, including phones already connected before Resume Game. A saved live question keeps its epoch deadline: future deadlines resume; expired ones become time-up with awards reconstructed privately from saved locks.

Repeated locks return the original lock, never change its timing, and cannot change the option. A timed-out phone lock retries once while open; server state remains authoritative. Host actions also carry idempotency IDs, so a retry cannot advance twice. The host asks before unloading an active game and requests Screen Wake Lock when supported.

### Questions and points

The server reads `..\media\Karaoke\english-hooks.json` and `..\media\Karaoke\kbc-options.json`, joined by `title`. Only songs with `clip_no`, English lines, and four options enter the pool (19 currently). Incomplete clips become eligible automatically when their clip metadata, English lines, and options are complete.

At Start Game, a crypto Fisher–Yates shuffle chooses 16 distinct ladder questions and reserves the next three songs for future tie-breakers. The order never leaves the server. All English lines are shown, including small repetition chips. Options show **song names only**, never films, years, keep choices, or Expert Advice.

Among correct locked answers, the first receives **3 points**, the second **2**, and the third **1**, using server receive time and receive order to break timing ties. Everyone else receives 0. Awards are computed at time-up but **no current-question points or correctness are published until Uttar Dikhaye**. Late joiners start at 0. Scores appear on phones and the final scoreboard, not on the TV question screen.

Final places belong only to teams that joined: one team gets one centred first-place card, and two teams get two cards. Between-round and final standings both share places on equal scores (1, 1, 3, …), with join order breaking display ties, including joint first place in a two-team game.

## Local media

Expected files in `game\assets\`:

| File | Use |
|---|---|
| `kbc_intro_music.mp4` | Full-screen intro, with sound |
| `30 second tic tic kbc clock.mp3` | Ticks and time-up sting |
| `kbc-question-reveal.mp3` | Question reveal |
| `kbc-answer-reveal.mp3` | Answer animation |
| `kbc-winner.mp3` | 14.10-second winner announcement, full volume |
| `kbc-general-tune.mp3` | Final-scoreboard loop only |

The question/answer reveal sounds come from the user's sound pack, cut with `python tools\sfx\cut_kbc_sounds.py` (run from the repository root). The winner track is already cut and level-matched.

Each song's `clip` names a captioned MP4 under `game\reveal\`. An absent/broken intro advances to Q1; an absent/broken reveal counts as watched. Missing sounds never block the game; missing winner audio uses the same reveal/completion timeline on timers. Startup preflight prints the playable count, lists only clipped songs needing lines/options (not the unclipped shortlist), lists missing media with restore commands, and refuses Start Game clearly if fewer than 16 songs are playable. Captioned clips are generated with `python tools\hooks\burn_captions.py` from the repository root.

Media is served with Range support using `sendFile`, only to loopback clients, at `/media/intro`, `/media/clock`, `/media/question-reveal`, `/media/answer-reveal`, `/media/reveal/:n`, `/media/winner`, and `/media/general-tune`. A reveal route is available only for the current question in `answer`. Direct `/assets` and `/reveal` file URLs are not served.

## LAN configuration

The server binds to `0.0.0.0:3000`. If prompted by Windows Firewall, allow Node on the **private** network. Disable Wi-Fi client isolation/guest-network isolation if phones cannot reach the laptop.

Wi-Fi/WLAN is preferred over Ethernet, then other private IPv4 adapters (192.168, 10, 172.16–31). Virtual, internal, and link-local adapters are excluded. Override the advertised hostname/IP or listening port before starting:

```powershell
$env:JOIN_HOST = "192.168.29.104"
$env:PORT = "3000"
$env:MIN_TEAMS = "1"
# Optional: $env:KBC_DATA_DIR = "C:\KBC-data"
npm start
```

`PORT` defaults to 3000; use 3100 for QA alongside an existing server, with a separate `KBC_DATA_DIR`. `MIN_TEAMS` defaults to 1 and accepts 1–12. `JOIN_HOST` is a hostname or IP, without a scheme or port. The host must use `localhost` or `127.0.0.1`; phones must use the LAN URL. Host controls and media routes are authorized using the actual loopback address, not client-supplied role data. Do not put this party server behind an internet-facing proxy.

### Troubleshooting

- **Windows Firewall:** allow Node.js on **Private** networks and set the Wi-Fi network profile to **Private**.
- **Phones cannot connect:** guest Wi-Fi/AP isolation blocks peer devices; use **Windows Mobile Hotspot** instead.
- Keep the laptop **plugged in**, and use **localhost** for the TV.
- If the laptop's IP changes, press **Q** and rescan. A new IP is a new browser origin: enter the existing team name once its old connection is offline.
- After a crash, let the supervisor resume; after manually restarting, choose **Resume Game**. Keep the same `KBC_DATA_DIR` and question data.
- Set phone **auto-lock** to a longer time. Use the same browser (not a fresh private session) to retain automatic rejoin.

## Tests and extension points

```powershell
npm test
```

Tests use isolated servers on ephemeral ports, with `node:test` and `socket.io-client`. The crash-recovery integration test also launches and crashes its own supervised child server. Disposable data directories live under `game\` and are removed afterwards; tests never touch the real save or port 3000.

`createServer({ port, lobbyGraceMs = 15000, minTeams, questionMs = 30000, shuffle, dataDir, autoResume, staleMs = 5000 })` exports `listen()`, `close()`, `publicState()`, `getJoinUrl()`, `preflight`, `app`, `io`, and `httpServer`. `minTeams` defaults to `MIN_TEAMS` or 1. `shuffle` receives a copy of the playable pool and returns its permutation; tests use an identity/reverse shuffle. `listen()` resolves with the bound address; `close()` flushes saves, clears timers and closes sockets/HTTP. Importing the module never starts a listener. `isLoopbackAddress()` and `selectLanAddress()` are exported for tests.

Phases: `lobby → intro → ready → asking → timeup → answer → ready … → winner → scoreboard`. Host controls require loopback **and active host ownership**, are phase-checked, exception-guarded, and acknowledged: `host:open`, `host:resume`, `host:joinInfo`, `host:startGame`, `host:introDone`, `host:showQuestion`, `host:showAnswer`, `host:videoDone`, `host:nextQuestion`, `host:announceWinner`, `host:celebrationDone`. `host:claim` explicitly claims ownership.

`state` includes `gameId`, `resumeAvailable`, `phase`, `question`, `remainingMs` (not wall-clock times), `videoDone`, the ladder, and teams `{ name, connected, signal, score }`, alongside the lobby fields. Ready questions contain only `number` and `amount`; asking adds English lines and song-name options; only answer adds the answer index. Each joined socket also receives only its own `you: { name, locked }`. Host sockets additionally receive `hostActive`. There are **no private time-up result events**. `ranking` is published in **every state**, derived only from public scores, with shared places and join-order display ties; it cannot expose pending awards before `answer`.

`team:join { name, deviceId }` and `team:lock { q, option }` are acknowledged. Locks keep their server elapsed time internally, never in payloads. Phones measure `ping:check` every two seconds and send `team:signal { bars }` only when changed (or after rejoining). The original inline-SVG medallion is shared via `public\emblem.js`, with counter-rotating artwork on holding screens.

The Socket.IO handshake sends `auth: { role, deviceId, gameId }`; role never grants a LAN client host rights. Matching devices are rebound synchronously on connection, before buffered events. `state:get` acknowledges a fresh personalized snapshot. Host mutations send `{ gameId, q, actionId }`; completed IDs are persisted for retry safety.
