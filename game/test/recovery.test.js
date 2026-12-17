'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { io } = require('socket.io-client');
const { createServer, PORT_BUSY_EXIT } = require('../server');
const { createStore } = require('../persistence');
const { loadQuestions, parseQuestions } = require('../questions');
const { supervise } = require('../supervisor');

function emit(socket, event, ...args) {
  return new Promise((resolve, reject) => {
    socket.timeout(3000).emit(event, ...args, (error, value) => error ? reject(error) : resolve(value));
  });
}

async function waitFor(predicate) {
  for (let count = 0; count < 400; count++) {
    const result = predicate();
    if (result) return result;
    await delay(8);
  }
  throw new Error('Timed out waiting for recovery');
}

async function fixture(t, options = {}) {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '..', '.test-data-'));
  const servers = [];
  const sockets = [];
  t.after(async () => {
    sockets.forEach(socket => socket.disconnect());
    for (const server of servers) await server.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  async function connect(studio, auth = { role: 'team' }, buffered) {
    const socket = io(`http://127.0.0.1:${studio.httpServer.address().port}`, {
      autoConnect: false, forceNew: true, reconnection: false, transports: ['websocket'], auth,
    });
    sockets.push(socket);
    socket.states = [];
    socket.notices = [];
    socket.on('state', state => socket.states.push(state));
    socket.on('host:notification', notice => socket.notices.push(notice));
    if (buffered) socket.buffered = emit(socket, 'team:lock', buffered);
    socket.connect();
    await waitFor(() => socket.states.length);
    return socket;
  }
  async function boot(extra = {}) {
    const studio = createServer({
      port: 0, dataDir, demoDir: path.join(dataDir, 'no-demo'),
      minTeams: 1, questionMs: 120, shuffle: songs => songs,
      ...options, ...extra,
    });
    servers.push(studio);
    await studio.listen();
    const host = await connect(studio, { role: 'host' });
    return { studio, host };
  }
  async function start(game, count = 1) {
    await emit(game.host, 'host:open');
    const phones = [];
    for (let index = 0; index < count; index++) {
      const phone = await connect(game.studio, {
        role: 'team', deviceId: `device-${index}`, gameId: game.studio.publicState().gameId,
      });
      assert.equal((await emit(phone, 'team:join', { name: `Team ${index + 1}` })).ok, true);
      phones.push(phone);
    }
    await emit(game.host, 'host:startGame');
    await emit(game.host, 'host:introDone');
    return phones;
  }
  return { dataDir, boot, connect, start };
}

test('persistence round-trip restores scores, locks, order and watched state with teams offline', async t => {
  const f = await fixture(t);
  const first = await f.boot();
  const [phone] = await f.start(first);
  const gameId = first.studio.publicState().gameId;
  await emit(first.host, 'host:showQuestion');
  await emit(phone, 'team:lock', { q: 1, option: loadQuestions().pool[0].answer });
  await waitFor(() => first.studio.publicState().phase === 'timeup');
  await emit(first.host, 'host:showAnswer');
  await emit(first.host, 'host:videoDone');
  const before = first.studio.publicState();
  await first.studio.close();

  const second = await f.boot({ autoResume: true, shuffle: songs => songs.reverse() });
  const restored = second.studio.publicState();
  assert.equal(restored.gameId, gameId);
  assert.equal(restored.phase, 'answer');
  assert.equal(restored.videoDone, true);
  assert.deepEqual(restored.question, before.question);
  assert.deepEqual(restored.teams, [{
    name: 'Team 1', score: 3, connected: false, signal: 0,
    lifelines: { poll: false, fifty: false, expert: false, pass: false, doubleDip: false },
  }]);
  const rejoined = await f.connect(second.studio, { role: 'team', deviceId: 'device-0', gameId });
  assert.equal(rejoined.states.at(-1).you.locked, before.question.answer);
  assert.equal(rejoined.states.at(-1).teams[0].score, 3);
  assert.deepEqual(second.host.notices, [], 'Restoration does not produce connectivity toasts');
  assert.equal((await emit(second.host, 'host:nextQuestion')).ok, true);
  await emit(second.host, 'host:showQuestion');
  assert.deepEqual(second.studio.publicState().question.options, loadQuestions().pool[1].options);
});

test('manual restart offers Resume Game and rebinds phones already connected before resume', async t => {
  const f = await fixture(t, { questionMs: 3000 });
  const first = await f.boot();
  const [phone] = await f.start(first);
  const gameId = first.studio.publicState().gameId;
  await emit(first.host, 'host:showQuestion');
  await emit(phone, 'team:lock', { q: 1, option: 2 });
  await first.studio.close();

  const second = await f.boot();
  assert.equal(second.studio.publicState().resumeAvailable, true);
  assert.equal(second.studio.publicState().gameStarted, false);
  const waiting = await f.connect(second.studio, { role: 'team', deviceId: 'device-0', gameId });
  assert.equal(waiting.states.at(-1).you, undefined);
  assert.equal((await emit(second.host, 'host:open')).ok, false);
  assert.equal((await emit(second.host, 'host:resume')).ok, true);
  await waitFor(() => waiting.states.at(-1).you);
  assert.equal(waiting.states.at(-1).gameId, gameId);
  assert.equal(waiting.states.at(-1).phase, 'asking');
  assert.equal(waiting.states.at(-1).you.locked, 2);
  assert.ok(waiting.states.at(-1).remainingMs > 0);
  assert.equal(second.studio.publicState().connectedCount, 1);
});

test('restoring an expired asking deadline computes hidden awards from saved locks', async t => {
  const f = await fixture(t, { questionMs: 90 });
  const first = await f.boot();
  const [phone] = await f.start(first);
  await emit(first.host, 'host:showQuestion');
  await emit(phone, 'team:lock', { q: 1, option: loadQuestions().pool[0].answer });
  await first.studio.close();
  await delay(130);
  const second = await f.boot({ autoResume: true });
  const state = second.studio.publicState();
  assert.equal(state.phase, 'timeup');
  assert.equal(state.remainingMs, 0);
  assert.equal(state.question.answer, undefined);
  assert.equal(state.teams[0].score, 0);
  await emit(second.host, 'host:showAnswer');
  assert.equal(second.studio.publicState().teams[0].score, 3);
});

test('a future asking deadline is re-armed after automatic crash recovery', async t => {
  const f = await fixture(t, { questionMs: 700 });
  const first = await f.boot();
  await f.start(first);
  await emit(first.host, 'host:showQuestion');
  await first.studio.close();
  const second = await f.boot({ autoResume: true });
  assert.equal(second.studio.publicState().phase, 'asking');
  assert.ok(second.studio.publicState().remainingMs > 0);
  await waitFor(() => second.studio.publicState().phase === 'timeup');
});

test('handshake rebind is newest-tab-wins, preserves score and accepts a buffered lock before join', async t => {
  const f = await fixture(t, { questionMs: 150 });
  const game = await f.boot();
  const [first] = await f.start(game);
  const gameId = game.studio.publicState().gameId;
  await emit(game.host, 'host:showQuestion');
  await emit(first, 'team:lock', { q: 1, option: loadQuestions().pool[0].answer });
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  await emit(game.host, 'host:showAnswer');
  await emit(game.host, 'host:videoDone');
  await emit(game.host, 'host:nextQuestion');
  await emit(game.host, 'host:showQuestion');
  const auth = { role: 'team', deviceId: 'device-0', gameId };
  const newer = await f.connect(game.studio, auth, { q: 2, option: 2 });
  assert.deepEqual(await newer.buffered, { ok: true, locked: 2 });
  assert.equal(newer.states.at(-1).you.locked, 2);
  assert.equal(newer.states.at(-1).teams[0].score, 3);
  assert.equal((await emit(first, 'team:lock', { q: 2, option: 0 })).ok, false);
  first.disconnect();
  assert.equal(game.studio.publicState().connectedCount, 1);
  newer.disconnect();
  await waitFor(() => game.studio.publicState().connectedCount === 0);
  const reopened = await f.connect(game.studio, auth);
  assert.equal(reopened.states.at(-1).you.locked, 2);
  assert.equal(reopened.states.at(-1).teams[0].score, 3);
});

test('a saved identity never auto-creates or binds a team in a different game', async t => {
  const f = await fixture(t);
  const first = await f.boot();
  await f.start(first);
  const oldGameId = first.studio.publicState().gameId;
  await first.studio.close();
  const second = await f.boot();
  assert.equal((await emit(second.host, 'host:open', { discard: true })).ok, true);
  const phone = await f.connect(second.studio, { role: 'team', deviceId: 'device-0', gameId: oldGameId });
  assert.notEqual(phone.states.at(-1).gameId, oldGameId);
  assert.equal(phone.states.at(-1).you, undefined);
  assert.deepEqual(second.studio.publicState().teams, []);
});

test('another device takes a name only while offline, retaining that team lock', async t => {
  const f = await fixture(t, { questionMs: 2000 });
  const game = await f.boot();
  const [first] = await f.start(game);
  await emit(game.host, 'host:showQuestion');
  await emit(first, 'team:lock', { q: 1, option: 1 });
  const other = await f.connect(game.studio, { role: 'team', deviceId: 'replacement' });
  assert.deepEqual(await emit(other, 'team:join', { name: 'Team 1' }), {
    ok: false, error: 'Team 1 is connected on another phone.',
  });
  first.disconnect();
  await waitFor(() => game.studio.publicState().connectedCount === 0);
  assert.equal((await emit(other, 'team:join', { name: 'Team 1' })).ok, true);
  assert.equal(other.states.at(-1).you.locked, 1);
  assert.deepEqual(await emit(other, 'team:lock', { q: 1, option: 3 }), {
    ok: false, locked: 1, error: 'Your answer is already locked.',
  });
});

test('locks are idempotent and accept network grace without changing the original lock time', async t => {
  const f = await fixture(t, { questionMs: 80 });
  const game = await f.boot();
  const [first, second] = await f.start(game, 2);
  await emit(game.host, 'host:showQuestion');
  await waitFor(() => game.studio.publicState().remainingMs === 0);
  assert.equal(game.studio.publicState().phase, 'asking');
  await delay(50);
  assert.deepEqual(await emit(first, 'team:lock', { q: 1, option: 2 }), { ok: true, locked: 2 });
  const before = JSON.parse(await fs.readFile(path.join(f.dataDir, 'game.json'), 'utf8')).teams[0].locks;
  assert.ok(before[0][1][0].ms >= 80);
  assert.deepEqual(await emit(first, 'team:lock', { q: 1, option: 2 }), { ok: true, locked: 2 });
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.dataDir, 'game.json'), 'utf8')).teams[0].locks, before);
  assert.equal((await emit(first, 'team:lock', { q: 1, option: 1 })).locked, 2);
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  assert.equal((await emit(second, 'team:lock', { q: 1, option: 0 })).ok, false);
  assert.equal((await emit(first, 'team:lock', { q: 1, option: 2 })).ok, true);
});

