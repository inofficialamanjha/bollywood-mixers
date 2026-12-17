'use strict';

const express = require('express');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const { createStore } = require('./persistence');
const { LADDER, loadQuestions, shuffleQuestions } = require('./questions');

const MAX_TEAMS = 12;
const LOCK_GRACE_MS = 500;
const PASS_POINTS = 3;
const POLL_MS = 5000;
const LIFELINES = {
  poll: 'Audience Poll', fifty: '50:50', expert: 'Expert Advice', pass: 'Pass', doubleDip: 'Double Dip',
};
const PORT_BUSY_EXIT = 98;
const PHASES = ['lobby', 'intro', 'demo', 'ready', 'asking', 'timeup', 'answer', 'winner', 'scoreboard'];
const DEMO_FILES = {
  demo: 'kbc-demo.mp4',
  'demo-captions': 'kbc-demo.vtt',
  'demo-chapters': 'kbc-demo.json',
};
const MEDIA_FILES = {
  intro: 'kbc_intro_music.mp4',
  clock: '30 second tic tic kbc clock.mp3',
  'question-reveal': 'kbc-question-reveal.mp3',
  'answer-reveal': 'kbc-answer-reveal.mp3',
  winner: 'kbc-winner.mp3',
  'general-tune': 'kbc-general-tune.mp3',
};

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

function identity(value) {
  return typeof value === 'string' ? value.trim().slice(0, 128) : '';
}

function unusedLifelines() {
  return Object.fromEntries(Object.keys(LIFELINES).map(kind => [kind, false]));
}

function emptyRound() {
  return { lifeline: null, removed: [], hint: null, poll: null, pollUntil: 0, passed: false, points: 0, passMs: null };
}

