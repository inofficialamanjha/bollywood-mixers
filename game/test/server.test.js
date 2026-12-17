'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { io } = require('socket.io-client');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createServer, isLoopbackAddress, selectLanAddress } = require('../server');

async function setup(t, lobbyGraceMs = 70) {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '..', '.test-data-'));
  const studio = createServer({ port: 0, lobbyGraceMs, dataDir, demoDir: path.join(dataDir, 'no-demo') });
  const address = await studio.listen();
  const sockets = [];
  t.after(async () => {
    sockets.forEach(socket => socket.disconnect());
    await studio.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  async function connect(host = '127.0.0.1', role = 'team') {
    const socket = io(`http://${host}:${address.port}`, {
      forceNew: true, reconnection: false, transports: ['websocket'], timeout: 2000,
      auth: { role },
    });
    sockets.push(socket);
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    return socket;
  }
  const host = await connect('127.0.0.1', 'host');
  return { studio, host, connect, port: address.port };
}

function emit(socket, event, ...args) {
  return new Promise((resolve, reject) => {
    socket.timeout(2000).emit(event, ...args, (error, result) => error ? reject(error) : resolve(result));
  });
}

function nextState(socket, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('state', listener);
      reject(new Error('Timed out waiting for state'));
    }, 2000);
    function listener(state) {
      if (!predicate(state)) return;
      clearTimeout(timer);
      socket.off('state', listener);
      resolve(state);
    }
    socket.on('state', listener);
  });
}

test('joins are refused until the host opens the room', async t => {
  const { host, connect, studio } = await setup(t);
  const phone = await connect();
  assert.deepEqual(await emit(phone, 'team:join', { name: 'Disco Deewane', deviceId: 'phone-a' }), {
    ok: false, error: "The host hasn't opened the game yet.",
  });
  assert.deepEqual(await emit(host, 'host:open'), { ok: true });
  assert.deepEqual(await emit(host, 'host:open'), { ok: true });
  assert.deepEqual(await emit(phone, 'team:join', { name: 'Disco Deewane', deviceId: 'phone-a' }), {
    ok: true, name: 'Disco Deewane', rejoined: false,
  });
  assert.deepEqual(studio.publicState(), {
    gameId: studio.publicState().gameId, resumeAvailable: false,
    open: true, gameStarted: false,
    phase: 'lobby',
    teams: [{
      name: 'Disco Deewane', connected: true, signal: 4, score: 0,
      lifelines: { poll: false, fifty: false, expert: false, pass: false, doubleDip: false },
    }],
    ranking: [{ place: 1, name: 'Disco Deewane', score: 0, totalMs: 0, connected: true }],
    connectedCount: 1, minTeams: 1,
    ladder: ['1,000', '2,000', '3,000', '5,000', '10,000', '20,000', '40,000', '80,000',
      '1,60,000', '3,20,000', '6,40,000', '12,50,000', '25,00,000', '50,00,000',
      '75,00,000', '1 Crore', '2 Crore', '5 Crore', '7 Crore'],
    question: null, questionMs: 30000, remainingMs: 0, videoDone: false,
    passPoints: 3,
  });
});

test('names normalize, reject empties, and are limited to 24 characters', async t => {
  const { host, studio } = await setup(t);
  await emit(host, 'host:open');
  for (const name of ['', ' \u0000\u001f ', null, {}]) {
    assert.deepEqual(await emit(host, 'team:join', { name, deviceId: 'a' }), {
      ok: false, error: 'Enter a team name.',
    });
  }
  const joined = await emit(host, 'team:join', { name: '  Disco \u0000   Deewane  ', deviceId: 'a' });
  assert.equal(joined.name, 'Disco Deewane');
  const long = await emit(host, 'team:join', { name: 'A'.repeat(30), deviceId: 'a' });
  assert.equal(long.name, 'A'.repeat(24));
  const truncatedAtSpace = await emit(host, 'team:join', { name: `${'B'.repeat(23)} rest`, deviceId: 'a' });
  assert.equal(truncatedAtSpace.name, 'B'.repeat(23));
  assert.equal(studio.publicState().teams.length, 1);
});

