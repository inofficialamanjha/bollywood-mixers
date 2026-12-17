'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { io } = require('socket.io-client');
const { createServer, PASS_POINTS } = require('../server');
const { LADDER, loadQuestions, parseQuestions } = require('../questions');

const KINDS = ['poll', 'fifty', 'expert', 'pass', 'doubleDip'];
const UNUSED = Object.fromEntries(KINDS.map(kind => [kind, false]));
const { pool } = loadQuestions();

function emit(socket, event, payload = {}) {
  return new Promise((resolve, reject) => {
    socket.timeout(3000).emit(event, payload, (error, value) => error ? reject(error) : resolve(value));
  });
}

async function waitFor(predicate) {
  for (let count = 0; count < 600; count++) {
    const result = predicate();
    if (result) return result;
    await delay(8);
  }
  throw new Error('Timed out waiting for lifelines');
}

async function setup(t, options = {}) {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '..', '.test-data-'));
  const sockets = [];
  const servers = [];
  t.after(async () => {
    sockets.forEach(socket => socket.disconnect());
    for (const server of servers) await server.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  async function connect(studio, auth = { role: 'team' }) {
    const socket = io(`http://127.0.0.1:${studio.httpServer.address().port}`, {
      forceNew: true, reconnection: false, transports: ['websocket'], auth,
    });
    sockets.push(socket);
    socket.states = [];
    socket.events = [];
    socket.on('state', state => socket.states.push(state));
    socket.onAny((event, payload) => socket.events.push({ event, payload }));
    await waitFor(() => socket.states.length);
    return socket;
  }
  async function boot(extra = {}) {
    const studio = createServer({
      port: 0, dataDir, demoDir: path.join(dataDir, 'no-demo'),
      questionMs: 450, shuffle: songs => songs, ...options, ...extra,
    });
    servers.push(studio);
    await studio.listen();
    return { studio, host: await connect(studio, { role: 'host' }) };
  }
  async function join(game, index) {
    const phone = await connect(game.studio, {
      role: 'team', deviceId: `device-${index}`, gameId: game.studio.publicState().gameId,
    });
    assert.equal((await emit(phone, 'team:join', { name: `Team ${index + 1}` })).ok, true);
    return phone;
  }
  async function start(game, count = 4) {
    assert.equal((await emit(game.host, 'host:open')).ok, true);
    const phones = [];
    for (let index = 0; index < count; index++) phones.push(await join(game, index));
    assert.equal((await emit(game.host, 'host:startGame')).ok, true);
    assert.equal((await emit(game.host, 'host:introDone')).ok, true);
    return phones;
  }
  async function next(game) {
    await waitFor(() => game.studio.publicState().phase === 'timeup');
    assert.equal((await emit(game.host, 'host:showAnswer')).ok, true);
    assert.equal((await emit(game.host, 'host:videoDone')).ok, true);
    assert.equal((await emit(game.host, 'host:nextQuestion')).ok, true);
    assert.equal((await emit(game.host, 'host:showQuestion')).ok, true);
  }
  return {
    dataDir, boot, connect, join, start, next,
    save: async () => JSON.parse(await fs.readFile(path.join(dataDir, 'game.json'), 'utf8')),
    write: value => fs.writeFile(path.join(dataDir, 'game.json'), JSON.stringify(value)),
  };
}

async function state(phone) {
  return (await emit(phone, 'state:get')).state;
}

function use(phone, kind, q = 1) {
  return emit(phone, 'team:lifeline', { q, kind });
}

function lock(phone, option, q = 1) {
  return emit(phone, 'team:lock', { q, option });
}

async function rejects(request, message) {
  const response = await request;
  assert.equal(response.ok, false);
  assert.match(response.error, message);
  return response;
}

test('preflight drops missing/invalid keep or expert data and keeps all 19 complete songs', () => {
  assert.equal(pool.length, 19);
  const hook = { title: 'Song', clip_no: 1, clip: 'song.mp4', lines: [{ en: 'English hook' }] };
  const choice = { title: 'Song', options: [['Song'], ['B'], ['C'], ['D']], answer: 0, keep: 2, expert: 'Film hint' };
  const parse = changes => parseQuestions({ songs: [hook] }, { songs: [{ ...choice, ...changes }] });
  for (const keep of [undefined, null, -1, 0, 4, 1.5, '2']) {
    assert.deepEqual(parse({ keep }), { pool: [], invalid: ['Song'] });
  }
  for (const expert of [undefined, null, '', '  ', 7, {}]) {
    assert.deepEqual(parse({ expert }), { pool: [], invalid: ['Song'] });
  }
  assert.equal(parse({}).pool.length, 1);
  assert.ok(pool.every(song => Number.isInteger(song.keep) && song.keep !== song.answer && song.expert.trim()));
});

test('lifelines reject unjoined phones, wrong questions, invalid kinds and non-running phases clearly', async t => {
  const f = await setup(t, { questionMs: 90 });
  const game = await f.boot();
  const [phone] = await f.start(game);
  const stranger = await f.connect(game.studio);
  await rejects(use(stranger, 'pass'), /Join a team/);
  for (const q of [0, 2, '1', null]) await rejects(use(phone, 'pass', q), /current question/);
  for (const kind of ['', 'unknown', '__proto__', null]) await rejects(use(phone, kind), /valid lifeline/);
  await rejects(use(phone, 'pass'), /clock is running/);
  await emit(game.host, 'host:showQuestion');
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  await rejects(use(phone, 'pass'), /clock is running/);
  await emit(game.host, 'host:showAnswer');
  await rejects(use(phone, 'pass'), /clock is running/);
  assert.deepEqual((await state(phone)).you.lifelines, UNUSED);
});

test('every lifeline is once per game, at most one per question, and retries preserve the result', async t => {
  const f = await setup(t, { questionMs: 900 });
  const game = await f.boot();
  const phones = await f.start(game, 6);
  await emit(game.host, 'host:showQuestion');
  await lock(phones[5], 0);
  const results = [];
  for (const [index, kind] of KINDS.entries()) {
    const result = await use(phones[index], kind);
    assert.equal(result.ok, true, kind);
    results.push(result);
    const retries = await Promise.all([use(phones[index], kind), use(phones[index], kind)]);
    retries.forEach(retry => assert.deepEqual(retry, result));
    const other = kind === 'pass' ? 'expert' : 'pass';
    await rejects(use(phones[index], other), kind === 'pass' ? /passed/ : /Another lifeline/);
    assert.equal(game.studio.publicState().teams[index].lifelines[kind], true);
  }
  assert.equal(game.studio.publicState().teams[3].score, PASS_POINTS);
  await emit(game.host, 'state:get');
  assert.equal(game.host.events.filter(event => event.event === 'host:lifeline').length, 5);
  await f.next(game);
  for (const [index, kind] of KINDS.entries()) {
    await rejects(use(phones[index], kind, 2), /already used this game/);
    const you = (await state(phones[index])).you;
    assert.equal(you.round.lifeline, null);
    assert.deepEqual(you.round.removed, []);
    assert.equal(you.round.hint, null);
    assert.equal(you.round.poll, null);
    assert.deepEqual(you.locks, []);
  }
});

test('a late joiner gets all five unused lifelines and no previous question effects', async t => {
  const f = await setup(t);
  const game = await f.boot();
  const [phone] = await f.start(game, 1);
  await emit(game.host, 'host:showQuestion');
  await use(phone, 'pass');
  const late = await f.join(game, 1);
  const snapshot = await state(late);
  assert.equal(snapshot.teams[1].score, 0);
  assert.deepEqual(snapshot.you.lifelines, UNUSED);
  assert.deepEqual(snapshot.you.locks, []);
  assert.equal(snapshot.you.round.lifeline, null);
  assert.equal((await use(late, 'expert')).ok, true);
});

test('Audience Poll, 50:50 and Expert Advice cannot be used after locking', async t => {
  const f = await setup(t);
  const game = await f.boot();
  const [phone, voter] = await f.start(game);
  await emit(game.host, 'host:showQuestion');
  await lock(voter, 0);
  await lock(phone, 1);
  for (const kind of ['poll', 'fifty', 'expert']) await rejects(use(phone, kind), /before locking/);
  assert.deepEqual((await state(phone)).you.lifelines, UNUSED);
  assert.equal((await use(phone, 'doubleDip')).ok, true);
});

test('lifelines share the 500 ms lock grace, do not pause the clock and refuse late use', async t => {
  const f = await setup(t, { questionMs: 65 });
  const game = await f.boot();
  const [phone, late] = await f.start(game);
  await emit(game.host, 'host:showQuestion');
  const deadline = (await f.save()).deadline;
  await waitFor(() => game.studio.publicState().remainingMs === 0);
  await delay(25);
  assert.equal(game.studio.publicState().phase, 'asking');
  const result = await use(phone, 'fifty');
  assert.equal(result.ok, true);
  assert.equal((await f.save()).deadline, deadline);
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  await rejects(use(late, 'pass'), /clock is running/);
  assert.deepEqual(await use(phone, 'fifty'), result);
  assert.deepEqual((await state(late)).you.lifelines, UNUSED);
});

test('50:50 removes exactly the options other than answer and keep; removed locks are refused', async t => {
  const f = await setup(t);
  const game = await f.boot();
  const [phone] = await f.start(game);
  await emit(game.host, 'host:showQuestion');
  const result = await use(phone, 'fifty');
  const removed = [0, 1, 2, 3].filter(option => option !== pool[0].answer && option !== pool[0].keep);
  assert.deepEqual(result.removed, removed);
  assert.deepEqual((await state(phone)).you.round.removed, removed);
  for (const option of removed) await rejects(lock(phone, option), /removed by 50:50/);
  assert.equal((await lock(phone, pool[0].keep)).ok, true);
  assert.deepEqual(await use(phone, 'fifty'), result);
});

test('Expert Advice returns the exact song hint and is idempotent even after time-up', async t => {
  const f = await setup(t, { questionMs: 60 });
  const game = await f.boot();
  const [phone] = await f.start(game);
  await emit(game.host, 'host:showQuestion');
  const result = await use(phone, 'expert');
  assert.equal(result.hint, pool[0].expert);
  assert.equal((await state(phone)).you.round.hint, pool[0].expert);
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  assert.deepEqual(await use(phone, 'expert'), result);
});

test('solo and no-other-locks polls are unavailable and never consumed', async t => {
  const f = await setup(t);
  const game = await f.boot();
  const [phone] = await f.start(game, 1);
  await emit(game.host, 'host:showQuestion');
  await rejects(use(phone, 'poll'), /Solo game/);
  assert.equal((await state(phone)).you.lifelines.poll, false);
  const other = await f.join(game, 1);
  await rejects(use(phone, 'poll'), /No locks yet/);
  assert.equal((await state(phone)).you.otherLockedTeams, 0);
  assert.equal((await state(phone)).you.lifelines.poll, false);
  await lock(other, 2);
  assert.equal((await state(phone)).you.otherLockedTeams, 1);
  assert.equal((await use(phone, 'poll')).ok, true);
});

test('polls are anonymous snapshots; both Double Dip locks count, including locks followed by Pass', async t => {
  const f = await setup(t, { questionMs: 1500 });
  const game = await f.boot();
  const [phone, double, passer, later] = await f.start(game);
  await emit(game.host, 'host:showQuestion');
  await use(double, 'doubleDip');
  await lock(double, 0);
  await lock(double, 1);
  await lock(passer, 1);
  await use(passer, 'pass');
  const result = await use(phone, 'poll');
  assert.deepEqual(result.poll, { percentages: [33, 67, 0, 0], teamsLocked: 2 });
  const before = (await state(phone)).you.round.pollRemainingMs;
  await delay(100);
  await lock(later, 2);
  assert.deepEqual(await use(phone, 'poll'), result);
  const after = (await state(phone)).you.round;
  assert.deepEqual(after.poll, result.poll);
  assert.ok(after.pollRemainingMs < before - 70);
  assert.equal((await state(phone)).you.otherLockedTeams, 3);
});

for (const afterLock of [false, true]) {
  test(`Pass ${afterLock ? 'after a correct lock' : 'before locking'} publishes points once and excludes the team from 3/2/1`, async t => {
    const f = await setup(t, { questionMs: 800 });
    const game = await f.boot();
    const phones = await f.start(game, 5);
    await emit(game.host, 'host:showQuestion');
    if (afterLock) await lock(phones[0], pool[0].answer);
    for (const phone of phones.slice(1)) await lock(phone, pool[0].answer);
    const sentAt = Date.now();
    const before = await use(phones[0], 'pass');
    const received = await f.save();
    const passMs = received.teams[0].rounds[0][1].passMs;
    const startedAt = received.deadline - received.questionMs;
    assert.ok(passMs >= sentAt - startedAt && passMs <= Date.now() - startedAt);
    assert.equal(before.points, PASS_POINTS);
    assert.deepEqual(await use(phones[0], 'pass'), before);
    assert.equal((await f.save()).teams[0].rounds[0][1].passMs, passMs);
    assert.deepEqual(game.studio.publicState().teams.map(team => team.score), [PASS_POINTS, 0, 0, 0, 0]);
    assert.equal(game.studio.publicState().ranking[0].name, 'Team 1');
    await rejects(lock(phones[0], pool[0].answer), /passed.*cannot lock/);
    await rejects(lock(phones[0], (pool[0].answer + 1) % 4), /passed.*cannot lock/);
    await waitFor(() => game.studio.publicState().phase === 'timeup');
    assert.deepEqual(game.studio.publicState().teams.map(team => team.score), [PASS_POINTS, 0, 0, 0, 0]);
    await emit(game.host, 'host:showAnswer');
    assert.deepEqual(game.studio.publicState().teams.map(team => team.score), [PASS_POINTS, 3, 2, 1, 0]);
    const you = (await state(phones[0])).you;
    assert.equal(you.round.passed, true);
    assert.deepEqual(you.locks, afterLock ? [pool[0].answer] : []);
    assert.deepEqual(you.result, {
      award: PASS_POINTS, correct: false, locked: afterLock ? pool[0].answer : null, passed: true,
    });
    assert.equal((await use(phones[0], 'pass')).points, PASS_POINTS);
    assert.equal(game.studio.publicState().teams[0].score, PASS_POINTS);
  });
}

test('Double Dip scores by the correct lock time, not the first lock or lifeline use time', async t => {
  const f = await setup(t, { questionMs: 900 });
  const game = await f.boot();
  const [first, secondCorrect, firstCorrect, fourth] = await f.start(game);
  const answer = pool[0].answer;
  const wrong = (answer + 1) % 4;
  await emit(game.host, 'host:showQuestion');
  await lock(first, answer);
  await lock(secondCorrect, wrong);
  assert.equal((await use(secondCorrect, 'doubleDip')).ok, true);
  await use(firstCorrect, 'doubleDip');
  await delay(12);
  await lock(firstCorrect, answer);
  await delay(12);
  await lock(secondCorrect, answer);
  await lock(firstCorrect, wrong);
  await lock(fourth, answer);
  const saved = await f.save();
  assert.ok(saved.teams[1].locks[0][1][1].ms > saved.teams[2].locks[0][1][0].ms);
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  assert.ok(game.studio.publicState().teams.every(team => team.score === 0));
  await emit(game.host, 'host:showAnswer');
  assert.deepEqual(game.studio.publicState().teams.map(team => team.score), [3, 1, 2, 0]);
  for (const [index, lockIndex] of [[1, 1], [2, 0]]) {
    assert.equal(game.studio.publicState().ranking.find(team => team.name === `Team ${index + 1}`).totalMs,
      Math.min(saved.questionMs, saved.teams[index].locks[0][1][lockIndex].ms));
  }
  assert.deepEqual((await state(secondCorrect)).you.result, {
    award: 1, correct: true, locked: answer, passed: false,
  });
  assert.deepEqual((await state(firstCorrect)).you.result, {
    award: 2, correct: true, locked: answer, passed: false,
  });
});

test('Double Dip allows only two different locks; duplicates keep original timing and it is spent without a second lock', async t => {
  const f = await setup(t, { questionMs: 600 });
  const game = await f.boot();
  const [phone, single] = await f.start(game);
  await emit(game.host, 'host:showQuestion');
  await use(phone, 'doubleDip');
  await lock(phone, 0);
  const before = (await f.save()).teams[0].locks;
  await lock(phone, 0);
  assert.deepEqual((await f.save()).teams[0].locks, before);
  await lock(phone, 1);
  const two = (await f.save()).teams[0].locks;
  await rejects(lock(phone, 2), /Both answers/);
  await lock(phone, 0);
  await lock(phone, 1);
  assert.deepEqual((await f.save()).teams[0].locks, two);
  assert.deepEqual((await state(phone)).you.locks, [0, 1]);
  await use(single, 'doubleDip');
  await lock(single, (pool[0].answer + 1) % 4);
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  assert.equal((await lock(phone, 1)).ok, true);
  await emit(game.host, 'host:showAnswer');
  assert.equal(game.studio.publicState().teams[1].score, 0);
  assert.equal(game.studio.publicState().teams[1].lifelines.doubleDip, true);
  assert.equal((await state(single)).you.locks.length, 1);
});

test('private lifeline results and locks never reach another team, the TV or public HTTP state', async t => {
  const f = await setup(t, { questionMs: 1500 });
  const game = await f.boot();
  const phones = await f.start(game);
  const observer = await f.connect(game.studio);
  const inactiveHost = await f.connect(game.studio, { role: 'host', claimHost: false });
  await emit(game.host, 'host:showQuestion');
  await lock(phones[3], 0);
  const fifty = await use(phones[0], 'fifty');
  const expert = await use(phones[1], 'expert');
  const poll = await use(phones[2], 'poll');
  const snapshots = await Promise.all(phones.map(state));
  for (const [index, snapshot] of snapshots.entries()) {
    assert.deepEqual(snapshot.you.round.removed, index === 0 ? fifty.removed : []);
    assert.equal(snapshot.you.round.hint, index === 1 ? expert.hint : null);
    assert.deepEqual(snapshot.you.round.poll, index === 2 ? poll.poll : null);
    assert.deepEqual(snapshot.you.locks, index === 3 ? [0] : []);
    assert.equal(snapshot.question.answer, undefined);
    assert.equal(snapshot.question.keep, undefined);
    assert.equal(snapshot.question.expert, undefined);
    assert.ok(phones[index].events.every(event => event.event !== 'host:lifeline'));
  }
  const response = await fetch(`http://127.0.0.1:${game.studio.httpServer.address().port}/api/state`);
  for (const snapshot of [await response.json(), game.studio.publicState(),
    ...game.host.states, ...observer.states, ...inactiveHost.states]) {
    assert.equal(snapshot.you, undefined);
    assert.equal(JSON.stringify(snapshot).includes(expert.hint), false);
    for (const team of snapshot.teams) {
      assert.deepEqual(Object.keys(team).sort(), ['connected', 'lifelines', 'name', 'score', 'signal']);
      assert.ok(Object.values(team.lifelines).every(value => typeof value === 'boolean'));
    }
  }
  await emit(game.host, 'state:get');
  const notices = game.host.events.filter(event => event.event === 'host:lifeline').map(event => event.payload);
  assert.deepEqual(notices, [
    { name: 'Team 1', kind: 'fifty' }, { name: 'Team 2', kind: 'expert' }, { name: 'Team 3', kind: 'poll' },
  ]);
  assert.ok(inactiveHost.events.every(event => event.event !== 'host:lifeline'));
  assert.ok(observer.events.every(event => event.event !== 'host:lifeline'));
});

async function allLifelines(f, game) {
  const phones = await f.start(game, 6);
  await emit(game.host, 'host:showQuestion');
  await lock(phones[5], 0);
  const results = [];
  for (const [index, kind] of KINDS.entries()) results.push(await use(phones[index], kind));
  await lock(phones[4], (pool[0].answer + 1) % 4);
  return { phones, results };
}

test('a phone reconnect restores every private round result and the poll only has its remaining time', async t => {
  const f = await setup(t, { questionMs: 10000 });
  const game = await f.boot();
  const { phones, results } = await allLifelines(f, game);
  const before = (await state(phones[0])).you.round.pollRemainingMs;
  await delay(110);
  for (const [index, kind] of KINDS.entries()) {
    const replacement = await f.connect(game.studio, {
      role: 'team', deviceId: `device-${index}`, gameId: game.studio.publicState().gameId,
    });
    const you = (await state(replacement)).you;
    assert.equal(you.lifelines[kind], true);
    assert.equal(you.round.lifeline, kind);
    assert.deepEqual(you.round.removed, results[index].removed);
    assert.equal(you.round.hint, results[index].hint);
    assert.deepEqual(you.round.poll, results[index].poll);
    assert.deepEqual(await use(replacement, kind), results[index]);
    if (index === 0) {
      assert.ok(you.round.pollRemainingMs > 0 && you.round.pollRemainingMs < before - 80);
    }
    if (kind === 'doubleDip') {
      assert.equal((await lock(replacement, pool[0].answer)).ok, true);
      assert.equal((await state(replacement)).you.locks.length, 2);
    }
  }
});

for (const autoResume of [true, false]) {
  test(`${autoResume ? 'crash auto-resume' : 'manual Resume'} restores all lifelines, Pass credit, Double Dip and a live poll`, async t => {
    const f = await setup(t, { questionMs: 10000 });
    const first = await f.boot();
    const { phones, results } = await allLifelines(f, first);
    const before = await f.save();
    const pollBefore = (await state(phones[0])).you.round.pollRemainingMs;
    await first.studio.close();
    await delay(100);
    const second = await f.boot({ autoResume });
    const waiting = await f.connect(second.studio, {
      role: 'team', deviceId: 'device-0', gameId: before.gameId,
    });
    if (!autoResume) {
      assert.equal(second.studio.publicState().resumeAvailable, true);
      assert.equal(waiting.states.at(-1).you, undefined);
      assert.equal((await emit(second.host, 'host:resume')).ok, true);
    }
    assert.equal(second.studio.publicState().phase, 'asking');
    assert.equal(second.studio.publicState().gameId, before.gameId);
    assert.equal((await f.save()).deadline, before.deadline);
    assert.deepEqual(second.studio.publicState().teams.map(team => team.score), [0, 0, 0, PASS_POINTS, 0, 0]);
    for (const [index, kind] of KINDS.entries()) {
      const phone = index === 0 ? waiting : await f.connect(second.studio, {
        role: 'team', deviceId: `device-${index}`, gameId: before.gameId,
      });
      const snapshot = await state(phone);
      assert.equal(snapshot.you.round.lifeline, kind);
      assert.deepEqual(await use(phone, kind), results[index]);
      if (index === 0) {
        assert.ok(snapshot.you.round.pollRemainingMs > 0);
        assert.ok(snapshot.you.round.pollRemainingMs < pollBefore - 70);
      }
      if (kind === 'pass') await rejects(lock(phone, 0), /passed/);
      if (kind === 'doubleDip') {
        assert.equal(snapshot.you.locks.length, 1);
        assert.equal((await lock(phone, pool[0].answer)).ok, true);
        const saved = await f.save();
        assert.deepEqual(saved.teams[index].locks[0][1][0], before.teams[index].locks[0][1][0]);
        assert.ok(saved.teams[index].locks[0][1][1].order > saved.teams[5].locks[0][1][0].order);
      }
    }
    assert.ok(second.host.events.every(event => event.event !== 'host:lifeline'));
  });
}

test('an expired crash reconstructs 3/2/1 from Double Dip correct locks while excluding Pass', async t => {
  const f = await setup(t, { questionMs: 350 });
  const first = await f.boot();
  const phones = await f.start(first);
  await emit(first.host, 'host:showQuestion');
  await lock(phones[0], pool[0].answer);
  await use(phones[0], 'pass');
  await lock(phones[1], (pool[0].answer + 1) % 4);
  await use(phones[1], 'doubleDip');
  await lock(phones[2], pool[0].answer);
  await lock(phones[1], pool[0].answer);
  await lock(phones[3], pool[0].answer);
  const saved = await f.save();
  assert.equal(saved.phase, 'asking');
  await first.studio.close();
  await delay(Math.max(0, saved.deadline + 510 - Date.now()));
  const second = await f.boot({ autoResume: true });
  assert.equal(second.studio.publicState().phase, 'timeup');
  assert.equal(second.studio.publicState().question.answer, undefined);
  assert.deepEqual(second.studio.publicState().teams.map(team => team.score), [PASS_POINTS, 0, 0, 0]);
  await emit(second.host, 'host:showAnswer');
  assert.deepEqual(second.studio.publicState().teams.map(team => team.score), [PASS_POINTS, 2, 3, 1]);
});

for (const autoResume of [true, false]) {
  test(`old Phase II saves load with unused lifelines via ${autoResume ? 'automatic' : 'manual'} resume`, async t => {
    const f = await setup(t, { questionMs: 100 });
    const first = await f.boot();
    const [phone] = await f.start(first, 1);
    await emit(first.host, 'host:showQuestion');
    await lock(phone, pool[0].answer);
    await waitFor(() => first.studio.publicState().phase === 'timeup');
    await emit(first.host, 'host:showAnswer');
    await emit(first.host, 'host:videoDone');
    await first.studio.close();
    const old = await f.save();
    old.pendingAwards = [];
    for (const team of old.teams) {
      delete team.lifelines;
      delete team.rounds;
      team.locks = team.locks.map(([q, locks]) => [q, locks[0]]);
    }
    await f.write(old);
    const second = await f.boot({ autoResume });
    if (!autoResume) assert.equal((await emit(second.host, 'host:resume')).ok, true);
    const rejoined = await f.connect(second.studio, {
      role: 'team', deviceId: 'device-0', gameId: old.gameId,
    });
    const snapshot = await state(rejoined);
    assert.equal(snapshot.teams[0].score, 3);
    assert.deepEqual(snapshot.teams[0].lifelines, UNUSED);
    assert.deepEqual(snapshot.you.lifelines, UNUSED);
    assert.deepEqual(snapshot.you.locks, [pool[0].answer]);
    assert.deepEqual(snapshot.you.result, { award: 3, correct: true, locked: pool[0].answer, passed: false });
    assert.deepEqual(snapshot.roundResults.rows.map(row => [row.status, row.position, row.points]),
      [['correct', 1, 3]]);
    assert.equal(snapshot.you.round.lifeline, null);
    await emit(second.host, 'host:nextQuestion');
    await emit(second.host, 'host:showQuestion');
    assert.equal((await use(rejoined, 'expert', 2)).ok, true);
  });
}

test('answer-only personal results distinguish 3/2/1, fourth correct, wrong, none, Pass and Double Dip', async t => {
  const f = await setup(t, { questionMs: 1200 });
  const game = await f.boot();
  const phones = await f.start(game, 8);
  const observer = await f.connect(game.studio);
  const answer = pool[0].answer;
  const wrong = (answer + 1) % 4;
  assert.ok((await Promise.all(phones.map(state))).every(snapshot => snapshot.you.result === undefined));
  await emit(game.host, 'host:showQuestion');
  for (const phone of phones.slice(0, 4)) await lock(phone, answer);
  await lock(phones[4], wrong);
  await lock(phones[6], answer);
  await use(phones[6], 'pass');
  await lock(phones[7], wrong);
  await use(phones[7], 'doubleDip');
  await lock(phones[7], answer);
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  for (const phone of phones) {
    assert.equal((await state(phone)).you.result, undefined, 'No private result before Uttar Dikhaye');
  }
  await emit(game.host, 'host:showAnswer');
  const expected = [
    { award: 3, correct: true, locked: answer, passed: false },
    { award: 2, correct: true, locked: answer, passed: false },
    { award: 1, correct: true, locked: answer, passed: false },
    { award: 0, correct: true, locked: answer, passed: false },
    { award: 0, correct: false, locked: wrong, passed: false },
    { award: 0, correct: false, locked: null, passed: false },
    { award: PASS_POINTS, correct: false, locked: answer, passed: true },
    { award: 0, correct: true, locked: answer, passed: false },
  ];
  const snapshots = await Promise.all(phones.map(state));
  snapshots.forEach((snapshot, index) => {
    assert.deepEqual(snapshot.you.result, expected[index], snapshot.you.name);
    assert.equal(snapshot.result, undefined);
    assert.ok(snapshot.teams.every(team => team.result === undefined && team.locks === undefined));
  });
  const spoofed = await emit(phones[4], 'state:get', { name: 'Team 1' });
  assert.deepEqual(spoofed.state.you.result, expected[4], 'State requests cannot select another team');
  const http = await fetch(`http://127.0.0.1:${game.studio.httpServer.address().port}/api/state`);
  for (const snapshot of [await http.json(), await state(game.host), await state(observer)]) {
    assert.equal(snapshot.you, undefined);
    assert.equal(JSON.stringify(snapshot).includes('"result"'), false);
  }
  const saved = await f.save();
  assert.equal(saved.pendingAwards.length, 3, 'Published awards remain saved during answer');
  await emit(game.host, 'host:showAnswer');
  assert.deepEqual((await state(phones[0])).you.result, expected[0]);
  assert.equal(game.studio.publicState().teams[0].score, 3);
  await emit(game.host, 'host:videoDone');
  await emit(game.host, 'host:nextQuestion');
  assert.deepEqual((await f.save()).pendingAwards, []);
  assert.ok((await Promise.all(phones.map(state))).every(snapshot => snapshot.you.result === undefined));
});

for (const autoResume of [true, false]) {
  test(`personal answer results survive an ${autoResume ? 'automatic' : 'explicit Resume'} restart without scoring twice`, async t => {
    const f = await setup(t, { questionMs: 250 });
    const first = await f.boot();
    const phones = await f.start(first);
    const answer = pool[0].answer;
    await emit(first.host, 'host:showQuestion');
    await lock(phones[0], (answer + 1) % 4);
    await use(phones[0], 'doubleDip');
    await lock(phones[1], answer);
    await lock(phones[0], answer);
    await use(phones[3], 'pass');
    await waitFor(() => first.studio.publicState().phase === 'timeup');
    await emit(first.host, 'host:showAnswer');
    const before = await Promise.all(phones.map(state));
    const scores = first.studio.publicState().teams.map(team => team.score);
    const saved = await f.save();
    assert.equal(saved.pendingAwards.length, 2);
    await first.studio.close();
    const second = await f.boot({ autoResume });
    if (!autoResume) await emit(second.host, 'host:resume');
    assert.equal(second.studio.publicState().phase, 'answer');
    assert.deepEqual(second.studio.publicState().teams.map(team => team.score), scores);
    for (let index = 0; index < phones.length; index++) {
      const phone = await f.connect(second.studio, {
        role: 'team', deviceId: `device-${index}`, gameId: saved.gameId,
      });
      assert.deepEqual((await state(phone)).you.result, before[index].you.result);
    }
    assert.deepEqual((await f.save()).pendingAwards, saved.pendingAwards);
    await emit(second.host, 'host:videoDone');
    await emit(second.host, 'host:nextQuestion');
    assert.deepEqual((await f.save()).pendingAwards, []);
  });
}

test('small games award 3/2/1 by correct server lock time, independent of join order or team count', async t => {
  const cases = [
    { name: 'solo correct', moves: [[0, 'correct']], scores: [3], order: [0], places: [1] },
    { name: 'solo wrong', moves: [[0, 'wrong']], scores: [0], order: [0], places: [1] },
    { name: 'solo Pass', moves: [[0, 'pass']], scores: [PASS_POINTS], order: [0], places: [1] },
    { name: 'two correct, reverse join order', moves: [[1, 'correct'], [0, 'correct']],
      scores: [2, 3], order: [1, 0], places: [1, 2] },
    { name: 'two teams, one wrong', moves: [[0, 'wrong'], [1, 'correct']],
      scores: [0, 3], order: [1, 0], places: [1, 2] },
    { name: 'Pass and a correct answer', moves: [[0, 'pass'], [1, 'correct']],
      scores: [PASS_POINTS, 3], order: [0, 1], places: [1, 2] },
    { name: 'three correct', moves: [[2, 'correct'], [0, 'correct'], [1, 'correct']],
      scores: [2, 1, 3], order: [2, 0, 1], places: [1, 2, 3] },
    { name: 'four correct', moves: [[3, 'correct'], [2, 'correct'], [1, 'correct'], [0, 'correct']],
      scores: [0, 1, 2, 3], order: [3, 2, 1, 0], places: [1, 2, 3, 4] },
  ];
  for (const scenario of cases) await t.test(scenario.name, async t => {
    const f = await setup(t, { questionMs: 200 });
    const game = await f.boot();
    const phones = await f.start(game, scenario.scores.length);
    await emit(game.host, 'host:showQuestion');
    for (const [index, status] of scenario.moves) {
      const response = status === 'pass' ? await use(phones[index], 'pass')
        : await lock(phones[index], (pool[0].answer + (status === 'wrong' ? 1 : 0)) % 4);
      assert.equal(response.ok, true);
      await delay(12);
    }
    const saved = await f.save();
    const correct = scenario.moves.filter(([, status]) => status === 'correct');
    for (let index = 1; index < correct.length; index++) {
      assert.ok(saved.teams[correct[index - 1][0]].locks[0][1][0].ms <
        saved.teams[correct[index][0]].locks[0][1][0].ms, 'The fixture has distinct server receive times');
    }
    await waitFor(() => game.studio.publicState().phase === 'timeup');
    assert.equal(Object.hasOwn(game.studio.publicState(), 'roundResults'), false);
    await emit(game.host, 'host:showAnswer');
    const snapshot = game.studio.publicState();
    assert.deepEqual(snapshot.teams.map(team => team.score), scenario.scores);
    assert.deepEqual(snapshot.ranking.map(team => [team.name, team.place, team.score]),
      scenario.order.map((index, place) => [`Team ${index + 1}`, scenario.places[place], scenario.scores[index]]));
    assert.equal(snapshot.roundResults.number, 1);
    assert.equal(snapshot.roundResults.rows.length, phones.length);
    assert.deepEqual(snapshot.roundResults.rows.filter(row => row.status === 'correct').map(row =>
      [row.name, row.position, row.points]),
      correct.map(([index], position) => [`Team ${index + 1}`, position + 1, Math.max(0, 3 - position)]));
    for (const row of snapshot.roundResults.rows) {
      const index = Number(row.name.slice(5)) - 1;
      const status = scenario.moves.find(([team]) => team === index)[1];
      assert.equal(row.status, status === 'pass' ? 'passed' : status);
      assert.equal(row.points, scenario.scores[index]);
      assert.equal(row.ms, Math.min(saved.questionMs, status === 'pass'
        ? saved.teams[index].rounds[0][1].passMs : saved.teams[index].locks[0][1][0].ms));
      assert.equal(row.lifeline, status === 'pass' ? 'pass' : null);
      if (row.status !== 'correct') assert.equal(row.position, null);
    }
  });
});

test('round results order correct locks, Pass, wrong locks and no answers without leaking choices', async t => {
  const f = await setup(t, { questionMs: 900 });
  const game = await f.boot();
  const phones = await f.start(game, 10);
  const observer = await f.connect(game.studio);
  const answer = pool[0].answer;
  const wrong = (answer + 1) % 4;
  await emit(game.host, 'host:showQuestion');
  await use(phones[7], 'pass');
  await lock(phones[0], answer);
  await use(phones[0], 'pass');
  await lock(phones[1], wrong);
  await use(phones[1], 'doubleDip');
  await lock(phones[5], wrong);
  await delay(12);
  await lock(phones[4], wrong);
  await use(phones[4], 'doubleDip');
  await lock(phones[2], answer);
  await delay(12);
  await lock(phones[3], answer);
  await delay(12);
  await lock(phones[1], answer);
  await lock(phones[4], (answer + 2) % 4);
  await lock(phones[8], answer);
  await use(phones[9], 'expert');
  const saved = await f.save();
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  await emit(game.host, 'host:showAnswer');
  const board = game.studio.publicState().roundResults;
  const entries = [
    [2, 'correct', 1, 3, 0], [3, 'correct', 2, 2, 0],
    [1, 'correct', 3, 1, 1], [8, 'correct', 4, 0, 0],
    [7, 'passed', null, PASS_POINTS], [0, 'passed', null, PASS_POINTS],
    [5, 'wrong', null, 0, 0], [4, 'wrong', null, 0, 0],
    [6, 'none', null, 0], [9, 'none', null, 0],
  ];
  assert.deepEqual(board, {
    number: 1,
    rows: entries.map(([index, status, position, points, lockIndex]) => ({
      name: `Team ${index + 1}`, status, position, points,
      ms: Math.min(saved.questionMs, status === 'passed' ? saved.teams[index].rounds[0][1].passMs
        : lockIndex === undefined ? saved.questionMs : saved.teams[index].locks[0][1][lockIndex].ms),
      lifeline: saved.teams[index].rounds[0]?.[1].lifeline ?? null,
    })),
  });
  assert.ok(saved.teams[4].locks[0][1][1].ms >= saved.teams[4].locks[0][1][0].ms);
  const http = await fetch(`http://127.0.0.1:${game.studio.httpServer.address().port}/api/state`);
  const snapshots = [await http.json(), ...await Promise.all([game.host, observer, ...phones].map(state))];
  for (const snapshot of snapshots) {
    assert.deepEqual(snapshot.roundResults, board);
    for (const row of snapshot.roundResults.rows) {
      assert.deepEqual(Object.keys(row).sort(), ['lifeline', 'ms', 'name', 'points', 'position', 'status']);
      assert.equal(Object.hasOwn(row, 'option'), false);
      assert.equal(Object.hasOwn(row, 'locks'), false);
    }
  }
});

test('equal response milliseconds use saved lock order for awards and correct positions', async t => {
  const f = await setup(t, { questionMs: 5000 });
  const first = await f.boot();
  const phones = await f.start(first);
  await emit(first.host, 'host:showQuestion');
  for (const index of [3, 1, 0, 2]) await lock(phones[index], pool[0].answer);
  await first.studio.close();
  const saved = await f.save();
  saved.deadline = Date.now() - 10;
  for (const team of saved.teams) team.locks[0][1][0].ms = 3470;
  await f.write(saved);
  const second = await f.boot({ autoResume: true });
  assert.equal(second.studio.publicState().phase, 'timeup');
  assert.equal(Object.hasOwn(second.studio.publicState(), 'roundResults'), false);
  await emit(second.host, 'host:showAnswer');
  assert.deepEqual(second.studio.publicState().roundResults.rows.map(row =>
    [row.name, row.ms, row.position, row.points]), [
    ['Team 4', 3470, 1, 3], ['Team 2', 3470, 2, 2], ['Team 1', 3470, 3, 1], ['Team 3', 3470, 4, 0],
  ]);
  assert.deepEqual(second.studio.publicState().teams.map(team => team.score), [1, 2, 0, 3]);
});

test('round results are absent until answer, show q-1 in ready and disappear again when asking', async t => {
  const f = await setup(t, { questionMs: 80 });
  const game = await f.boot();
  const [phone, wrong] = await f.start(game, 2);
  const observer = await f.connect(game.studio);
  for (let q = 1; q <= 2; q++) {
    const ready = game.studio.publicState();
    assert.equal(ready.question.number, q);
    assert.equal(ready.roundResults?.number, q === 1 ? undefined : q - 1);
    await emit(game.host, 'host:showQuestion');
    await lock(phone, pool[q - 1].answer, q);
    await lock(wrong, (pool[q - 1].answer + 1) % 4, q);
    for (const snapshot of await Promise.all([game.host, phone, wrong, observer].map(state))) {
      assert.equal(snapshot.phase, 'asking');
      assert.equal(Object.hasOwn(snapshot, 'roundResults'), false);
    }
    await waitFor(() => game.studio.publicState().phase === 'timeup');
    assert.equal(Object.hasOwn(game.studio.publicState(), 'roundResults'), false);
    await emit(game.host, 'host:showAnswer');
    const board = game.studio.publicState().roundResults;
    assert.equal(board.number, q);
    await emit(game.host, 'host:videoDone');
    await emit(game.host, 'host:nextQuestion');
    assert.deepEqual(game.studio.publicState().roundResults, board);
  }
  for (const socket of [game.host, phone, wrong, observer]) {
    for (const snapshot of socket.states.filter(value => ['asking', 'timeup'].includes(value.phase))) {
      assert.equal(Object.hasOwn(snapshot, 'roundResults'), false, 'No old or current board leaks during a question');
    }
  }
});

for (const autoResume of [true, false]) {
  test(`round boards survive host refresh, phone reconnect and ${autoResume ? 'automatic' : 'manual'} answer/ready restore`, async t => {
    const f = await setup(t, { questionMs: 200 });
    const first = await f.boot();
    const phones = await f.start(first);
    await emit(first.host, 'host:showQuestion');
    await lock(phones[0], (pool[0].answer + 1) % 4);
    await use(phones[0], 'doubleDip');
    await lock(phones[1], pool[0].answer);
    await lock(phones[0], pool[0].answer);
    await use(phones[2], 'pass');
    await waitFor(() => first.studio.publicState().phase === 'timeup');
    await emit(first.host, 'host:showAnswer');
    const board = first.studio.publicState().roundResults;
    const scores = first.studio.publicState().teams.map(team => team.score);
    const saved = await f.save();
    assert.equal(saved.version, 1);
    assert.equal(Object.hasOwn(saved, 'roundResults'), false, 'Boards are derived, not stored');
    await first.studio.close();
    let restored = await f.boot({ autoResume });
    if (!autoResume) await emit(restored.host, 'host:resume');
    for (const phase of ['answer', 'ready']) {
      assert.equal(restored.studio.publicState().phase, phase);
      assert.deepEqual(restored.studio.publicState().roundResults, board);
      assert.deepEqual(restored.studio.publicState().teams.map(team => team.score), scores);
      const refreshed = await f.connect(restored.studio, { role: 'host' });
      assert.deepEqual((await state(refreshed)).roundResults, board);
      for (let index = 0; index < phones.length; index++) {
        const phone = await f.connect(restored.studio, {
          role: 'team', deviceId: `device-${index}`, gameId: saved.gameId,
        });
        assert.deepEqual((await state(phone)).roundResults, board);
      }
      if (phase === 'answer') {
        await emit(refreshed, 'host:videoDone');
        await emit(refreshed, 'host:nextQuestion');
        assert.equal(restored.studio.publicState().question.number, 2);
        assert.deepEqual(restored.studio.publicState().roundResults, board);
        await restored.studio.close();
        restored = await f.boot({ autoResume });
        if (!autoResume) await emit(restored.host, 'host:resume');
      }
    }
  });
}

test('round times count correct, wrong, both Double Dip outcomes, Pass, no answer and the duration cap', async t => {
  const f = await setup(t, { questionMs: 10000 });
  const first = await f.boot();
  const phones = await f.start(first, 9);
  const answer = pool[0].answer;
  const wrong = (answer + 1) % 4;
  await emit(first.host, 'host:showQuestion');
  await lock(phones[0], answer);
  await lock(phones[1], wrong);
  for (const index of [2, 3]) {
    await use(phones[index], 'doubleDip');
    await lock(phones[index], wrong);
    await lock(phones[index], index === 2 ? answer : (answer + 2) % 4);
  }
  await lock(phones[4], answer);
  await use(phones[4], 'pass');
  await lock(phones[6], answer);
  await use(phones[7], 'pass');
  phones[8].disconnect();
  await waitFor(() => first.studio.publicState().connectedCount === 8);
  await first.studio.close();
  const saved = await f.save();
  const timings = [[1500], [1000], [100, 2200], [1800, 4000], [700], [], [10250], [], []];
  saved.teams.forEach((team, index) => {
    team.locks[0]?.[1].forEach((lock, number) => { lock.ms = timings[index][number]; });
  });
  saved.teams.flatMap(team => team.locks.flatMap(([, locks]) => locks))
    .sort((a, b) => a.ms - b.ms).forEach((lock, index) => { lock.order = index; });
  saved.teams[4].rounds[0][1].passMs = 2300;
  saved.teams[7].rounds[0][1].passMs = 10260;
  saved.phase = 'timeup';
  saved.pendingAwards = [['team 1', 3], ['team 3', 2], ['team 7', 1]];
  await f.write(saved);
  const second = await f.boot({ autoResume: true });
  assert.ok(second.studio.publicState().ranking.every(team => team.totalMs === 0));
  await emit(second.host, 'host:showAnswer');
  const board = second.studio.publicState().roundResults;
  const expected = [
    ['correct', 1500], ['wrong', 1000], ['correct', 2200], ['wrong', 1800],
    ['passed', 2300], ['none', 10000], ['correct', 10000], ['passed', 10000], ['none', 10000],
  ];
  for (const [index, [status, ms]] of expected.entries()) {
    const name = `Team ${index + 1}`;
    const row = board.rows.find(row => row.name === name);
    assert.deepEqual([row.status, row.ms], [status, ms], name);
    assert.equal(second.studio.publicState().ranking.find(team => team.name === name).totalMs, ms, name);
  }
  assert.deepEqual(board.rows.filter(row => row.status === 'passed').map(row => row.name), ['Team 5', 'Team 8']);
  const times = second.studio.publicState().ranking.map(team => [team.name, team.totalMs]);
  await emit(second.host, 'host:videoDone');
  await emit(second.host, 'host:nextQuestion');
  assert.deepEqual(second.studio.publicState().ranking.map(team => [team.name, team.totalMs]), times);
});

test('current lock and Pass times never leak before answer, even when Pass changes the ranking', async t => {
  const f = await setup(t, { questionMs: 180 });
  const game = await f.boot();
  const [phone, passer, idle] = await f.start(game);
  const observer = await f.connect(game.studio);
  const recipients = [game.host, phone, passer, idle, observer];
  await emit(game.host, 'host:showQuestion');
  await lock(phone, pool[0].answer);
  await use(passer, 'pass');
  await waitFor(() => game.studio.publicState().phase === 'timeup');
  const http = await fetch(`http://127.0.0.1:${game.studio.httpServer.address().port}/api/state`);
  const snapshots = [await http.json(), ...recipients.flatMap(socket => socket.states)];
  for (const snapshot of snapshots.filter(snapshot => ['asking', 'timeup'].includes(snapshot.phase))) {
    assert.ok(snapshot.ranking.every(team => team.totalMs === 0));
    assert.equal(Object.hasOwn(snapshot, 'roundResults'), false);
    assert.equal(JSON.stringify(snapshot).includes('"passMs"'), false);
  }
  await emit(game.host, 'host:showAnswer');
  const times = new Map(game.studio.publicState().ranking.map(team => [team.name, team.totalMs]));
  assert.equal(times.get('Team 3'), 180);
  await emit(game.host, 'host:videoDone');
  await emit(game.host, 'host:nextQuestion');
  await emit(game.host, 'host:showQuestion');
  await lock(idle, pool[1].answer, 2);
  await use(phone, 'pass', 2);
  for (const snapshot of await Promise.all(recipients.map(state))) {
    assert.equal(Object.hasOwn(snapshot, 'roundResults'), false);
    for (const team of snapshot.ranking) assert.equal(team.totalMs, times.get(team.name));
  }
});

test('late joiners count the full duration for earlier revealed rounds, not the current question', async t => {
  const f = await setup(t, { questionMs: 30000 });
  const first = await f.boot();
  await f.start(first, 1);
  await first.studio.close();
  const saved = await f.save();
  saved.q = 3;
  saved.phase = 'asking';
  saved.deadline = Date.now() + saved.questionMs;
  await f.write(saved);
  const second = await f.boot({ autoResume: true });
  const late = await f.join(second, 1);
  assert.equal(second.studio.publicState().ranking.find(team => team.name === 'Team 2').totalMs, 60000);
  assert.equal((await state(late)).roundResults, undefined);
  await second.studio.close();
  const expired = await f.save();
  expired.deadline = Date.now() - 1;
  await f.write(expired);
  const third = await f.boot({ autoResume: true });
  assert.equal(third.studio.publicState().phase, 'timeup');
  assert.ok(third.studio.publicState().ranking.every(team => team.totalMs === 60000));
  await emit(third.host, 'host:showAnswer');
  assert.ok(third.studio.publicState().ranking.every(team => team.totalMs === 90000));
  assert.ok(third.studio.publicState().roundResults.rows.every(row => row.status === 'none' && row.ms === 30000));
});

test('ranking uses points then total time, shares only full ties and keeps join order for those ties', async t => {
  const f = await setup(t, { questionMs: 10000 });
  const first = await f.boot();
  const phones = await f.start(first);
  await emit(first.host, 'host:showQuestion');
  for (const phone of phones) await lock(phone, (pool[0].answer + 1) % 4);
  await first.studio.close();
  const saved = await f.save();
  saved.q = LADDER.length;
  saved.phase = 'winner';
  saved.teams.forEach((team, index) => { team.locks[0][1][0].ms = [6000, 4000, 4000, 1000][index]; });
  const base = (LADDER.length - 1) * saved.questionMs;
  await f.write(saved);
  const second = await f.boot({ autoResume: true });
  const unique = second.studio.publicState().ranking;
  assert.deepEqual(unique.map(team => [team.name, team.place, team.totalMs]), [
    ['Team 4', 1, base + 1000], ['Team 2', 2, base + 4000],
    ['Team 3', 2, base + 4000], ['Team 1', 4, base + 6000],
  ]);
  assert.deepEqual(unique.filter(team => team.place === 1).map(team => team.name), ['Team 4']);
  await emit(second.host, 'host:celebrationDone');
  assert.deepEqual(second.studio.publicState().ranking, unique);
  await second.studio.close();
  saved.teams.forEach(team => { team.locks[0][1][0].ms = 4000; });
  await f.write(saved);
  const third = await f.boot({ autoResume: true });
  assert.deepEqual(third.studio.publicState().ranking.map(team => [team.name, team.place]), [
    ['Team 1', 1], ['Team 2', 1], ['Team 3', 1], ['Team 4', 1],
  ]);
  await third.studio.close();
  saved.teams[2].score = 1;
  saved.teams[2].locks[0][1][0].ms = 9000;
  await f.write(saved);
  const fourth = await f.boot({ autoResume: true });
  assert.deepEqual(fourth.studio.publicState().ranking.map(team => [team.name, team.place]), [
    ['Team 3', 1], ['Team 1', 2], ['Team 2', 2], ['Team 4', 2],
  ]);
});

for (const autoResume of [true, false]) {
  test(`an old 16+3 save resumes Q17-Q19 and an untimed Pass counts the full round via ${autoResume ? 'automatic' : 'manual'} resume`, async t => {
    const f = await setup(t, { questionMs: 60 });
    const first = await f.boot();
    const [phone] = await f.start(first, 1);
    await emit(first.host, 'host:showQuestion');
    await use(phone, 'pass');
    await first.studio.close();
    const old = await f.save();
    old.q = 16;
    old.phase = 'answer';
    old.videoDone = true;
    old.lifelinesAllowed = false;
    old.teams[0].rounds[0][0] = 16;
    delete old.teams[0].rounds[0][1].passMs;
    assert.equal(old.order.length, 19, 'The old main+reserved order contains all 19 IDs');
    await f.write(old);
    const restored = await f.boot({ autoResume });
    if (!autoResume) assert.equal((await emit(restored.host, 'host:resume')).ok, true);
    const rejoined = await f.connect(restored.studio, {
      role: 'team', deviceId: 'device-0', gameId: old.gameId,
    });
    const snapshot = await state(rejoined);
    assert.equal(snapshot.question.number, 16);
    assert.equal(snapshot.you.round.lifeline, 'pass');
    assert.equal(snapshot.roundResults.rows[0].ms, old.questionMs);
    assert.equal(snapshot.ranking[0].totalMs, 16 * old.questionMs);
    assert.equal(Object.hasOwn(snapshot, 'lifelinesAllowed'), false);
    let totalMs = snapshot.ranking[0].totalMs;
    for (let q = 17; q <= LADDER.length; q++) {
      assert.equal((await emit(restored.host, 'host:nextQuestion')).ok, true);
      assert.equal(restored.studio.publicState().question.number, q);
      await emit(restored.host, 'host:showQuestion');
      if (q === 17) assert.equal((await use(rejoined, 'expert', q)).ok, true);
      assert.equal((await lock(rejoined, pool[q - 1].answer, q)).ok, true);
      await waitFor(() => restored.studio.publicState().phase === 'timeup');
      await emit(restored.host, 'host:showAnswer');
      totalMs += restored.studio.publicState().roundResults.rows[0].ms;
      assert.equal(restored.studio.publicState().ranking[0].totalMs, totalMs);
      await emit(restored.host, 'host:videoDone');
    }
    assert.equal((await emit(restored.host, 'host:announceWinner')).ok, true);
    assert.equal((await emit(restored.host, 'host:celebrationDone')).ok, true);
    assert.equal(restored.studio.publicState().phase, 'scoreboard');
    assert.equal(restored.studio.publicState().ranking[0].score, PASS_POINTS + 9);
    assert.equal((await f.save()).order.length, LADDER.length);
    assert.equal(Object.hasOwn(await f.save(), 'lifelinesAllowed'), false);
  });
}

test('invalid round counts, premature finals and invalid Pass times are not resumed', async t => {
  const f = await setup(t, { questionMs: 5000 });
  const first = await f.boot();
  const [phone] = await f.start(first, 1);
  await emit(first.host, 'host:showQuestion');
  await use(phone, 'pass');
  await first.studio.close();
  const saved = await f.save();
  const cases = [
    ['18-song order', value => { value.order.pop(); }],
    ['20-song order', value => { value.order.push('unknown'); }],
    ['Q16 winner', value => { value.q = 16; value.phase = 'winner'; }],
    ['Q16 scoreboard', value => { value.q = 16; value.phase = 'scoreboard'; }],
    ['Q20', value => { value.q = LADDER.length + 1; }],
    ['negative Pass time', value => { value.teams[0].rounds[0][1].passMs = -1; }],
    ['nonnumeric Pass time', value => { value.teams[0].rounds[0][1].passMs = 'early'; }],
  ];
  for (const [name, mutate] of cases) await t.test(name, async () => {
    const value = structuredClone(saved);
    mutate(value);
    await f.write(value);
    const errors = [];
    const game = await f.boot({ autoResume: true, logger: { error: message => errors.push(message) } });
    assert.equal(game.studio.publicState().phase, 'lobby');
    assert.equal(game.studio.publicState().gameStarted, false);
    assert.equal(game.studio.publicState().resumeAvailable, false);
    assert.ok(errors.some(message => message.startsWith('Saved game unavailable:')));
    await game.studio.close();
  });
});

test('18 playable songs fail preflight and Start Game rather than reserving fewer main rounds', async t => {
  const f = await setup(t, { questionData: { pool: pool.slice(0, LADDER.length - 1) } });
  const game = await f.boot();
  assert.ok(game.studio.preflight.some(message => /Only 18 playable songs.*At least 19/.test(message)));
  await emit(game.host, 'host:open');
  await f.join(game, 0);
  await rejects(emit(game.host, 'host:startGame'), /Only 18 playable songs.*At least 19/);
  assert.equal(game.studio.publicState().gameStarted, false);
  assert.equal(game.studio.publicState().phase, 'lobby');
});
