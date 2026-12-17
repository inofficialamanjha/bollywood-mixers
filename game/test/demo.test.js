'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { io } = require('socket.io-client');
const { createServer, selectLanAddress, isLoopbackAddress } = require('../server');
const { LADDER } = require('../questions');
const { assertNoSpoilers } = require('../../tools/demo/capture.cjs');

const FILES = ['kbc-demo.mp4', 'kbc-demo.vtt', 'kbc-demo.json'];
const questionData = { pool: LADDER.map((_amount, index) => ({
  id: `practice-${index}`, title: 'Practice', clip: 'practice-only.mp4',
  lines: [{ en: 'A practice question, never a game song.' }],
  options: ['Practice', 'Second', 'Third', 'Fourth'], answer: 0, keep: 1, expert: 'Practice hint',
})) };

function emit(socket, event, payload = {}) {
  return new Promise((resolve, reject) => {
    socket.timeout(3000).emit(event, payload, (error, value) => error ? reject(error) : resolve(value));
  });
}

async function fixture(t, missing = []) {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '..', '.test-data-'));
  const demoDir = path.join(dataDir, 'assets');
  await fs.mkdir(demoDir);
  for (const file of FILES.filter(file => !missing.includes(file))) {
    await fs.writeFile(path.join(demoDir, file), file.endsWith('.json')
      ? JSON.stringify({ duration: 360, chapters: [{ id: 'welcome', title: 'Welcome', start: 0 }] })
      : file.endsWith('.vtt') ? 'WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nWelcome\n' : 'practice-demo-video-bytes');
  }
  const servers = [];
  const sockets = [];
  t.after(async () => {
    sockets.forEach(socket => socket.disconnect());
    for (const studio of servers) await studio.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  async function connect(studio, auth = { role: 'team' }) {
    const socket = io(`http://127.0.0.1:${studio.httpServer.address().port}`, {
      forceNew: true, reconnection: false, transports: ['websocket'], auth,
    });
    sockets.push(socket);
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    return socket;
  }
  async function boot(autoResume = false) {
    const studio = createServer({ port: 0, dataDir, demoDir, autoResume, questionData, shuffle: songs => songs });
    servers.push(studio);
    await studio.listen();
    return { studio, host: await connect(studio, { role: 'host' }) };
  }
  async function start(game) {
    await emit(game.host, 'host:open');
    const phone = await connect(game.studio, { role: 'team', deviceId: 'demo-phone' });
    await emit(phone, 'team:join', { name: 'Practice Team' });
    await emit(game.host, 'host:startGame');
    return phone;
  }
  return { boot, connect, start, dataDir, demoDir,
    save: async () => JSON.parse(await fs.readFile(path.join(dataDir, 'game.json'), 'utf8')),
  };
}

test('introDone enters demo only with all three outputs, otherwise Q1 is ready', async t => {
  for (const missing of [[], FILES, ...FILES.map(file => [file])]) {
    await t.test(missing.length ? `missing ${missing.join(', ')}` : 'complete demo', async t => {
      const f = await fixture(t, missing);
      const game = await f.boot();
      await f.start(game);
      const payload = { actionId: 'intro-once', q: 0, gameId: game.studio.publicState().gameId };
      assert.deepEqual(await emit(game.host, 'host:introDone', payload), { ok: true });
      assert.deepEqual(await emit(game.host, 'host:introDone', payload), { ok: true });
      assert.deepEqual(await emit(game.host, 'host:introDone'), { ok: true });
      const snapshot = game.studio.publicState();
      assert.equal(snapshot.phase, missing.length ? 'ready' : 'demo');
      assert.deepEqual(snapshot.question, missing.length ? { number: 1, amount: '1,000' } : null);
      assert.equal((await f.save()).phase, snapshot.phase);
      assert.equal((await f.save()).completedActions[0][0], 'intro-once');
    });
  }
});

test('demoDone is host-only, phase checked, question/game checked and idempotent', async t => {
  const f = await fixture(t);
  const game = await f.boot();
  assert.equal((await emit(game.host, 'host:demoDone')).ok, false);
  const phone = await f.start(game);
  assert.equal((await emit(game.host, 'host:demoDone')).ok, false);
  await emit(game.host, 'host:introDone', { actionId: 'intro' });
  assert.equal((await emit(phone, 'host:demoDone')).error, 'Host only');
  assert.equal((await emit(game.host, 'host:showQuestion')).ok, false);
  assert.equal((await emit(game.host, 'host:demoDone', { q: 1 })).ok, false);
  assert.equal((await emit(game.host, 'host:demoDone', { gameId: 'another-game' })).ok, false);
  const action = { actionId: 'demo-once', q: 0, gameId: game.studio.publicState().gameId };
  assert.deepEqual(await emit(game.host, 'host:demoDone', action), { ok: true });
  assert.deepEqual(await emit(game.host, 'host:demoDone', action), { ok: true });
  assert.deepEqual(await emit(game.host, 'host:demoDone'), { ok: true });
  assert.equal((await emit(game.host, 'host:demoDone', { actionId: 'new-demo' })).ok, false);
  assert.equal((await emit(game.host, 'host:introDone', { actionId: 'new-intro' })).ok, false);
  assert.equal((await f.save()).phase, 'ready');
  await emit(game.host, 'host:showQuestion');
  assert.deepEqual(await emit(game.host, 'host:demoDone', action), { ok: true });
  assert.equal(game.studio.publicState().phase, 'asking');
  assert.equal(game.studio.publicState().question.number, 1);
});

test('demo phone state and late joins contain no question, results or private answers', async t => {
  const f = await fixture(t);
  const game = await f.boot();
  const phone = await f.start(game);
  await emit(game.host, 'host:introDone');
  const late = await f.connect(game.studio, { role: 'team', deviceId: 'late-phone' });
  assert.equal((await emit(late, 'team:join', { name: 'Late Practice Team' })).ok, true);
  for (const socket of [phone, late, game.host]) {
    const { state } = await emit(socket, 'state:get');
    assert.equal(state.phase, 'demo');
    assert.equal(state.gameStarted, true);
    assert.equal(state.question, null);
    assert.equal(Object.hasOwn(state, 'roundResults'), false);
    assert.equal(state.you?.result, undefined);
    assert.ok(state.ranking.every(team => team.totalMs === 0 && team.score === 0));
    assert.equal((await emit(socket, 'team:lock', { q: 0, option: 0 })).ok, false);
  }
  assert.deepEqual((await emit(late, 'state:get')).state.you.locks, []);
});

for (const automatic of [true, false]) {
  test(`saved demo ${automatic ? 'auto-resumes' : 'manually resumes'} at a fresh playback run`, async t => {
    const f = await fixture(t);
    const first = await f.boot();
    await f.start(first);
    await emit(first.host, 'host:introDone', { actionId: 'intro-once' });
    const before = first.studio.publicState();
    const refreshedHost = await f.connect(first.studio, { role: 'host' });
    assert.equal((await emit(refreshedHost, 'state:get')).state.demoRunId, before.demoRunId,
      'A host refresh does not restart playback');
    await first.studio.close();
    assert.equal((await f.save()).phase, 'demo');
    const second = await f.boot(automatic);
    const waiting = await f.connect(second.studio, {
      role: 'team', deviceId: 'demo-phone', gameId: before.gameId,
    });
    if (!automatic) {
      assert.equal(second.studio.publicState().resumeAvailable, true);
      assert.equal((await emit(second.host, 'host:resume')).ok, true);
    }
    const restored = second.studio.publicState();
    assert.equal(restored.phase, 'demo');
    assert.equal(restored.gameId, before.gameId);
    assert.notEqual(restored.demoRunId, before.demoRunId, 'Crash/Resume restarts the walkthrough');
    assert.equal(restored.question, null);
    assert.equal((await emit(waiting, 'state:get')).state.you.name, 'Practice Team');
    assert.equal((await emit(second.host, 'host:introDone', { actionId: 'intro-once' })).ok, true);
    assert.equal((await emit(second.host, 'host:demoDone', { actionId: 'done-once' })).ok, true);
    await second.studio.close();
    const third = await f.boot(true);
    assert.equal((await emit(third.host, 'host:demoDone', { actionId: 'done-once' })).ok, true);
    assert.equal(third.studio.publicState().question.number, 1);
    assert.equal(third.studio.publicState().phase, 'ready');
  });
}

test('preflight lists each missing demo file and the reproducible build commands', async t => {
  const f = await fixture(t, FILES);
  const game = await f.boot();
  const messages = game.studio.preflight.filter(message => message.includes('kbc-demo.'));
  assert.equal(messages.length, 3);
  for (const file of FILES) {
    const message = messages.find(message => message.includes(file));
    for (const command of ['python tools\\demo\\narrate.py', 'node tools\\demo\\capture.cjs',
      'python tools\\demo\\build_demo.py']) assert.ok(message.includes(command));
  }
});

test('demo media uses loopback-only Range routes, with captions and chapter metadata', async t => {
  const f = await fixture(t);
  const { studio } = await f.boot();
  const base = `http://127.0.0.1:${studio.httpServer.address().port}`;
  assert.ok(studio.preflight.every(message => !message.includes('kbc-demo.')));
  const video = await fetch(`${base}/media/demo`, { headers: { Range: 'bytes=0-7' } });
  assert.equal(video.status, 206);
  assert.equal((await video.arrayBuffer()).byteLength, 8);
  const captions = await fetch(`${base}/media/demo-captions`);
  assert.match(captions.headers.get('content-type'), /text\/vtt/);
  assert.match(await captions.text(), /^WEBVTT/);
  const metadata = await fetch(`${base}/media/demo-chapters`);
  assert.equal((await metadata.json()).duration, 360);
  assert.equal((await fetch(`${base}/assets/kbc-demo.mp4`)).status, 404);
  const lan = selectLanAddress();
  if (!isLoopbackAddress(lan)) {
    for (const resource of ['demo', 'demo-captions', 'demo-chapters']) {
      const denied = await fetch(`http://${lan}:${studio.httpServer.address().port}/media/${resource}`);
      assert.equal(denied.status, 403);
      await denied.arrayBuffer();
    }
  }
});

test('capture fails closed on a mock title or even a decoy matching any production choice', () => {
  const mock = {
    title: 'Practice', lines: ['Practice line'], options: ['Practice', 'Second', 'Third', 'Fourth'],
    answer: 0, keep: 1, expert: 'Practice hint',
  };
  const choices = { songs: [{ title: 'Forbidden title', options: [['Forbidden option'], ['A'], ['B'], ['C']] }] };
  assert.doesNotThrow(() => assertNoSpoilers(mock, choices));
  assert.throws(() => assertNoSpoilers({ ...mock, title: '  FORBIDDEN — TITLE! ' }, choices), /Spoiler safety/);
  assert.throws(() => assertNoSpoilers({ ...mock, options: ['Practice', 'Forbidden option', 'Third', 'Fourth'] },
    choices), /Spoiler safety/);
  assert.throws(() => assertNoSpoilers(mock, { songs: [] }), /Cannot verify/);
});

test('narration detects insertions, missing numbers and untranscribed energy without rejecting a paused final word', t => {
  const result = spawnSync('python', ['-B', '-c', String.raw`
import array, sys
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, sys.argv[1])
from build_demo import write_voice
from common import RATE, digest, plan
from narrate import check_speech, inspect_audio, take_identity

def audio(duration, spans):
    samples = array.array("h", [0]) * round(duration * RATE / 1000)
    for start, end in spans:
        first, last = round(start * RATE / 1000), round(end * RATE / 1000)
        samples[first:last] = array.array("h", [1200]) * (last - first)
    return samples

def check(say, words, spans=None, duration=None):
    end = duration or max(start + length for _text, start, length in words)
    samples = audio(end, spans if spans is not None else [(start, start + length) for _text, start, length in words])
    response = {"phrases": [{"words": [
        {"text": text, "offsetMilliseconds": start, "durationMilliseconds": length}
        for text, start, length in words]}]}
    return check_speech(say, samples, response)

assert not check("चौथी, Pass।", [("चौथी", 0, 300), ("पास", 1100, 400)])["flagged"]
tail = check("चौथी, Pass।", [("चौथी", 0, 300), ("पास", 1100, 400), ("लॉट", 2300, 300)])
assert tail["extraWords"][0]["where"] == "after-script"
head = check("सबसे पहले।", [("तब", 0, 200), ("सबसे", 1000, 300), ("पहले", 1300, 300)])
assert head["extraWords"][0]["where"] == "before-script"
middle = check("लेकिन English में।", [("लेकिन", 0, 300), ("ता", 500, 300), ("इंग्लिश", 1000, 300), ("में", 1300, 200)])
assert middle["extraWords"][0]["where"] == "inside-script"
number = check("उन्नीस सवाल।", [("उन्हीं", 0, 300), ("सवाल", 300, 300)])
assert "#19" in number["missingKeyWords"]
unheard = check("जवाब सही।", [("जवाब", 0, 300), ("सही", 300, 200)], [(0, 500), (1300, 1700)], 1700)
assert unheard["unexplainedEnergy"] and not unheard["extraWords"] and unheard["flagged"]
terms = "team lock options Pass lifelines scoreboard उन्नीस"
words = ["टीम", "लॉक", "ऑप्शन्स", "पास", "लाइफ", "लाइन्स", "स्कोर", "बोर्ड", "19"]
assert not check(terms, [(word, index * 100, 100) for index, word in enumerate(words)])["flagged"]
plan_data = {"timing": {"leadInMs": 0, "pauseAfterSentenceMs": 300, "pauseAfterLineMs": 0,
    "pauseAfterChapterMs": 0, "tailMs": 0}, "chapters": [{"id": "test", "title": "Test",
    "lines": [{"say": "एक। दो।", "caption": "Ek. Do.", "scene": "test",
               "pauseAfterSentenceMs": 700}]}]}
plan_narration = {"lines": [{"key": "test-1", "sentences": [
    {"say": "एक।", "caption": "Ek.", "samples": RATE},
    {"say": "दो।", "caption": "Do.", "samples": RATE}]}]}
planned = plan(plan_data, plan_narration)
assert round(planned["lines"][0]["sentences"][1]["start"] * RATE) == RATE + round(RATE * .7)
duplicate = audio(1400, [(0, 100), (900, 1300)])
original = {"phrases": [{"words": [{"text": "पास", "offsetMilliseconds": 0, "durationMilliseconds": 100}]}]}
regional = {"phrases": [{"words": [{"text": "पास", "offsetMilliseconds": 160, "durationMilliseconds": 400}]}]}
with patch("narrate.read_wav", return_value=duplicate), patch("narrate.write_wav"), \
        patch("narrate.fast_transcribe", side_effect=[original, regional]):
    repeated = inspect_audio("unused", Path("unused.wav"), "Pass.", "hi-IN")
assert repeated["flagged"] and not repeated["timingRefinements"]
legacy = {"text": "चौथी, Pass।", "voice": "hi-IN-Dhruv:MAI-Voice-2.1", "style": "determined", "rate": "+0%"}
assert digest(take_identity(legacy["text"], legacy["voice"], legacy["style"], legacy["rate"], 0)) == digest(legacy)
retake = take_identity(legacy["text"], legacy["voice"], legacy["style"], legacy["rate"], 1)
assert retake["take"] == 1 and retake["text"].endswith(".") and digest(retake) != digest(legacy)
timeline = {"duration": 1 / RATE, "lines": [{"sentences": [
    {"start": 0, "samples": 1, "file": "unused.wav", "audioSha256": "stale"}]}]}
with patch("build_demo.wave.open"), patch("build_demo.read_wav", return_value=array.array("h", [1200])), \
        patch.object(Path, "read_bytes", return_value=b"modified audio"):
    try:
        write_voice(timeline)
    except ValueError as error:
        assert "audio changed since its quality check" in str(error)
    else:
        raise AssertionError("Builder accepted audio modified after its check")
`, path.resolve(__dirname, '..', '..', 'tools', 'demo')], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (result.error?.code === 'ENOENT') return t.skip('Python is only needed for the optional production-tool check');
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
