# KBC · Bollywood Edition

Phase 1: the studio poster, LAN lobby, phone joining/rejoining, and showtime placeholders. No questions, scoring, lifelines, sounds, or videos are wired.

## Run a game night

Requires Node.js 20+ and npm. From this directory:

```powershell
npm ci
npm start
```

1. On the host laptop, open **http://localhost:3000** and put that window on the TV (1920×1080; also scales to 1280×720).
2. Select **Start Server** to open the room. This button opens the lobby; `npm start` starts Node itself.
3. Team leaders scan the QR code or open the printed **Teams URL**, using the same Wi-Fi. Each team uses one phone and a name of up to 24 characters.
4. With at least two connected teams, select **Start Game**.

Up to 12 teams can join, including after showtime. Refreshing the host page does not reset the room. A phone refresh/reconnect in the same tab reclaims its team using session storage; the last successful name is also saved locally for the next visit. Avoid private browsing/storage restrictions for the most reliable rejoining.

Disconnected lobby teams are dimmed for 15 seconds before removal. Once the game starts, disconnected teams remain listed. Restarting Node resets the in-memory room.

All fonts, scripts, and graphics are served locally. Internet is needed to install npm dependencies, **not** to run the game. Existing `assets\` and `reveal\` media are not used or served.

## LAN configuration

The server binds to `0.0.0.0:3000`. If prompted by Windows Firewall, allow Node on the **private** network. Disable Wi-Fi client isolation/guest-network isolation if phones cannot reach the laptop.

Wi-Fi/WLAN is preferred over Ethernet, then other private IPv4 adapters (192.168, 10, 172.16–31). Virtual, internal, and link-local adapters are excluded. Override the advertised hostname/IP or listening port before starting:

```powershell
$env:JOIN_HOST = "192.168.29.104"
$env:PORT = "3000"
npm start
```

`JOIN_HOST` is a hostname or IP, without a scheme or port. The host must use `localhost` or `127.0.0.1`; phones must use the LAN URL. Host controls are authorized using the socket's actual loopback address, not client-supplied role data. Do not put this party server behind an internet-facing proxy.

## Tests and extension points

```powershell
npm test
```

Tests use isolated, in-process servers on ephemeral ports, with `node:test` and `socket.io-client`.

`createServer({ port, lobbyGraceMs = 15000 })` exports `listen()`, `close()`, `publicState()`, `getJoinUrl()`, `app`, `io`, and `httpServer`. `listen()` resolves with the bound address; `close()` resolves after sockets and the HTTP server close. Importing the module never starts a listener. `isLoopbackAddress()` and `selectLanAddress()` are exported for tests.

Every room change broadcasts `state { open, gameStarted, teams: [{ name, connected, signal }], connectedCount, minTeams: 2 }`. Host events (`host:open`, `host:joinInfo`, `host:startGame`) and `team:join { name, deviceId }` use acknowledgements. Phones measure `ping:check` round trips every two seconds and send `team:signal { bars }` only when the level changes (or after rejoining).

The original inline-SVG medallion is generated once in `public\emblem.js` with unique IDs per instance. The two showtime screens are intentionally placeholders for Phase 2.