test('stale phones drop to one bar, recover on ping, and notifications are cooled down', async t => {
  const f = await fixture(t, { staleMs: 200 });
  const game = await f.boot();
  const [phone] = await f.start(game);
  await waitFor(() => game.studio.publicState().teams[0].signal === 1);
  await waitFor(() => game.host.notices.length);
  assert.deepEqual(game.host.notices, [{ name: 'Team 1', kind: 'low' }]);
  await emit(phone, 'ping:check');
  assert.equal(game.studio.publicState().teams[0].signal, 4);
  await emit(phone, 'team:signal', { bars: 1 });
  await emit(game.host, 'state:get');
  assert.equal(game.host.notices.length, 1);
});

test('a disconnect is announced after low signal while repeat lows still cool down', async t => {
  const f = await fixture(t);
  const game = await f.boot();
  const [phone] = await f.start(game);
  await emit(phone, 'team:signal', { bars: 1 });
  phone.disconnect();
  await waitFor(() => game.studio.publicState().connectedCount === 0);
  await emit(game.host, 'state:get');
  const expected = [{ name: 'Team 1', kind: 'low' }, { name: 'Team 1', kind: 'disconnected' }];
  assert.deepEqual(game.host.notices, expected);
  const rejoined = await f.connect(game.studio, {
    role: 'team', deviceId: 'device-0', gameId: game.studio.publicState().gameId,
  });
  await emit(rejoined, 'team:signal', { bars: 1 });
  await emit(game.host, 'state:get');
  assert.deepEqual(game.host.notices, expected);
  rejoined.disconnect();
  await waitFor(() => game.studio.publicState().connectedCount === 0);
  await emit(game.host, 'state:get');
  assert.deepEqual(game.host.notices, expected);
});

