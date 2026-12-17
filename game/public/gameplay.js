import { LIFELINES } from './lifelines.js';
import { createDemoPlayer } from './demo.js';

const CLOCK_VOLUME = 0.35;
const LOCK_TAP_MS = 600;
const LIFELINE_TAP_MS = 600;
const LETTERS = ['A', 'B', 'C', 'D'];

function formatTime(ms) {
  return `${(ms / 1000).toFixed(2)} s`;
}

export function createGameplay({ isHost, socket, showScreen, hostAction, refreshState }) {
  const el = id => document.getElementById(id);
  const hostBoard = el('hostBoard');
  const phoneBoard = el('screen-phone-question');
  const intro = el('introVideo');
  const demo = isHost ? createDemoPlayer({ socket, hostAction }) : null;
  const video = el('revealVideo');
  const overlay = el('revealOverlay');
  const hostOptions = createOptions(el('hostOptions'), true);
  const phoneOptions = createOptions(el('phoneOptions'), false);
  const hostClock = createClock(el('hostClock'));
  const phoneClock = createClock(el('phoneClock'));
  const lifelineButtons = createLifelines();
  const pollBars = LETTERS.map(letter => {
    const row = document.createElement('div');
    row.className = 'poll-bar-row';
    row.innerHTML = '<strong></strong><div class="poll-bar-track"><span></span></div><b></b>';
    row.querySelector('strong').textContent = letter;
    el('pollBars').append(row);
    return row;
  });
  const sounds = isHost ? {
    clock: createAudio('/media/clock', CLOCK_VOLUME),
    question: createAudio('/media/question-reveal'),
    answer: createAudio('/media/answer-reveal'),
    winner: createAudio('/media/winner'),
    general: createAudio('/media/general-tune', .75),
  } : null;
  if (sounds) sounds.general.loop = true;
  let latest = null;
  let renderOptions = {};
  let questionKey = '';
  let ladderKey = '';
  let standingsKey = '';
  let roundRowsKey = '';
  let scrolledRoundKey = '';
  let sheetKey = '';
  let selected = null;
  let lastTap = null;
  let selectedLifeline = null;
  let lastLifelineTap = null;
  let lifelinePending = false;
  let lifelineRequest = 0;
  let pollAnchor = { remaining: 0, at: 0 };
  let closedPollKey = '';
  let pollKey = '';
  let clockOpen = false;
  let lockPending = false;
  let lockRequest = 0;
  let clockAnchor = { remaining: 0, at: 0 };
  let revealUntil = 0;
  let phoneRevealTimer;
  let hostRevealTimer;
  let videoOpen = false;
  let introRequest = 0;
  let winnerFrame;
  let winnerFinishTimer;
  let celebrationMode = 'audio';
  let celebrationBase = 0;
  let celebrationFinishing = false;
  let scoreboardAwaitGesture = false;
  let scoreboardKey = '';
  let winnerNamesKey = '';

  function createOptions(container, host) {
    return LETTERS.map((letter, index) => {
      const wrap = document.createElement('div');
      wrap.className = 'rail-wrap option-wrap';
      const panel = document.createElement(host ? 'div' : 'button');
      panel.className = 'lozenge option-panel';
      panel.dataset.option = index;
      if (!host) panel.type = 'button';
      panel.innerHTML = '<span class="option-wash" aria-hidden="true"></span><span class="lozenge-inner"><span class="option-copy"></span></span>';
      const copy = panel.querySelector('.option-copy');
      let play;
      if (host) {
        play = document.createElement('button');
        play.type = 'button';
        play.className = 'play-video';
        play.textContent = '▶ Play Video';
        play.hidden = true;
        play.addEventListener('click', openVideo);
        panel.querySelector('.lozenge-inner').prepend(play);
      } else {
        panel.addEventListener('pointerup', event => {
          if (event.isPrimary && event.button === 0) tapOption(index);
        });
        panel.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          if (!event.repeat) tapOption(index);
        });
      }
      wrap.append(panel);
      container.append(wrap);
      return { wrap, panel, copy, play, letter };
    });
  }

  function tapOption(index) {
    if (!canLock(index)) return;
    const now = performance.now();
    selected = index;
    if (lastTap?.option === index && now - lastTap.at <= LOCK_TAP_MS) {
      lastTap = null;
      lock(index);
    } else {
      lastTap = { option: index, at: now };
      renderPhoneQuestion();
    }
  }

  function createLifelines() {
    return LIFELINES.map(lifeline => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'lifeline-button';
      button.dataset.lifeline = lifeline.kind;
      button.innerHTML = `<span class="lifeline-icon">${lifeline.icon}</span><span class="lifeline-cross" aria-hidden="true">✕</span><small></small>`;
      button.addEventListener('pointerup', event => {
        if (event.isPrimary && event.button === 0) tapLifeline(lifeline.kind);
      });
      button.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (!event.repeat) tapLifeline(lifeline.kind);
      });
      el('lifelineIcons').append(button);
      return { button, ...lifeline };
    });
  }

  function tapLifeline(kind) {
    if (!latest?.you) return;
    const now = performance.now();
    selectedLifeline = kind;
    if (lastLifelineTap?.kind === kind && now - lastLifelineTap.at <= LIFELINE_TAP_MS) {
      lastLifelineTap = null;
      useLifeline(kind);
    } else lastLifelineTap = { kind, at: now };
    renderLifelines();
  }

  function render(state, options = renderOptions) {
    const previous = latest;
    renderOptions = options;
    latest = state;
    if (state !== previous) {
      clockAnchor = { remaining: state.remainingMs, at: performance.now() };
      pollAnchor = { remaining: state.you?.round?.pollRemainingMs || 0, at: performance.now() };
    }
    const changedQuestion = previous?.gameId !== state.gameId ||
      previous?.question?.number !== state.question?.number;
    if (changedQuestion) {
      selected = null;
      lastTap = null;
      selectedLifeline = null;
      lastLifelineTap = null;
      lifelinePending = false;
      lifelineRequest++;
      lockPending = false;
      lockRequest++;
      revealUntil = 0;
      clearTimeout(phoneRevealTimer);
      el('phoneQuestionError').textContent = '';
    }
    if (state.you?.locks?.length) {
      el('phoneQuestionError').textContent = '';
    }
    if (state.you?.round?.removed.includes(selected) || state.you?.locks.includes(selected) || state.you?.round?.passed) {
      selected = null;
      lastTap = null;
    }
    if (isHost) renderHost(previous);
    else renderPhone(previous);
    tick();
  }

  function renderHost(previous) {
    if (latest.phase === 'intro') {
      showScreen('intro');
      if (previous?.phase !== 'intro') startIntro();
      return;
    }
    stopIntro();
    if (latest.phase === 'demo') {
      showScreen('demo');
      demo.render(latest, renderOptions.pending);
      return;
    }
    demo.stop();
    if (['winner', 'scoreboard'].includes(latest.phase)) {
      renderFinal(previous);
      return;
    }
    showScreen('question');
    const { phase, question, videoDone } = latest;
    hostBoard.dataset.phase = phase;
    hostBoard.classList.toggle('video-watched', videoDone);
    renderLadder();
    populateQuestion(true);
    el('showQuestionAction').hidden = phase !== 'ready';
    el('showAnswerAction').hidden = phase !== 'timeup';
    el('nextQuestionAction').hidden = phase !== 'answer' || !videoDone;
    el('nextQuestionBtn').querySelector('.lozenge-inner').textContent = question.number === latest.ladder.length
      ? 'Computer Ji Winner Ghoshit Kijiye' : 'Computer Ji Aagla Prashn';
    for (const id of ['showQuestionBtn', 'showAnswerBtn', 'nextQuestionBtn']) {
      el(id).disabled = Boolean(renderOptions.pending) || !socket.connected;
    }
    el('hostClock').hidden = !['asking', 'timeup'].includes(phase);
    const newPhase = previous?.phase !== phase || previous?.question?.number !== question.number;
    if (newPhase && phase === 'asking') {
      if (previous?.phase === 'ready') play(sounds.question, 0);
      play(sounds.clock, (latest.questionMs - latest.remainingMs) / 1000);
    } else if (!previous && phase === 'timeup') {
      play(sounds.clock, latest.questionMs / 1000);
    }
    if (!['asking', 'timeup'].includes(phase)) stopAudio(sounds.clock);
    if (phase === 'answer') {
      const animate = newPhase && previous?.phase === 'timeup';
      if (newPhase) {
        clearTimeout(hostRevealTimer);
        hostBoard.classList.toggle('answer-live', animate);
        hostBoard.classList.toggle('answer-settled', !animate);
        if (animate) {
          play(sounds.answer, 0);
          hostRevealTimer = setTimeout(() => hostBoard.classList.add('answer-settled'), 3400);
        }
      }
      if (videoDone) {
        hostBoard.classList.remove('answer-live');
        hostBoard.classList.add('answer-settled');
      }
    } else {
      hostBoard.classList.remove('answer-live', 'answer-settled');
    }
    for (const [index, option] of hostOptions.entries()) {
      const correct = phase === 'answer' && question.answer === index;
      option.panel.classList.toggle('is-correct', correct);
      option.play.hidden = !correct;
      option.panel.classList.toggle('is-dimmed', phase === 'answer' && !correct);
    }
    requestAnimationFrame(positionAnswer);
  }

  function renderLadder() {
    const key = `${latest.question.number}:${latest.ladder.join('|')}`;
    if (key === ladderKey) return;
    ladderKey = key;
    el('moneyLadder').style.setProperty('--ladder-count', latest.ladder.length);
    el('moneyLadder').replaceChildren(...latest.ladder.map((amount, index) => {
      const number = index + 1;
      const row = document.createElement('li');
      row.className = 'rail-wrap ladder-row';
      row.classList.toggle('current', number === latest.question.number);
      row.classList.toggle('passed', number < latest.question.number);
      row.classList.toggle('milestone', number === 5 || number === 10);
      if (number === latest.question.number) row.setAttribute('aria-current', 'step');
      row.innerHTML = '<div class="lozenge"><span class="lozenge-inner"><span class="ladder-number"></span><span class="ladder-amount"></span><svg class="ladder-check" viewBox="0 0 20 20" aria-hidden="true"><path d="m4 10 4 4 8-8"/></svg></span></div>';
      row.querySelector('.ladder-number').textContent = number;
      row.querySelector('.ladder-amount').textContent = `₹${amount}`;
      return row;
    }).reverse());
  }

  function populateQuestion(host) {
    const { question } = latest;
    const key = `${latest.gameId}:${host}:${question.number}:${Boolean(question.lines)}`;
    if (key === questionKey) return;
    questionKey = key;
    const prefix = host ? 'host' : 'phone';
    el(`${prefix}QuestionLabel`).textContent = `Prashn ${question.number} · ₹${question.amount}`;
    const text = el(`${prefix}QuestionText`);
    text.replaceChildren(...(question.lines || []).map(line => {
      const item = document.createElement('p');
      item.className = 'question-line';
      item.append(document.createTextNode(line.en));
      if (line.x) {
        const chip = document.createElement('span');
        chip.className = 'repeat-chip';
        chip.textContent = `×${line.x}`;
        item.append(' ', chip);
      }
      return item;
    }));
    const options = host ? hostOptions : phoneOptions;
    for (const [index, option] of options.entries()) {
      option.copy.textContent = question.options ? `${option.letter}: ${question.options[index]}` : '';
    }
    requestAnimationFrame(fitQuestions);
  }

  function renderPhone(previous) {
    const { phase, question } = latest;
    renderPhoneTools();
    el('startedTeamName').textContent = renderOptions.name || '';
    el('phoneHoldingTitle').textContent = phase === 'demo' ? 'Watch Computer Ji' : 'Game On!';
    el('phoneHoldingCopy').textContent = phase === 'demo'
      ? 'Your walkthrough is on the big screen' : 'Eyes on the big screen';
    if (phase === 'scoreboard') {
      showScreen('standings');
      renderStandings();
      return;
    }
    if (['intro', 'demo', 'winner'].includes(phase) || (phase === 'ready' && question.number === 1)) {
      showScreen('phone-started');
      return;
    }
    if (phase === 'answer' && previous?.phase !== 'answer') {
      const live = previous && previous.question?.number === question.number &&
        ['asking', 'timeup'].includes(previous.phase);
      revealUntil = live ? performance.now() + 5000 : 0;
      clearTimeout(phoneRevealTimer);
      if (live) phoneRevealTimer = setTimeout(() => {
        revealUntil = 0;
        if (latest?.phase === 'answer') render(latest);
      }, 5000);
    }
    if (phase === 'ready' || (phase === 'answer' && performance.now() >= revealUntil)) {
      showScreen('standings');
      renderStandings();
      return;
    }
    showScreen('phone-question');
    populateQuestion(false);
    renderPhoneQuestion();
  }

  function renderPhoneQuestion() {
    if (!latest?.question) return;
    const { phase, question, you } = latest;
    const locks = you?.locks || [];
    const round = you?.round;
    const passed = Boolean(round?.passed);
    phoneBoard.dataset.phase = phase;
    el('phoneClock').hidden = phase !== 'asking';
    el('phoneClockEmblem').hidden = phase === 'asking';
    const hint = el('tapHint');
    hint.hidden = phase === 'answer' && (!locks.length || passed);
    hint.textContent = passed ? `Passed · +${round.points}`
      : phase === 'asking' && selected !== null && canLock(selected) ? `Tap ${LETTERS[selected]} again to lock`
        : locks.length ? `🔒 Locked: ${locks.map(option => LETTERS[option]).join(' + ')}`
          : phase === 'asking' ? 'Double-tap an option to lock it' : 'No answer locked';
    const result = el('phoneResult');
    result.hidden = phase !== 'answer';
    if (phase === 'answer') {
      const outcome = you.result;
      result.dataset.result = outcome?.passed ? 'passed' : outcome?.correct ? 'correct' : 'wrong';
      result.textContent = !outcome ? ''
        : outcome.passed ? `Passed · +${outcome.award}`
          : outcome.locked === null ? 'No answer locked'
            : !outcome.correct ? `Wrong answer · you locked ${locks.map(option => LETTERS[option]).join(' + ')}`
              : outcome.award ? `Correct! +${outcome.award} points`
                : 'Correct, but 3 teams were faster · +0';
    }
    for (const [index, option] of phoneOptions.entries()) {
      const locked = locks.includes(index);
      const removed = Boolean(round?.removed.includes(index));
      const correct = phase === 'answer' && index === question.answer;
      const wrong = phase === 'answer' && locked && !correct && !passed;
      option.panel.disabled = !canLock(index);
      option.panel.setAttribute('aria-pressed', String(locked || selected === index));
      option.panel.setAttribute('aria-label', removed
        ? `${option.letter}: removed by 50:50` : option.copy.textContent);
      option.panel.classList.toggle('is-selected', !locked && !removed && selected === index && phase === 'asking');
      option.panel.classList.toggle('is-locked', locked && (phase !== 'answer' || passed));
      option.panel.classList.toggle('is-removed', removed);
      option.panel.classList.toggle('is-correct', correct);
      option.panel.classList.toggle('is-wrong', wrong);
      option.panel.classList.toggle('is-dimmed',
        (!locked && locks.length > 0 && !canLock(index) && phase !== 'answer') ||
        (phase === 'answer' && !correct && !wrong && !(passed && locked)));
    }
    renderLifelines();
  }

  function lifelineReason(kind) {
    const you = latest?.you;
    if (!socket.connected || !you) return 'Reconnecting to the studio';
    const { round, locks, lifelines } = you;
    if (round.lifeline === kind) return 'Used this question';
    if (lifelines[kind]) return 'Already used this game';
    if (round.passed) return 'You have passed this question';
    if (round.lifeline) return 'One lifeline per question';
    if (latest.phase !== 'asking' || remaining() <= 0) return 'The clock is not running';
    if (locks.length && ['poll', 'fifty', 'expert'].includes(kind)) return 'Only before locking';
    if (kind === 'poll' && latest.teams.length === 1) return 'Solo game';
    if (kind === 'poll' && !you.otherLockedTeams) return 'No locks yet';
    if (lifelinePending || lockPending) return 'Please wait…';
    return '';
  }

  function renderLifelines() {
    if (!latest?.you) return;
    const { round, lifelines, locks } = latest.you;
    for (const { kind, name, button } of lifelineButtons) {
      const reason = lifelineReason(kind);
      const earlier = lifelines[kind] && round.lifeline !== kind;
      button.classList.toggle('was-used', earlier);
      button.classList.toggle('is-used', round.lifeline === kind);
      button.classList.toggle('is-selected', selectedLifeline === kind && !round.lifeline);
      button.classList.toggle('is-unavailable', Boolean(reason) && round.lifeline !== kind);
      button.setAttribute('aria-disabled', String(Boolean(reason)));
      button.setAttribute('aria-pressed', String(selectedLifeline === kind || round.lifeline === kind));
      button.setAttribute('aria-label', `${name}${reason ? ` · ${reason}` : ' · Double-tap to use'}`);
      button.title = `${name}${reason ? ` · ${reason}` : ''}`;
      button.querySelector('small').textContent = kind === 'poll' && ['Solo game', 'No locks yet'].includes(reason)
        ? reason : '';
    }
    const pane = el('lifelinePane');
    pane.classList.toggle('expert-mode', round.lifeline === 'expert');
    pane.classList.toggle('passed', round.passed);
    let name = selectedLifeline ? LIFELINES.find(item => item.kind === selectedLifeline).name : 'Lifelines';
    let message = selectedLifeline
      ? lifelineReason(selectedLifeline) || 'Double-tap to use · 1 per question, 5 per game'
      : 'Double-tap to use · 1 per question, 5 per game';
    if (round.lifeline === 'expert') {
      name = 'Expert Advice';
      message = round.hint;
    } else if (round.passed) {
      name = `Passed${latest.phase === 'answer' ? ' ' : ' · '}+${round.points}`;
      message = 'Points added · No answer needed';
    } else if (round.lifeline) {
      name = {
        poll: 'Audience Poll used', fifty: '50:50 used',
        doubleDip: locks.length === 2 ? 'Double Dip · Two answers locked' : 'Double Dip: lock a second option',
      }[round.lifeline];
      message = selectedLifeline && selectedLifeline !== round.lifeline
        ? `${LIFELINES.find(item => item.kind === selectedLifeline).name} · ${lifelineReason(selectedLifeline)}`
        : round.lifeline === 'doubleDip' && locks.length < 2
          ? 'Two different locks · Either can be correct' : 'One lifeline per question';
    }
    el('lifelineName').textContent = name;
    el('lifelineMessage').textContent = lifelinePending ? 'Using lifeline…' : message;
  }

  function useLifeline(kind) {
    if (lifelineReason(kind)) return;
    lifelinePending = true;
    const q = latest.question.number;
    const request = ++lifelineRequest;
    renderLifelines();
    function send(retry = false) {
      socket.timeout(4000).emit('team:lifeline', { q, kind }, async (error, response) => {
        if (request !== lifelineRequest || latest?.question?.number !== q) return;
        const applied = () => latest?.you?.round.lifeline === kind;
        if (error && !applied() && !retry && socket.connected &&
            latest.phase === 'asking' && remaining() > 0) return send(true);
        if (error || (response?.ok && !applied())) await refreshState();
        if (request !== lifelineRequest || latest?.question?.number !== q) return;
        lifelinePending = false;
        el('phoneQuestionError').textContent = response?.ok || applied()
          ? '' : response?.error || 'Could not use the lifeline.';
        renderPhoneQuestion();
      });
    }
    send();
  }

  function renderPhoneTools() {
    const hidden = ['intro', 'demo'].includes(latest.phase) ||
      (latest.question?.number === latest.ladder.length && ['answer', 'winner'].includes(latest.phase));
    el('scoreboardBtn').hidden = hidden;
    if (hidden) closeScoreboard();
    else if (!el('scoreboardSheet').hidden) renderTeamRows(el('sheetStandings'), true);
    const round = latest.you?.round;
    const key = `${latest.gameId}:${latest.question?.number}`;
    const show = round?.poll && pollRemaining() > 0 && closedPollKey !== key;
    const wasHidden = el('pollOverlay').hidden;
    el('pollOverlay').hidden = !show;
    if (!show) return;
    const nextKey = JSON.stringify([key, round.poll]);
    if (nextKey !== pollKey) {
      pollKey = nextKey;
      el('pollTeams').textContent = `${round.poll.teamsLocked} teams locked`;
      round.poll.percentages.forEach((percent, index) => {
        pollBars[index].querySelector('.poll-bar-track span').style.width = `${percent}%`;
        pollBars[index].querySelector('b').textContent = `${percent}%`;
        pollBars[index].setAttribute('aria-label', `${LETTERS[index]}: ${percent}%`);
      });
    }
    if (wasHidden) el('closePollBtn').focus({ preventScroll: true });
  }

  function pollRemaining() {
    return Math.max(0, pollAnchor.remaining - (performance.now() - pollAnchor.at));
  }

  function closePoll() {
    closedPollKey = `${latest?.gameId}:${latest?.question?.number}`;
    el('pollOverlay').hidden = true;
    lifelineButtons.find(item => item.kind === 'poll').button.focus({ preventScroll: true });
  }

  function closeScoreboard() {
    const hadFocus = el('scoreboardSheet').contains(document.activeElement);
    el('scoreboardSheet').hidden = true;
    if (hadFocus && !el('scoreboardBtn').hidden) el('scoreboardBtn').focus({ preventScroll: true });
  }

  function renderStandings() {
    const final = latest.phase === 'scoreboard';
    el('screen-standings').classList.toggle('round-board', !final);
    el('standingsList').hidden = !final;
    el('roundResultsList').hidden = final;
    el('roundTotalsNote').hidden = final || latest.roundResults?.number !== latest.ladder.length;
    el('roundNoCorrect').hidden = final || latest.roundResults.rows.some(row => row.status === 'correct');
    if (final) {
      el('standingsTitle').textContent = 'Final Scoreboard';
      renderTeamRows(el('standingsList'));
    } else renderRoundResults();
  }

  function createLifelineIcons(flags) {
    return LIFELINES.map(lifeline => {
      const icon = document.createElement('span');
      const used = flags?.[lifeline.kind];
      icon.className = `standing-lifeline${used ? ' used' : ''}`;
      icon.setAttribute('role', 'img');
      icon.setAttribute('aria-label', `${lifeline.name}: ${used ? 'used' : 'available'}`);
      icon.title = `${lifeline.name}: ${used ? 'used' : 'available'}`;
      icon.innerHTML = used ? '✕' : lifeline.icon;
      return icon;
    });
  }

  function renderRoundResults() {
    const { number, rows } = latest.roundResults;
    const container = el('roundResultsList');
    const hideTotals = number === latest.ladder.length;
    el('standingsTitle').textContent = `Round ${number} Results`;
    el('screen-standings').classList.toggle('totals-hidden', hideTotals);
    container.setAttribute('aria-label', `Round ${number} results`);
    const times = new Map(latest.ranking.map(team => [team.name, team.totalMs]));
    const teams = new Map(latest.teams.map(team => [team.name, { ...team, totalMs: times.get(team.name) }]));
    const key = JSON.stringify([latest.gameId, number, renderOptions.name, rows, [...teams]]);
    if (key === roundRowsKey) return;
    roundRowsKey = key;
    container.replaceChildren(...rows.map(result => {
      const team = teams.get(result.name);
      const row = document.createElement('li');
      row.className = 'rail-wrap round-result-row';
      row.dataset.status = result.status;
      row.dataset.position = result.position ?? '';
      row.classList.toggle('own-team', result.name === renderOptions.name);
      row.classList.toggle('offline', !team?.connected);
      if (result.status === 'correct' && result.position <= 3) row.classList.add(`position-${result.position}`);
      row.innerHTML = '<div class="lozenge"><div class="lozenge-inner"><span class="round-badge"></span><div class="round-copy"><strong class="round-name"></strong><div class="round-meta"><span class="round-timing"><span class="round-time"></span> · <strong class="round-points"></strong></span><span class="round-lifeline-chip"></span></div><span class="standing-lifelines"></span></div><span class="round-total"><strong></strong><small>total</small><small class="round-total-time"></small></span></div></div>';
      const badge = row.querySelector('.round-badge');
      badge.textContent = result.position ?? { passed: '➜', wrong: '✗', none: '–' }[result.status];
      badge.setAttribute('aria-label', result.position ? `Correct position ${result.position}` : {
        passed: 'Passed', wrong: 'Wrong answer', none: 'No answer',
      }[result.status]);
      row.querySelector('.round-name').textContent = result.name;
      row.querySelector('.round-name').title = result.name;
      row.querySelector('.round-time').textContent = `${result.status === 'passed' ? 'Passed · '
        : result.status === 'none' ? 'No answer · ' : ''}${formatTime(result.ms)}`;
      row.querySelector('.round-points').textContent = `+${result.points}`;
      row.querySelector('.round-points').setAttribute('aria-label', `Round points: ${result.points}`);
      const lifeline = LIFELINES.find(item => item.kind === result.lifeline);
      const chip = row.querySelector('.round-lifeline-chip');
      chip.hidden = !lifeline;
      chip.textContent = lifeline?.name || '';
      chip.setAttribute('aria-label', `Lifeline this round: ${lifeline?.name || 'none'}`);
      row.querySelector('.standing-lifelines').replaceChildren(...createLifelineIcons(team?.lifelines));
      const total = row.querySelector('.round-total');
      total.hidden = hideTotals;
      if (!hideTotals) {
        total.querySelector('strong').textContent = team.score;
        total.querySelector('.round-total-time').textContent = formatTime(team.totalMs);
        total.setAttribute('aria-label', `Total score: ${team.score} · Total time: ${formatTime(team.totalMs)}`);
      }
      return row;
    }));
    const viewKey = `${latest.gameId}:${number}:${renderOptions.name}`;
    const own = container.querySelector('.own-team');
    if (viewKey !== scrolledRoundKey && own) {
      scrolledRoundKey = viewKey;
      container.scrollTop = 0;
      requestAnimationFrame(() => {
        if (scrolledRoundKey !== viewKey || container.hidden || el('screen-standings').hidden) return;
        const listBounds = container.getBoundingClientRect();
        const ownBounds = container.querySelector('.own-team').getBoundingClientRect();
        if (ownBounds.top < listBounds.top) container.scrollTop -= listBounds.top - ownBounds.top;
        else if (ownBounds.bottom > listBounds.bottom) container.scrollTop += ownBounds.bottom - listBounds.bottom;
      });
    }
  }

  function renderTeamRows(container, sheet = false) {
    const teams = latest.ranking;
    const columns = innerWidth > innerHeight && innerHeight <= 550 && teams.length >= 7 ? 2 : 1;
    const rows = Math.ceil(teams.length / columns);
    container.style.maxHeight = `${rows * 60 + Math.max(0, rows - 1) * 5}px`;
    const flags = new Map(latest.teams.map(team => [team.name, team.lifelines]));
    const key = JSON.stringify([renderOptions.name, teams, [...flags]]);
    if (key === (sheet ? sheetKey : standingsKey)) return;
    if (sheet) sheetKey = key;
    else standingsKey = key;
    container.replaceChildren(...teams.map(team => {
      const row = document.createElement('li');
      row.className = 'rail-wrap standings-row';
      row.classList.toggle('own-team', team.name === renderOptions.name);
      row.classList.toggle('offline', !team.connected);
      row.innerHTML = '<div class="lozenge"><span class="lozenge-inner"><span class="standing-rank"></span><span class="standing-copy"><span class="standing-name"></span><span class="standing-lifelines"></span></span><span class="standing-score"><strong></strong><small class="standing-time"></small></span></span></div>';
      row.querySelector('.standing-rank').textContent = team.place;
      row.querySelector('.standing-name').textContent = team.name;
      row.querySelector('.standing-name').title = team.name;
      row.querySelector('.standing-score strong').textContent = team.score;
      row.querySelector('.standing-time').textContent = formatTime(team.totalMs);
      row.querySelector('.standing-time').setAttribute('aria-label', `Total time: ${formatTime(team.totalMs)}`);
      row.querySelector('.standing-lifelines').replaceChildren(...createLifelineIcons(flags.get(team.name)));
      return row;
    }));
  }

  function renderFinal(previous) {
    stopAudio(sounds.clock);
    stopAudio(sounds.question);
    stopAudio(sounds.answer);
    if (latest.phase === 'winner') {
      showScreen('winner');
      const winners = latest.ranking.filter(team => team.place === 1);
      const top = latest.ranking[0];
      const tiedPoints = latest.ranking.filter(team => team.score === top.score).length > 1;
      el('winnerTie').hidden = !tiedPoints;
      el('winnerTie').textContent = tiedPoints
        ? winners.length === 1
          ? `Tied on ${top.score} points · won on total time ${formatTime(top.totalMs)}`
          : `Shared win · ${top.score} points and total time ${formatTime(top.totalMs)}`
        : '';
      const key = JSON.stringify(winners.map(team => team.name));
      if (key !== winnerNamesKey) {
        winnerNamesKey = key;
        el('winnerNames').replaceChildren(...winners.map(team => {
          const name = document.createElement('p');
          name.textContent = team.name;
          return name;
        }));
      }
      if (previous?.phase !== 'winner') startCelebration();
      return;
    }
    stopCelebration();
    showScreen('scoreboard');
    renderScoreboard();
    if (previous?.phase !== 'scoreboard') {
      sounds.general.currentTime = 0;
      sounds.general.play().catch(() => { scoreboardAwaitGesture = true; });
    }
  }

  function startCelebration() {
    stopAudio(sounds.general);
    el('screen-winner').classList.remove('hit');
    el('winnerPlay').hidden = true;
    celebrationMode = 'audio';
    celebrationFinishing = false;
    clearTimeout(winnerFinishTimer);
    if (!el('winnerConfetti').childElementCount) {
      el('winnerConfetti').replaceChildren(...Array.from({ length: 44 }, (_, index) => {
        const piece = document.createElement('i');
        piece.style.left = `${(index * 37) % 101}%`;
        piece.style.setProperty('--delay', `${(index % 11) * .17}s`);
        piece.style.setProperty('--drift', `${((index * 43) % 180) - 90}px`);
        return piece;
      }));
    }
    sounds.winner.currentTime = 0;
    sounds.winner.play().catch(winnerPlayFailed);
    cancelAnimationFrame(winnerFrame);
    winnerFrame = requestAnimationFrame(celebrateFrame);
  }

  function winnerPlayFailed(error) {
    if (latest?.phase !== 'winner') return;
    if (error?.name === 'NotAllowedError') {
      celebrationMode = 'blocked';
      el('winnerPlay').hidden = false;
    } else winnerFallback();
  }

  function winnerFallback() {
    if (latest?.phase !== 'winner' || celebrationMode === 'fallback') return;
    celebrationBase = performance.now() - (sounds.winner.currentTime || 0) * 1000;
    celebrationMode = 'fallback';
    el('winnerPlay').hidden = true;
    stopAudio(sounds.winner);
  }

  function celebrateFrame() {
    if (latest?.phase !== 'winner' || celebrationFinishing) return;
    const elapsed = celebrationMode === 'fallback'
      ? (performance.now() - celebrationBase) / 1000
      : celebrationMode === 'audio' ? sounds.winner.currentTime : 0;
    if (elapsed >= 3.85) el('screen-winner').classList.add('hit');
    if (celebrationMode === 'fallback' && elapsed >= 15.1) finishCelebration();
    else winnerFrame = requestAnimationFrame(celebrateFrame);
  }

  function finishCelebration() {
    if (latest?.phase !== 'winner' || celebrationFinishing || !socket.connected) return;
    celebrationFinishing = true;
    hostAction('host:celebrationDone');
  }

  function stopCelebration() {
    cancelAnimationFrame(winnerFrame);
    clearTimeout(winnerFinishTimer);
    if (sounds) stopAudio(sounds.winner);
  }

  function renderScoreboard() {
    const key = JSON.stringify(latest.ranking);
    if (key === scoreboardKey) return;
    scoreboardKey = key;
    const board = el('finalScoreboard');
    board.classList.toggle('few-teams', latest.ranking.length <= 3);
    board.dataset.teamCount = latest.ranking.length;
    board.replaceChildren(...latest.ranking.map(team => {
      const card = document.createElement('li');
      card.className = `score-card rank-${team.place <= 3 ? team.place : 'other'}`;
      card.innerHTML = '<span class="score-place"></span><span class="score-name"></span><span class="score-points"><strong></strong><span>points</span></span><span class="score-time"></span>';
      card.querySelector('.score-place').textContent = team.place;
      card.querySelector('.score-name').textContent = team.name;
      card.querySelector('.score-points strong').textContent = team.score;
      card.querySelector('.score-time').textContent = formatTime(team.totalMs);
      card.querySelector('.score-time').setAttribute('aria-label', `Total time: ${formatTime(team.totalMs)}`);
      return card;
    }));
  }

  function canLock(option) {
    const you = latest?.you;
    return socket.connected && latest?.phase === 'asking' && you && !you.round.passed &&
      you.locks.length < (you.round.lifeline === 'doubleDip' ? 2 : 1) &&
      (option === undefined || (!you.locks.includes(option) && !you.round.removed.includes(option))) &&
      !lockPending && !lifelinePending && remaining() > 0;
  }

  function lock(option) {
    if (!canLock(option)) return;
    lockPending = true;
    renderPhoneQuestion();
    const q = latest.question.number;
    const request = ++lockRequest;
    function send(retry = false) {
      socket.timeout(4000).emit('team:lock', { q, option }, async (error, response) => {
        if (request !== lockRequest || latest?.question?.number !== q) return;
        if (response?.ok && !latest.you.locks.includes(option)) latest.you.locks.push(option);
        const applied = () => latest?.you?.locks.includes(option);
        if (error && !applied() && !retry &&
            latest.phase === 'asking' && remaining() > 0 && socket.connected) return send(true);
        if (error && !applied()) await refreshState();
        if (request !== lockRequest || latest?.question?.number !== q) return;
        lockPending = false;
        if (response?.ok || applied()) navigator.vibrate?.(30);
        el('phoneQuestionError').textContent = applied() || response?.ok
          ? '' : response?.error || 'Could not lock the answer.';
        renderPhoneQuestion();
      });
    }
    send();
  }

  function startIntro() {
    const request = ++introRequest;
    el('introPlay').hidden = true;
    intro.src = '/media/intro';
    intro.play().catch(() => {
      if (request === introRequest && latest?.phase === 'intro') el('introPlay').hidden = false;
    });
  }

  function stopIntro() {
    if (!intro.hasAttribute('src')) return;
    introRequest++;
    intro.pause();
    intro.removeAttribute('src');
    intro.load();
  }

  function introDone() {
    if (isHost && latest?.phase === 'intro' && socket.connected) hostAction('host:introDone');
  }

  function openVideo() {
    if (!isHost || latest?.phase !== 'answer' || videoOpen) return;
    stopAudio(sounds.answer);
    videoOpen = true;
    overlay.hidden = false;
    el('revealPlay').hidden = true;
    video.src = `/media/reveal/${latest.question.number}`;
    video.play().catch(() => { if (videoOpen) el('revealPlay').hidden = false; });
  }

  function closeVideo(watched = true) {
    if (!videoOpen) return;
    videoOpen = false;
    video.pause();
    video.removeAttribute('src');
    video.load();
    overlay.hidden = true;
    if (watched && latest?.phase === 'answer' && socket.connected) hostAction('host:videoDone');
  }

  function positionAnswer() {
    if (!isHost || latest?.phase !== 'answer') return;
    const option = hostOptions[latest.question.answer];
    const source = option.wrap.getBoundingClientRect();
    const target = el('hostClockSlot').getBoundingClientRect();
    option.panel.style.setProperty('--lift-x', `${target.x + target.width / 2 - source.x - source.width / 2}px`);
    option.panel.style.setProperty('--lift-y', `${target.y + target.height / 2 - source.y - source.height / 2 - innerHeight * .01}px`);
  }

  function remaining() {
    return Math.max(0, clockAnchor.remaining - (performance.now() - clockAnchor.at));
  }

  function tick() {
    if (!latest) return;
    const left = latest.phase === 'asking' ? remaining() : 0;
    updateClock(isHost ? hostClock : phoneClock, left, latest.questionMs);
    if (!isHost) {
      if (clockOpen !== (left > 0)) {
        clockOpen = left > 0;
        if (latest.phase === 'asking') renderPhoneQuestion();
      }
      if (!el('pollOverlay').hidden) {
        const pollLeft = pollRemaining();
        el('pollCountdown').textContent = `Closes in ${Math.ceil(pollLeft / 1000)}s`;
        if (!pollLeft) {
          el('pollOverlay').hidden = true;
          if (document.activeElement === el('closePollBtn')) {
            lifelineButtons.find(item => item.kind === 'poll').button.focus({ preventScroll: true });
          }
        }
      }
    }
  }

  function fitQuestions() {
    for (const id of [isHost ? 'hostQuestionText' : 'phoneQuestionText']) {
      const text = el(id);
      if (!text.offsetHeight) continue;
      text.style.fontSize = '';
      const available = text.parentElement.clientHeight;
      let size = parseFloat(getComputedStyle(text).fontSize);
      for (let count = 0; count < 5 && text.scrollHeight > available; count++) {
        size = Math.max(11, size * available / text.scrollHeight * .97);
        text.style.fontSize = `${size}px`;
      }
    }
  }

  function leave() {
    latest = null;
    questionKey = '';
    roundRowsKey = '';
    scrolledRoundKey = '';
    lockPending = false;
    lockRequest++;
    lifelinePending = false;
    lifelineRequest++;
    selectedLifeline = null;
    lastLifelineTap = null;
    el('scoreboardBtn').hidden = true;
    closeScoreboard();
    el('pollOverlay').hidden = true;
    revealUntil = 0;
    clearTimeout(phoneRevealTimer);
    clearTimeout(hostRevealTimer);
    stopCelebration();
    scoreboardAwaitGesture = false;
    stopIntro();
    demo?.stop();
    closeVideo(false);
    if (sounds) Object.values(sounds).forEach(stopAudio);
  }

  el('showQuestionBtn').addEventListener('click', () => hostAction('host:showQuestion'));
  el('scoreboardBtn').addEventListener('click', () => {
    if (isHost || !latest || el('scoreboardBtn').hidden) return;
    el('scoreboardSheet').hidden = false;
    renderTeamRows(el('sheetStandings'), true);
    el('closeScoreboardBtn').focus({ preventScroll: true });
  });
  el('closeScoreboardBtn').addEventListener('click', closeScoreboard);
  el('closePollBtn').addEventListener('click', closePoll);
  el('showAnswerBtn').addEventListener('click', () => {
    if (sounds) stopAudio(sounds.clock);
    hostAction('host:showAnswer');
  });
  el('nextQuestionBtn').addEventListener('click', () =>
    hostAction(latest && latest.question?.number === latest.ladder.length ? 'host:announceWinner' : 'host:nextQuestion'));
  el('introPlay').addEventListener('click', () => {
    intro.play().then(() => { el('introPlay').hidden = true; }).catch(() => {});
  });
  el('revealPlay').addEventListener('click', () => {
    video.play().then(() => { el('revealPlay').hidden = true; }).catch(() => {});
  });
  intro.addEventListener('ended', introDone);
  intro.addEventListener('error', introDone);
  video.addEventListener('ended', () => closeVideo());
  video.addEventListener('error', () => closeVideo());
  if (sounds) {
    sounds.winner.addEventListener('error', winnerFallback);
    sounds.winner.addEventListener('ended', () => {
      if (latest?.phase === 'winner') winnerFinishTimer = setTimeout(finishCelebration, 1000);
    });
  }
  el('winnerPlay').addEventListener('click', () => {
    if (!sounds) return;
    el('winnerPlay').hidden = true;
    celebrationMode = 'audio';
    sounds.winner.play().catch(winnerPlayFailed);
  });
  function resumeScoreboardTune() {
    if (!sounds || latest?.phase !== 'scoreboard' || !scoreboardAwaitGesture) return;
    scoreboardAwaitGesture = false;
    sounds.general.play().catch(() => { scoreboardAwaitGesture = true; });
  }
  document.addEventListener('pointerdown', resumeScoreboardTune);
  document.addEventListener('keydown', resumeScoreboardTune);
  document.addEventListener('keydown', event => {
    if (!isHost) {
      const dialog = !el('pollOverlay').hidden ? el('pollOverlay')
        : !el('scoreboardSheet').hidden ? el('scoreboardSheet') : null;
      if (dialog && event.key === 'Escape') {
        event.preventDefault();
        if (dialog === el('pollOverlay')) closePoll();
        else closeScoreboard();
      } else if (dialog && event.key === 'Tab') {
        event.preventDefault();
        dialog.querySelector('button').focus({ preventScroll: true });
      }
      return;
    }
    if (!isHost || event.key !== 'Escape' || !el('gameJoinOverlay').hidden) return;
    if (videoOpen) closeVideo();
    else if (latest?.phase === 'winner') finishCelebration();
    else introDone();
  });
  const resizeObserver = new ResizeObserver(() => {
    fitQuestions();
    positionAnswer();
  });
  resizeObserver.observe(isHost ? hostBoard : phoneBoard);
  window.addEventListener('resize', () => {
    if (!isHost && latest && !el('screen-standings').hidden) renderStandings();
    if (!isHost && latest && !el('scoreboardSheet').hidden) renderTeamRows(el('sheetStandings'), true);
  });
  document.fonts.ready.then(fitQuestions);
  setInterval(tick, 100);
  return {
    render, leave,
    setError(message) {
      el('gameHostError').textContent = message;
      demo?.setError(message);
    },
  };
}

function createAudio(src, volume = 1) {
  const audio = new Audio();
  audio.preload = 'none';
  audio.src = src;
  audio.volume = volume;
  return audio;
}

function play(media, seconds) {
  try { media.currentTime = seconds; } catch { /* Missing/unseekable audio must not block a question. */ }
  media.play().catch(() => {});
}

function stopAudio(audio) {
  audio.pause();
}

function createClock(container) {
  container.innerHTML = '<svg viewBox="0 0 120 120" aria-hidden="true"><circle class="clock-rim" cx="60" cy="60" r="57"/><circle class="clock-track" cx="60" cy="60" r="48"/><circle class="clock-progress" cx="60" cy="60" r="48" pathLength="100" stroke-dasharray="100"/></svg><span class="clock-seconds"></span>';
  return { container, progress: container.querySelector('.clock-progress'), seconds: container.querySelector('.clock-seconds') };
}

function updateClock(clock, remaining, total) {
  clock.seconds.textContent = Math.ceil(remaining / 1000);
  clock.progress.style.strokeDashoffset = 100 * (1 - remaining / total);
  clock.container.classList.toggle('urgent', remaining <= 10000);
}
