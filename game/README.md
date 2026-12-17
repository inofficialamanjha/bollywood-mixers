# KBC · Bollywood Edition

Phase IV: LAN joining, the intro, a narrated demo walkthrough, 19 timed questions, five once-per-game lifelines, reveal videos, phone Round Results and a live scoreboard, a winner announcement, and the final scoreboard. Score ties are resolved by total response time, without extra tie-breaker rounds. No 2x.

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

Up to 12 teams can join, including during the game. A phone's device ID, team name and game ID are kept in local storage: reopening the same browser automatically reclaims the team, score, locks and lifelines. Late joiners start with all five lifelines unused. A different game only prefills the name; it never creates a team automatically. Another phone can reclaim a name only once that team is offline. For another tab on the same device, the newest tab wins.

Disconnected lobby teams are dimmed for 15 seconds before removal; Start Game drops any remaining offline lobby teams. Once the game starts, disconnected teams remain listed and can rejoin; the host can finish even if every phone disconnects. The newest localhost host tab controls the studio; older tabs stop all media and offer **Use this tab**.

All fonts, scripts, graphics, and media are local. Internet is needed to install npm dependencies, **not** to run the game.

## Flow and controls

- **Start Game** plays the intro on the TV. Phones show the rotating KBC medallion. If autoplay is blocked, select the centred **▶**.
- After the intro, the **demo walkthrough** plays full-screen with narration, the tune bed, real sound cues and Hinglish captions. Phones (including late joiners) show the rotating KBC medallion and **Watch Computer Ji**, without 🏆. If any of the three demo files are absent, Q1 is ready directly instead.
- **Computer Ji Rukiye** pauses, **Computer Ji Aage Badhe** resumes, and **Khel Ka Aarambh** stops the demo and readies Q1. The inapplicable play/pause button dims. The slider seeks by click/drag, with chapter ticks, hover/drag titles and elapsed/total time. Double ← / PageUp goes back 10 s; double → / PageDown goes forward 10 s (within **400 ms**; singles never seek). A centred ripple confirms the seek. Space plays/pauses, C toggles captions (on by default), M mutes; a volume slider and mute button control the mixed audio. Clicked buttons blur, so Space cannot accidentally activate Aarambh. Controls hide after 3 seconds of playback, return on mouse/key activity, and stay visible while paused.
- The end of the demo also readies Q1. The TV displays the ladder, question number and amount, but no lines or options.
- **Computer Ji Prashn Dikhaye** reveals the English lines and four song-name options. Both TV and phones show a **30-second** circular clock. The server accepts an additional **500 ms of network grace**, then sends time-up.
- Phones: **single tap** to select (cyan); **two taps on the same option within 600 ms** to lock (orange). Enter/Space use the same two-press timing. A single tap never locks. Successful locks vibrate for 30 ms when supported. A lock is final, except that Double Dip permits one additional, different lock.
- The phone prompt changes from **Double-tap an option to lock it**, to **Tap C again to lock**, to a persistent **🔒 Locked: C**. At time-up an unlocked phone explicitly says **No answer locked**; a green answer alone never implies a scored lock.
- **Lifelines:** single tap an oval to highlight it and show its name/availability; double-tap within **600 ms**, just like options, to use it (Enter/Space also work). The pane says **Double-tap to use · 1 per question, 5 per game**, under options in portrait and beside them in landscape. A red **✕** means used in an earlier question; after using one this question, the other lifelines dim and the pane shows the result.
- **🏆**, beside the phone's network bars, opens a live scoreboard sheet; **✕** or Esc closes it. Rows rank by **total score descending, then total time ascending**, showing both totals and five lifeline icons (used = ✕), highlighting your team and dimming offline teams. Places are shared only when both totals match. The final phone Scoreboard uses these same rows. The button is hidden during intro/demo, and from **Q19's reveal through the winner announcement**; an open sheet closes at that reveal and returns only on the final scoreboard.
- At server time-up, phone options freeze and the clock is replaced with the rotating medallion. No answer or correctness data is sent yet.
- **Computer Ji Uttar Dikhaye** publishes the correct option, animates it green with readable white text on the TV, and colours phone options green/red. A private **five-second phone result** distinguishes **Correct! +3/+2/+1 points**, **Correct, but 3 teams were faster · +0**, **Wrong answer · you locked C**, **No answer locked**, or **Passed · +3**. A wrong Double Dip lists both locks, e.g. **Wrong answer · you locked A + C**. After five seconds, phones show **Round N Results**. A phone reloading during this phase goes straight to the round board.
- Select **▶ Play Video** inside the correct option. The reveal plays full-screen with sound. Finishing or skipping it enables **Computer Ji Aagla Prashn** at the bottom. The correct option returns to its own slot.
- Q2–Q19 ready screens keep the **previous round's** results visible until the next question. Q5 and Q10 are marked as milestones on the TV ladder.
- After Q19's reveal colours, phones show **Round 19 Results with total scores and total times hidden**, plus **Totals at the winner reveal**. During the winner announcement they show the rotating medallion and **Eyes on the big screen**. The final bottom button is **Computer Ji Winner Ghoshit Kijiye**.
- The announcement shows **₹7 Crore**, then the winning name(s) on the music's hit (audio position ≥3.85 seconds). If the highest score was shared, the TV explains the total-time decision; a full score/time tie shares the win. One second after the audio ends, it opens **Final Scoreboard**, showing scores and total times. Equal score **and time** share a place (1, 1, 3); join order only breaks display ties.
- **Hidden Esc controls (host only):** skip the intro, close a reveal video as watched, or skip the winner celebration. Esc does not bypass a question's timer.
- **Q (host):** toggle the current Teams URL and QR code during the game; Q or Esc closes the overlay. The URL and QR update when the LAN IP changes.

