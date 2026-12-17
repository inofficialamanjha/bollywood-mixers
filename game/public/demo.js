const DOUBLE_PRESS_MS = 400;
const SEEK_SECONDS = 10;

function stamp(seconds) {
  const whole = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function createDemoPlayer({ socket, hostAction }) {
  const el = id => document.getElementById(id);
  const screen = el('screen-demo');
  const video = el('demoVideo');
  const track = el('demoTrack');
  const seek = el('demoSeek');
  const caption = el('demoCaption');
  let state = null;
  let pending = '';
  let runKey = '';
  let chapters = [];
  let captionsOn = true;
  let dragging = false;
  let lastPress = null;
  let hideTimer;
  let rippleTimer;
  let fetchController;
  let restorePosition = 0;
  let restoring = false;

  function storageKey() {
    return `kbc.demo.${state.gameId}`;
  }

  function savePosition() {
    if (!state || restoring || !Number.isFinite(video.currentTime)) return;
    try {
      localStorage.setItem(storageKey(), JSON.stringify({
        runId: state.demoRunId, position: video.currentTime,
      }));
    } catch { /* Playback also works when browser storage is unavailable. */ }
  }

  function showControls() {
    if (!state) return;
    screen.classList.remove('controls-hidden');
    clearTimeout(hideTimer);
    if (!video.paused && !dragging) {
      hideTimer = setTimeout(() => {
        if (state && !video.paused && !dragging) screen.classList.add('controls-hidden');
      }, 3000);
    }
  }

  function chapterAt(time) {
    return chapters.findLast(chapter => chapter.start <= time) || chapters[0];
  }

  function updateCaption() {
    const text = Array.from(track.track.activeCues || [], cue => cue.text).join('\n');
    caption.textContent = text;
    caption.hidden = !state || !captionsOn || !text;
  }

  function update() {
    if (!state) return;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const time = video.currentTime || 0;
    seek.max = duration || 1;
    seek.disabled = !duration;
    if (!dragging) seek.value = time;
    seek.style.setProperty('--progress', `${duration ? time / duration * 100 : 0}%`);
    seek.setAttribute('aria-valuetext', `${stamp(time)} of ${stamp(duration)} · ${chapterAt(time)?.title || ''}`);
    el('demoTime').textContent = `${stamp(time)} / ${stamp(duration)}`;
    el('demoChapter').textContent = chapterAt(time)?.title || 'Walkthrough';
    const unavailable = !socket.connected || Boolean(pending);
    el('demoPauseBtn').disabled = unavailable || video.paused || video.ended;
    el('demoPlayBtn').disabled = unavailable || (!video.paused && !video.ended);
    el('demoDoneBtn').disabled = unavailable;
    const muted = video.muted || video.volume === 0;
    el('demoMuteBtn').textContent = muted ? 'Muted' : 'Sound on';
    el('demoMuteBtn').setAttribute('aria-pressed', String(muted));
    el('demoMuteBtn').setAttribute('aria-label', muted ? 'Unmute (M)' : 'Mute (M)');
    el('demoVolume').value = video.volume;
    el('demoCaptionsBtn').setAttribute('aria-pressed', String(captionsOn));
    updateCaption();
  }

  function tooltip(time) {
    const chapter = chapterAt(time);
    const output = el('demoSeekTitle');
    output.hidden = !chapter;
    output.textContent = chapter ? `${chapter.title} · ${stamp(time)}` : '';
    const duration = Number.isFinite(video.duration) ? video.duration : 1;
    output.style.left = `${Math.max(7, Math.min(93, time / duration * 100))}%`;
  }

  function seekTo(time, ripple = 0) {
    if (!state || !Number.isFinite(video.duration)) return;
    video.currentTime = Math.max(0, Math.min(video.duration, time));
    savePosition();
    update();
    showControls();
    if (!ripple) return;
    const feedback = el('demoRipple');
    clearTimeout(rippleTimer);
    feedback.textContent = ripple < 0 ? '« 10 s' : '10 s »';
    feedback.dataset.direction = ripple < 0 ? 'back' : 'forward';
    feedback.hidden = false;
    feedback.classList.remove('rippling');
    void feedback.offsetWidth;
    feedback.classList.add('rippling');
    rippleTimer = setTimeout(() => { feedback.hidden = true; }, 850);
  }

  function play() {
    if (!state) return;
    el('demoError').textContent = '';
    video.play().catch(error => {
      if (!state || error.name === 'AbortError') return;
      el('demoError').textContent = 'Select Computer Ji Aage Badhe to play, or Khel Ka Aarambh to begin.';
      showControls();
      update();
    });
  }

  function finish() {
    if (!state || !socket.connected) return;
    video.pause();
    hostAction('host:demoDone');
  }

  function render(next, hostPending) {
    pending = hostPending;
    const key = `${next.gameId}:${next.demoRunId}`;
    if (runKey === key) {
      state = next;
      update();
      return;
    }
    stop();
    state = next;
    runKey = key;
    chapters = [];
    captionsOn = true;
    restorePosition = 0;
    restoring = true;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey()));
      // A server restart/Resume has a new run ID; only a host refresh resumes position.
      if (saved?.runId === next.demoRunId && Number.isFinite(saved.position)) {
        restorePosition = Math.max(0, saved.position);
      }
    } catch { /* A missing/corrupt position simply starts the walkthrough. */ }
    el('demoTicks').replaceChildren();
    el('demoError').textContent = '';
    el('demoRipple').hidden = true;
    video.muted = false;
    video.volume = 1;
    track.src = '/media/demo-captions';
    track.track.mode = 'hidden';
    video.src = '/media/demo';
    fetchController = new AbortController();
    fetch('/media/demo-chapters', { signal: fetchController.signal })
      .then(response => {
        if (!response.ok) throw new Error('Missing chapters');
        return response.json();
      })
      .then(data => {
        if (runKey !== key) return;
        const duration = Number(data.duration);
        chapters = (Array.isArray(data.chapters) ? data.chapters : [])
          .filter(chapter => typeof chapter.id === 'string' && typeof chapter.title === 'string' &&
            Number.isFinite(chapter.start) && chapter.start >= 0 && chapter.start < duration)
          .sort((a, b) => a.start - b.start);
        el('demoTicks').replaceChildren(...chapters.map(chapter => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'demo-chapter-tick';
          button.style.left = `${chapter.start / duration * 100}%`;
          button.title = chapter.title;
          button.setAttribute('aria-label', `${chapter.title} · ${stamp(chapter.start)}`);
          button.addEventListener('pointerenter', () => tooltip(chapter.start));
          button.addEventListener('pointerleave', () => {
            if (!dragging) el('demoSeekTitle').hidden = true;
          });
          button.addEventListener('focus', () => { tooltip(chapter.start); showControls(); });
          button.addEventListener('blur', () => { if (!dragging) el('demoSeekTitle').hidden = true; });
          button.addEventListener('click', () => { button.blur(); seekTo(chapter.start); });
          return button;
        }));
        update();
      })
      .catch(error => {
        if (runKey === key && error.name !== 'AbortError') {
          el('demoError').textContent = 'Chapter markers unavailable. The slider and walkthrough still work.';
        }
      });
    update();
    showControls();
    play();
  }

  function stop() {
    if (!state) return;
    savePosition();
    state = null;
    runKey = '';
    restoring = false;
    dragging = false;
    lastPress = null;
    clearTimeout(hideTimer);
    clearTimeout(rippleTimer);
    fetchController?.abort();
    video.pause();
    video.removeAttribute('src');
    track.removeAttribute('src');
    video.load();
    caption.hidden = true;
    el('demoSeekTitle').hidden = true;
  }

  for (const [id, handler] of [
    ['demoPauseBtn', () => video.pause()], ['demoPlayBtn', play], ['demoDoneBtn', finish],
    ['demoCaptionsBtn', () => { captionsOn = !captionsOn; update(); }],
    ['demoMuteBtn', () => { video.muted = !(video.muted || video.volume === 0); if (!video.volume) video.volume = 1; update(); }],
  ]) {
    el(id).addEventListener('click', () => {
      el(id).blur();
      if (!state) return;
      handler();
      update();
      showControls();
    });
  }
  el('demoVolume').addEventListener('input', event => {
    video.volume = Number(event.target.value);
    video.muted = false;
    update();
    showControls();
  });
  seek.addEventListener('input', () => {
    seekTo(Number(seek.value));
    tooltip(Number(seek.value));
  });
  seek.addEventListener('pointerdown', () => { dragging = true; showControls(); });
  function endDrag() {
    if (!dragging) return;
    dragging = false;
    el('demoSeekTitle').hidden = true;
    showControls();
  }
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  seek.addEventListener('blur', endDrag);
  seek.addEventListener('pointermove', event => {
    const bounds = seek.getBoundingClientRect();
    tooltip(dragging ? Number(seek.value)
      : Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * (video.duration || 0));
  });
  seek.addEventListener('pointerleave', () => { if (!dragging) el('demoSeekTitle').hidden = true; });
  video.addEventListener('loadedmetadata', () => {
    if (!state) return;
    video.currentTime = Math.min(restorePosition, Math.max(0, video.duration - .1));
    restoring = false;
    update();
  });
  track.addEventListener('load', () => { track.track.mode = 'hidden'; updateCaption(); });
  track.track.addEventListener('cuechange', updateCaption);
  video.addEventListener('timeupdate', () => { update(); savePosition(); });
  video.addEventListener('seeked', update);
  video.addEventListener('volumechange', update);
  video.addEventListener('play', () => { update(); showControls(); });
  video.addEventListener('pause', () => { update(); savePosition(); showControls(); });
  video.addEventListener('ended', finish);
  video.addEventListener('error', () => {
    if (!state || !video.hasAttribute('src')) return;
    restoring = false;
    el('demoError').textContent = 'The walkthrough could not load. Select Khel Ka Aarambh to begin.';
    showControls();
  });
  screen.addEventListener('pointermove', showControls);
  screen.addEventListener('pointerdown', showControls);
  document.addEventListener('keydown', event => {
    if (!state || screen.hidden || !el('gameJoinOverlay').hidden ||
        event.ctrlKey || event.metaKey || event.altKey) return;
    showControls();
    const direction = ['ArrowLeft', 'PageUp'].includes(event.key) ? -1
      : ['ArrowRight', 'PageDown'].includes(event.key) ? 1 : 0;
    if (direction) {
      event.preventDefault();
      if (event.repeat) return;
      const now = performance.now();
      if (lastPress?.direction === direction && now - lastPress.at <= DOUBLE_PRESS_MS) {
        lastPress = null;
        seekTo(video.currentTime + direction * SEEK_SECONDS, direction);
      } else lastPress = { direction, at: now };
      return;
    }
    if (event.key === ' ' || event.code === 'Space') {
      event.preventDefault();
      if (!event.repeat) video.paused ? play() : video.pause();
    } else if (event.key.toLowerCase() === 'c' && !event.repeat) {
      event.preventDefault();
      captionsOn = !captionsOn;
      update();
    } else if (event.key.toLowerCase() === 'm' && !event.repeat) {
      event.preventDefault();
      video.muted = !video.muted;
      update();
    }
  });
  return { render, stop, setError(message) { el('demoError').textContent = message; } };
}