test('Start Game drops offline lobby ghosts, which may join again later with zero points', async t => {
  const f = await fixture(t, { lobbyGraceMs: 10000 });
  const game = await f.boot();
  await emit(game.host, 'host:open');
  const ghost = await f.connect(game.studio);
  await emit(ghost, 'team:join', { name: 'Ghost', deviceId: 'ghost' });
  ghost.disconnect();
  await waitFor(() => game.studio.publicState().teams[0]?.connected === false);
  await f.start(game);
  assert.deepEqual(game.studio.publicState().teams.map(team => team.name), ['Team 1']);
  const late = await f.connect(game.studio);
  assert.equal((await emit(late, 'team:join', { name: 'Ghost', deviceId: 'ghost' })).ok, true);
  assert.equal(game.studio.publicState().teams.at(-1).score, 0);
});

test('only the newest host controls the studio; Use this tab explicitly reclaims it', async t => {
  const f = await fixture(t);
  const game = await f.boot();
  const newer = await f.connect(game.studio, { role: 'host' });
  await waitFor(() => game.host.states.at(-1).hostActive === false);
  assert.equal(newer.states.at(-1).hostActive, true);
  assert.equal((await emit(game.host, 'host:open')).ok, false);
  assert.equal((await emit(newer, 'host:open')).ok, true);
  assert.equal((await emit(game.host, 'host:claim')).ok, true);
  await waitFor(() => newer.states.at(-1).hostActive === false);
  assert.equal(game.host.states.at(-1).hostActive, true);
  assert.equal((await emit(newer, 'host:startGame')).ok, false);
  const inactiveReconnect = await f.connect(game.studio, { role: 'host', claimHost: false });
  assert.equal(inactiveReconnect.states.at(-1).hostActive, false);
  assert.equal(game.host.states.at(-1).hostActive, true);
});