The phone's network bars remain visible throughout the game. Pings run every two seconds; a phone with no fresh ping for five seconds drops to one bar. During intro through the final answer, the TV shows two-second low-connectivity/disconnection notices (maximum three; 20-second cooldown per team **and notice kind**). A disconnect still appears after a low-signal notice; only repeats of the same kind are suppressed. Engine.IO heartbeats use a five-second interval/eight-second timeout. Returning to a phone tab, going online or restoring the page requests a fresh clock anchor when connected, or connects only when the socket is inactive; an in-progress connection/backoff stays with the Manager.

The clock audio plays at **0.35** volume and is allowed to finish its time-up sting; **Uttar Dikhaye** stops it. A host refresh during the demo restores its localStorage position keyed by game ID; a crash or manual Resume in `demo` restarts it (a fresh server playback-run ID prevents a stale position from being reused). A host reload during a question seeks the clock audio to the elapsed question time if autoplay is allowed. A reload during an answer restores the green option and whether the video was watched. A reload during the winner phase replays the celebration. The general tune loops **only** on the final scoreboard, at **0.75** volume; if autoplay is blocked, the first click or key starts it. Its separate, ducked demo bed is mixed into the movie itself.

### Phone Round Results

The between-round board keeps the rotating KBC emblem. **Round N Results** orders non-Pass correct teams by their counting lock's **server receive time**, then receive order: positions 1/2/3 earn **+3/+2/+1**; later correct responses earn **+0**. This rule is identical with 1, 2, 3 or more teams. Next come Passed teams by Pass time, wrong teams by lock time, then unanswered teams in join order.

Each row shows the response badge, name, counting time in seconds to two decimals (e.g. **3.47 s**), this round's points, a chip for the lifeline used this round, the five used/available lifeline icons, total score and total time. Pass shows its Pass time and **+3** (or the configured amount); unanswered teams show **No answer · 30.00 s · +0**. Double Dip uses its correct lock's time, or its first lock's time if both are wrong. Every counting time is capped at the question length; round times add up to the team's total. Chosen options are never published on this board.

Only actual correct positions 1, 2 and 3 get progressively larger rows; every other row is the same normal size. With no correct teams, all rows stay normal and **No correct answers this round** appears. Your team is highlighted and offline teams are dimmed. With many teams **only the list scrolls**, including with keyboard focus; your row is brought into view once per round, without pulling you back on live updates.

The board is published only after **Uttar Dikhaye**, remains the same in the following ready phase, and survives host refresh, phone reconnect and either restart mode. Q19 hides both totals until the winner reveal; **🏆** and the final Scoreboard rank by total score then total time, not the current round's response position.

