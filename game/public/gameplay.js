const CLOCK_VOLUME = 0.35;
const LETTERS = ['A', 'B', 'C', 'D'];

export function createGameplay({ isHost, socket, showScreen, hostAction, refreshState }) {
  const el = id => document.getElementById(id);
  const hostBoard = el('hostBoard');
  const phoneBoard = el('screen-phone-question');
  const intro = el('introVideo');
  const video = el('revealVideo');
  const overlay = el('revealOverlay');
  const hostOptions = createOptions(el('hostOptions'), true);
  const phoneOptions = createOptions(el('phoneOptions'), false);
  const hostClock = createClock(el('hostClock'));
  const phoneClock = createClock(el('phoneClock'));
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
  let selected = null;
  let lastTap = null;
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
          if (!event.isPrimary || event.button !== 0 || !canLock()) return;
          const now = performance.now();
          selected = index;
          if (lastTap?.option === index && now - lastTap.at <= 350) {
            lastTap = null;
            lock(index);
          } else {
            lastTap = { option: index, at: now };
            renderPhoneQuestion();
          }
        });
        panel.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          if (!canLock()) return;
          if (selected === index) lock(index);
          else {
            selected = index;
            renderPhoneQuestion();
          }
        });
      }
      wrap.append(panel);
      container.append(wrap);
      return { wrap, panel, copy, play, letter };
    });
  }

  function render(state, options = renderOptions) {
    const previous = latest;
    renderOptions = options;
    latest = state;
    clockAnchor = { remaining: state.remainingMs, at: performance.now() };
    const changedQuestion = previous?.question?.number !== state.question?.number;
    if (changedQuestion) {
      selected = null;
      lastTap = null;
      lockPending = false;
      lockRequest++;
      revealUntil = 0;
      clearTimeout(phoneRevealTimer);
      el('phoneQuestionError').textContent = '';
    }
    if (state.you?.locked !== null && state.you?.locked !== undefined) {
      el('phoneQuestionError').textContent = '';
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
    el('nextQuestionBtn').querySelector('.lozenge-inner').textContent = question.number === 16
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
    const key = `${host}:${question.number}:${Boolean(question.lines)}`;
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
    el('startedTeamName').textContent = renderOptions.name || '';
    if (phase === 'scoreboard') {
      showScreen('standings');
      renderStandings();
      return;
    }
    if (phase === 'intro' || phase === 'winner' || (phase === 'ready' && question.number === 1)) {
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
      if (phase === 'answer' && question.number === 16) showScreen('phone-started');
      else {
        showScreen('standings');
        renderStandings();
      }
      return;
    }
    showScreen('phone-question');
    populateQuestion(false);
    renderPhoneQuestion();
  }

  function renderPhoneQuestion() {
    if (!latest?.question) return;
    const { phase, question, you } = latest;
    const locked = you?.locked ?? null;
    phoneBoard.dataset.phase = phase;
    el('phoneClock').hidden = phase !== 'asking';
    el('phoneClockEmblem').hidden = phase === 'asking';
    el('tapHint').style.visibility = phase === 'asking' && locked === null ? '' : 'hidden';
    for (const [index, option] of phoneOptions.entries()) {
      const correct = phase === 'answer' && index === question.answer;
      const wrong = phase === 'answer' && locked === index && !correct;
      option.panel.disabled = !canLock();
      option.panel.setAttribute('aria-pressed', String(index === (locked ?? selected)));
      option.panel.classList.toggle('is-selected', locked === null && selected === index && phase === 'asking');
      option.panel.classList.toggle('is-locked', locked === index && phase !== 'answer');
      option.panel.classList.toggle('is-correct', correct);
      option.panel.classList.toggle('is-wrong', wrong);
      option.panel.classList.toggle('is-dimmed',
        (locked !== null && locked !== index && phase !== 'answer') ||
        (phase === 'answer' && !correct && !wrong));
    }
  }

  function renderStandings() {
    const final = latest.phase === 'scoreboard';
    const teams = latest.ranking;
    const columns = innerWidth > innerHeight && innerHeight <= 550 && teams.length >= 7 ? 2 : 1;
    const rows = Math.ceil(teams.length / columns);
    el('standingsList').style.maxHeight = `${rows * 65 + Math.max(0, rows - 1) * 7}px`;
    el('standingsTitle').textContent = final ? 'Final Scoreboard' : 'Standings';
    const key = JSON.stringify([final, renderOptions.name, teams]);
    if (key === standingsKey) return;
    standingsKey = key;
    el('standingsList').replaceChildren(...teams.map(team => {
      const row = document.createElement('li');
      row.className = 'rail-wrap standings-row';
      row.classList.toggle('own-team', team.name === renderOptions.name);
      row.classList.toggle('offline', !team.connected);
      row.innerHTML = '<div class="lozenge"><span class="lozenge-inner"><span class="standing-rank"></span><span class="standing-name"></span><strong class="standing-score"></strong></span></div>';
      row.querySelector('.standing-rank').textContent = team.place;
      row.querySelector('.standing-name').textContent = team.name;
      row.querySelector('.standing-name').title = team.name;
      row.querySelector('.standing-score').textContent = team.score;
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
      card.innerHTML = '<span class="score-place"></span><span class="score-name"></span><span class="score-points"><strong></strong><span>points</span></span>';
      card.querySelector('.score-place').textContent = team.place;
      card.querySelector('.score-name').textContent = team.name;
      card.querySelector('.score-points strong').textContent = team.score;
      return card;
    }));
  }

  function canLock() {
    return socket.connected && latest?.phase === 'asking' && latest.you?.locked === null &&
      !lockPending && remaining() > 0;
  }

  function lock(option) {
    if (!canLock()) return;
    lockPending = true;
    renderPhoneQuestion();
    const q = latest.question.number;
    const request = ++lockRequest;
    function send(retry = false) {
      socket.timeout(4000).emit('team:lock', { q, option }, async (error, response) => {
        if (request !== lockRequest || latest?.question?.number !== q) return;
        if (Number.isInteger(response?.locked)) latest.you.locked = response.locked;
        if (error && latest.you?.locked === null && !retry &&
            latest.phase === 'asking' && remaining() > 0 && socket.connected) return send(true);
        if (error && latest.you?.locked === null) await refreshState();
        if (request !== lockRequest || latest?.question?.number !== q) return;
        lockPending = false;
        el('phoneQuestionError').textContent = latest.you?.locked !== null || response?.ok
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
    if (!isHost && latest.phase === 'asking' && left === 0) {
      phoneOptions.forEach(option => { option.panel.disabled = true; });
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
    lockPending = false;
    lockRequest++;
    revealUntil = 0;
    clearTimeout(phoneRevealTimer);
    clearTimeout(hostRevealTimer);
    stopCelebration();
    scoreboardAwaitGesture = false;
    stopIntro();
    closeVideo(false);
    if (sounds) Object.values(sounds).forEach(stopAudio);
  }

  el('showQuestionBtn').addEventListener('click', () => hostAction('host:showQuestion'));
  el('showAnswerBtn').addEventListener('click', () => {
    if (sounds) stopAudio(sounds.clock);
    hostAction('host:showAnswer');
  });
  el('nextQuestionBtn').addEventListener('click', () =>
    hostAction(latest?.question?.number === 16 ? 'host:announceWinner' : 'host:nextQuestion'));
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
  });
  document.fonts.ready.then(fitQuestions);
  setInterval(tick, 100);
  return {
    render, leave,
    setError(message) { el('gameHostError').textContent = message; },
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