test('host action IDs make retries safe even after advancing and across a restart', async t => {
  const f = await fixture(t);
  const game = await f.boot();
  await f.start(game);
  await emit(game.host, 'host:showQuestion');
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  const answer = { actionId: 'answer-once', q: 1, gameId: game.studio.publicState().gameId };
  await emit(game.host, 'host:showAnswer', answer);
  await emit(game.host, 'host:videoDone');
  const next = { ...answer, actionId: 'next-once' };
  assert.equal((await emit(game.host, 'host:nextQuestion', next)).ok, true);
  assert.equal((await emit(game.host, 'host:nextQuestion', next)).ok, true);
  assert.equal((await emit(game.host, 'host:showAnswer', answer)).ok, true);
  assert.equal(game.studio.publicState().question.number, 2);
  await game.studio.close();
  const second = await f.boot({ autoResume: true });
  assert.equal((await emit(second.host, 'host:nextQuestion', next)).ok, true);
  assert.equal(second.studio.publicState().question.number, 2);
});

test('join QR data is rebuilt when the selected LAN address changes', async t => {
  let address = '192.168.1.4';
  const f = await fixture(t, {
    networkInterfaces: () => ({ 'Wi-Fi': [{ address, family: 'IPv4', internal: false }] }),
  });
  const game = await f.boot();
  const first = await emit(game.host, 'host:joinInfo');
  address = '192.168.1.8';
  const second = await emit(game.host, 'host:joinInfo');
  assert.notEqual(first.url, second.url);
  assert.notEqual(first.qrSvg, second.qrSvg);
  assert.match(second.url, /^http:\/\/192\.168\.1\.8:/);
});

