'use strict';

const express = require('express');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const QRCode = require('qrcode');
const { Server } = require('socket.io');

const MIN_TEAMS = 2;
const MAX_TEAMS = 12;

function isLoopbackAddress(address) {
  return typeof address === 'string' &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address.toLowerCase());
}

function privateRangeRank(address) {
  const [a, b] = address.split('.').map(Number);
  if (a === 192 && b === 168) return 0;
  if (a === 10) return 1;
  if (a === 172 && b >= 16 && b <= 31) return 2;
  return -1;
}

function selectLanAddress(interfaces = os.networkInterfaces()) {
  const candidates = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (/vethernet|wsl|hyper[-\s]?v|virtualbox|vmware|docker|loopback/i.test(name)) continue;
    const adapterRank = /wi[-\s_]?fi|wlan|wireless/i.test(name)
      ? 0
      : /ethernet|^eth\d/i.test(name) ? 1 : 2;
    for (const entry of addresses || []) {
      if (entry.internal || !net.isIPv4(entry.address)) continue;
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      const rangeRank = privateRangeRank(entry.address);
      if (rangeRank < 0) continue;
      candidates.push({ address: entry.address, adapterRank, rangeRank });
    }
  }
  candidates.sort((a, b) => a.adapterRank - b.adapterRank || a.rangeRank - b.rangeRank);
  return candidates[0]?.address || '127.0.0.1';
}

function normalizeName(value) {
  if (typeof value !== 'string') return '';
  return Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().replace(/\s+/gu, ' '))
    .slice(0, 24).join('').trim();
}