### Lifeline rules

Each team has **five lifelines for the whole game**, **each kind usable once**, and may use **at most one per question**, only in `asking`, with the same **500 ms server network grace** as answer locks. **The clock never pauses**, including while a poll or scoreboard is open. There are no extra tie-breaker rounds or lifeline-disabling flags.

| Lifeline | When | Result |
|---|---|---|
| Audience Poll | Before locking; another team must have locked | A **5-second**, closable overlay with anonymous A–D percentages and “N teams locked”, frozen at use. Both locks from another team's Double Dip count as votes; N counts distinct teams. An earlier lock followed by Pass still counts as a poll vote. Percentages use largest-remainder rounding to total 100%. |
| 50:50 | Before locking | Removes the two options other than the song's `answer` and `keep`. Removed options cannot be locked; a removed selection is cleared. |
| Expert Advice | Before locking | The song's exact `expert` hint replaces the icons for the rest of the question. |
| Pass | Before or after locking | Immediately credits and publishes **3 points**. The team cannot lock again and is excluded from that question's 3/2/1 order, even if it had already locked correctly. An earlier lock remains visible. Reveal says **Passed +3** in gold, never a red wrong-answer animation. |
| Double Dip | Before locking or after the first lock | Permits a second, different option. Either lock can be correct; scoring order uses the **correct lock's** time, not the first lock's time. Consumed on use even without a second lock. |

Audience Poll is greyed out with **No locks yet** until another team has locked. With one team it shows **Solo game**. Neither case consumes it, and the server also rejects those attempts. Reloading mid-poll resumes only the original overlay's remaining time, never a fresh five seconds. The close button (or Esc) dismisses it without pausing the question.

`PASS_POINTS` in `server.js` is the single points constant (currently 3; change it to 4 if desired). Phones receive the configured amount; each saved Pass also retains the amount actually credited.

On the TV, each successful use adds a **gold, icon-bearing “<team> used <lifeline>”** toast at the top-left in the connectivity stack. Up to three notices appear together, each for two seconds; additional notices queue rather than dropping. Retrying a use does not create another toast. No hints, removed options, poll results or team locks are sent to the TV.

## Recovery

Every game mutation is queued to an atomic save (temporary file, then rename; Windows file-lock retries). The default is **`%LOCALAPPDATA%\KBC Bollywood\game.json`**, outside OneDrive/the repository; if LocalAppData is unavailable, the OS temporary directory is used. Set `KBC_DATA_DIR` to override the directory. Save errors are logged without terminating play.

`npm start` runs a supervisor: a crash restarts Node and automatically resumes the save. It gives up after five crashes within 60 seconds, and does not restart a clean exit, Ctrl+C or an occupied port. A busy port prints a single actionable message and exits with code 98.

On a **manual restart**, an unfinished game that already started offers **Resume Game** on the poster. **Start Server** asks before discarding that save. Finished scoreboards are not offered for manual resume. Restored teams begin offline and rebind by device ID, including phones already connected before Resume Game. A saved live question keeps its epoch deadline: future deadlines resume; expired ones become time-up with awards reconstructed privately from saved locks, excluding Pass and using Double Dip's correct-lock time.

All used flags, private round results, both locks, poll expiry, Pass timestamps and immediately credited Pass points survive either kind of restart. Current podium awards remain saved after Uttar Dikhaye for private result feedback, without awarding twice, and reset at the next question. Older Phase II saves load with single locks converted to arrays and all lifelines unused; answer-phase result awards can be reconstructed from their saved locks. Old **16+3 orders (19 IDs)** continue as 19 main rounds, including Q17–Q19; an old `lifelinesAllowed` field is ignored. Started saves with a different order length, or winner/scoreboard saves before Q19, are rejected. An older Pass without `passMs` counts the full question length.

Repeated locks return the original lock, never change its timing, and cannot change the option; after Pass all locks are rejected, including repeats. Repeating the same lifeline kind on the same question returns its original result, even after time-up, without another charge, snapshot or toast. A different question must still match. A timed-out phone lock/lifeline retries once while open; server state remains authoritative. Host actions also carry idempotency IDs, so a retry cannot advance twice. The host asks before unloading an active game and requests Screen Wake Lock when supported.