test('invalid songs are dropped and an undersized pool refuses Start Game clearly', async t => {
  const valid = { title: 'Valid', clip_no: 1, clip: 'valid.mp4', lines: [{ en: 'One line' }] };
  const options = {
    title: 'Valid', answer: 0, keep: 1, expert: 'A helpful hint.',
    options: [['Valid'], ['B'], ['C'], ['D']],
  };
  const data = parseQuestions({ songs: [
    valid, { ...valid, clip_no: 2, title: 'Invalid' }, { title: 'Pending clip', lines: [] },
    { title: 'Unclipped shortlist song', lines: [] }, null,
  ] },
    { songs: [options, { ...options, title: 'Invalid', answer: 4 }, { ...options, title: 'Pending clip' }] });
  assert.equal(data.pool.length, 1);
  assert.deepEqual(data.invalid, ['Invalid', 'Pending clip']);
  const f = await fixture(t, { questionData: data });
  const game = await f.boot();
  await emit(game.host, 'host:open');
  const phone = await f.connect(game.studio);
  await emit(phone, 'team:join', { name: 'Team', deviceId: 'a' });
  const result = await emit(game.host, 'host:startGame');
  assert.equal(result.ok, false);
  assert.match(result.error, /Only 1 playable songs.*At least 19/);
  assert.equal(game.studio.publicState().phase, 'lobby');
});

test('atomic saves retry Windows file locks, serialize updates and preserve the last good save on failure', async t => {
  const f = await fixture(t);
  let attempts = 0;
  const errors = [];
  const store = createStore({
    directory: f.dataDir, logger: { error: message => errors.push(message) },
    files: {
      ...fs,
      async rename(from, to) {
        if (attempts++ < 2) throw Object.assign(new Error('Locked'), { code: attempts === 1 ? 'EPERM' : 'EBUSY' });
        return fs.rename(from, to);
      },
    },
  });
  await Promise.all([store.write({ score: 1 }), store.write({ score: 2 })]);
  assert.deepEqual(store.read(), { score: 2 });
  assert.deepEqual(errors, []);
  const failed = createStore({
    directory: f.dataDir, logger: { error: message => errors.push(message) },
    files: { ...fs, rename: async () => { throw Object.assign(new Error('Read only'), { code: 'EACCES' }); } },
  });
  assert.equal(await failed.write({ score: 3 }), false);
  assert.deepEqual(failed.read(), { score: 2 });
  assert.equal(errors.length, 1);
  assert.deepEqual(await fs.readdir(f.dataDir), ['game.json']);
});

test('an occupied port exits once with a clear message and the dedicated exit code', async t => {
  const f = await fixture(t);
  const game = await f.boot();
  const port = game.studio.httpServer.address().port;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), KBC_DATA_DIR: f.dataDir }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  assert.equal(code, PORT_BUSY_EXIT);
  assert.equal(stderr.trim(), `Port ${port} is busy – is the game already running? Close it or set PORT=${port + 1}`);
});

test('the supervisor auto-resumes crashes but stops after five within a minute', async () => {
  const parent = new EventEmitter();
  const children = [];
  supervise({
    parent, restartDelay: 1, logger: { warn() {}, error() {} },
    spawnProcess(_program, _args, options) {
      const child = new EventEmitter();
      child.exitCode = null;
      child.options = options;
      children.push(child);
      return child;
    },
  });
  assert.equal(children[0].options.env.KBC_AUTO_RESUME, '0');
  for (let index = 0; index < 5; index++) {
    children[index].emit('exit', 1, null);
    if (index < 4) {
      await waitFor(() => children.length === index + 2);
      assert.equal(children[index + 1].options.env.KBC_AUTO_RESUME, '1');
    }
  }
  await delay(15);
  assert.equal(children.length, 5);
  assert.equal(parent.exitCode, 1);
});

