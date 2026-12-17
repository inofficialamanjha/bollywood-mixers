'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { io } = require('socket.io-client');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createServer, selectLanAddress, isLoopbackAddress } = require('../server');
const { LADDER, loadQuestions } = require('../questions');

async function setup(t, options = {}) {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '..', '.test-data-'));
  const studio = createServer({
    port: 0, questionMs: 450, shuffle: songs => songs, dataDir,
    demoDir: path.join(dataDir, 'no-demo'), ...options,
  });
  const { port } = await studio.listen();
  const sockets = [];
  t.after(async () => {
    sockets.forEach(socket => socket.disconnect());
    await studio.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  async function connect(host = '127.0.0.1', role = 'team') {
    const socket = io(`http://${host}:${port}`, {
      forceNew: true, reconnection: false, transports: ['websocket'],
      auth: { role },
    });
    sockets.push(socket);
    socket.states = [];
    socket.events = [];
    socket.on('state', state => { socket.states.push(state); });
    socket.onAny((event, payload) => socket.events.push({ event, payload }));
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    await waitFor(() => socket.states.length);
    return socket;
  }
  const host = await connect('127.0.0.1', 'host');
  async function join(name) {
    const phone = await connect();
    assert.equal((await emit(phone, 'team:join', { name, deviceId: name })).ok, true);
    return phone;
  }
  async function start(count = 3) {
    await emit(host, 'host:open');
    const phones = [];
    for (let index = 0; index < count; index++) phones.push(await join(`Team ${index + 1}`));
    assert.equal((await emit(host, 'host:startGame')).ok, true);
    assert.equal((await emit(host, 'host:introDone')).ok, true);
    return phones;
  }
  return { studio, host, port, connect, join, start };
}

function emit(socket, event, ...args) {
  return new Promise((resolve, reject) => {
    socket.timeout(2000).emit(event, ...args, (error, value) => error ? reject(error) : resolve(value));
  });
}

async function waitFor(predicate) {
  for (let index = 0; index < 250; index++) {
    const value = predicate();
    if (value) return value;
    await delay(8);
  }
  throw new Error('Timed out waiting for the game');
}

test('question data joins by title and includes only playable songs', () => {
  const { pool } = loadQuestions();
  assert.equal(pool.length, 19);
  assert.deepEqual(pool.map(question => question.clipNo),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.equal(pool[6].lines.length, 6);
  assert.equal(pool[3].lines[0].x, 2);
  assert.ok(pool.every(question => question.options.length === 4 &&
    question.options.every(option => typeof option === 'string') &&
    question.options[question.answer] === question.title));
});

test('MIN_TEAMS is configurable and invalid minimums and durations are rejected', async t => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '..', '.test-data-'));
  const previous = process.env.MIN_TEAMS;
  let studio;
  try {
    process.env.MIN_TEAMS = '4';
    studio = createServer({ port: 0, dataDir });
    assert.equal(studio.publicState().minTeams, 4);
    const explicit = await setup(t, { minTeams: 1 });
    await explicit.start(1);
    assert.equal(explicit.studio.publicState().phase, 'ready');
    for (const minTeams of [0, 13, 2.5, NaN]) {
      assert.throws(() => createServer({ minTeams }), /minimum/);
    }
    for (const questionMs of [0, -1, Infinity]) {
      assert.throws(() => createServer({ questionMs }), /duration/);
    }
  } finally {
    if (previous === undefined) delete process.env.MIN_TEAMS;
    else process.env.MIN_TEAMS = previous;
    await studio?.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('host transitions are phase-guarded; advancing needs videoDone and stops at Q19', async t => {
  const { host, studio, start } = await setup(t, { questionMs: 35 });
  for (const event of ['host:introDone', 'host:demoDone', 'host:showQuestion', 'host:showAnswer', 'host:videoDone',
    'host:nextQuestion', 'host:announceWinner', 'host:celebrationDone']) {
    assert.equal((await emit(host, event)).ok, false, event);
  }
  await start();
  assert.deepEqual(studio.publicState().question, { number: 1, amount: '1,000' });
  for (let q = 1; q <= LADDER.length; q++) {
    assert.equal((await emit(host, 'host:showAnswer')).ok, false);
    assert.equal((await emit(host, 'host:videoDone')).ok, false);
    assert.equal((await emit(host, 'host:showQuestion')).ok, true);
    assert.equal((await emit(host, 'host:showQuestion')).ok, true);
    await waitFor(() => studio.publicState().phase === 'timeup');
    assert.equal((await emit(host, 'host:nextQuestion')).ok, false);
    assert.equal((await emit(host, 'host:showAnswer')).ok, true);
    assert.equal((await emit(host, 'host:showAnswer')).ok, true);
    assert.equal((await emit(host, 'host:nextQuestion')).ok, false);
    assert.equal((await emit(host, 'host:videoDone')).ok, true);
    assert.equal((await emit(host, 'host:nextQuestion')).ok, q < LADDER.length);
    assert.equal(studio.publicState().question.number, Math.min(q + 1, LADDER.length));
  }
});

test('locks are final, validated for the current question, and rejected after the deadline', async t => {
  const { host, studio, start, connect } = await setup(t);
  const [phone, unlocked] = await start();
  const stranger = await connect();
  assert.equal((await emit(phone, 'team:lock', { q: 1, option: 0 })).ok, false);
  await emit(host, 'host:showQuestion');
  assert.equal((await emit(stranger, 'team:lock', { q: 1, option: 0 })).ok, false);
  assert.equal((await emit(phone, 'team:lock', { q: 2, option: 0 })).ok, false);
  for (const option of [-1, 4, 0.5, '1', null]) {
    assert.equal((await emit(phone, 'team:lock', { q: 1, option })).ok, false);
  }
  assert.deepEqual(await emit(phone, 'team:lock', { q: 1, option: 2 }), { ok: true, locked: 2 });
  assert.equal((await emit(phone, 'team:lock', { q: 1, option: 1 })).ok, false);
  assert.equal(phone.states.at(-1).you.locked, 2);
  await waitFor(() => studio.publicState().phase === 'timeup');
  assert.equal((await emit(phone, 'team:lock', { q: 1, option: 2 })).ok, true);
  assert.equal((await emit(unlocked, 'team:lock', { q: 1, option: 2 })).ok, false);
});

test('3/2/1 uses correct lock order; current awards and correctness stay secret until answer', async t => {
  const { host, studio, start, connect, port, join } = await setup(t, { questionMs: 600 });
  const phones = await start(6);
  const observer = await connect();
  await emit(host, 'host:showQuestion');
  const correct = loadQuestions().pool[0].answer;
  const wrong = (correct + 1) % 4;
  const recipients = [host, ...phones, observer];
  await emit(phones[0], 'team:lock', { q: 1, option: wrong });
  for (const index of [3, 1, 4, 2]) {
    await emit(phones[index], 'team:lock', { q: 1, option: correct });
  }
  await waitFor(() => studio.publicState().phase === 'timeup');
  await delay(20);
  const publicHttp = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
  const forbidden = /^(answer|correct|result|roundResults|title|film|clip|clipNo|keep|expert|deadline|askedAt|ms|passMs|order)$/;
  function check(payload, parent = '') {
    if (!payload || typeof payload !== 'object') return;
    for (const [key, value] of Object.entries(payload)) {
      if (parent === 'lifelines') assert.equal(typeof value, 'boolean', 'Only used flags are public');
      else assert.equal(forbidden.test(key), false, `Secret field: ${key}`);
      check(value, key);
    }
    if (Array.isArray(payload.teams)) {
      assert.ok(payload.teams.every(team => team.score === 0));
      assert.deepEqual(payload.ranking, payload.teams.map(({ name, score, connected }) =>
        ({ place: 1, name, score, totalMs: 0, connected })));
    }
  }
  for (const socket of recipients) {
    for (const { event, payload } of socket.events) {
      assert.ok(['state', 'host:joinInfoChanged', 'host:notification'].includes(event),
        'No private correctness/result events at time-up');
      check(payload);
    }
  }
  check(publicHttp);
  const late = await join('Late Team');
  assert.equal(late.states.at(-1).teams.at(-1).score, 0);
  await emit(host, 'host:showAnswer');
  await waitFor(() => phones[0].states.at(-1).phase === 'answer');
  assert.equal(phones[0].states.at(-1).question.answer, correct);
  assert.deepEqual(studio.publicState().teams.map(team => team.score), [0, 2, 0, 3, 1, 0, 0]);
  assert.equal((await emit(host, 'host:showAnswer')).ok, true);
  assert.deepEqual(studio.publicState().teams.map(team => team.score), [0, 2, 0, 3, 1, 0, 0]);
  await emit(host, 'host:videoDone');
  await emit(host, 'host:nextQuestion');
  assert.equal(Object.hasOwn(studio.publicState().question, 'answer'), false);
  assert.deepEqual(studio.publicState().teams.map(team => team.score), [0, 2, 0, 3, 1, 0, 0]);
  const publishedRanking = studio.publicState().ranking;
  const offset = phones[0].states.length;
  await emit(host, 'host:showQuestion');
  await emit(phones[0], 'team:lock', { q: 2, option: loadQuestions().pool[1].answer });
  await waitFor(() => studio.publicState().phase === 'timeup');
  await delay(20);
  for (const snapshot of phones[0].states.slice(offset)) {
    assert.deepEqual(snapshot.teams.map(team => team.score), [0, 2, 0, 3, 1, 0, 0]);
    assert.deepEqual(snapshot.ranking, publishedRanking);
    assert.equal(snapshot.question.answer, undefined);
    assert.equal(Object.hasOwn(snapshot, 'roundResults'), false);
  }
  await emit(host, 'host:showAnswer');
  assert.deepEqual(studio.publicState().teams.map(team => team.score), [3, 2, 0, 3, 1, 0, 0]);
  assert.deepEqual(studio.publicState().ranking.map(({ place, name, score }) => ({ place, name, score })), [
    { place: 1, name: 'Team 1', score: 3 }, { place: 2, name: 'Team 4', score: 3 },
    { place: 3, name: 'Team 2', score: 2 }, { place: 4, name: 'Team 5', score: 1 },
    { place: 5, name: 'Team 3', score: 0 }, { place: 6, name: 'Team 6', score: 0 },
    { place: 6, name: 'Late Team', score: 0 },
  ]);
});

test('rejoins recover only their own lock, phase and remaining time; answers survive host reload', async t => {
  const { host, studio, start, connect } = await setup(t, { questionMs: 600 });
  const [first, second] = await start();
  await emit(host, 'host:showQuestion');
  await emit(first, 'team:lock', { q: 1, option: 1 });
  first.disconnect();
  const replacement = await connect();
  await emit(replacement, 'team:join', { name: 'Team 1', deviceId: 'Team 1' });
  assert.equal(replacement.states.at(-1).you.locked, 1);
  assert.equal(second.states.at(-1).you.locked, null);
  const refreshed = await connect('127.0.0.1', 'host');
  assert.equal(refreshed.states.at(-1).phase, 'asking');
  assert.ok(refreshed.states.at(-1).remainingMs > 0 && refreshed.states.at(-1).remainingMs <= 600);
  await waitFor(() => studio.publicState().phase === 'timeup');
  assert.equal(replacement.states.at(-1).question.answer, undefined);
  await emit(refreshed, 'host:showAnswer');
  await emit(refreshed, 'host:videoDone');
  const after = await connect('127.0.0.1', 'host');
  assert.equal(after.states.at(-1).phase, 'answer');
  assert.equal(after.states.at(-1).videoDone, true);
  assert.equal(after.states.at(-1).question.answer, loadQuestions().pool[0].answer);
});

test('media is loopback-only, supports Range, and reveal clips wait for the current answer', async t => {
  const { host, port, start, studio } = await setup(t, { questionMs: 80 });
  const lan = selectLanAddress();
  for (const resource of ['intro', 'clock', 'question-reveal', 'answer-reveal', 'winner', 'general-tune', 'reveal/1']) {
    if (!isLoopbackAddress(lan)) {
      const denied = await fetch(`http://${lan}:${port}/media/${resource}`, { headers: { Range: 'bytes=0-15' } });
      assert.equal(denied.status, 403);
      await denied.arrayBuffer();
    }
    if (resource === 'reveal/1') continue;
    const response = await fetch(`http://127.0.0.1:${port}/media/${resource}`, { headers: { Range: 'bytes=0-15' } });
    assert.equal(response.status, 206);
    assert.match(response.headers.get('content-range'), /^bytes 0-15\//);
    assert.equal((await response.arrayBuffer()).byteLength, 16);
  }
  assert.equal((await fetch(`http://127.0.0.1:${port}/media/reveal/1`)).status, 409);
  await start();
  await emit(host, 'host:showQuestion');
  await waitFor(() => studio.publicState().phase === 'timeup');
  await emit(host, 'host:showAnswer');
  const reveal = await fetch(`http://127.0.0.1:${port}/media/reveal/1`, { headers: { Range: 'bytes=0-15' } });
  assert.equal(reveal.status, 206);
  assert.equal((await reveal.arrayBuffer()).byteLength, 16);
  assert.equal((await fetch(`http://127.0.0.1:${port}/media/reveal/2`)).status, 409);
});

test('the injected shuffle draws all 19 songs as main questions without leaking the order', async t => {
  async function playOrder(shuffle) {
    let shuffled;
    const game = await setup(t, {
      questionMs: 20,
      shuffle(songs) {
        shuffled = shuffle(songs);
        return shuffled;
      },
    });
    await game.start();
    const titles = [];
    for (let q = 1; q <= LADDER.length; q++) {
      assert.deepEqual(game.studio.publicState().question, {
        number: q, amount: game.studio.publicState().ladder[q - 1],
      });
      await emit(game.host, 'host:showQuestion');
      await waitFor(() => game.studio.publicState().phase === 'timeup');
      await emit(game.host, 'host:showAnswer');
      const current = game.studio.publicState().question;
      titles.push(current.options[current.answer]);
      await emit(game.host, 'host:videoDone');
      if (q < LADDER.length) await emit(game.host, 'host:nextQuestion');
    }
    assert.equal(new Set(titles).size, LADDER.length);
    assert.deepEqual(titles, shuffled.slice(0, LADDER.length).map(song => song.title));
    return titles;
  }
  const forward = await playOrder(songs => songs);
  const reverse = await playOrder(songs => songs.reverse());
  assert.notDeepEqual(forward, reverse);
});

test('a full 19-question game reaches the winner and scoreboard only after the final watched video', async t => {
  const { host, studio, start } = await setup(t, { questionMs: 70 });
  const phones = await start();
  const { pool } = loadQuestions();
  for (let q = 1; q <= LADDER.length; q++) {
    assert.equal((await emit(host, 'host:celebrationDone')).ok, false);
    await emit(host, 'host:showQuestion');
    if (q <= 2) {
      for (const index of [0, 1, 2]) {
        await emit(phones[index], 'team:lock', { q, option: pool[q - 1].answer });
      }
    }
    await waitFor(() => studio.publicState().phase === 'timeup');
    await emit(host, 'host:showAnswer');
    assert.equal(studio.publicState().roundResults.number, q);
    assert.equal((await emit(host, 'host:announceWinner')).ok, false);
    await emit(host, 'host:videoDone');
    if (q < LADDER.length) {
      assert.equal((await emit(host, 'host:announceWinner')).ok, false);
      await emit(host, 'host:nextQuestion');
    }
  }
  assert.equal((await emit(host, 'host:nextQuestion')).ok, false);
  assert.equal((await emit(host, 'host:announceWinner')).ok, true);
  assert.equal(studio.publicState().phase, 'winner');
  assert.equal(Object.hasOwn(studio.publicState(), 'roundResults'), false);
  assert.deepEqual(studio.publicState().ranking.map(({ place, name, score }) => ({ place, name, score })), [
    { place: 1, name: 'Team 1', score: 6 }, { place: 2, name: 'Team 2', score: 4 },
    { place: 3, name: 'Team 3', score: 2 },
  ]);
  assert.equal((await emit(host, 'host:nextQuestion')).ok, false);
  assert.equal((await emit(host, 'host:announceWinner')).ok, true);
  assert.equal((await emit(host, 'host:celebrationDone')).ok, true);
  assert.equal(studio.publicState().phase, 'scoreboard');
  assert.equal(Object.hasOwn(studio.publicState(), 'roundResults'), false);
  assert.equal((await emit(host, 'host:celebrationDone')).ok, true);
});

for (const count of [1, 2]) {
  test(`a full ${count}-team game finishes with only its real places, even after every phone drops`, async t => {
    const { host, studio, start } = await setup(t, { questionMs: 90 });
    const phones = await start(count);
    const { pool } = loadQuestions();
    const totals = new Map(phones.map((_, index) => [`Team ${index + 1}`, 0]));
    for (let q = 1; q <= LADDER.length; q++) {
      assert.equal((await emit(host, 'host:showQuestion')).ok, true);
      if (q <= count) {
        for (const phone of phones) {
          assert.equal((await emit(phone, 'team:lock', { q, option: pool[q - 1].answer })).ok, true);
        }
        if (q === count) {
          phones.forEach(phone => phone.disconnect());
          await waitFor(() => studio.publicState().connectedCount === 0);
        }
      }
      await waitFor(() => studio.publicState().phase === 'timeup');
      assert.equal((await emit(host, 'host:showAnswer')).ok, true);
      for (const row of studio.publicState().roundResults.rows) {
        totals.set(row.name, totals.get(row.name) + row.ms);
      }
      assert.equal((await emit(host, 'host:videoDone')).ok, true);
      if (q < LADDER.length) assert.equal((await emit(host, 'host:nextQuestion')).ok, true);
    }
    assert.equal((await emit(host, 'host:announceWinner')).ok, true);
    const expected = phones.map((_, index) => ({
      place: index + 1, name: `Team ${index + 1}`, score: count === 1 ? 3 : index === 0 ? 6 : 4,
      totalMs: totals.get(`Team ${index + 1}`), connected: false,
    }));
    assert.deepEqual(studio.publicState().ranking, expected);
    assert.equal((await emit(host, 'host:celebrationDone')).ok, true);
    assert.equal(studio.publicState().phase, 'scoreboard');
    assert.equal(studio.publicState().connectedCount, 0);
    assert.deepEqual(studio.publicState().ranking, expected);
  });
}