function createServer({
  port = Number(process.env.PORT || 3000),
  lobbyGraceMs = 15000,
  minTeams = Number(process.env.MIN_TEAMS ?? 1),
  questionMs = 30000,
  shuffle = shuffleQuestions,
  dataDir,
  autoResume = process.env.KBC_AUTO_RESUME === '1',
  staleMs = 5000,
  networkInterfaces = os.networkInterfaces,
  questionData = loadQuestions(),
  demoDir = path.join(__dirname, 'assets'),
  logger = console,
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('Invalid port');
  if (!Number.isFinite(lobbyGraceMs) || lobbyGraceMs < 0) throw new RangeError('Invalid lobby grace');
  if (!Number.isInteger(minTeams) || minTeams < 1 || minTeams > MAX_TEAMS) throw new RangeError('Invalid team minimum');
  if (!Number.isFinite(questionMs) || questionMs <= 0 || questionMs > 2147483000) {
    throw new RangeError('Invalid question duration');
  }
  if (!Number.isFinite(staleMs) || staleMs <= 0) throw new RangeError('Invalid signal timeout');
  if (typeof shuffle !== 'function') throw new TypeError('Invalid question shuffle');

  const { pool, invalid = [], error: dataError } = questionData;
  const store = createStore({ directory: dataDir, logger });
  let questions = [];
  const app = express();
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    serveClient: true, pingInterval: 5000, pingTimeout: 8000, maxHttpBufferSize: 10 * 1024,
  });
  const state = {
    gameId: randomUUID(), open: false, gameStarted: false, teams: [], phase: 'lobby', q: 0,
    deadline: 0, videoDone: false,
  };
  const joinHostOverride = process.env.JOIN_HOST?.trim();
  let closing = false;
  let closePromise;
  let joinInfoCache;
  let lastJoinUrl;
  let activeHost = null;
  let demoRunId = randomUUID();
  let questionTimer;
  let lockOrder = 0;
  let pendingAwards = new Map();
  let lastHostAction = null;
  const completedActions = new Map();
  const notificationTimes = new Map();
  let saved = validateSave(store.read());
  if (saved && autoResume) {
    restore(saved);
    saved = null;
    safeTask('Resume saved game', persist);
  } else if (saved?.phase === 'scoreboard' || !saved?.gameStarted) {
    saved = null;
  }

  const preflight = [`${pool.length} playable songs`];
  if (dataError) preflight.push(dataError);
  if (invalid.length) preflight.push(`Clipped songs with incomplete data: ${invalid.join(', ')}`);
  if (pool.length < LADDER.length) {
    preflight.push(`Only ${pool.length} playable songs. At least ${LADDER.length} questions with lines and options are required.`);
  }
  for (const [kind, file] of Object.entries(MEDIA_FILES)) {
    if (fs.existsSync(path.join(__dirname, 'assets', file))) continue;
    const fix = ['intro', 'clock'].includes(kind)
      ? `Copy-Item '<your ${kind} file>' 'game\\assets\\${file}'`
      : `python tools\\sfx\\cut_kbc_sounds.py ${file}`;
    preflight.push(`Missing game\\assets\\${file}\n  Restore: ${fix}`);
  }
  for (const file of Object.values(DEMO_FILES)) {
    if (fs.existsSync(path.join(demoDir, file))) continue;
    preflight.push(`Missing game\\assets\\${file}\n` +
      '  Build: python tools\\demo\\narrate.py; node tools\\demo\\capture.cjs; python tools\\demo\\build_demo.py');
  }
  const missingClips = pool.filter(song => !fs.existsSync(path.join(__dirname, 'reveal', song.clip)));
  if (missingClips.length) {
    preflight.push(`Missing reveal clips: ${missingClips.map(song => song.clip).join(', ')}\n` +
      '  Restore: python tools\\hooks\\burn_captions.py');
  }

  function safeTask(label, callback) {
    try {
      Promise.resolve(callback()).catch(error => logger.error(`${label}: ${error.stack || error}`));
    } catch (error) {
      logger.error(`${label}: ${error.stack || error}`);
    }
  }

  function timeout(label, callback, ms) {
    const timer = setTimeout(() => safeTask(label, callback), Math.max(0, ms));
    timer.unref();
    return timer;
  }

  function snapshot() {
    return {
      version: 1, savedAt: Date.now(),
      gameId: state.gameId, open: state.open, gameStarted: state.gameStarted,
      phase: state.phase, q: state.q, videoDone: state.videoDone, deadline: state.deadline, questionMs,
      order: questions.map(song => song.id),
      teams: state.teams.map(({ key, name, deviceId, score, locks, lifelines, rounds }) => ({
        key, name, deviceId, score, locks: [...locks], lifelines: { ...lifelines }, rounds: [...rounds],
      })),
      pendingAwards: [...pendingAwards], lastHostAction, completedActions: [...completedActions],
    };
  }

  function persist() {
    if (saved || closing) return store.flush();
    return store.write(snapshot());
  }

  function validateSave(value) {
    if (!value) return null;
    try {
      if (value.version !== 1 || !identity(value.gameId) || !PHASES.includes(value.phase) ||
          !Array.isArray(value.teams) || value.teams.length > MAX_TEAMS ||
          !Number.isInteger(value.q) || value.q < 0 || value.q > LADDER.length ||
          !Array.isArray(value.order) || new Set(value.order).size !== value.order.length ||
          (value.gameStarted && value.order.length !== LADDER.length) ||
          value.order.some(id => !pool.some(song => song.id === id)) ||
          (value.phase === 'demo' && (!value.gameStarted || value.q !== 0)) ||
          (['ready', 'asking', 'timeup', 'answer', 'winner', 'scoreboard'].includes(value.phase) && !value.q) ||
          (['winner', 'scoreboard'].includes(value.phase) && value.q !== LADDER.length) ||
          (value.phase === 'asking' && (!Number.isFinite(value.deadline) || value.deadline <= 0))) {
        throw new Error('The saved phase or question data is invalid.');
      }
      const keys = new Set();
      const devices = new Set();
      for (const team of value.teams) {
        if (normalizeName(team.name) !== team.name || !team.name || team.key !== team.name.toLowerCase() ||
            keys.has(team.key) || !identity(team.deviceId) || devices.has(team.deviceId) ||
            !Number.isInteger(team.score) || team.score < 0 || !Array.isArray(team.locks) ||
            new Set(team.locks.map(([q]) => q)).size !== team.locks.length ||
            team.locks.some(([q, savedLocks]) => {
              const locks = Array.isArray(savedLocks) ? savedLocks : [savedLocks];
              return !Number.isInteger(q) || q < 1 || q > LADDER.length || !locks.length || locks.length > 2 ||
                new Set(locks.map(lock => lock?.option)).size !== locks.length ||
                locks.some(lock => !lock || !Number.isInteger(lock.option) || lock.option < 0 || lock.option > 3 ||
                  !Number.isFinite(lock.ms) || lock.ms < 0 || !Number.isInteger(lock.order) || lock.order < 0);
            })) {
          throw new Error('The saved teams or locks are invalid.');
        }
        const lifelines = { ...unusedLifelines(), ...team.lifelines };
        const rounds = team.rounds ?? [];
        const used = new Set();
        if ((team.lifelines !== undefined && (!team.lifelines || typeof team.lifelines !== 'object')) ||
            Object.keys(LIFELINES).some(kind => typeof lifelines[kind] !== 'boolean') ||
            !Array.isArray(rounds) || new Set(rounds.map(([q]) => q)).size !== rounds.length ||
            rounds.some(([q, round]) => {
              if (!Number.isInteger(q) || q < 1 || q > LADDER.length || !round ||
                  !Object.hasOwn(LIFELINES, round.lifeline) || !lifelines[round.lifeline] ||
                  used.has(round.lifeline)) return true;
              used.add(round.lifeline);
              return !Array.isArray(round.removed) ||
                round.removed.some(option => !Number.isInteger(option) || option < 0 || option > 3) ||
                new Set(round.removed).size !== round.removed.length ||
                round.removed.length !== (round.lifeline === 'fifty' ? 2 : 0) ||
                (round.lifeline === 'expert' ? typeof round.hint !== 'string' || !round.hint.trim() : round.hint !== null) ||
                typeof round.passed !== 'boolean' || round.passed !== (round.lifeline === 'pass') ||
                !Number.isInteger(round.points) || (round.passed ? round.points < 0 : round.points !== 0) ||
                (round.passMs != null && (!round.passed || !Number.isFinite(round.passMs) || round.passMs < 0)) ||
                !Number.isFinite(round.pollUntil) || round.pollUntil < 0 ||
                (round.lifeline === 'poll'
                  ? !round.poll || !Array.isArray(round.poll.percentages) || round.poll.percentages.length !== 4 ||
                    round.poll.percentages.some(percent => !Number.isInteger(percent) || percent < 0 || percent > 100) ||
                    round.poll.percentages.reduce((sum, percent) => sum + percent, 0) !== 100 ||
                    !Number.isInteger(round.poll.teamsLocked) || round.poll.teamsLocked < 1 ||
                    round.poll.teamsLocked >= MAX_TEAMS || round.pollUntil <= 0
                  : round.poll !== null || round.pollUntil !== 0);
            }) ||
            Object.keys(LIFELINES).some(kind => lifelines[kind] !== used.has(kind)) ||
            team.locks.some(([q, locks]) => Array.isArray(locks) && locks.length === 2 &&
              !rounds.some(([number, round]) => number === q && round.lifeline === 'doubleDip'))) {
          throw new Error('The saved lifelines are invalid.');
        }
        keys.add(team.key);
        devices.add(team.deviceId);
      }
      if (!Array.isArray(value.pendingAwards) || value.pendingAwards.some(([key, points]) =>
        !keys.has(key) || !Number.isInteger(points) || points < 1 || points > 3)) {
        throw new Error('The saved awards are invalid.');
      }
      return value;
    } catch (error) {
      logger.error(`Saved game unavailable: ${error.message} Restore the question data before resuming.`);
      return null;
    }
  }

  function restore(value) {
    demoRunId = randomUUID();
    questions = value.order.map(id => pool.find(song => song.id === id));
    Object.assign(state, {
      gameId: value.gameId, open: Boolean(value.open), gameStarted: Boolean(value.gameStarted),
      phase: value.phase, q: value.q, videoDone: Boolean(value.videoDone), deadline: value.deadline || 0,
      teams: value.teams.map(team => ({
        key: team.key, name: team.name, deviceId: team.deviceId, score: team.score,
        locks: new Map(team.locks.map(([q, locks]) => [q, Array.isArray(locks) ? locks : [locks]])),
        lifelines: { ...unusedLifelines(), ...team.lifelines }, rounds: new Map(team.rounds || []),
        connected: false, signal: 0, reportedSignal: 4,
        socketId: null, removal: null, lastPing: 0,
      })),
    });
    if (Number.isFinite(value.questionMs) && value.questionMs > 0) questionMs = value.questionMs;
    pendingAwards = new Map(value.pendingAwards);
    if (state.phase === 'answer' && !pendingAwards.size) pendingAwards = questionAwards();
    lastHostAction = value.lastHostAction || null;
    completedActions.clear();
    for (const [id, action] of value.completedActions || []) completedActions.set(id, action);
    lockOrder = Math.max(0, ...state.teams.flatMap(team =>
      [...team.locks.values()].flatMap(locks => locks.map(lock => lock.order + 1))));
    if (state.phase === 'asking') {
      if (state.deadline <= Date.now()) finishQuestion(true);
      else armQuestion();
    }
  }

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
  app.use('/media', (req, res, next) => {
    if (!isLoopbackAddress(req.socket.remoteAddress)) return res.sendStatus(403);
    next();
  });
  function sendMedia(res, file) {
    res.sendFile(file, { dotfiles: 'allow' }, error => {
      if (error && !res.headersSent) res.status(error.statusCode || 404).end();
    });
  }
  app.get('/media/reveal/:n', (req, res) => {
    const number = Number(req.params.n);
    if (!Number.isInteger(number) || number < 1 || number > LADDER.length) return res.sendStatus(404);
    if (state.phase !== 'answer' || number !== state.q) return res.sendStatus(409);
    const clip = questions[number - 1]?.clip;
    if (typeof clip !== 'string' || path.basename(clip) !== clip) return res.sendStatus(404);
    sendMedia(res, path.join(__dirname, 'reveal', clip));
  });
  app.get('/media/:asset', (req, res) => {
    if (Object.hasOwn(DEMO_FILES, req.params.asset)) {
      return sendMedia(res, path.join(demoDir, DEMO_FILES[req.params.asset]));
    }
    if (!Object.hasOwn(MEDIA_FILES, req.params.asset)) return res.sendStatus(404);
    sendMedia(res, path.join(__dirname, 'assets', MEDIA_FILES[req.params.asset]));
  });
  app.use(express.static(path.join(__dirname, 'public'), staticOptions));

  function remainingMs() {
    return state.phase === 'asking' ? Math.max(0, Math.ceil(state.deadline - Date.now())) : 0;
  }

  function publicState(team) {
    const question = state.q ? { number: state.q, amount: LADDER[state.q - 1] } : null;
    if (question && ['asking', 'timeup', 'answer'].includes(state.phase)) {
      const current = questions[state.q - 1];
      question.lines = current.lines.map(line => ({ ...line }));
      question.options = [...current.options];
      if (state.phase === 'answer') question.answer = current.answer;
    }
    return {
      gameId: state.gameId, resumeAvailable: Boolean(saved),
      open: state.open, gameStarted: state.gameStarted, phase: state.phase,
      ...(state.phase === 'demo' ? { demoRunId } : {}),
      teams: state.teams.map(({ name, connected, signal, score, lifelines }) => ({
        name, connected, signal, score, lifelines: { ...lifelines },
      })),
      connectedCount: state.teams.filter(team => team.connected).length,
      minTeams, ladder: [...LADDER], question, questionMs, remainingMs: remainingMs(),
      videoDone: state.videoDone,
      passPoints: PASS_POINTS,
      ranking: ranking(),
      ...(state.phase === 'answer' || (state.phase === 'ready' && state.q > 1)
        ? { roundResults: questionResults(state.phase === 'ready' ? state.q - 1 : state.q) } : {}),
      ...(team ? { you: privateState(team) } : {}),
    };
  }

  function otherLocks(team) {
    return state.teams.filter(other => other !== team && other.locks.get(state.q)?.length);
  }

  function privateState(team) {
    const round = team.rounds.get(state.q) || emptyRound();
    const locks = (team.locks.get(state.q) || []).map(lock => lock.option);
    return {
      name: team.name, locked: locks[0] ?? null, locks, lifelines: { ...team.lifelines },
      otherLockedTeams: otherLocks(team).length,
      round: {
        lifeline: round.lifeline, removed: [...round.removed], hint: round.hint,
        poll: round.poll ? { ...round.poll, percentages: [...round.poll.percentages] } : null,
        pollRemainingMs: Math.max(0, round.pollUntil - Date.now()), passed: round.passed, points: round.points,
      },
      ...(state.phase === 'answer' ? { result: teamResult(team, round) } : {}),
    };
  }

  function teamResult(team, round) {
    const locks = team.locks.get(state.q) || [];
    const correct = locks.find(lock => lock.option === questions[state.q - 1].answer);
    return {
      award: round.passed ? round.points : pendingAwards.get(team.key) || 0,
      correct: !round.passed && Boolean(correct),
      locked: (correct || locks[0])?.option ?? null, passed: round.passed,
    };
  }

  function lifelineResult(round) {
    return {
      ok: true, kind: round.lifeline, removed: [...round.removed], hint: round.hint,
      poll: round.poll ? { ...round.poll, percentages: [...round.poll.percentages] } : null,
      passed: round.passed, points: round.points,
    };
  }

  function pollSnapshot(teams) {
    const counts = [0, 0, 0, 0];
    for (const team of teams) {
      for (const lock of team.locks.get(state.q)) counts[lock.option]++;
    }
    const total = counts.reduce((sum, count) => sum + count, 0);
    const exact = counts.map(count => count / total * 100);
    const percentages = exact.map(Math.floor);
    const remainderOrder = exact.map((value, index) => ({ index, fraction: value - percentages[index] }))
      .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    const left = 100 - percentages.reduce((sum, percent) => sum + percent, 0);
    for (let index = 0; index < left; index++) percentages[remainderOrder[index].index]++;
    return { percentages, teamsLocked: teams.length };
  }

  function ranking() {
    let place = 0;
    let previousScore;
    let previousMs;
    const revealed = ['answer', 'winner', 'scoreboard'].includes(state.phase) ? state.q : Math.max(0, state.q - 1);
    return state.teams.map((team, index) => {
      let totalMs = 0;
      for (let number = 1; number <= revealed; number++) totalMs += questionResponse(team, number).ms;
      return { team, index, totalMs };
    }).sort((a, b) => b.team.score - a.team.score || a.totalMs - b.totalMs || a.index - b.index)
      .map(({ team, totalMs }, index) => {
        if (previousScore !== team.score || previousMs !== totalMs) place = index + 1;
        previousScore = team.score;
        previousMs = totalMs;
        return { place, name: team.name, score: team.score, totalMs, connected: team.connected };
      });
  }

  function socketTeam(socket) {
    return state.teams.find(team => team.socketId === socket.id);
  }

  function isHostSocket(socket) {
    return isLoopbackAddress(socket.handshake.address) && socket.data.role !== 'team';
  }

  function socketState(socket) {
    return {
      ...publicState(socketTeam(socket)),
      ...(isHostSocket(socket) ? { hostActive: activeHost === socket.id } : {}),
    };
  }

  function broadcastState() {
    if (closing) return;
    for (const socket of io.sockets.sockets.values()) socket.emit('state', socketState(socket));
  }

  function changed() {
    const write = persist();
    broadcastState();
    return write;
  }

  function armQuestion() {
    clearTimeout(questionTimer);
    questionTimer = timeout('Question timer', finishQuestion, state.deadline + LOCK_GRACE_MS - Date.now());
  }

  function finishQuestion(force = false) {
    if (state.phase !== 'asking') return;
    if (!force && Date.now() < state.deadline + LOCK_GRACE_MS) return armQuestion();
    clearTimeout(questionTimer);
    state.phase = 'timeup';
    pendingAwards = questionAwards();
    return changed();
  }

  function questionResponse(team, number) {
    const round = team.rounds.get(number);
    const locks = team.locks.get(number) || [];
    const correct = locks.find(lock => lock.option === questions[number - 1].answer);
    const lock = correct || locks[0];
    const elapsed = round?.passed ? round.passMs ?? questionMs : lock?.ms ?? questionMs;
    return {
      round, lock, elapsed, ms: Math.min(questionMs, elapsed),
      status: round?.passed ? 'passed' : correct ? 'correct' : locks.length ? 'wrong' : 'none',
    };
  }

  function questionResults(number = state.q) {
    const statuses = ['correct', 'passed', 'wrong', 'none'];
    const responses = state.teams.map((team, index) => ({
      team, index, ...questionResponse(team, number),
    })).sort((a, b) => statuses.indexOf(a.status) - statuses.indexOf(b.status) ||
      (['correct', 'wrong'].includes(a.status)
        ? a.lock.ms - b.lock.ms || a.lock.order - b.lock.order
        : a.elapsed - b.elapsed || a.index - b.index));
    let position = 0;
    return {
      number,
      rows: responses.map(({ team, round, ms, status }) => {
        const place = status === 'correct' ? ++position : null;
        return {
          name: team.name, status, position: place,
          ms,
          points: status === 'passed' ? round.points : place ? Math.max(0, 4 - place) : 0,
          lifeline: round?.lifeline ?? null,
        };
      }),
    };
  }

  function questionAwards(number = state.q) {
    return new Map(questionResults(number).rows
      .filter(row => row.status === 'correct' && row.points)
      .map(row => [row.name.toLowerCase(), row.points]));
  }

  function expireQuestion() {
    if (state.phase === 'asking' && Date.now() >= state.deadline + LOCK_GRACE_MS) return finishQuestion();
  }

  function getJoinUrl() {
    const joinHost = joinHostOverride || selectLanAddress(networkInterfaces());
    const activePort = httpServer.address()?.port ?? port;
    const host = net.isIPv6(joinHost) ? `[${joinHost}]` : joinHost;
    return `http://${host}:${activePort}`;
  }

  function getJoinInfo() {
    const url = getJoinUrl();
    if (joinInfoCache?.url !== url) {
      const promise = QRCode.toString(url, {
        type: 'svg', errorCorrectionLevel: 'M', margin: 3,
        color: { dark: '#08051c', light: '#ffffff' },
      }).then(qrSvg => ({ ok: true, url, qrSvg })).catch(error => {
        if (joinInfoCache?.url === url) joinInfoCache = null;
        throw error;
      });
      joinInfoCache = { url, promise };
    }
    return joinInfoCache.promise;
  }

  function clearRemoval(team) {
    clearTimeout(team.removal);
    team.removal = null;
  }

  function removeTeam(team) {
    clearRemoval(team);
    state.teams = state.teams.filter(candidate => candidate !== team);
  }

  function notify(team, kind) {
    if (!state.gameStarted || !['intro', 'demo', 'ready', 'asking', 'timeup', 'answer'].includes(state.phase)) return;
    const now = Date.now();
    const key = `${team.key}:${kind}`;
    if (now - (notificationTimes.get(key) ?? -Infinity) < 20000) return;
    notificationTimes.set(key, now);
    io.sockets.sockets.get(activeHost)?.emit('host:notification', { name: team.name, kind });
  }

  function markOffline(team) {
    clearRemoval(team);
    const wasConnected = team.connected;
    Object.assign(team, { connected: false, signal: 0, socketId: null });
    if (wasConnected) notify(team, 'disconnected');
    if (!state.gameStarted) {
      team.removal = timeout('Lobby removal', () => {
        if (!state.gameStarted && !team.connected && state.teams.includes(team)) {
          removeTeam(team);
          return changed();
        }
      }, lobbyGraceMs);
    }
  }

  function bindTeam(socket, team) {
    const previous = io.sockets.sockets.get(team.socketId);
    if (previous && previous.id !== socket.id) {
      previous.data.superseded = true;
      previous.emit('team:replaced');
    }
    clearRemoval(team);
    Object.assign(team, {
      socketId: socket.id, connected: true, signal: 4, reportedSignal: 4, lastPing: Date.now(),
    });
    Object.assign(socket.data, { deviceId: team.deviceId, gameId: state.gameId, superseded: false });
  }

  function rebind(socket) {
    if (!state.open || socket.data.gameId !== state.gameId || socket.data.superseded) return false;
    const team = state.teams.find(candidate => candidate.deviceId === socket.data.deviceId);
    if (!team) return false;
    bindTeam(socket, team);
    return true;
  }

  function on(socket, event, handler) {
    socket.on(event, (...args) => {
      const callback = typeof args.at(-1) === 'function' ? args.at(-1) : null;
      let answered = false;
      const ack = value => {
        if (answered) return;
        answered = true;
        callback?.(value);
      };
      const fail = error => {
        logger.error(`${event}: ${error.stack || error}`);
        ack({ ok: false, error: 'The studio could not complete that request. Please try again.' });
      };
      try {
        const payload = typeof args[0] === 'function' ? {} : args[0];
        Promise.resolve(handler(payload, ack)).catch(fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  function claimHost(socket) {
    activeHost = socket.id;
    broadcastState();
  }

  io.on('connection', socket => {
    try {
      Object.assign(socket.data, {
        role: socket.handshake.auth?.role,
        deviceId: identity(socket.handshake.auth?.deviceId),
        gameId: identity(socket.handshake.auth?.gameId),
      });
      const rebound = rebind(socket);
      if (isHostSocket(socket) && socket.handshake.auth?.claimHost !== false) claimHost(socket);
      else socket.emit('state', socketState(socket));
      if (rebound) safeTask('Phone rejoin', changed);

      function hostEvent(event, phases, handler, { readOnly = false } = {}) {
        on(socket, event, async (payload, ack) => {
          if (!isHostSocket(socket)) return ack({ ok: false, error: 'Host only' });
          if (activeHost !== socket.id) {
            return ack({ ok: false, error: 'Computer Ji is open in another tab.' });
          }
          await expireQuestion();
          const data = payload && typeof payload === 'object' ? payload : {};
          const actionId = identity(data.actionId);
          const completed = completedActions.get(actionId);
          if (completed) {
            return ack(completed.event === event
              ? { ok: true }
              : { ok: false, error: 'This action has already been used.' });
          }
          if (!readOnly && !actionId && lastHostAction?.event === event &&
              lastHostAction.toQ === state.q && lastHostAction.toPhase === state.phase) {
            return ack({ ok: true });
          }
          if (data.gameId && data.gameId !== state.gameId) {
            return ack({ ok: false, error: 'The game has changed. Please try again.' });
          }
          if (!phases.includes(state.phase) || (data.q !== undefined && data.q !== state.q)) {
            return ack({ ok: false, error: 'This control is not available in the current phase.' });
          }
          const fromQ = state.q;
          const result = await handler(data);
          if (result?.ok && !readOnly) {
            lastHostAction = { event, fromQ, toQ: state.q, toPhase: state.phase };
            if (actionId) {
              completedActions.set(actionId, lastHostAction);
              if (completedActions.size > 256) completedActions.delete(completedActions.keys().next().value);
            }
            await persist();
          }
          ack(result);
        });
      }

      on(socket, 'host:claim', (_payload, ack) => {
        if (!isHostSocket(socket)) return ack({ ok: false, error: 'Host only' });
        claimHost(socket);
        ack({ ok: true });
      });

      hostEvent('host:open', ['lobby'], async data => {
        if (saved && !data.discard) return { ok: false, error: 'Confirm before discarding the saved game.' };
        saved = null;
        if (!state.open) {
          state.open = true;
          await changed();
        }
        return { ok: true };
      });

      hostEvent('host:resume', ['lobby'], async () => {
        if (!saved) return { ok: false, error: 'There is no unfinished game to resume.' };
        const value = saved;
        saved = null;
        restore(value);
        for (const connected of io.sockets.sockets.values()) rebind(connected);
        await changed();
        return { ok: true };
      });

      hostEvent('host:joinInfo', PHASES, () => getJoinInfo(), { readOnly: true });

      hostEvent('host:startGame', ['lobby'], async () => {
        if (!state.open) return { ok: false, error: 'Open the room before starting the game.' };
        if (publicState().connectedCount < minTeams) {
          return {
            ok: false,
            error: `At least ${minTeams} connected ${minTeams === 1 ? 'team is' : 'teams are'} needed.`,
          };
        }
        if (pool.length < LADDER.length) {
          return { ok: false, error: `Only ${pool.length} playable songs. At least ${LADDER.length} questions with lines and options are required.` };
        }
        const order = shuffle([...pool]);
        if (!Array.isArray(order) || order.length !== pool.length ||
            new Set(order).size !== pool.length || order.some(song => !pool.includes(song))) {
          return { ok: false, error: 'Could not prepare the questions.' };
        }
        questions = order.slice(0, LADDER.length);
        for (const team of [...state.teams]) {
          if (!team.connected) removeTeam(team);
          else clearRemoval(team);
        }
        state.gameStarted = true;
        state.phase = 'intro';
        await changed();
        return { ok: true };
      });

      hostEvent('host:introDone', ['intro'], async () => {
        const available = Object.values(DEMO_FILES).every(file => fs.existsSync(path.join(demoDir, file)));
        state.phase = available ? 'demo' : 'ready';
        state.q = available ? 0 : 1;
        demoRunId = randomUUID();
        await changed();
        return { ok: true };
      });

      hostEvent('host:demoDone', ['demo'], async () => {
        state.q = 1;
        state.phase = 'ready';
        await changed();
        return { ok: true };
      });

      hostEvent('host:showQuestion', ['ready'], async () => {
        state.phase = 'asking';
        state.deadline = Date.now() + questionMs;
        lockOrder = 0;
        armQuestion();
        await changed();
        return { ok: true };
      });

      hostEvent('host:showAnswer', ['timeup'], async () => {
        state.phase = 'answer';
        for (const team of state.teams) team.score += pendingAwards.get(team.key) || 0;
        await changed();
        return { ok: true };
      });

      hostEvent('host:videoDone', ['answer'], async () => {
        state.videoDone = true;
        await changed();
        return { ok: true };
      });

      hostEvent('host:nextQuestion', ['answer'], async () => {
        if (!state.videoDone) return { ok: false, error: 'Play the video before the next question.' };
        if (state.q >= questions.length) return { ok: false, error: 'There is no next question.' };
        state.q++;
        pendingAwards.clear();
        state.phase = 'ready';
        state.videoDone = false;
        await changed();
        return { ok: true };
      });

      hostEvent('host:announceWinner', ['answer'], async () => {
        if (state.q !== LADDER.length || !state.videoDone) {
          return { ok: false, error: 'Finish the final video before announcing the winner.' };
        }
        state.phase = 'winner';
        await changed();
        return { ok: true };
      });

      hostEvent('host:celebrationDone', ['winner'], async () => {
        state.phase = 'scoreboard';
        await changed();
        return { ok: true };
      });

      on(socket, 'state:get', (_payload, ack) => {
        expireQuestion();
        ack({ ok: true, state: socketState(socket) });
      });

      on(socket, 'team:join', async (payload, ack) => {
        await expireQuestion();
        if (!state.open) return ack({ ok: false, error: "The host hasn't opened the game yet." });
        const name = normalizeName(payload?.name);
        if (!name) return ack({ ok: false, error: 'Enter a team name.' });
        const key = name.toLowerCase();
        const deviceId = identity(payload?.deviceId) || socket.data.deviceId || socket.id;
        const existing = state.teams.find(team => team.key === key);
        if (existing?.connected && existing.deviceId !== deviceId) {
          return ack({ ok: false, error: `${existing.name} is connected on another phone.` });
        }
        const previous = state.teams.filter(team =>
          team !== existing && (team.deviceId === deviceId || team.socketId === socket.id)
        );
        if (state.gameStarted && previous.length) {
          return ack({ ok: false, error: `This phone is already joined as ${previous[0].name}.` });
        }
        if (!existing && state.teams.length - previous.length >= MAX_TEAMS) {
          return ack({ ok: false, error: 'The studio is full.' });
        }
        previous.forEach(removeTeam);
        const team = existing || {
          key, name, deviceId, score: 0, locks: new Map(), lifelines: unusedLifelines(), rounds: new Map(),
        };
        Object.assign(team, { name, deviceId });
        if (!existing) state.teams.push(team);
        bindTeam(socket, team);
        await changed();
        ack({ ok: true, name, rejoined: Boolean(existing) });
      });

      on(socket, 'team:lock', async (payload, ack) => {
        const receivedAt = Date.now();
        const team = socketTeam(socket);
        if (!team?.connected) return ack({ ok: false, error: 'Join a team first.' });
        if (payload?.q !== state.q) return ack({ ok: false, error: 'This question is closed.' });
        const round = team.rounds.get(state.q) || emptyRound();
        const locks = team.locks.get(state.q) || [];
        if (round.passed) return ack({ ok: false, error: 'You have passed this question and cannot lock.' });
        if (locks.some(lock => lock.option === payload.option)) {
          await persist();
          return ack({ ok: true, locked: payload.option });
        }
        if (locks.length >= (round.lifeline === 'doubleDip' ? 2 : 1)) {
          return ack({
            ok: false, locked: locks[0].option,
            error: round.lifeline === 'doubleDip' ? 'Both answers are already locked.' : 'Your answer is already locked.',
          });
        }
        if (state.phase !== 'asking' || receivedAt > state.deadline + LOCK_GRACE_MS) {
          await expireQuestion();
          return ack({ ok: false, error: 'This question is closed.' });
        }
        if (!Number.isInteger(payload.option) || payload.option < 0 || payload.option > 3) {
          return ack({ ok: false, error: 'Choose an option.' });
        }
        if (round.removed.includes(payload.option)) {
          return ack({ ok: false, error: 'That option was removed by 50:50.' });
        }
        team.locks.set(state.q, [...locks, {
          option: payload.option, ms: Math.max(0, receivedAt - (state.deadline - questionMs)), order: lockOrder++,
        }]);
        await changed();
        ack({ ok: true, locked: payload.option });
      });

      on(socket, 'team:lifeline', async (payload, ack) => {
        const receivedAt = Date.now();
        const team = socketTeam(socket);
        if (!team?.connected) return ack({ ok: false, error: 'Join a team first.' });
        if (!state.q || payload?.q !== state.q) return ack({ ok: false, error: 'This is not the current question.' });
        const kind = payload?.kind;
        if (!Object.hasOwn(LIFELINES, kind)) return ack({ ok: false, error: 'Choose a valid lifeline.' });
        const round = team.rounds.get(state.q) || emptyRound();
        if (round.lifeline === kind) {
          await persist();
          return ack(lifelineResult(round));
        }
        if (state.phase !== 'asking' || receivedAt > state.deadline + LOCK_GRACE_MS) {
          await expireQuestion();
          return ack({ ok: false, error: 'Lifelines are only available while the clock is running.' });
        }
        if (round.passed) return ack({ ok: false, error: 'You have passed this question.' });
        if (team.lifelines[kind]) return ack({ ok: false, error: `${LIFELINES[kind]} was already used this game.` });
        if (round.lifeline) return ack({ ok: false, error: 'Another lifeline was already used this question.' });
        const locks = team.locks.get(state.q) || [];
        if (locks.length && ['poll', 'fifty', 'expert'].includes(kind)) {
          return ack({ ok: false, error: `Use ${LIFELINES[kind]} before locking an answer.` });
        }
        if (kind === 'poll') {
          if (state.teams.length === 1) return ack({ ok: false, error: 'Solo game: Audience Poll is unavailable.' });
          const others = otherLocks(team);
          if (!others.length) return ack({ ok: false, error: 'No locks yet from other teams.' });
          round.poll = pollSnapshot(others);
          round.pollUntil = receivedAt + POLL_MS;
        } else if (kind === 'fifty') {
          const { answer, keep } = questions[state.q - 1];
          round.removed = [0, 1, 2, 3].filter(option => option !== answer && option !== keep);
        } else if (kind === 'expert') {
          round.hint = questions[state.q - 1].expert;
        } else if (kind === 'pass') {
          round.passed = true;
          round.points = PASS_POINTS;
          round.passMs = Math.max(0, receivedAt - (state.deadline - questionMs));
          team.score += PASS_POINTS;
        }
        round.lifeline = kind;
        team.lifelines[kind] = true;
        team.rounds.set(state.q, round);
        await changed();
        io.sockets.sockets.get(activeHost)?.emit('host:lifeline', { name: team.name, kind });
        ack(lifelineResult(round));
      });

      on(socket, 'ping:check', async (_payload, ack) => {
        const team = socketTeam(socket);
        if (team) {
          team.lastPing = Date.now();
          if (team.signal !== team.reportedSignal) {
            team.signal = team.reportedSignal;
            await changed();
          }
        }
        ack({ ok: true });
      });

      on(socket, 'team:signal', async (payload, ack) => {
        const team = socketTeam(socket);
        if (!team || !Number.isFinite(payload?.bars)) return ack({ ok: false });
        const signal = Math.max(0, Math.min(4, Math.round(payload.bars)));
        team.reportedSignal = signal;
        if (team.signal !== signal) {
          if (signal <= 1 && team.signal > 1) notify(team, 'low');
          team.signal = signal;
          await changed();
        }
        ack({ ok: true });
      });

      on(socket, 'disconnect', async () => {
        if (activeHost === socket.id) activeHost = null;
        if (closing) return;
        const team = socketTeam(socket);
        if (!team) return;
        markOffline(team);
        await changed();
      });
    } catch (error) {
      logger.error(`Connection: ${error.stack || error}`);
      socket.disconnect(true);
    }
  });

  const healthTimer = setInterval(() => safeTask('Connectivity check', async () => {
    if (closing) return;
    let stale = false;
    for (const team of state.teams) {
      if (team.connected && Date.now() - team.lastPing > staleMs && team.signal > 1) {
        team.signal = 1;
        notify(team, 'low');
        stale = true;
      }
    }
    if (stale) await changed();
    const url = getJoinUrl();
    if (url !== lastJoinUrl) {
      lastJoinUrl = url;
      const info = await getJoinInfo();
      io.sockets.sockets.get(activeHost)?.emit('host:joinInfoChanged', info);
    }
  }), Math.min(1000, staleMs));
  healthTimer.unref();

  function listen() {
    return new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, '0.0.0.0', () => {
        httpServer.off('error', reject);
        lastJoinUrl = getJoinUrl();
        resolve(httpServer.address());
      });
    });
  }

  function close() {
    closePromise ||= (async () => {
      closing = true;
      clearTimeout(questionTimer);
      clearInterval(healthTimer);
      state.teams.forEach(clearRemoval);
      await store.flush();
      await new Promise(resolve => io.close(resolve));
    })();
    return closePromise;
  }

  return { app, io, httpServer, listen, close, publicState, getJoinUrl, preflight };
}

module.exports = { createServer, isLoopbackAddress, selectLanAddress, PORT_BUSY_EXIT, PASS_POINTS };

if (require.main === module) {
  let studio;
  (async () => {
    studio = createServer();
    const { port } = await studio.listen();
    for (const warning of studio.preflight) console.warn(`  ${warning}`);
    console.log('\n  KBC · BOLLYWOOD EDITION');
    console.log('  ────────────────────────────────────────────');
    console.log(`  Host URL:   http://localhost:${port}`);
    console.log(`  Teams URL:  ${studio.getJoinUrl()}`);
    console.log('  Phones on the same Wi-Fi: open the Teams URL or scan the QR code in the lobby.\n');
    if (studio.getJoinUrl().includes('127.0.0.1')) {
      console.warn('  No private LAN adapter found. Set JOIN_HOST to a reachable LAN hostname or IP.\n');
    }
  })().catch(async error => {
    if (error.code === 'EADDRINUSE') {
      const port = Number(process.env.PORT || 3000);
      console.error(`Port ${port} is busy – is the game already running? Close it or set PORT=${port + 1}`);
      process.exitCode = PORT_BUSY_EXIT;
    } else {
      console.error(`Could not open the studio: ${error.message}`);
      process.exitCode = 1;
    }
    await studio?.close();
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      if (studio) studio.close().then(() => { process.exitCode = 0; });
    });
  }
}