test('another device cannot take a connected name, but the same device can rejoin', async t => {
  const { host, connect, studio } = await setup(t);
  const first = await connect();
  const second = await connect();
  await emit(host, 'host:open');
  await emit(first, 'team:join', { name: 'Filmy Friends', deviceId: 'a' });
  assert.deepEqual(await emit(second, 'team:join', { name: 'FILMY FRIENDS', deviceId: 'b' }), {
    ok: false, error: 'Filmy Friends is connected on another phone.',
  });
  assert.deepEqual(await emit(second, 'team:join', { name: 'Filmy Friends', deviceId: 'a' }), {
    ok: true, name: 'Filmy Friends', rejoined: true,
  });
  first.disconnect();
  await delay(110);
  assert.equal(studio.publicState().connectedCount, 1);
  assert.equal(studio.publicState().teams.length, 1);
});

test('the default minimum refuses an empty room and starts with one connected team', async t => {
  const { host, connect, studio } = await setup(t);
  assert.equal((await emit(host, 'host:startGame')).ok, false);
  await emit(host, 'host:open');
  const one = await connect();
  assert.deepEqual(await emit(host, 'host:startGame'), {
    ok: false, error: 'At least 1 connected team is needed.',
  });
  await emit(one, 'team:join', { name: 'Team One', deviceId: 'a' });
  assert.deepEqual(await emit(host, 'host:startGame'), { ok: true });
  assert.equal(studio.publicState().gameStarted, true);
  assert.equal((await emit(host, 'host:startGame')).ok, true);
});

test('a lobby disconnect is broadcast offline, then removed after the grace', async t => {
  const { host, connect, studio } = await setup(t);
  await emit(host, 'host:open');
  const phone = await connect();
  await emit(phone, 'team:join', { name: 'Picture Perfect', deviceId: 'a' });
  const offline = nextState(host, state => state.teams[0]?.connected === false);
  const removed = nextState(host, state => state.teams.length === 0);
  phone.disconnect();
  assert.equal((await offline).connectedCount, 0);
  await removed;
  assert.equal(studio.publicState().teams.length, 0);
});

test('a disconnected lobby name can be reclaimed and its removal is cancelled', async t => {
  const { host, connect, studio } = await setup(t, 150);
  await emit(host, 'host:open');
  const first = await connect();
  await emit(first, 'team:join', { name: 'Jai Ho', deviceId: 'a' });
  const offline = nextState(host, state => state.teams[0]?.connected === false);
  first.disconnect();
  await offline;
  const replacement = await connect();
  assert.equal((await emit(replacement, 'team:join', { name: 'Jai Ho', deviceId: 'b' })).rejoined, true);
  await delay(200);
  assert.equal(studio.publicState().connectedCount, 1);
});

test('a lobby device rename replaces its old team, even when the studio is full', async t => {
  const { host, connect, studio } = await setup(t);
  await emit(host, 'host:open');
  const phones = await Promise.all(Array.from({ length: 12 }, () => connect()));
  for (const [index, phone] of phones.entries()) {
    assert.equal((await emit(phone, 'team:join', { name: `Team ${index}`, deviceId: `${index}` })).ok, true);
  }
  const extra = await connect();
  assert.deepEqual(await emit(extra, 'team:join', { name: 'Extra', deviceId: 'extra' }), {
    ok: false, error: 'The studio is full.',
  });
  assert.equal((await emit(phones[0], 'team:join', { name: 'Renamed Team', deviceId: '0' })).ok, true);
  assert.equal(studio.publicState().teams.length, 12);
  assert.equal(studio.publicState().teams.some(team => team.name === 'Team 0'), false);
  assert.equal((await emit(phones[0], 'team:join', { name: 'Team 1', deviceId: '0' })).ok, false);
  assert.equal(studio.publicState().teams.some(team => team.name === 'Renamed Team'), true);
});

test('after starting, offline teams persist, host refresh is harmless, and late joins work', async t => {
  const { host, connect, studio } = await setup(t);
  await emit(host, 'host:open');
  const one = await connect();
  const two = await connect();
  const three = await connect();
  await emit(one, 'team:join', { name: 'Team One', deviceId: 'a' });
  await emit(two, 'team:join', { name: 'Team Two', deviceId: 'b' });
  await emit(three, 'team:join', { name: 'Team Three', deviceId: 'c' });
  await emit(host, 'host:startGame');
  const offline = nextState(two, state => state.teams[0]?.connected === false);
  one.disconnect();
  host.disconnect();
  await offline;
  await delay(110);
  const refreshedHost = await connect('127.0.0.1', 'host');
  const late = await connect();
  assert.equal(studio.publicState().gameStarted, true);
  assert.equal(studio.publicState().teams.length, 3);
  assert.equal((await emit(late, 'team:join', { name: 'Late Legends', deviceId: 'd' })).ok, true);
  assert.equal((await emit(refreshedHost, 'host:joinInfo')).ok, true);
  assert.equal(studio.publicState().connectedCount, 3);
});