function createServer({ port = Number(process.env.PORT || 3000), lobbyGraceMs = 15000 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('Invalid port');
  if (!Number.isFinite(lobbyGraceMs) || lobbyGraceMs < 0) throw new RangeError('Invalid lobby grace');

  const app = express();
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, { serveClient: true });
  const state = { open: false, gameStarted: false, teams: [] };
  const joinHost = process.env.JOIN_HOST?.trim() || selectLanAddress();
  let closing = false;
  let closePromise;
  let joinInfoPromise;

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const staticOptions = { etag: false, lastModified: false, maxAge: 0 };
  for (const font of ['cinzel', 'barlow-semi-condensed']) {
    app.use(`/fonts/${font}`, express.static(
      path.join(__dirname, 'node_modules', '@fontsource', font), staticOptions
    ));
  }
  app.get('/api/state', (_req, res) => res.json(publicState()));
  app.use(express.static(path.join(__dirname, 'public'), staticOptions));

  function publicState() {
    return {
      open: state.open,
      gameStarted: state.gameStarted,
      teams: state.teams.map(({ name, connected, signal }) => ({ name, connected, signal })),
      connectedCount: state.teams.filter(team => team.connected).length,
      minTeams: MIN_TEAMS,
    };
  }

  function broadcastState() {
    if (!closing) io.emit('state', publicState());
  }

  function getJoinUrl() {
    const activePort = httpServer.address()?.port ?? port;
    const host = net.isIPv6(joinHost) ? `[${joinHost}]` : joinHost;
    return `http://${host}:${activePort}`;
  }

  function clearRemoval(team) {
    clearTimeout(team.removal);
    team.removal = null;
  }

  function removeTeam(team) {
    clearRemoval(team);
    state.teams = state.teams.filter(candidate => candidate !== team);
  }

  function markOffline(team) {
    clearRemoval(team);
    team.connected = false;
    team.signal = 0;
    team.socketId = null;
    if (!state.gameStarted) {
      team.removal = setTimeout(() => {
        if (!state.gameStarted && !team.connected && state.teams.includes(team)) {
          removeTeam(team);
          broadcastState();
        }
      }, lobbyGraceMs);
      team.removal.unref();
    }
  }

  io.on('connection', socket => {
    socket.emit('state', publicState());

    function hostEvent(event, handler) {
      socket.on(event, (...args) => {
        const ack = typeof args.at(-1) === 'function' ? args.at(-1) : () => {};
        if (!isLoopbackAddress(socket.handshake.address)) {
          ack({ ok: false, error: 'Host only' });
          return;
        }
        handler(ack);
      });
    }

    hostEvent('host:open', ack => {
      if (!state.open) {
        state.open = true;
        broadcastState();
      }
      ack({ ok: true });
    });

    hostEvent('host:joinInfo', async ack => {
      try {
        joinInfoPromise ||= QRCode.toString(getJoinUrl(), {
          type: 'svg',
          errorCorrectionLevel: 'M',
          margin: 3,
          color: { dark: '#08051c', light: '#ffffff' },
        }).then(qrSvg => ({ ok: true, url: getJoinUrl(), qrSvg }));
        ack(await joinInfoPromise);
      } catch {
        joinInfoPromise = null;
        ack({ ok: false, error: 'Could not create the join code.' });
      }
    });

    hostEvent('host:startGame', ack => {
      if (!state.open) return ack({ ok: false, error: 'Open the room before starting the game.' });
      if (state.gameStarted) return ack({ ok: false, error: 'The game has already started.' });
      if (publicState().connectedCount < MIN_TEAMS) {
        return ack({ ok: false, error: 'At least 2 connected teams are needed.' });
      }
      state.gameStarted = true;
      state.teams.forEach(clearRemoval);
      broadcastState();
      ack({ ok: true });
    });

    socket.on('team:join', (payload, callback) => {
      const ack = typeof callback === 'function' ? callback : () => {};
      if (!state.open) return ack({ ok: false, error: "The host hasn't opened the game yet." });
      const name = normalizeName(payload?.name);
      if (!name) return ack({ ok: false, error: 'Enter a team name.' });
      const key = name.toLowerCase();
      const deviceId = typeof payload?.deviceId === 'string' && payload.deviceId.trim()
        ? payload.deviceId.trim().slice(0, 128)
        : socket.id;
      const existing = state.teams.find(team => team.key === key);
      if (existing?.connected && existing.deviceId !== deviceId) {
        return ack({ ok: false, error: 'That team name is taken.' });
      }

      const previous = state.teams.filter(team =>
        team !== existing && (team.deviceId === deviceId || team.socketId === socket.id)
      );
      const replacing = state.gameStarted ? 0 : previous.length;
      if (!existing && state.teams.length - replacing >= MAX_TEAMS) {
        return ack({ ok: false, error: 'The studio is full.' });
      }

      for (const team of previous) {
        if (state.gameStarted) markOffline(team);
        else removeTeam(team);
      }
      if (existing) {
        clearRemoval(existing);
        Object.assign(existing, { name, deviceId, socketId: socket.id, connected: true, signal: 4 });
      } else {
        state.teams.push({
          key, name, deviceId, socketId: socket.id, connected: true, signal: 4, removal: null,
        });
      }
      broadcastState();
      ack({ ok: true, name, rejoined: Boolean(existing) });
    });

    socket.on('ping:check', (...args) => {
      const ack = args.at(-1);
      if (typeof ack === 'function') ack({ ok: true });
    });

    socket.on('team:signal', payload => {
      const team = state.teams.find(candidate => candidate.socketId === socket.id);
      const value = payload?.bars;
      if (!team || !Number.isFinite(value)) return;
      const signal = Math.max(0, Math.min(4, Math.round(value)));
      if (team.signal !== signal) {
        team.signal = signal;
        broadcastState();
      }
    });

    socket.on('disconnect', () => {
      if (closing) return;
      const team = state.teams.find(candidate => candidate.socketId === socket.id);
      if (!team) return;
      markOffline(team);
      broadcastState();
    });
  });

  function listen() {
    return new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, '0.0.0.0', () => {
        httpServer.off('error', reject);
        resolve(httpServer.address());
      });
    });
  }

  function close() {
    closePromise ||= new Promise(resolve => {
      closing = true;
      state.teams.forEach(clearRemoval);
      io.close(() => resolve());
    });
    return closePromise;
  }

  return { app, io, httpServer, listen, close, publicState, getJoinUrl };
}

module.exports = { createServer, isLoopbackAddress, selectLanAddress };

if (require.main === module) {
  const studio = createServer();
  studio.listen().then(({ port }) => {
    console.log('\n  KBC · BOLLYWOOD EDITION');
    console.log('  ────────────────────────────────────────────');
    console.log(`  Host URL:   http://localhost:${port}`);
    console.log(`  Teams URL:  ${studio.getJoinUrl()}`);
    console.log('  Phones on the same Wi-Fi: open the Teams URL or scan the QR code in the lobby.\n');
    if (studio.getJoinUrl().includes('127.0.0.1')) {
      console.warn('  No private LAN adapter found. Set JOIN_HOST to a reachable LAN hostname or IP.\n');
    }
  }).catch(error => {
    console.error(`Could not open the studio: ${error.message}`);
    process.exitCode = 1;
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => studio.close().then(() => { process.exitCode = 0; }));
  }
}
