import { createEmblem } from './emblem.js';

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
    startedName: byId('startedTeamName'),
    startedTeams: byId('startedTeamList'),
  };
  const screens = new Map(Array.from(document.querySelectorAll('.screen'), screen => [screen.id, screen]));
  const rows = new Map();
  let latest = { open: false, gameStarted: false, teams: [], connectedCount: 0, minTeams: 2 };
  let currentScreen = '';
  let receivedState = false;
  let hasJoined = false;
  let myTeamName = readStorage('sessionStorage', 'kbc.teamName') || '';
  let needsRejoin = Boolean(myTeamName);
  let joinPending = false;
  let joinAttempt = 0;
  let hostPending = '';
  let joinInfoPending = false;
  let joinInfo = null;
  let startedSignature = '';
  let currentBars = 0;
  let sentBars = null;
  let signalPending = false;
  const deviceId = getDeviceId();
  elements.input.value = myTeamName || readStorage('localStorage', 'kbc.lastName') || '';
  elements.signal.hidden = isHost;

  if (typeof window.io !== 'function') {
    elements.overlay.hidden = false;
    return;
  }
  const socket = window.io({ autoConnect: false });

  function showScreen(name) {
    if (name === currentScreen) return;
    currentScreen = name;
    for (const [id, screen] of screens) screen.hidden = id !== `screen-${name}`;
    document.body.dataset.screen = name;
  }

  function buttonLabel(button, text) {
    button.querySelector('.lozenge-inner').textContent = text;
  }

  function render() {
    if (isHost) {
      if (latest.gameStarted) {
        showScreen('host-started');
        renderStartedTeams();
      } else if (latest.open) {
        showScreen('lobby');
        renderLobby();
        requestJoinInfo();
      } else {
        showScreen('landing');
        elements.openButton.disabled = !socket.connected || !receivedState || Boolean(hostPending);
        const label = elements.openButton.querySelector('.lozenge-inner');
        if (hostPending) label.textContent = 'Opening…';
        else if (label.textContent.trim() !== 'Start Server') {
          label.innerHTML = 'Start Server <svg class="arrow-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6"/></svg>';
        }
      }
      return;
    }

    if (hasJoined) {
      elements.waitName.textContent = myTeamName;
      elements.startedName.textContent = myTeamName;
      showScreen(latest.gameStarted ? 'phone-started' : 'wait');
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
    elements.startHint.textContent = enough ? '' : `At least ${latest.minTeams} teams needed`;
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

  function renderStartedTeams() {
    const signature = JSON.stringify(latest.teams.map(({ name, connected }) => ({ name, connected })));
    if (signature === startedSignature) return;
    startedSignature = signature;
    elements.startedTeams.replaceChildren(...latest.teams.map(team => {
      const item = document.createElement('li');
      item.className = `rail-wrap${team.connected ? '' : ' offline'}`;
      const lozenge = document.createElement('div');
      lozenge.className = 'lozenge';
      const name = document.createElement('span');
      name.className = 'lozenge-inner';
      name.textContent = team.name;
      lozenge.append(name);
      item.append(lozenge);
      return item;
    }));
  }

  function requestJoinInfo() {
    if (!isHost || !socket.connected || joinInfoPending || joinInfo) return;
    joinInfoPending = true;
    const connection = socket.id;
    socket.timeout(7000).emit('host:joinInfo', (error, info) => {
      if (connection !== socket.id) return;
      joinInfoPending = false;
      if (error || !info?.ok) {
        elements.qr.textContent = info?.error || 'Join code unavailable. Reconnect or refresh to retry.';
        return;
      }
      joinInfo = info;
      // This SVG is generated by the local server's QR encoder, never from a team name.
      elements.qr.innerHTML = info.qrSvg;
      elements.url.textContent = info.url;
      elements.url.href = info.url;
    });
  }

  function hostAction(event) {
    if (!isHost || !socket.connected || hostPending) return;
    hostPending = event;
    elements.landingError.textContent = '';
    elements.hostError.textContent = '';
    const connection = socket.id;
    render();
    socket.timeout(7000).emit(event, (error, result) => {
      if (connection !== socket.id) return;
      hostPending = '';
      if (error || !result?.ok) {
        const target = event === 'host:open' ? elements.landingError : elements.hostError;
        target.textContent = result?.error || 'The studio is taking a moment. Please try again.';
      }
      render();
    });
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
        writeStorage('sessionStorage', 'kbc.teamName', result.name);
        writeStorage('localStorage', 'kbc.lastName', result.name);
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
        myTeamName = '';
        writeStorage('sessionStorage', 'kbc.teamName', '');
        elements.joinError.textContent = result?.error || 'The studio is taking a moment. Please try again.';
        elements.input.setAttribute('aria-invalid', 'true');
      }
      render();
    });
  }

  function attemptRejoin() {
    if (!isHost && needsRejoin && myTeamName && latest.open && !joinPending) join(myTeamName, true);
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

  elements.openButton.addEventListener('click', () => hostAction('host:open'));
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
    joinInfoPending = false;
    joinInfo = null;
    needsRejoin = Boolean(myTeamName);
    elements.overlay.hidden = true;
    measureSignal();
    render();
  });
  socket.on('state', state => {
    latest = state;
    receivedState = true;
    if (!latest.open && !isHost) {
      hasJoined = false;
      needsRejoin = Boolean(myTeamName);
    }
    render();
    attemptRejoin();
  });
  socket.on('disconnect', () => {
    joinAttempt++;
    joinPending = false;
    hostPending = '';
    receivedState = false;
    signalPending = false;
    needsRejoin = Boolean(myTeamName);
    updateSignal(0, 'Disconnected');
    elements.overlay.hidden = false;
    render();
  });
  socket.on('connect_error', () => { elements.overlay.hidden = false; });
  socket.io.on('reconnect_attempt', () => { elements.overlay.hidden = false; });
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
  const existing = readStorage('sessionStorage', 'kbc.deviceId');
  if (existing) return existing;
  const random = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16)).join('-');
  const id = `team-${random}`;
  writeStorage('sessionStorage', 'kbc.deviceId', id);
  return id;
}
