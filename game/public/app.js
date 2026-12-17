import { createEmblem } from './emblem.js';
import { createGameplay } from './gameplay.js';
import { LIFELINES } from './lifelines.js';

document.addEventListener('DOMContentLoaded', startClient, { once: true });

function startClient() {
  const isHost = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname.toLowerCase());
  document.body.classList.add(isHost ? 'is-host' : 'is-team');
  document.querySelectorAll('[data-emblem]').forEach(element => {
    element.innerHTML = createEmblem(element.dataset.emblem);
  });

  const byId = id => document.getElementById(id);
  const elements = {
    signal: byId('signal'),
    signalLabel: byId('signalLabel'),
    overlay: byId('connectionOverlay'),
    openButton: byId('startServerBtn'),
    resumeAction: byId('resumeAction'),
    resumeButton: byId('resumeGameBtn'),
    otherHost: byId('otherHostOverlay'),
    claimHost: byId('claimHostBtn'),
    gameJoinOverlay: byId('gameJoinOverlay'),
    gameQr: byId('gameQrCode'),
    gameUrl: byId('gameJoinUrl'),
    notifications: byId('hostNotifications'),
    landingError: byId('landingError'),
    qr: byId('qrCode'),
    url: byId('joinUrl'),
    teamList: byId('teamList'),
    teamCount: byId('teamCount'),
    teamCountLabel: byId('teamCountLabel'),
    startAction: byId('startGameAction'),
    startButton: byId('startGameBtn'),
    startHint: byId('startHint'),
    hostError: byId('hostError'),
    form: byId('joinForm'),
    input: byId('teamNameInput'),
    joinButton: byId('joinGameBtn'),
    joinError: byId('joinError'),
    waitName: byId('waitTeamName'),
  };
  const screens = new Map(Array.from(document.querySelectorAll('.screen'), screen => [screen.id, screen]));
  const rows = new Map();
  const notificationQueue = [];
  const notificationTimers = new Set();
  let latest = { open: false, gameStarted: false, teams: [], connectedCount: 0, minTeams: 1 };
  let currentScreen = '';
  let receivedState = false;
  let hasJoined = false;
  let myTeamName = readStorage('localStorage', 'kbc.teamName') || readStorage('sessionStorage', 'kbc.teamName') || '';
  let storedGameId = readStorage('localStorage', 'kbc.gameId') || '';
  let superseded = false;
  let needsRejoin = Boolean(myTeamName);
  let joinPending = false;
  let joinAttempt = 0;
  let hostPending = '';
  let pendingHostAction = null;
  let deferredHostAction = null;
  let failedHostAction = null;
  let hostActive = false;
  let hostSuperseded = false;
  let joinInfoPending = false;
  let joinInfo = null;
  let currentBars = 0;
  let sentBars = null;
  let signalPending = false;
  let refreshPending = false;
  let wakeLock = null;
  let wakePending = false;
  const deviceId = getDeviceId();
  elements.input.value = myTeamName || readStorage('localStorage', 'kbc.lastName') || '';
  elements.signal.hidden = isHost;

  if (typeof window.io !== 'function') {
    elements.overlay.hidden = false;
    return;
  }
  const socket = window.io({
    autoConnect: false, reconnectionDelay: 500, reconnectionDelayMax: 2000,
    auth: callback => callback({
      role: isHost ? 'host' : 'team', deviceId: superseded ? '' : deviceId,
      gameId: storedGameId, claimHost: !hostSuperseded,
    }),
  });
  const gameplay = createGameplay({ isHost, socket, showScreen, hostAction, refreshState });

  function showScreen(name) {
    if (name === currentScreen) return;
    currentScreen = name;
    for (const [id, screen] of screens) screen.hidden = id !== `screen-${name}`;
    document.body.dataset.screen = name;
    elements.signal.classList.toggle('compact', ['phone-question', 'standings', 'phone-started'].includes(name));
  }

  function buttonLabel(button, text) {
    button.querySelector('.lozenge-inner').textContent = text;
  }

  function render() {
    elements.otherHost.hidden = !isHost || !receivedState || hostActive;
    updateWakeLock();
    if (isHost && receivedState && !hostActive) {
      gameplay.leave();
      elements.gameJoinOverlay.hidden = true;
      clearNotifications();
      return;
    }
    if (latest.gameStarted && (isHost || hasJoined)) {
      if (socket.connected && receivedState) gameplay.render(latest, { name: myTeamName, pending: hostPending });
      return;
    }
    gameplay.leave();
    if (isHost) {
      if (latest.open) {
        showScreen('lobby');
        renderLobby();
        requestJoinInfo();
      } else {
        showScreen('landing');
        elements.resumeAction.hidden = !latest.resumeAvailable;
        elements.resumeButton.disabled = !socket.connected || !receivedState || Boolean(hostPending);
        buttonLabel(elements.resumeButton, hostPending === 'host:resume' ? 'Resuming…' : 'Resume Game');
        elements.openButton.disabled = !socket.connected || !receivedState || Boolean(hostPending);
        const label = elements.openButton.querySelector('.lozenge-inner');
        if (hostPending === 'host:open') label.textContent = 'Opening…';
        else if (label.textContent.trim() !== 'Start Server') {
          label.innerHTML = 'Start Server <svg class="arrow-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6"/></svg>';
        }
      }
      return;
    }

    if (hasJoined) {
      elements.waitName.textContent = myTeamName;
      showScreen('wait');
      return;
    }
    showScreen('join');
    elements.input.disabled = joinPending;
    elements.joinButton.disabled = !latest.open || !socket.connected || !receivedState || joinPending;
    buttonLabel(elements.joinButton, joinPending ? 'Joining…' : latest.open ? 'Join Game' : 'Waiting for host…');
  }

  function renderLobby() {
    elements.teamCount.textContent = latest.connectedCount;
    elements.teamCountLabel.textContent = latest.connectedCount === 1 ? 'team connected' : 'teams connected';
    const enough = latest.connectedCount >= latest.minTeams;
    elements.startButton.disabled = !enough || Boolean(hostPending) || !socket.connected;
    buttonLabel(elements.startButton,
      hostPending === 'host:startGame' ? 'Starting…' : enough ? 'Start Game' : 'Waiting for Teams');
    elements.startAction.classList.toggle('ready', enough && !hostPending);
    elements.startHint.textContent = enough ? '' : latest.minTeams === 1
      ? 'Waiting for a team to join' : `At least ${latest.minTeams} teams needed`;
    elements.teamList.classList.toggle('two-columns', latest.teams.length > 6);

    if (!latest.teams.length) {
      rows.clear();
      if (!elements.teamList.querySelector('.team-empty')) {
        elements.teamList.innerHTML = `<li class="rail-wrap team-row team-empty">
          <div class="lozenge"><div class="lozenge-inner">
            Teams will appear here as they join
          </div></div></li>`;
      }
      return;
    }
    elements.teamList.querySelector('.team-empty')?.remove();
    const keys = new Set(latest.teams.map(team => team.name.toLowerCase()));
    for (const [key, row] of rows) {
      if (!keys.has(key)) {
        row.remove();
        rows.delete(key);
      }
    }
    latest.teams.forEach((team, index) => {
      const key = team.name.toLowerCase();
      let row = rows.get(key);
      if (!row) {
        row = document.createElement('li');
        row.className = 'rail-wrap team-row is-new';
        row.innerHTML = `<div class="lozenge">
          <span class="arrival-flash" aria-hidden="true"></span>
          <div class="lozenge-inner">
            <span class="team-number"></span>
            <span class="team-copy"><span class="team-name"></span><span class="team-status"></span></span>
            <span class="signal-bars" role="img"><i></i><i></i><i></i><i></i></span>
          </div></div>`;
        rows.set(key, row);
        const newRow = row;
        setTimeout(() => newRow.classList.remove('is-new'), 1250);
      }
      row.classList.toggle('offline', !team.connected);
      row.querySelector('.team-number').textContent = String(index + 1).padStart(2, '0');
      row.querySelector('.team-name').textContent = team.name;
      row.querySelector('.team-name').title = team.name;
      row.querySelector('.team-status').textContent = team.connected ? '' : 'reconnecting…';
      const bars = row.querySelector('.signal-bars');
      bars.setAttribute('aria-label', team.connected ? `Signal: ${team.signal} of 4 bars` : 'Disconnected');
      setBars(bars, team.connected ? team.signal : 0);
      if (elements.teamList.children[index] !== row) {
        elements.teamList.insertBefore(row, elements.teamList.children[index] || null);
      }
    });
  }

  function applyJoinInfo(info) {
    if (!info?.ok) return;
    joinInfo = info;
    // Both SVGs are generated by the local QR encoder, never from a team name.
    elements.qr.innerHTML = info.qrSvg;
    elements.gameQr.innerHTML = info.qrSvg;
    for (const link of [elements.url, elements.gameUrl]) {
      link.textContent = info.url;
      link.href = info.url;
    }
  }

  function clearNotifications() {
    notificationQueue.length = 0;
    for (const timer of notificationTimers) clearTimeout(timer);
    notificationTimers.clear();
    elements.notifications.replaceChildren();
  }

  function drainNotifications() {
    while (elements.notifications.children.length < 3 && notificationQueue.length) {
      const toast = notificationQueue.shift();
      elements.notifications.append(toast);
      const timer = setTimeout(() => {
        notificationTimers.delete(timer);
        toast.remove();
        drainNotifications();
      }, 2000);
      notificationTimers.add(timer);
    }
  }

  function queueNotification(toast) {
    notificationQueue.push(toast);
    drainNotifications();
  }

  function requestJoinInfo(force = false) {
    if (!isHost || !hostActive || !socket.connected || joinInfoPending || (joinInfo && !force)) return;
    joinInfoPending = true;
    const connection = socket.id;
    socket.timeout(7000).emit('host:joinInfo', (error, info) => {
      if (connection !== socket.id) return;
      joinInfoPending = false;
      if (error || !info?.ok) {
        elements.qr.textContent = info?.error || 'Join code unavailable. Reconnect or refresh to retry.';
        return;
      }
      applyJoinInfo(info);
    });
  }

  function actionApplied(action) {
    const phase = latest.phase;
    const q = latest.question?.number || 0;
    if (action.payload.gameId !== latest.gameId &&
        !['host:open', 'host:resume'].includes(action.event)) return false;
    if (action.event === 'host:open') return latest.open;
    if (action.event === 'host:resume' || action.event === 'host:startGame') return latest.gameStarted;
    if (action.event === 'host:introDone') return phase === 'demo' || q > 0;
    if (action.event === 'host:demoDone') return q > 0;
    if (action.event === 'host:showQuestion') return q > action.payload.q || (q === action.payload.q && phase !== 'ready');
    if (action.event === 'host:showAnswer') return q > action.payload.q || ['answer', 'winner', 'scoreboard'].includes(phase);
    if (action.event === 'host:videoDone') return q > action.payload.q || latest.videoDone;
    if (action.event === 'host:nextQuestion') return q > action.payload.q;
    if (action.event === 'host:announceWinner') return ['winner', 'scoreboard'].includes(phase);
    return action.event === 'host:celebrationDone' && phase === 'scoreboard';
  }

  function hostAction(event, extra = {}) {
    if (!isHost || !hostActive || !socket.connected) return;
    if (hostPending) {
      if (['host:introDone', 'host:demoDone', 'host:videoDone', 'host:celebrationDone'].includes(event)) {
        deferredHostAction = { event, extra, phase: latest.phase, gameId: latest.gameId };
      }
      return;
    }
    hostPending = event;
    const action = {
      event,
      payload: {
        gameId: latest.gameId, q: latest.question?.number || 0,
        actionId: `${deviceId}-${Date.now()}-${Math.random().toString(16).slice(2)}`, ...extra,
      },
    };
    pendingHostAction = action;
    elements.landingError.textContent = '';
    elements.hostError.textContent = '';
    gameplay.setError('');
    render();
    function send(retry = false) {
      socket.timeout(7000).emit(event, action.payload, async (error, result) => {
        if (pendingHostAction !== action) return;
        if (error && !retry && socket.connected && hostActive && !actionApplied(action)) return send(true);
        if (error) await refreshState();
        if (pendingHostAction !== action) return;
        hostPending = '';
        pendingHostAction = null;
        if ((error || !result?.ok) && !actionApplied(action)) {
          failedHostAction = action;
          const message = result?.error || 'The request failed. Please try again.';
          if (latest.gameStarted) gameplay.setError(message);
          else {
            const target = ['host:open', 'host:resume'].includes(event) ? elements.landingError : elements.hostError;
            target.textContent = message;
          }
        }
        render();
        const deferred = deferredHostAction;
        deferredHostAction = null;
        if (deferred && deferred.phase === latest.phase && deferred.gameId === latest.gameId) {
          hostAction(deferred.event, deferred.extra);
        }
      });
    }
    send();
  }

  function join(name, automatic = false) {
    if (isHost || !socket.connected || !latest.open || joinPending) return;
    elements.joinError.textContent = '';
    elements.input.removeAttribute('aria-invalid');
    if (!name.trim()) {
      elements.joinError.textContent = 'Enter a team name.';
      elements.input.setAttribute('aria-invalid', 'true');
      elements.input.focus();
      return;
    }
    joinPending = true;
    const attempt = ++joinAttempt;
    render();
    socket.timeout(7000).emit('team:join', { name, deviceId }, (error, result) => {
      if (attempt !== joinAttempt) return;
      joinPending = false;
      if (!error && result?.ok) {
        hasJoined = true;
        needsRejoin = false;
        myTeamName = result.name;
        elements.input.value = result.name;
        superseded = false;
        saveIdentity(result.name);
        elements.input.blur();
        render();
        sendSignal();
        return;
      }
      hasJoined = false;
      if (error && automatic) {
        needsRejoin = true;
      } else if (automatic && !latest.open) {
        needsRejoin = true;
      } else {
        needsRejoin = false;
        elements.joinError.textContent = result?.error || 'The studio is taking a moment. Please try again.';
        elements.input.setAttribute('aria-invalid', 'true');
      }
      render();
    });
  }

  function attemptRejoin() {
    if (!isHost && !superseded && needsRejoin && myTeamName && storedGameId === latest.gameId &&
        latest.open && !joinPending) join(myTeamName, true);
  }

  function sendSignal() {
    if (isHost || !hasJoined || !socket.connected || !currentBars || currentBars === sentBars) return;
    sentBars = currentBars;
    socket.emit('team:signal', { bars: currentBars });
  }

  function updateSignal(bars, label) {
    currentBars = bars;
    setBars(elements.signal.querySelector('.signal-bars'), bars);
    elements.signal.classList.toggle('good', bars === 4);
    elements.signal.classList.toggle('ok', bars === 2 || bars === 3);
    elements.signal.classList.toggle('weak', bars <= 1);
    elements.signalLabel.textContent = label;
    sendSignal();
  }

  function measureSignal() {
    if (isHost || !socket.connected || signalPending) return;
    signalPending = true;
    const start = performance.now();
    const connection = socket.id;
    socket.timeout(1800).emit('ping:check', error => {
      if (connection !== socket.id) return;
      signalPending = false;
      if (error) return updateSignal(1, 'Weak · slow response');
      const rtt = Math.round(performance.now() - start);
      const bars = rtt < 80 ? 4 : rtt < 150 ? 3 : rtt < 300 ? 2 : 1;
      const label = ['Offline', 'Weak', 'Fair', 'Good', 'Excellent'][bars];
      updateSignal(bars, `${label} · ${rtt}ms`);
    });
  }

  function saveIdentity(name) {
    storedGameId = latest.gameId;
    writeStorage('localStorage', 'kbc.deviceId', deviceId);
    writeStorage('localStorage', 'kbc.teamName', name);
    writeStorage('localStorage', 'kbc.lastName', name);
    writeStorage('localStorage', 'kbc.gameId', storedGameId);
  }

  function acceptState(state) {
    latest = state;
    receivedState = true;
    if (isHost) {
      hostActive = state.hostActive === true;
      hostSuperseded = !hostActive;
      if (!hostActive) {
        hostPending = '';
        pendingHostAction = null;
        deferredHostAction = null;
      }
      if (failedHostAction && actionApplied(failedHostAction)) {
        failedHostAction = null;
        gameplay.setError('');
        elements.hostError.textContent = '';
        elements.landingError.textContent = '';
      }
    } else {
      hasJoined = Boolean(state.you);
      if (state.you) {
        myTeamName = state.you.name;
        elements.input.value = myTeamName;
        needsRejoin = false;
        superseded = false;
        saveIdentity(myTeamName);
        sendSignal();
      } else {
        needsRejoin = !superseded && Boolean(myTeamName) && storedGameId === state.gameId;
      }
    }
    render();
    attemptRejoin();
  }

  function refreshState() {
    if (!socket.connected) return Promise.resolve();
    if (refreshPending) return refreshPending;
    const connection = socket.id;
    refreshPending = new Promise(resolve => {
      socket.timeout(2500).emit('state:get', (error, result) => {
        refreshPending = false;
        if (connection === socket.id) {
          if (!error && result?.ok) acceptState(result.state);
          else if (!superseded) {
            socket.disconnect();
            socket.connect();
          }
        }
        resolve();
      });
    });
    return refreshPending;
  }

  function recoverConnection() {
    if (document.visibilityState !== 'visible' || superseded) return;
    if (!socket.connected) {
      if (!socket.active) socket.connect();
    } else {
      refreshState();
      measureSignal();
    }
    updateWakeLock();
  }

  function updateWakeLock() {
    if (!isHost || !('wakeLock' in navigator)) return;
    const wanted = hostActive && socket.connected && latest.gameStarted && document.visibilityState === 'visible';
    if (!wanted) {
      const previous = wakeLock;
      wakeLock = null;
      previous?.release().catch(() => {});
    } else if (!wakeLock && !wakePending) {
      wakePending = true;
      navigator.wakeLock.request('screen').then(lock => {
        wakeLock = lock;
        lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
        if (!hostActive || !socket.connected) {
          wakeLock = null;
          lock.release().catch(() => {});
        }
      }).catch(() => {}).finally(() => { wakePending = false; });
    }
  }

  elements.openButton.addEventListener('click', () => {
    if (latest.resumeAvailable && !window.confirm('Discard the saved game and open a new room?')) return;
    hostAction('host:open', { discard: Boolean(latest.resumeAvailable) });
  });
  elements.resumeButton.addEventListener('click', () => hostAction('host:resume'));
  elements.claimHost.addEventListener('click', () => {
    if (socket.connected) socket.emit('host:claim', () => {});
  });
  elements.startButton.addEventListener('click', () => hostAction('host:startGame'));
  elements.form.addEventListener('submit', event => {
    event.preventDefault();
    join(elements.input.value);
  });
  elements.input.addEventListener('input', () => {
    elements.joinError.textContent = '';
    elements.input.removeAttribute('aria-invalid');
  });
  socket.on('connect', () => {
    receivedState = false;
    sentBars = null;
    signalPending = false;
    hostPending = '';
    pendingHostAction = null;
    deferredHostAction = null;
    hostActive = false;
    joinInfoPending = false;
    joinInfo = null;
    needsRejoin = !superseded && Boolean(myTeamName);
    elements.overlay.hidden = true;
    measureSignal();
    render();
  });
  socket.on('state', acceptState);
  socket.on('team:replaced', () => {
    superseded = true;
    hasJoined = false;
    needsRejoin = false;
    joinAttempt++;
    joinPending = false;
    gameplay.leave();
    elements.joinError.textContent = 'This team is open in another tab.';
    render();
  });
  socket.on('host:joinInfoChanged', applyJoinInfo);
  socket.on('host:notification', ({ name, kind }) => {
    if (!isHost || !hostActive || !latest.gameStarted ||
        !['intro', 'demo', 'ready', 'asking', 'timeup', 'answer'].includes(latest.phase)) return;
    const toast = document.createElement('div');
    toast.className = 'connectivity-toast';
    toast.textContent = `${name} – ${kind === 'disconnected' ? 'disconnected' : 'connectivity is low'}`;
    queueNotification(toast);
  });
  socket.on('host:lifeline', ({ name, kind }) => {
    if (!isHost || !hostActive || !latest.gameStarted) return;
    const lifeline = LIFELINES.find(item => item.kind === kind);
    if (!lifeline) return;
    const toast = document.createElement('div');
    toast.className = 'connectivity-toast lifeline-toast';
    const icon = document.createElement('span');
    icon.className = 'lifeline-toast-icon';
    icon.innerHTML = lifeline.icon;
    const message = document.createElement('span');
    message.textContent = `${name} used ${lifeline.name}`;
    toast.append(icon, message);
    queueNotification(toast);
  });
  socket.on('disconnect', () => {
    gameplay.leave();
    joinAttempt++;
    joinPending = false;
    hostPending = '';
    pendingHostAction = null;
    deferredHostAction = null;
    hostActive = false;
    receivedState = false;
    signalPending = false;
    needsRejoin = !superseded && Boolean(myTeamName);
    elements.gameJoinOverlay.hidden = true;
    clearNotifications();
    updateSignal(0, 'Disconnected');
    elements.overlay.hidden = false;
    render();
  });
  socket.on('connect_error', () => { elements.overlay.hidden = false; });
  socket.io.on('reconnect_attempt', () => { elements.overlay.hidden = false; });
  document.addEventListener('visibilitychange', recoverConnection);
  window.addEventListener('online', recoverConnection);
  window.addEventListener('pageshow', recoverConnection);
  window.addEventListener('beforeunload', event => {
    if (isHost && hostActive && latest.gameStarted && latest.phase !== 'scoreboard') {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  document.addEventListener('keydown', event => {
    if (!isHost || !hostActive) return;
    if (event.key === 'Escape' && !elements.gameJoinOverlay.hidden) {
      elements.gameJoinOverlay.hidden = true;
      return;
    }
    if (latest.gameStarted && event.key.toLowerCase() === 'q' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      elements.gameJoinOverlay.hidden = !elements.gameJoinOverlay.hidden;
      if (!elements.gameJoinOverlay.hidden) requestJoinInfo(true);
    }
  });
  setInterval(measureSignal, 2000);
  render();
  socket.connect();
}

function setBars(container, bars) {
  container.querySelectorAll('i').forEach((bar, index) => bar.classList.toggle('on', index < bars));
}

function readStorage(storage, key) {
  try { return window[storage].getItem(key); } catch { return null; }
}

function writeStorage(storage, key, value) {
  try { window[storage].setItem(key, value); } catch { /* Joining still works with storage disabled. */ }
}

function getDeviceId() {
  const existing = readStorage('localStorage', 'kbc.deviceId') || readStorage('sessionStorage', 'kbc.deviceId');
  if (existing) writeStorage('localStorage', 'kbc.deviceId', existing);
  if (existing) return existing;
  const random = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16)).join('-');
  const id = `team-${random}`;
  writeStorage('localStorage', 'kbc.deviceId', id);
  return id;
}