test('the supervisor never restarts clean exits, Ctrl+C, port conflicts or launch errors', async () => {
  for (const mode of ['clean', 'interrupt', 'busy', 'error']) {
    const parent = new EventEmitter();
    const children = [];
    supervise({
      parent, restartDelay: 1, logger: { warn() {}, error() {} },
      spawnProcess() {
        const child = new EventEmitter();
        child.exitCode = null;
        child.kill = () => child.emit('exit', null, 'SIGINT');
        children.push(child);
        return child;
      },
    });
    if (mode === 'interrupt') parent.emit('SIGINT');
    else if (mode === 'error') {
      children[0].emit('error', new Error('Cannot launch'));
      children[0].emit('exit', 1, null);
    } else children[0].emit('exit', mode === 'busy' ? PORT_BUSY_EXIT : 0, null);
    await delay(12);
    assert.equal(children.length, 1);
    assert.equal(parent.exitCode || 0, mode === 'busy' ? PORT_BUSY_EXIT : mode === 'error' ? 1 : 0);
  }
});

test('a real supervised server crash restores the same live game and final lock', async t => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '..', '.test-data-'));
  const children = [];
  const sockets = [];
  let supervisor;
  t.after(async () => {
    sockets.forEach(socket => socket.disconnect());
    const child = children.at(-1);
    const stopped = child && child.exitCode === null && child.signalCode === null
      ? new Promise(resolve => child.once('exit', resolve)) : Promise.resolve();
    supervisor?.stop();
    await stopped;
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  supervisor = supervise({
    parent: new EventEmitter(), restartDelay: 1, logger: { warn() {}, error() {} },
    spawnProcess(program, args, options) {
      const child = spawn(program, args, {
        ...options, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...options.env, PORT: '0', MIN_TEAMS: '1', KBC_DATA_DIR: dataDir },
      });
      children.push(child);
      let output = '';
      child.stdout.on('data', chunk => {
        output += chunk;
        const match = /Host URL:\s+http:\/\/localhost:(\d+)/.exec(output);
        if (match) child.port = Number(match[1]);
      });
      child.stderr.resume();
      return child;
    },
  });
  async function connect(port, auth) {
    const socket = io(`http://127.0.0.1:${port}`, {
      forceNew: true, reconnection: false, transports: ['websocket'], auth,
    });
    sockets.push(socket);
    socket.states = [];
    socket.on('state', state => socket.states.push(state));
    await waitFor(() => socket.states.length);
    return socket;
  }
  await waitFor(() => children[0]?.port);
  const host = await connect(children[0].port, { role: 'host' });
  const gameId = host.states.at(-1).gameId;
  const auth = { role: 'team', deviceId: 'crash-rejoin', gameId };
  await emit(host, 'host:open');
  const phone = await connect(children[0].port, auth);
  await emit(phone, 'team:join', { name: 'Crash Survivors' });
  await emit(host, 'host:startGame');
  await emit(host, 'host:introDone');
  if ((await emit(host, 'state:get')).state.phase === 'demo') await emit(host, 'host:demoDone');
  await emit(host, 'host:showQuestion');
  await emit(phone, 'team:lock', { q: 1, option: 2 });
  const before = JSON.parse(await fs.readFile(path.join(dataDir, 'game.json'), 'utf8'));
  children[0].kill('SIGKILL');
  await waitFor(() => children[1]?.port);
  const recovered = await connect(children[1].port, auth);
  const state = recovered.states.at(-1);
  assert.equal(state.gameId, gameId);
  assert.equal(state.phase, 'asking');
  assert.equal(state.you.locked, 2);
  assert.ok(state.remainingMs > 0 && state.remainingMs < 30000);
  const after = JSON.parse(await fs.readFile(path.join(dataDir, 'game.json'), 'utf8'));
  assert.equal(after.deadline, before.deadline);
  assert.deepEqual(after.teams[0].locks, before.teams[0].locks);
});