test('joinInfo supplies an actual-port URL and a dark-on-white SVG; static files are no-store', async t => {
  const { host, port } = await setup(t);
  const info = await emit(host, 'host:joinInfo');
  assert.equal(info.ok, true);
  assert.match(info.url, new RegExp(`^http://.+:${port}$`));
  assert.match(info.qrSvg, /<svg/);
  assert.match(info.qrSvg, /#ffffff/);
  for (const resource of ['/', '/styles.css', '/fonts/cinzel/files/cinzel-latin-700-normal.woff2']) {
    const response = await fetch(`http://127.0.0.1:${port}${resource}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    await response.arrayBuffer();
  }
});

test('ping acks and signal changes are reflected in public state', async t => {
  const { host, connect, studio } = await setup(t);
  await emit(host, 'host:open');
  const phone = await connect();
  await emit(phone, 'team:join', { name: 'Signal Stars', deviceId: 'a' });
  assert.deepEqual(await emit(phone, 'ping:check'), { ok: true });
  const changed = nextState(host, state => state.teams[0]?.signal === 2);
  phone.emit('team:signal', { bars: 2 });
  await changed;
  assert.equal(studio.publicState().teams[0].signal, 2);
  phone.emit('team:signal', { bars: 'bad' });
  await emit(phone, 'ping:check');
  assert.equal(studio.publicState().teams[0].signal, 2);
});

test('loopback helper accepts only the supported local addresses', () => {
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.1']) {
    assert.equal(isLoopbackAddress(address), true, address);
  }
  for (const address of ['192.168.29.104', '172.20.32.1', 'localhost', '127.0.0.1.evil', '', null, undefined]) {
    assert.equal(isLoopbackAddress(address), false, String(address));
  }
});

test('LAN selection prefers Wi-Fi, skips virtual/link-local adapters, and ranks private ranges', () => {
  const entry = address => [{ address, family: 'IPv4', internal: false }];
  const adapters = {
    'vEthernet (WSL)': entry('172.20.32.1'),
    Ethernet: entry('192.168.1.8'),
    'Wi-Fi': entry('192.168.29.104'),
    Docker: entry('192.168.0.3'),
    'Wi-Fi 2': entry('169.254.1.1'),
  };
  assert.equal(selectLanAddress(adapters), '192.168.29.104');
  delete adapters['Wi-Fi'];
  assert.equal(selectLanAddress(adapters), '192.168.1.8');
  assert.equal(selectLanAddress({
    other: [...entry('172.20.1.1'), ...entry('10.0.0.1'), ...entry('192.168.2.1')],
  }), '192.168.2.1');
  assert.equal(selectLanAddress({ Loopback: [{ ...entry('127.0.0.1')[0], internal: true }] }), '127.0.0.1');
});

test('a LAN client is denied every host-only event', async t => {
  const lan = selectLanAddress();
  if (isLoopbackAddress(lan)) return t.skip('No private LAN interface on this machine');
  const { connect, studio } = await setup(t);
  const phone = await connect(lan);
  for (const event of ['host:open', 'host:resume', 'host:claim', 'host:joinInfo', 'host:startGame', 'host:introDone', 'host:demoDone',
    'host:showQuestion', 'host:showAnswer', 'host:videoDone', 'host:nextQuestion',
    'host:announceWinner', 'host:celebrationDone']) {
    assert.deepEqual(await emit(phone, event), { ok: false, error: 'Host only' });
  }
  assert.equal(studio.publicState().open, false);
});

test('JOIN_HOST overrides LAN selection while preserving the actual listening port', async t => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '..', '.test-data-'));
  const previous = process.env.JOIN_HOST;
  process.env.JOIN_HOST = 'party-studio.local';
  let studio;
  try {
    studio = createServer({ port: 0, dataDir });
  } finally {
    if (previous === undefined) delete process.env.JOIN_HOST;
    else process.env.JOIN_HOST = previous;
  }
  t.after(async () => {
    await studio.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const address = await studio.listen();
  assert.equal(studio.getJoinUrl(), `http://party-studio.local:${address.port}`);
});