### Questions and points

The server reads `..\media\Karaoke\english-hooks.json` and `..\media\Karaoke\kbc-options.json`, joined by `title`. Only songs with `clip_no`, English lines, four options, a valid `answer`, a different valid `keep` index (0–3), and nonblank `expert` text enter the pool (19 currently). Missing/invalid lifeline metadata excludes a song with the same incomplete-data preflight warning as missing lines/options. Incomplete clips become eligible automatically when all their data is complete.

At Start Game, a crypto Fisher–Yates shuffle draws **19 distinct main questions** (`LADDER.length`), using all 19 currently playable songs. No songs are reserved and there are no extra tie-breaker rounds. The order never leaves the server. All English lines are shown, including small repetition chips. Options show **song names only**, never films, years, keep choices, or Expert Advice.

The 19-rung ladder is **₹1,000 · 2,000 · 3,000 · 5,000 · 10,000 · 20,000 · 40,000 · 80,000 · 1,60,000 · 3,20,000 · 6,40,000 · 12,50,000 · 25,00,000 · 50,00,000 · 75,00,000 · 1 Crore · 2 Crore · 5 Crore · 7 Crore**. Q5 and Q10 remain the milestones.

Among correct locked answers from teams that **didn't Pass**, the first receives **3 points**, the second **2**, and the third **1**, using the earliest correct lock's server receive time and receive order to break timing ties. Everyone else receives 0 podium points. Podium awards are computed at time-up but **are not published until Uttar Dikhaye**; Pass points are published immediately. Late joiners start at 0. Scores appear on phones and the final scoreboard, not on the TV question screen.

### Total time and ranking

Rankings everywhere use **score descending, then total time ascending**. For each revealed question, count the correct scoring lock's elapsed server milliseconds; for a wrong answer count the first lock's time; for Pass count when Pass was used, even after an earlier lock. Double Dip counts its correct lock, or its first lock if both are wrong. No lock, an offline team or a team that had not yet joined counts the full question length (**30 seconds**). Each time is capped at the question length, so network grace cannot add extra time.

Only revealed rounds contribute: 1..q in `answer`/`winner`/`scoreboard`, otherwise 1..q−1. Current locks and Pass time never affect published total time before **Uttar Dikhaye**, even though Pass points appear immediately. All screens use seconds with **two decimals** for round and total time.

Final places belong only to teams that joined: one team gets one centred first-place card, and two teams get two cards. A shared place requires **equal score and equal total milliseconds** (1, 1, 3, …); join order breaks only display ties. The winner is place 1, normally one team; an exact score/time tie shares the win, with no extra question. Round Results instead shows the current round's response order.

## Local media

