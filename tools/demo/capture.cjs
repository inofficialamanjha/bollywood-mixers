'use strict';

const fs = require('node:fs/promises');
const files = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(__dirname, 'out');
const { createServer } = require(path.join(ROOT, 'game', 'server'));
const { LADDER } = require(path.join(ROOT, 'game', 'questions'));

function normalizedTitle(value) {
  return String(value).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function assertNoSpoilers(mock, choices) {
  if (!mock || typeof mock.title !== 'string' || !Array.isArray(mock.options) || mock.options.length !== 4 ||
      !mock.options.every(value => typeof value === 'string' && value.trim()) ||
      !Array.isArray(mock.lines) || !mock.lines.length || !mock.lines.every(value => typeof value === 'string') ||
      !Number.isInteger(mock.answer) || mock.answer < 0 || mock.answer > 3 ||
      !Number.isInteger(mock.keep) || mock.keep < 0 || mock.keep > 3 || mock.answer === mock.keep ||
      typeof mock.expert !== 'string' || !mock.expert.trim()) throw new Error('Invalid mock question');
  if (!Array.isArray(choices?.songs) || !choices.songs.length) {
    throw new Error('Cannot verify spoiler safety: production choices are unavailable');
  }
  const forbidden = new Set(choices.songs.flatMap(song =>
    [song.title, ...(song.options || []).map(option => option?.[0])])
    .filter(value => typeof value === 'string').map(normalizedTitle));
  if ([mock.title, ...mock.options].some(value => forbidden.has(normalizedTitle(value)))) {
    throw new Error('Spoiler safety check failed: replace the conflicting mock title/option before capture.');
  }
}

function mockQuestionData(mock) {
  const choices = JSON.parse(files.readFileSync(path.join(ROOT, 'media', 'Karaoke', 'kbc-options.json'), 'utf8'));
  assertNoSpoilers(mock, choices);
  return {
    pool: LADDER.map((_amount, index) => ({
      id: `${mock.id}-${index + 1}`, title: mock.title, clipNo: index + 1,
      clip: 'demo-practice-only-no-video.mp4',
      lines: mock.lines.map(en => ({ en })), options: [...mock.options],
      answer: mock.answer, keep: mock.keep, expert: mock.expert,
    })),
  };
}

async function startStudio({
  playDemo = false, saved, autoResume = Boolean(saved), port = Number(process.env.KBC_DEMO_PORT || 3104),
} = {}) {
  if (!Number.isInteger(port) || port < 3100 || port > 65000) throw new RangeError('Demo ports must be >= 3100');
  const script = JSON.parse(await fs.readFile(path.join(__dirname, 'demo-script.json'), 'utf8'));
  const questionData = mockQuestionData(script.mockQuestion);
  await fs.mkdir(OUT, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(OUT, 'capture-data-'));
  const previous = process.env.KBC_DATA_DIR;
  process.env.KBC_DATA_DIR = dataDir;
  let studio;
  try {
    if (saved) await fs.writeFile(path.join(dataDir, 'game.json'), JSON.stringify(saved));
    for (let candidate = port; candidate < port + 100; candidate++) {
      studio = createServer({
        port: candidate, dataDir, questionData, shuffle: songs => songs, autoResume,
        demoDir: playDemo ? path.join(ROOT, 'game', 'assets') : path.join(dataDir, 'no-demo'),
      });
      try {
        await studio.listen();
        return {
          studio, dataDir, port: candidate, base: `http://localhost:${candidate}`,
          phoneBase: `http://team.localhost:${candidate}`,
          async close() {
            await studio.close();
            await fs.rm(dataDir, { recursive: true, force: true });
            if (previous === undefined) delete process.env.KBC_DATA_DIR;
            else process.env.KBC_DATA_DIR = previous;
          },
        };
      } catch (error) {
        await studio.close();
        if (error.code !== 'EADDRINUSE') throw error;
      }
    }
    throw new Error('No spare demo port >= 3100');
  } catch (error) {
    await studio?.close();
    await fs.rm(dataDir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.KBC_DATA_DIR;
    else process.env.KBC_DATA_DIR = previous;
    throw error;
  }
}

function instrumentBrowser() {
  let wrapped;
  window.__outgoing = [];
  Object.defineProperty(window, 'io', {
    configurable: true, get: () => wrapped,
    set(real) {
      wrapped = (...args) => {
        const socket = real(...args);
        window.__socket = socket;
        socket.on('state', state => { window.__state = state; });
        socket.onAnyOutgoing(event => window.__outgoing.push(event));
        return socket;
      };
      Object.assign(wrapped, real);
    },
  });
}

async function action(page, event, extra = {}) {
  const result = await page.evaluate(({ event, extra }) => new Promise((resolve, reject) => {
    window.__socket.timeout(5000).emit(event, {
      gameId: window.__state.gameId, q: window.__state.question?.number || 0,
      actionId: crypto.randomUUID(), ...extra,
    }, (error, value) => error ? reject(new Error(error.message)) : resolve(value));
  }), { event, extra });
  assert.equal(result?.ok, true, `${event}: ${result?.error || 'No acknowledgement'}`);
  return result;
}

const COPY = {
  'tv-poster': ['Welcome to the studio', 'KBC · Bollywood Edition'],
  'tv-lobby': ['Five teams. One big screen.', 'Each team plays from its own phone.'],
  'tv-ladder': ['19 questions · ₹1,000 to ₹7 Crore', 'Recognise the song behind the English lines.'],
  'tv-question': ['English lines. Bollywood songs.', 'Read the clues, then name the original song.'],
  'tv-question-options': ['Four options. One right answer.', 'This is a practice question, not a game song.'],
  'phone-question-portrait': ['Your phone · portrait', 'Clock above · options stacked · lifelines below'],
  'phone-question-landscape': ['Your phone · landscape', 'Two-by-two options · lifelines beside them'],
  'phone-clock-network': ['Keep an eye on these', 'The clock keeps running. Network bars show your connection.'],
  'tv-connectivity-toast': ['Computer Ji stays in the loop', 'A weak connection is announced on the big screen.'],
  'phone-highlight': ['One tap selects. It does not lock.', 'Tap the same option twice, quickly, to lock.'],
  'phone-locked': ['Orange means locked', 'A locked answer cannot be changed without Double Dip.'],
  'tv-clock-running': ['30 seconds to lock', 'The clock starts when Computer Ji shows the question.'],
  'phone-timeup': ['Time is up', 'The KBC logo replaces the clock. No more locks.'],
  'tv-answer': ['Computer Ji reveals the answer', 'The correct option turns green.'],
  'phone-result-wrong': ['Green is correct. Red is your wrong lock.', 'Your result clearly says what happened.'],
  'phone-result-correct': ['Your result, on your phone', 'Correct · wrong · no lock · and the points earned'],
  'tv-play-video': ['Then comes the real song', 'Computer Ji plays the original clip with English captions.'],
  'tv-next-question': ['Sing along. Then get ready.', 'Computer Ji Aagla Prashn opens the next round.'],
  'phone-round-results': ['Between questions · Round Results', 'Response time · round points · totals · lifelines left'],
  'phone-scoreboard': ['The trophy opens the live scoreboard', 'Ranked by total score, then total time.'],
  'phone-lifeline-pane': ['Five lifelines for the whole game', 'Double-tap to use · one per question · the clock never stops'],
  'phone-poll': ['Audience Poll', 'A 5-second snapshot of other teams’ locked choices.'],
  'phone-5050': ['50:50', 'Two wrong options disappear. Two remain.'],
  'phone-expert': ['Expert Advice', 'A private hint replaces your lifeline icons.'],
  'phone-pass': ['Pass · +3 points', 'Leave the question and its 3–2–1 race. Before or after a lock.'],
  'phone-double-dip': ['Double Dip', 'Two different locks. Either can be correct.'],
  'tv-lifeline-toast': ['Only your team sees the result', 'Computer Ji announces only the team and the lifeline.'],
  'phone-scoreboard-used': ['Used means used', 'A red cross marks a lifeline spent earlier in the game.'],
  'phone-rejoin': ['Same link. Same team.', 'Your points, locks and lifelines come back with you.'],
  'phone-join': ['A replacement phone can rejoin', 'Use the same team name, once the old phone is offline.'],
  'tv-winner': ['After question 19 · the winner', 'The ₹7 Crore celebration belongs to the winning team.'],
  'tv-final-scoreboard': ['The final scoreboard', 'Every team’s points and total time, together.'],
  'tv-total-time': ['Tied on points? Total time decides.', 'Every question counts. Faster is better.'],
};

function html(value) {
  return String(value).replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

async function main() {
  const { chromium } = require('playwright-core');
  const script = JSON.parse(await fs.readFile(path.join(__dirname, 'demo-script.json'), 'utf8'));
  // Fail closed before launching a server or browser; even a decoy option can be a spoiler.
  mockQuestionData(script.mockQuestion);
  await fs.mkdir(path.join(OUT, 'raw'), { recursive: true });
  await fs.mkdir(path.join(OUT, 'scenes'), { recursive: true });
  const browserWork = await fs.mkdtemp(path.join(OUT, 'edge-work-'));
  const previousTemp = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  process.env.TEMP = browserWork;
  process.env.TMP = browserWork;
  let fixture;
  let browser;
  const contexts = [];
  const captures = {};
  const failures = [];
  const noClips = [];
  let winnerTie = '';
  try {
    fixture = await startStudio();
    browser = await chromium.launch({
      channel: 'msedge', headless: true,
      args: ['--autoplay-policy=no-user-gesture-required', '--no-proxy-server',
        '--host-resolver-rules=MAP team.localhost 127.0.0.1'],
    });
    async function page(mobile = false) {
      const context = await browser.newContext({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 },
        deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile,
      });
      contexts.push(context);
      await context.addInitScript(instrumentBrowser);
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.pathname.startsWith('/media/reveal/')) {
          noClips.push(url.pathname);
          return route.abort();
        }
        if (['http:', 'https:'].includes(url.protocol) &&
            !['localhost', 'team.localhost'].includes(url.hostname)) {
          failures.push('Unexpected nonlocal request');
          return route.abort();
        }
        return route.continue();
      });
      const tab = await context.newPage();
      tab.on('pageerror', error => failures.push(error.message));
      tab.on('dialog', dialog => dialog.accept());
      await tab.goto(mobile ? fixture.phoneBase : fixture.base);
      await tab.waitForFunction(() => window.__state && window.__socket?.connected);
      await tab.evaluate(() => document.fonts.ready);
      return tab;
    }
    async function raw(tab, name, selectors = []) {
      await tab.evaluate(selectors => {
        for (const selector of selectors) {
          const target = document.querySelector(selector);
          if (!target || !target.getBoundingClientRect().height) continue;
          const bounds = target.getBoundingClientRect();
          const ring = document.createElement('div');
          ring.dataset.captureHighlight = '';
          Object.assign(ring.style, {
            position: 'fixed', pointerEvents: 'none', zIndex: '98',
            left: `${bounds.x - 5}px`, top: `${bounds.y - 5}px`,
            width: `${bounds.width + 10}px`, height: `${bounds.height + 10}px`,
            border: '3px solid #fff3b0', borderRadius: '12px', boxShadow: '0 0 18px #f2c14eaa',
          });
          document.body.append(ring);
        }
      }, selectors);
      const file = path.join(OUT, 'raw', `${name}.png`);
      await tab.screenshot({ path: file, animations: 'disabled' });
      await tab.evaluate(() => document.querySelectorAll('[data-capture-highlight]').forEach(node => node.remove()));
      return file;
    }
    async function tv(id, host, selectors = []) {
      captures[id] = { tv: await raw(host, id, selectors) };
    }
    async function phone(id, tab, selectors = []) {
      captures[id] = { phone: await raw(tab, id, selectors), landscape: tab.viewportSize().width > 500 };
    }
    const host = await page();
    await tv('tv-poster', host);
    await action(host, 'host:open');
    const phones = [];
    for (const [index, name] of ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].entries()) {
      const tab = await page(true);
      await tab.locator('#teamNameInput').fill(`Team ${name}`);
      if (!index) await phone('phone-join', tab);
      await tab.locator('#joinGameBtn').click();
      await tab.waitForFunction(() => Boolean(window.__state.you));
      phones.push(tab);
    }
    await tv('tv-lobby', host);
    await action(host, 'host:startGame');
    await action(host, 'host:introDone');
    await host.waitForFunction(() => window.__state.phase === 'ready');
    await tv('tv-ladder', host, ['.money-ladder']);
    await action(host, 'host:showQuestion');
    await tv('tv-question', host, ['#hostQuestionPanel']);
    await tv('tv-question-options', host, ['#hostOptions']);
    captures['phone-question-portrait'] = {
      tv: captures['tv-question-options'].tv, phone: await raw(phones[0], 'phone-question-portrait'),
    };
    await phones[0].setViewportSize({ width: 844, height: 390 });
    await delay(120);
    captures['phone-question-landscape'] = {
      tv: captures['tv-question-options'].tv, phone: await raw(phones[0], 'phone-question-landscape'), landscape: true,
    };
    await phones[0].setViewportSize({ width: 390, height: 844 });
    await delay(100);
    await phone('phone-clock-network', phones[0], ['#phoneClock']);
    captures['phone-clock-network'].alternate = await raw(phones[0], 'phone-network-highlight', ['#signal']);
    await phones[4].evaluate(() => window.__socket.emit('team:signal', { bars: 1 }));
    await host.locator('.connectivity-toast').first().waitFor();
    await tv('tv-connectivity-toast', host, ['#hostNotifications']);
    await phones[4].evaluate(() => window.__socket.emit('team:signal', { bars: 4 }));
    await phones[0].locator('#phoneOptions [data-option="0"]').click();
    await phone('phone-highlight', phones[0], ['#phoneOptions [data-option="0"]']);
    await phones[0].locator('#phoneOptions [data-option="0"]').dblclick({ delay: 70 });
    await phones[0].waitForFunction(() => window.__state.you.locks.length === 1);
    await phone('phone-locked', phones[0], ['#tapHint']);
    for (const [index, tab] of phones.entries()) {
      if (!index) continue;
      await tab.locator(`#phoneOptions [data-option="${index === 4 ? 2 : 0}"]`).dblclick({ delay: 70 });
      await tab.waitForFunction(() => window.__state.you.locks.length === 1);
    }
    captures['tv-clock-running'] = {
      tv: await raw(host, 'tv-clock-running', ['#hostClock']),
      phone: await raw(phones[0], 'phone-clock-running', ['#phoneClock']),
    };
    await host.waitForFunction(() => window.__state.phase === 'timeup', null, { timeout: 35000 });
    await phone('phone-timeup', phones[0], ['#phoneClockEmblem']);
    await action(host, 'host:showAnswer');
    await delay(3450);
    await phone('phone-result-wrong', phones[4]);
    await phone('phone-result-correct', phones[0]);
    await tv('tv-answer', host);
    await tv('tv-play-video', host, ['.is-correct .play-video']);
    await phones[0].locator('#screen-standings').waitFor({ state: 'visible' });
    await phone('phone-round-results', phones[0]);
    await phones[0].locator('#scoreboardBtn').click();
    await phone('phone-scoreboard', phones[0]);
    await phones[0].locator('#closeScoreboardBtn').click();
    await action(host, 'host:videoDone');
    await tv('tv-next-question', host, ['#nextQuestionBtn']);
    await action(host, 'host:nextQuestion');
    await action(host, 'host:showQuestion');
    await phone('phone-lifeline-pane', phones[0], ['#lifelinePane']);
    await phones[4].locator('#phoneOptions [data-option="2"]').dblclick({ delay: 70 });
    await phones[4].locator('[data-lifeline="doubleDip"]').dblclick({ delay: 70 });
    await phone('phone-double-dip', phones[4], ['#lifelinePane']);
    await phones[4].locator('#phoneOptions [data-option="0"]').dblclick({ delay: 70 });
    captures['phone-double-dip'].alternate = await raw(phones[4], 'phone-double-dip-second', ['#tapHint']);
    await phones[0].locator('[data-lifeline="poll"]').dblclick({ delay: 70 });
    await phones[0].locator('#pollOverlay').waitFor({ state: 'visible' });
    await phone('phone-poll', phones[0]);
    await phones[0].locator('#closePollBtn').click();
    await phones[1].locator('[data-lifeline="fifty"]').dblclick({ delay: 70 });
    await phone('phone-5050', phones[1]);
    await phones[2].locator('[data-lifeline="expert"]').dblclick({ delay: 70 });
    await phone('phone-expert', phones[2], ['#lifelinePane']);
    await phones[3].locator('[data-lifeline="pass"]').dblclick({ delay: 70 });
    await phone('phone-pass', phones[3], ['#lifelinePane']);
    await tv('tv-lifeline-toast', host, ['#hostNotifications']);
    await phones[1].locator('#scoreboardBtn').click();
    await phone('phone-scoreboard-used', phones[1]);
    await phones[1].reload();
    await phones[1].waitForFunction(() => window.__state?.you?.lifelines.fifty);
    await phones[1].locator('#scoreboardBtn').click();
    await phone('phone-rejoin', phones[1]);
    assert.equal(await phones[1].evaluate(() => window.__state.teams[1].score), 2);

    // Illustrative final totals use a valid saved practice game, never production question data.
    const final = JSON.parse(await fs.readFile(path.join(fixture.dataDir, 'game.json'), 'utf8'));
    Object.assign(final, { phase: 'winner', q: LADDER.length, videoDone: true, deadline: 0,
      pendingAwards: [], completedActions: [], lastHostAction: null });
    for (const [index, team] of final.teams.entries()) {
      team.score = [12, 12, 8, 5, 3][index];
      team.locks.find(([q]) => q === 1)[1][0].ms = [3470, 6840, 8500, 9200, 12000][index];
    }
    const previousPort = fixture.port;
    await fixture.close();
    fixture = await startStudio({ saved: final, port: previousPort });
    await host.reload();
    await host.waitForFunction(() => window.__state?.phase === 'winner');
    await host.locator('#screen-winner.hit').waitFor();
    winnerTie = await host.locator('#winnerTie').textContent();
    await tv('tv-winner', host);
    await action(host, 'host:celebrationDone');
    await tv('tv-final-scoreboard', host);
    await tv('tv-total-time', host, ['.score-card:nth-child(1) .score-time', '.score-card:nth-child(2) .score-time']);

    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    contexts.push(context);
    const stage = await context.newPage();
    await stage.route('**/capture-stage', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Demo capture</title>' }));
    await stage.goto(`${fixture.base}/capture-stage`);
    async function image(file) {
      return `data:image/png;base64,${(await fs.readFile(file)).toString('base64')}`;
    }
    async function compose(id, capture, suffix = '', rows = 4) {
      const spec = script.scenes[id];
      const [title, subtitle] = COPY[id] || ['', ''];
      let content = '';
      if (spec.layout === 'card') {
        if (id === 'points-card') {
          content = `<h1 class="card-title">Right answer. Faster lock.</h1><p class="card-sub">Points go to the first three correct teams.</p>
            <div class="points-rows">${[[1, '+3'], [2, '+2'], [3, '+1'], ['Later', '+0']].map(([place, score], index) =>
              `<div class="rail-wrap points-row" style="opacity:${index < rows ? 1 : .12}"><div class="lozenge"><span class="lozenge-inner"><b>${place}</b><span>${index === 3 ? 'Correct, after the first three' : 'Correct lock'}</span><strong>${score}</strong></span></div></div>`).join('')}</div>`;
        } else {
          content = '<h1 class="card-title">Your Total Time</h1><p class="card-sub">Every revealed question adds to your team’s time.</p><div class="time-examples">' +
            [['Round 1 · Right or wrong lock', '3.47 s'], ['Round 2 · Pass', '8.20 s'], ['Round 3 · No answer', '30.00 s']].map(([label, time]) =>
              `<div class="rail-wrap"><div class="lozenge"><span class="lozenge-inner"><span>${label}</span><strong>${time}</strong></span></div></div>`).join('') +
            '<div class="time-total">3.47 + 8.20 + 30.00 = <strong>41.67 s</strong></div><p class="time-note">Double Dip counts the correct lock’s time, or the first lock if both are wrong.</p></div>';
        }
      } else {
        const portrait = !capture.landscape;
        const tvSource = capture.tv ? await image(capture.tv) : '';
        const phoneSource = capture.phone ? await image(capture.phone) : '';
        if (spec.layout === 'tv') content = `<div class="tv-frame solo"><img src="${tvSource}"></div>`;
        if (spec.layout === 'split') content = `<div class="tv-frame split ${portrait ? '' : 'wide'}"><img src="${tvSource}"></div>
          <div class="device-frame split ${portrait ? '' : 'wide'}"><img src="${phoneSource}"></div>`;
        if (spec.layout === 'phone') content = `<div class="phone-copy"><div id="stageEmblem"></div><h2>${html(title)}</h2><p>${html(subtitle)}</p></div>
          <div class="device-frame solo ${portrait ? '' : 'wide'}"><img src="${phoneSource}"></div>`;
      }
      const markup = `<!doctype html><html><head><link rel="stylesheet" href="${fixture.base}/styles.css"><style>
        body{width:1920px;height:1080px;overflow:hidden;background:radial-gradient(ellipse at 40% 40%,#491773,#170725 65%,#080518);color:#fff3dc}
        .stage{position:relative;width:1920px;height:1080px;padding:38px 65px;border:2px solid #9a77364d}
        .stage::before{content:"";position:absolute;inset:15px;border:1px solid #f2c14e29;pointer-events:none}
        .eyebrow{font-size:17px;letter-spacing:5px;color:#edc76e;text-align:right}
        .scene-heading{position:absolute;left:65px;top:44px;font-size:32px;font-weight:600;letter-spacing:.5px}
        .scene-sub{position:absolute;left:65px;top:88px;font-size:21px;color:#d9c8e8}
        .tv-frame{position:absolute;padding:5px;border:1px solid #d5af5988;border-radius:12px;background:#07051a;box-shadow:0 20px 70px #0009}
        .tv-frame img,.device-frame img{display:block;width:100%;height:100%;object-fit:contain}
        .tv-frame.solo{width:1536px;height:864px;left:192px;top:146px}
        .tv-frame.split{width:1296px;height:729px;left:55px;top:220px}
        .tv-frame.split.wide{width:900px;height:506.25px;left:55px;top:300px}
        .device-frame{position:absolute;box-sizing:content-box;padding:12px;border:3px solid #9c92b6;border-radius:37px;background:#060615;box-shadow:0 20px 65px #000b}
        .device-frame img{border-radius:24px}
        .device-frame.solo{height:793.36px;width:366.6px;left:1260px;top:143px}
        .device-frame.split{height:793.36px;width:366.6px;left:1440px;top:154px}
        .device-frame.wide{height:390px;width:844px;left:1000px;top:355px;border-radius:28px}
        .phone-copy{position:absolute;left:180px;top:190px;width:840px;text-align:center}
        #stageEmblem{width:310px;margin:0 auto 34px}
        .phone-copy h2{color:#fff3b0;font-family:"Barlow Semi Condensed",sans-serif;font-size:52px;line-height:1.15;font-weight:600}
        .phone-copy p{margin:23px auto 0;max-width:740px;font-size:32px;line-height:1.4;color:#dacbe9}
        .footer{position:absolute;bottom:18px;left:65px;right:65px;text-align:center;font-size:16px;letter-spacing:4px;color:#d9bd7a9c}
        .card-title{position:absolute;top:175px;left:100px;right:100px;text-align:center;font-size:58px;color:#fff3b0}
        .card-sub{position:absolute;top:266px;left:100px;right:100px;text-align:center;font-size:30px;color:#ddccec}
        .points-rows{position:absolute;top:352px;left:430px;width:1060px;display:grid;gap:25px}
        .points-row .lozenge{height:125px}.points-row .lozenge-inner{display:flex;justify-content:space-between;padding:18px 70px;gap:35px;font-size:35px}
        .points-row b{font-size:47px;color:#f2c14e;width:105px}.points-row span span{flex:1}
        .points-row strong{font-size:62px;color:#fff3b0}
        .time-examples{position:absolute;top:370px;left:330px;width:1260px;display:grid;gap:25px}
        .time-examples .lozenge{height:105px}.time-examples .lozenge-inner{justify-content:space-between;padding:22px 65px;font-size:36px}
        .time-examples strong{color:#fff3b0}.time-total{font-size:49px;text-align:center;margin-top:12px}
        .time-note{font-size:26px;line-height:1.3;text-align:center;color:#d9c8e8}
        .tie-note{position:absolute;left:240px;right:240px;top:95px;text-align:center;color:#fff3b0;font-size:24px}
      </style></head><body><main class="stage"><div class="eyebrow">KBC · HOW TO PLAY</div>
        ${spec.layout === 'card' ? '' : `<div class="scene-heading">${html(title)}</div><p class="scene-sub">${html(subtitle)}</p>`}
        ${content}${id === 'tv-total-time' ? `<p class="tie-note">${html(winnerTie)}</p>` : ''}
        <p class="footer">DEMO WALKTHROUGH · PRACTICE QUESTION ONLY · NO GAME SONGS</p></main>
        <script type="module">import {createEmblem} from '${fixture.base}/emblem.js';
        const emblem=document.getElementById('stageEmblem');if(emblem)emblem.innerHTML=createEmblem('capture-${id}');</script></body></html>`;
      await stage.setContent(markup);
      await stage.evaluate(() => document.fonts.ready);
      await stage.waitForFunction(() => [...document.images].every(image => image.complete && image.naturalWidth));
      if (spec.layout === 'phone') await stage.locator('#stageEmblem svg').waitFor();
      const file = path.join(OUT, 'scenes', `${id}${suffix}.png`);
      await stage.screenshot({ path: file, animations: 'disabled' });
      return path.relative(OUT, file);
    }
    const scenes = {};
    for (const [id, spec] of Object.entries(script.scenes)) {
      assert.ok(spec.layout === 'card' || captures[id], `Scene was not captured: ${id}`);
      const capture = captures[id] || {};
      scenes[id] = { layout: spec.layout, file: await compose(id, capture) };
      if (capture.alternate) {
        scenes[id].variants = [
          { file: scenes[id].file, at: 0 },
          { file: await compose(id, { ...capture, phone: capture.alternate }, '-second'), at: .52 },
        ];
      }
      if (id === 'points-card') {
        scenes[id].variants = [];
        for (const count of [1, 2, 3, 4]) {
          scenes[id].variants.push({ file: await compose(id, {}, `-${count}`, count), at: (count - 1) / 4 });
        }
      }
      console.log(`Captured ${id}`);
    }
    assert.deepEqual(noClips, [], 'Capture must never request any song clip');
    assert.deepEqual(failures, [], 'Capture must be local and error-free');
    await fs.writeFile(path.join(OUT, 'scenes.json'), JSON.stringify({
      version: 1, mockQuestion: script.mockQuestion, spoilerCheckPassed: true,
      tv: { width: 1920, height: 1080 }, phone: { width: 390, height: 844 }, scenes,
    }, null, 2) + '\n');
    console.log(`\n${Object.keys(scenes).length} safe scenes in tools\\demo\\out\\scenes\\`);
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    await browser?.close();
    await fixture?.close();
    await fs.rm(browserWork, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previousTemp)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

module.exports = { assertNoSpoilers, mockQuestionData, startStudio, instrumentBrowser, action };
if (require.main === module) main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