Expected files in `game\assets\`:

| File | Use |
|---|---|
| `kbc_intro_music.mp4` | Full-screen intro, with sound |
| `kbc-demo.mp4` | Narrated, spoiler-free 1080p walkthrough |
| `kbc-demo.vtt` | Sentence-timed Hinglish demo captions |
| `kbc-demo.json` | Demo chapter ticks and duration |
| `30 second tic tic kbc clock.mp3` | Ticks and time-up sting |
| `kbc-question-reveal.mp3` | Question reveal |
| `kbc-answer-reveal.mp3` | Answer animation |
| `kbc-winner.mp3` | 14.10-second winner announcement, full volume |
| `kbc-general-tune.mp3` | Final-scoreboard loop only |

The question/answer reveal sounds come from the user's sound pack, cut with `python tools\sfx\cut_kbc_sounds.py` (run from the repository root). The winner track is already cut and level-matched.

Each song's `clip` names a captioned MP4 under `game\reveal\`. An absent/broken intro advances to the demo (or Q1 when demo outputs are missing); an absent/broken reveal counts as watched. A broken demo still offers **Khel Ka Aarambh**. Missing sounds never block the game; missing winner audio uses the same reveal/completion timeline on timers. Startup preflight prints the playable count, lists only clipped songs needing lines/options (not the unclipped shortlist), lists missing media with restore/build commands, and refuses Start Game clearly if fewer than 19 songs are playable. Captioned clips are generated with `python tools\hooks\burn_captions.py` from the repository root.

Rebuild the demo from the repository root (one-time `npm ci --prefix tools\demo`; Edge, Python, ffmpeg and the host's Azure CLI login required):

```powershell
python tools\demo\narrate.py
node tools\demo\capture.cjs
python tools\demo\build_demo.py
```

The voice is the script's **stock Microsoft Hindi voice only**, never an imitation of any real person. Sentence synthesis is cached; long MAI silences are capped and the narration is transcribed back for review. Captures use only the mock question, fail if any mock title/option matches the game data, and run on ports >=3100 with disposable saves. Outputs and production intermediates are gitignored. For the host's own per-line WAVs, only `narrate.py --recordings DIR` and the build need rerunning. See [`tools\demo\README.md`](..\tools\demo\README.md) for setup, recordings, timings and QA.

Media is served with Range support using `sendFile`, only to loopback clients, at `/media/intro`, `/media/demo`, `/media/demo-captions`, `/media/demo-chapters`, `/media/clock`, `/media/question-reveal`, `/media/answer-reveal`, `/media/reveal/:n`, `/media/winner`, and `/media/general-tune`. A reveal route is available only for the current question in `answer`. Direct `/assets` and `/reveal` file URLs are not served.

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
- **A lifeline won't activate:** **1 per question, 5 per game**: tap once to see why, then use two taps within 600 ms. You need a running clock, an unused kind and no other lifeline this question. Poll/50:50/Expert must precede your first lock. Solo/no-locks polls are deliberately unavailable and not spent.
- **A second lock won't work:** only Double Dip permits it, it must differ from the first, and it must arrive before time-up plus network grace. Pass forbids all further locks.
- **“I picked the correct option but got no score”:** look for **🔒 Locked** before time-up. A single tap only selects; a second tap on the same option within **600 ms** locks. At reveal, the result line distinguishes no lock, a wrong lock, a top-three award and a correct lock outside the top three.
- **🏆 disappeared:** this is intentional during intro/demo and from the final reveal until Final Scoreboard. Pending 3/2/1 points are also deliberately hidden before Uttar Dikhaye.
- Keep the phone's browser zoom at its default. Portrait 360×740 / 390×844 and their landscape orientations fit without page scrolling; a long Round Results list scrolls inside its own pane. Use the poll/sheet close buttons to return to the question.

## Tests and extension points

```powershell
npm test
```

Tests use isolated servers on ephemeral ports, with `node:test` and `socket.io-client`. The crash-recovery integration test also launches and crashes its own supervised child server. Disposable data directories live under `game\` and are removed afterwards; tests never touch the real save or port 3000.

`createServer({ port, lobbyGraceMs = 15000, minTeams, questionMs = 30000, shuffle, dataDir, autoResume, staleMs = 5000, questionData, demoDir })` exports `listen()`, `close()`, `publicState()`, `getJoinUrl()`, `preflight`, `app`, `io`, and `httpServer`. `minTeams` defaults to `MIN_TEAMS` or 1. `shuffle` receives a copy of the playable pool and returns its permutation; tests use an identity/reverse shuffle. Test/demo tools may inject `questionData: { pool, invalid?, error? }`; normal play always loads the production files. `demoDir` defaults to `game\assets` and lets tests isolate demo-file presence without editing real media. Neither seam is exposed over HTTP or an environment-controlled question override. `listen()` resolves with the bound address; `close()` flushes saves, clears timers and closes sockets/HTTP. Importing the module never starts a listener. `isLoopbackAddress()`, `selectLanAddress()` and `PASS_POINTS` are exported for tests.

Phases: `lobby → intro → demo → ready → asking → timeup → answer → ready … → winner → scoreboard`. Missing demo files bypass `demo`. Host controls require loopback **and active host ownership**, are phase-checked, exception-guarded, and acknowledged: `host:open`, `host:resume`, `host:joinInfo`, `host:startGame`, `host:introDone`, `host:demoDone`, `host:showQuestion`, `host:showAnswer`, `host:videoDone`, `host:nextQuestion`, `host:announceWinner`, `host:celebrationDone`. `host:claim` explicitly claims ownership. Both intro/demo completion events are idempotent and atomically saved. `demo` keeps q=0 and `question: null`; only `demoDone` readies Q1. Its public `demoRunId` survives host refresh, not a server restore; the playback position itself never enters the game save.

`state` includes `gameId`, `resumeAvailable`, `phase`, `question`, `remainingMs` (not wall-clock times), `videoDone`, `passPoints`, the 19-rung ladder, and teams `{ name, connected, signal, score, lifelines }`, alongside the lobby fields. `lifelines` is an object of boolean used flags keyed by `poll`, `fifty`, `expert`, `pass`, `doubleDip`. Ready questions contain only `number` and `amount`; asking adds English lines and song-name options; only answer adds the answer index.

Public `roundResults: { number, rows }` appears in `answer` (including Q1), and in `ready` when q > 1. `number` is q in `answer`, q−1 in `ready`; each row is `{ name, status, position, ms, points, lifeline }`. `status` is `correct`, `passed`, `wrong` or `none`; `position` is the correct-response position or null; `ms` is the capped counting time for **every** row, including Pass and no answer; `points` is that round's award (including the saved Pass amount); `lifeline` is the single kind used that round or null. No chosen option, lock order, hint or poll is included. This board is recomputed from saved locks/rounds; the save version remains 1. It is absent entirely during asking/timeup and all other phases.

Only that team's active socket receives `you: { name, locks, locked, lifelines, otherLockedTeams, round }`. `locks` is an array of 0–2 option indexes; `locked` is the first lock or null, retained for Phase II compatibility. `otherLockedTeams` drives live poll availability without exposing anyone's choices. `round` contains `{ lifeline, removed, hint, poll, pollRemainingMs, passed, points }`: the kind or null, removed indexes, exact hint or null, anonymous `{ percentages: [A,B,C,D], teamsLocked }` or null, remaining overlay duration, Pass flag and credited Pass points. **Only during `answer`**, that team also gets `you.result: { award, correct, locked, passed }`: current points earned (including Pass), a non-Pass correct-lock boolean, the correct lock's option index (otherwise the first lock or null), and the Pass flag. Other teams get only their own result; the TV and public HTTP state get none.

Removed options, hints, poll snapshots and chosen options never leave the team's personalized state/ack. Persisted locks retain receive timing/order; `round.passMs` stores Pass receive time with the same elapsed-time formula and is never published before answer. Only approved round-board fields become public after answer. Saves remain version 1, accept Phase II single-lock entries and keep the original singular `round.lifeline`. `pendingAwards` retains the current 3/2/1 map during `answer` for recovery/result feedback and is cleared by `host:nextQuestion`.

Host sockets additionally receive `hostActive`. There are **no private time-up result events**. `ranking` is published in **every state**, with rows `{ place, name, score, totalMs, connected }`, ordered by public score descending then revealed total time ascending. Places are shared only when score and exact `totalMs` both match; join order breaks display ties. Neither pending podium awards nor current-question timing is exposed before `answer`.

`team:join { name, deviceId }`, `team:lock { q, option }` and `team:lifeline { q, kind }` are acknowledged. Lifeline success returns `{ ok: true, kind, removed, hint, poll, passed, points }`; the result is stable across retries, while fresh state supplies the decreasing `pollRemainingMs`. Rejections return `{ ok: false, error }` for unjoined/superseded phones, wrong question/phase, unknown kind, prior game use, another lifeline this question, disallowed post-lock use, Pass, no other locks or solo play. A second kind returns **Another lifeline was already used this question.** `host:lifeline { name, kind }` goes **only to the active loopback host** for the toast; connectivity continues to use `host:notification`.

Phones measure `ping:check` every two seconds and send `team:signal { bars }` only when changed (or after rejoining). The original inline-SVG medallion is shared via `public\emblem.js`, with counter-rotating artwork on holding screens. Icon/name metadata is shared by the phone pane, score rows and host toasts through `public\lifelines.js`.

The Socket.IO handshake sends `auth: { role, deviceId, gameId }`; role never grants a LAN client host rights. Matching devices are rebound synchronously on connection, before buffered events. `state:get` acknowledges a fresh personalized snapshot. Host mutations send `{ gameId, q, actionId }`; completed IDs are persisted for retry safety.
