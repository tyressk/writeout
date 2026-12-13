// Headless playthrough: the real game served by server.py on :8820, the real backend + models,
// chrome-headless-shell (swiftshader) with getUserMedia monkeypatched to a canvas stream the
// feed images are drawn into (synthetic marker notes, gesture fixture photos).
// Usage: FEEDS=/tmp/v5play/feeds OUT=/tmp/v5play/shots node play.mjs
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const FEEDS = process.env.FEEDS, OUT = process.env.OUT || '/tmp/v5play/shots';
const BASE0 = process.env.URL || 'http://127.0.0.1:8820/?dpr=0.5';
const SUB = Number(process.env.SUB || 0.3);
const ORDER = ['title', 'warmup', 'p1', 'code', 'b1', 'p2', 'exit'];
const FROM = process.env.FROM || 'title';
const START = { robust: 'P1_DOOR', warmup: 'WARMUP', p1: 'P1_DOOR', code: 'P1_CODE', b1: 'P2_ARRIVE', p2: 'P2_ROUTE', exit: 'EXIT' }[FROM];
const BRANCH = process.env.BRANCH || 'down';   // P2 choice: down = ramp branch (why? -> investigate), up = stairs
const on = (sec) => FROM !== 'robust' && ORDER.indexOf(sec) >= ORDER.indexOf(FROM);
fs.mkdirSync(OUT, { recursive: true });
const CHROME = process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const ts = () => ((Date.now() - T0) / 1000).toFixed(1).padStart(6);
const log = (...a) => console.log(ts(), ...a);
const results = { beats: [], fails: [], errors: [], warnings: [], failedRequests: [] };
const beat = (name, ok, info = '') => { results.beats.push({ t: +ts(), name, ok, info }); log(ok ? 'OK  ' : 'FAIL', name, info); if (!ok) results.fails.push(name + ' ' + info); };

// Warm-up: the first GPU-process start after a while stalls 30-100 s in WSL (swiftshader init);
// a throwaway browser takes that hit so the measured run starts clean.
{
  const t = Date.now();
  const wb = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--disable-accelerated-2d-canvas'] });
  const wp = await wb.newPage(); await wp.goto('about:blank');
  await wp.evaluate(() => { const c = document.createElement('canvas'); const gl = c.getContext('webgl2'); gl.clear(gl.COLOR_BUFFER_BIT); const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); document.createElement('canvas').getContext('2d').getImageData(0, 0, 1, 1); });
  await wb.close();
  log('warm-up browser', Date.now() - t, 'ms');
}
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, protocolTimeout: 300000,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', '--no-sandbox', '--window-size=1280,720',
    '--disable-accelerated-2d-canvas', '--user-data-dir=/tmp/v5play/profile' + (process.env.TAG || '')],   // GPU 2D canvas on swiftshader stalls ~75-100 s on first use
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
page.on('console', (m) => {
  const t = m.type(), s = m.text();
  if (t === 'error') { results.errors.push(s); log('CONSOLE ERROR', s.slice(0, 300)); }
  else if (t === 'warning' || t === 'warn') { results.warnings.push(s); if (!/GPU stall|swiftshader|WebGL/i.test(s)) log('warn', s.slice(0, 200)); }
});
page.on('pageerror', (e) => { results.errors.push('PAGEERROR ' + e.message); log('PAGEERROR', e.message); });
page.on('requestfailed', (r) => { results.failedRequests.push(r.url() + ' ' + (r.failure() && r.failure().errorText)); });
page.on('response', (r) => { if (r.status() >= 400) results.failedRequests.push(`${r.status()} ${r.url()}`); });

// Fake webcam: a 1280x720 canvas redrawn at 15 fps; captureStream() is what getUserMedia returns.
await page.evaluateOnNewDocument(() => {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
  const g = c.getContext('2d');
  const imgs = {}; let cur = null, curName = 'none';
  const draw = () => { if (cur) g.drawImage(cur, 0, 0, 1280, 720); else { g.fillStyle = '#444'; g.fillRect(0, 0, 1280, 720); } };
  setInterval(draw, 66);
  window.__feed = {
    add(name, url) { return new Promise((r) => { const im = new Image(); im.onload = () => { imgs[name] = im; r(true); }; im.onerror = () => r(false); im.src = url; }); },
    use(name) { cur = imgs[name] || null; curName = name; draw(); return !!cur; },
    get name() { return curName; },
    calls: 0, stops: 0,
  };
  const gum = async () => {
    window.__feed.calls += 1; draw();
    const s = c.captureStream(15);
    for (const tr of s.getTracks()) { const st = tr.stop.bind(tr); tr.stop = () => { window.__feed.stops += 1; st(); }; }
    return s;
  };
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = gum;
});

const ev = (fn, ...a) => page.evaluate(fn, ...a);
async function shot(name) { await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 78 }); log('shot', name); }
async function waitFor(fn, timeoutMs, label, ...args) {
  try { await page.waitForFunction(fn, { timeout: timeoutMs, polling: 200 }, ...args); return true; } catch { log('TIMEOUT', label); return false; }
}
const state = () => ev(() => window.__game.director.state);
const waitState = (names, ms = 60000) => waitFor((n) => n.includes(window.__game.director.state), ms, `state ${names}`, [].concat(names));
const said = (id) => ev((id) => window.__game.director.log.some((r) => r.src === 'SAY' && r.step === id), id);
const waitSaid = (id, ms = 60000) => waitFor((id) => window.__game.director.log.some((r) => r.src === 'SAY' && r.step === id), ms, `said ${id}`, id);
const pendingLine = () => ev(() => { const p = window.__game.director.debug.pending; return p ? `${p.type}:${p.line}${p.deferred ? ':deferred' : ''}` : null; });
const lastSays = (n = 6) => ev((n) => window.__game.director.log.filter((r) => r.src === 'SAY').slice(-n).map((r) => r.step), n);
const idle = (ms = 40000) => waitFor(() => { const g = window.__game; return !g.director.debug.busy && !g.audio.busy; }, ms, 'idle');

// Feeds
const feedNames = [];
for (const f of fs.readdirSync(FEEDS)) {
  if (!f.endsWith('.jpg')) continue;
  const name = f.replace(/\.jpg$/, '');
  feedNames.push(name);
}

const BASE = BASE0 + (START ? `&start=${START}` : '');
await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => !!window.__feed && document.readyState !== 'loading', { timeout: 120000 }).catch(() => log('readyState timeout'));
log('page loaded');
for (const name of feedNames) {
  const url = 'data:image/jpeg;base64,' + fs.readFileSync(path.join(FEEDS, name + '.jpg')).toString('base64');
  await ev((n, u) => window.__feed.add(n, u), name, url);
}
await ev(() => window.__feed.use('empty'));
const okReady = await waitFor(() => window.__game && window.__game.ready, 60000, 'game ready');
beat('boot', okReady, JSON.stringify(await ev(() => window.__game && window.__game.timings)));
await ev((s) => {
  const g = window.__game;
  g.player.lock = () => {};   // headless chrome: pointer lock stalls the compositor (1-4 s long tasks); movement doesn't need it
  g.audio.subScale = s;
  window.__events = [];
  g.detector.onNote((e) => window.__events.push({ type: 'note', t: performance.now() / 1000, ok: e.ok, text: e.text, reason: e.reason, score: e.score, repeat: e.repeat, timings: e.timings, typed: e.typed }));
  g.detector.onGesture((e) => window.__events.push({ type: 'gesture', t: performance.now() / 1000, gesture: e.gesture, votes: e.votes, timings: e.timings, typed: e.typed }));
  g.detector.onActivity((a) => window.__events.push({ type: 'act', t: performance.now() / 1000, phase: a.phase }));
  window.__camlog = [];
  setInterval(() => { window.__camlog.push([Math.round(performance.now() / 100) / 10, g.webcam.status, g.links.linked, g.ui.inset.visible, g.fps, g.director.state]); }, 500);
}, SUB);
await sleep(800);
await shot('00_title');
setInterval(() => { ev(() => [window.__game.fps, window.__game.director.state, window.__game.director.clock(), window.__game.links.linked, window.__game.detector.debugState && window.__game.detector.debugState()]).then((x) => log('  tick', JSON.stringify(x))).catch(() => {}); }, 5000);

// Teleport so `cam` links: a spot ~3.5 m in front of the camera, facing it, outside rooms.
async function linkTo(cam, { prefer = 3.5, wait = true } = {}) {
  const spot = await ev((cam, prefer) => {
    const g = window.__game, L = g.layout, c = L.CAMERAS[cam], lvl = c.level, os = g.world.openSet();
    const [cx, cy, cz] = c.position, [lx, , lz] = c.lookAt;
    const n = Math.hypot(lx - cx, lz - cz), ux = (lx - cx) / n, uz = (lz - cz) / n;
    const ds = []; for (let d = 1.5; d <= c.zone.reach - 0.3; d += 0.25) ds.push(d);
    ds.sort((a, b) => Math.abs(a - prefer) - Math.abs(b - prefer));
    for (const d of ds) for (const off of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2]) {
      const x = cx + ux * d - uz * off, z = cz + uz * d + ux * off;
      const yaw = L.yawTowards(x, z, cx, cz);
      if (L.roomAt(lvl, x, z)) continue;
      if (L.collidersFor(lvl, os).some((b) => L.circleHitsBox(x, z, 0.4, b))) continue;
      if (L.linkCandidate(lvl, x, z, yaw, os) !== cam) continue;
      g.player.teleport([x, 0, z], yaw);
      const pitch = Math.atan2(cy - 1.65, Math.hypot(cx - x, cz - z));
      g.camera.quaternion.setFromEuler(new g.THREE.Euler(pitch * 0.6, yaw, 0, 'YXZ'));
      return { x: +x.toFixed(2), z: +z.toFixed(2) };
    }
    return null;
  }, cam, prefer);
  if (!spot) { beat(`link spot ${cam}`, false, 'no spot found'); return false; }
  if (!wait) return true;
  const ok = await waitFor((cam) => window.__game.links.linked === cam && window.__game.webcam.active, 8000, `link ${cam}`, cam);
  if (!ok) beat(`link ${cam}`, false, JSON.stringify(spot));
  return ok;
}
async function lookAtPoint(x, y, z) {
  await ev((x, y, z) => {
    const g = window.__game, p = g.player.position;
    const yaw = g.layout.yawTowards(p.x, p.z, x, z);
    const pitch = Math.atan2(y - 1.65, Math.hypot(x - p.x, z - p.z));
    g.camera.quaternion.setFromEuler(new g.THREE.Euler(pitch, yaw, 0, 'YXZ'));
  }, x, y, z);
}
async function teleport(x, z, yaw) { await ev((x, z, yaw) => window.__game.player.teleport([x, 0, z], yaw), x, z, yaw); }

// Hold a feed image up until the detector emits an event (note or gesture), then lower it.
async function hold(feed, { kind = 'note', timeout = 30000 } = {}) {
  const n0 = await ev(() => window.__events.filter((e) => e.type !== 'act').length);
  const t0 = Date.now();
  if (!(await ev((f) => window.__feed.use(f), feed))) { beat(`feed ${feed}`, false, 'missing image'); return null; }
  const ok = await waitFor((n0) => window.__events.filter((e) => e.type !== 'act').length > n0, timeout, `detect ${feed}`, n0);
  const e = ok ? await ev((n0) => window.__events.filter((e) => e.type !== 'act')[n0], n0) : null;
  await ev(() => window.__feed.use('empty'));
  if (e) {
    e.wall = +((Date.now() - t0) / 1000).toFixed(2);
    log(`  ${feed} -> ${e.type} ${e.type === 'note' ? `ok=${e.ok} "${e.text}" ${e.reason} score=${e.score}` : `${e.gesture} [${(e.votes || []).join(',')}]`} (${e.wall}s from raise)`);
    results.detections = results.detections || [];
    results.detections.push({ feed, ...e });
  }
  return e;
}
const noteSlug = (t) => 'note_' + t.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
async function showNote(text, opts) { return hold(noteSlug(text), opts); }
async function thumbs(g = 'thumbsup') { return hold(g, { kind: 'gesture' }); }
async function afterTurn(ms = 45000) { await sleep(600); await idle(ms); }

async function answerPendingYes(max = 3) {
  for (let i = 0; i < max; i++) {
    const p = await pendingLine();
    if (!p) return;
    const m = p.match(/D-\d{3}/);
    const no = !!(m && m[0] !== 'D-204');   // the guard asks about the wrong door: say no
    log('  pending', p, no ? '-> thumbs DOWN' : '-> thumbs up');
    if (p.includes('deferred')) await sleep(1500);
    await thumbs(no ? 'thumbsdown' : 'thumbsup');
    await afterTurn();
  }
}

try {
  if (FROM !== 'title') {
  /* ---------------- jumped start */
  await page.mouse.click(640, 400);
  const okJ = await waitState([START, 'P2_HOPS', 'P2_ROUTE'], 20000);
  beat(`title click -> ?start=${START}`, okJ, await state());
  await sleep(2500);
  if (['P1_DOOR', 'P1_CODE', 'WARMUP'].includes(START)) { await linkTo('CAM2'); await sleep(1500); }
  if (START === 'P1_CODE') await waitSaid('P1-04', 20000);
  }
  if (FROM === 'robust') {
    const nEv = () => ev(() => window.__events.filter((e) => e.type !== 'act').length);
    await idle(); await sleep(1500);
    // a. swap one note for another without lowering (the swap lands while the guard is busy)
    let n0 = await nEv();
    await ev(() => window.__feed.use('note_the_green_cage_with_bikes'));
    await waitFor((n0) => window.__events.filter((e) => e.type !== 'act').length > n0, 30000, 'swap first', n0);
    await ev(() => window.__feed.use('note_bike_store'));
    const okSwap = await waitFor((n0) => window.__events.filter((e) => e.type !== 'act').length > n0 + 1, 30000, 'swap second', n0);
    const sw = await ev((n0) => window.__events.filter((e) => e.type !== 'act').slice(n0).map((e) => `${e.type}:${(e.text || e.gesture || '').replace(/\n/g, ' ')}:${e.repeat ? 'repeat' : ''}`), n0);
    beat('robust: direct note swap read both', okSwap, sw.join(' | '));
    // b. keep holding the same note 25 s: one read, at most one repeat
    n0 = await nEv();
    await sleep(25000);
    const held = await ev((n0) => window.__events.filter((e) => e.type !== 'act').slice(n0).map((e) => `${e.type}:${(e.text || '').replace(/\n/g, ' ')}:${e.repeat ? 'repeat' : 'new'}`), n0);
    beat('robust: held note not re-sent as new', held.every((x) => x.endsWith('repeat')), held.join(' | ') || 'no re-reads');
    await ev(() => window.__feed.use('empty'));
    await afterTurn(); await sleep(4000);
    log('  says', (await lastSays(8)).join(' '));
    // c. blank sheet -> sent back
    const b = await hold('blank');
    beat('robust: blank sheet rejected', b && b.type === 'note' && !b.ok, b ? `${b.reason} ${b.score}` : 'none (presence never said note)');
    await afterTurn(); await sleep(3000);
    // d. tiny note -> too small
    const sm = await hold('note_small', { timeout: 20000 });
    beat('robust: tiny note too_small', !sm || (sm.type === 'note' && sm.reason === 'too_small'), sm ? `${sm.ok} ${sm.reason} "${sm.text}"` : 'none (presence never said note)');
    await afterTurn(); await sleep(2000);
    log('  says', (await lastSays(10)).join(' '));
    await shot('r1_robust_end');
  }
  if (on('title')) {
  /* ---------------- title -> OPEN_FIND */
  await page.mouse.click(640, 400);
  const okOpen = await waitState(['OPEN_FIND'], 15000);
  beat('title click -> OPEN_FIND', okOpen);
  await sleep(4500);
  await shot('01_open_black_fadein');
  await waitSaid('O-01', 15000);
  await sleep(600);
  await shot('02_open_find_voice');
  // wander a bit unlinked: check beeps keep coming, webcam stays off
  await sleep(7000);
  const camOff = await ev(() => ({ status: window.__game.webcam.status, calls: window.__feed.calls }));
  beat('webcam off before link', camOff.status !== 'on', JSON.stringify(camOff));
  const audioState = await ev(() => window.__game.audio.debugState ? window.__game.audio.debugState() : null);
  log('  audio', JSON.stringify(audioState).slice(0, 300));

  /* ---------------- link CAM2 -> thumbs */
  await linkTo('CAM2');
  beat('link CAM2 (webcam on)', await ev(() => window.__game.webcam.active && window.__game.ui.inset.visible));
  await sleep(700);
  await shot('03_cam2_linked_inset');
  await waitFor(() => { const p = window.__game.director.debug.pending; return p && p.line === 'O-03'; }, 30000, 'O-03 pending');
  await sleep(1500);   // baseline settles
  const g1 = await thumbs('thumbsup');
  beat('opening thumbs up (real V4.7)', g1 && g1.gesture === 'thumbs_up', g1 ? `${g1.gesture} ${g1.votes}` : 'no event');
  if (!g1 || g1.gesture !== 'thumbs_up') { await ev(() => window.__game.director.debug.gesture('up')); log('  injected /up'); }
  await shot('04_thumb_seen');
  const okWarm = await waitState(['WARMUP'], 60000);
  beat('-> WARMUP', okWarm);
  await waitSaid('O-08', 30000);
  await idle();

  }
  if (on('warmup')) {
  /* ---------------- warm-up note */
  const n1 = await showNote('YELLOW');
  beat('warm-up note read', n1 && n1.ok, n1 ? `"${n1.text}" ${n1.reason} ${n1.score}` : 'none');
  await shot('05_warmup_reading');
  const okP1 = await waitState(['P1_DOOR'], 60000);
  beat('-> P1_DOOR (O-09 said)', okP1 && (await said('O-09')));
  await idle(60000);
  await ev(() => { window.__game.ui.console.open = true; });
  await sleep(400);
  await shot('06_p1_start_console');
  await ev(() => { window.__game.ui.console.open = false; });

  }
  if (on('p1')) {
  /* ---------------- P1 door notes through the real agent */
  // door codes: a description gets NEED-NUMBER; the number off the bike store's plate opens it
  const doorNotes = ['GREEN DOOR NO SIGN', 'OPEN 371'];
  for (const t of doorNotes) {
    if (await ev(() => window.__game.world.isOpen('D-204'))) break;
    const n = await showNote(t);
    beat(`P1 note "${t}"`, n && n.ok, n ? `"${n.text}" ${n.reason}` : 'none');
    await afterTurn();
    log('  says', (await lastSays(4)).join(' '), '| pending', await pendingLine());
    await shot(`07_p1_${t.split(' ')[0].toLowerCase()}`);
    await answerPendingYes(3);
    log('  says', (await lastSays(4)).join(' '), '| open', await ev(() => [...window.__game.world.openSet()].join(',')));
  }
  const d204 = await ev(() => window.__game.world.isOpen('D-204') || window.__game.director.ctx.opened.includes('D-204'));
  beat('D-204 opened by agent', d204, (await lastSays(8)).join(' '));
  beat('opened by its number', await said('OPEN-CODE'), 'OPEN-CODE said?');
  await shot('08_after_door');
  if (!d204) { await ev(() => window.__game.world.openDoor('D-204')); }

  /* ---------------- plate close-up */
  await waitFor(() => window.__game.world.isOpen('D-204'), 5000, 'D-204 open');
  await ev(() => {
    const g = window.__game, c = g.layout.CLOSEUPS.plate;
    g.player.teleport([c.at[0] - 1.0, 0, c.at[1]], g.layout.yawTowards(c.at[0] - 1, c.at[1], c.at[0], c.at[1]));
  });
  await sleep(1200);
  await shot('09_plate_closeup');
  const okCode = await waitState(['P1_CODE'], 20000);
  beat('plate seen -> P1_CODE', okCode);
  await ev(() => window.__game.ui.closeUp(null));

  }
  if (on('code')) {
  /* ---------------- codes at CAM2 */
  await linkTo('CAM2');
  await waitSaid('P1-04', 20000);
  await idle();
  await sleep(1500);
  const k1 = await showNote('KX-4R');
  beat('code note KX-4R read', k1 && k1.ok, k1 ? `"${k1.text}"` : 'none');
  await afterTurn();
  log('  says', (await lastSays(5)).join(' '), '| pending', await pendingLine());
  await answerPendingYes(2);
  const wrong = await said('P1-WRONGDOOR');
  beat('KX-4R -> wrong door (plant room) + relock', wrong, (await lastSays(5)).join(' '));
  await shot('10_wrongdoor');
  await sleep(6000);
  log('  D-202 open?', await ev(() => window.__game.world.isOpen('D-202')));
  const k2 = await showNote('KR-4X');
  beat('code note KR-4X read', k2 && k2.ok, k2 ? `"${k2.text}"` : 'none');
  await afterTurn();
  await answerPendingYes(2);
  const okDone = await waitState(['P1_DONE'], 30000);
  beat('KR-4X -> shutter up -> P1_DONE', okDone, (await lastSays(5)).join(' '));
  await sleep(2600);
  await shot('11_shutter_up');

  }
  if (on('b1')) {
  /* ---------------- into the ramp -> B1 */
  await ev(() => { const g = window.__game; g.player.teleport([1, 0, 8.4], 0); });
  await sleep(300);
  await ev(() => { const g = window.__game; g.player.teleport([1, 0, 6.0], 0); });
  const okB1 = await waitState(['P2_ARRIVE', 'P2_HOPS'], 20000);
  beat('ramp -> B1', okB1);
  await sleep(3000);
  await shot('12_b1_arrive');
  await waitState(['P2_HOPS'], 60000);
  await sleep(1000);
  await shot('13_b1_dark_hops');
  const hops = await ev(() => { const B1 = window.__game.layout.LEVELS.B1; return { hops: B1.hops.map((h) => h.at), stop: B1.stop.at }; });
  for (const at of hops.hops) {
    await sleep(1500);
    await teleport(at[0], at[1], 0);
    log('  hop ->', at, 'linked', await ev(() => window.__game.links.linked));
  }
  await sleep(1500);
  await teleport(hops.stop[0], hops.stop[1], 0);
  const okRoute = await waitState(['P2_ROUTE'], 40000);
  beat('voice hops -> P2_ROUTE', okRoute);

  }
  if (on('p2')) {
  /* ---------------- P2 choice */
  await linkTo('CAM7', { prefer: 3 });
  await waitFor(() => { const p = window.__game.director.debug.pending; return p && p.line === 'P2-CHOICE'; }, 40000, 'P2-CHOICE pending');
  await sleep(1500);
  await shot('14_p2_choice_night');
  if (BRANCH === 'down') {
    const gd = await thumbs('thumbsdown');
    beat('P2 thumbs down (synthetic, real V4.7)', gd && gd.gesture === 'thumbs_down', gd ? `${gd.gesture} [${gd.votes}]` : 'none');
    if (!gd || gd.gesture !== 'thumbs_down') {
      if (await ev(() => window.__game.director.state === 'P2_ROUTE' && !!window.__game.director.debug.pending)) { await ev(() => window.__game.director.debug.gesture('down')); log('  injected /down'); }
    }
    await afterTurn();
    const okWhy = await waitState(['P2_WHY'], 20000);
    beat('-> P2_WHY', okWhy, (await lastSays(3)).join(' '));
    await linkTo('CAM7', { prefer: 3 });
    await idle(); await sleep(1200);
    const w1 = await showNote('SOMEONE IS KNOCKING BEHIND THE STAIR DOOR');
    beat('why note read', w1 && w1.ok, w1 ? `"${w1.text}"` : 'none');
  } else {
    const gu = await thumbs('thumbsup');
    beat('P2 thumbs up -> stairs (real V4.7)', gu && gu.gesture === 'thumbs_up', gu ? `${gu.gesture}` : 'none');
    if (!gu || gu.gesture !== 'thumbs_up') await ev(() => window.__game.director.debug.gesture('up'));
    await waitSaid('GO-STAIRS', 20000);
    const gap = await ev(() => window.__game.world.objectPosition('stairGap'));
    await lookAtPoint(gap.x, 1.3, gap.z);
    await waitFor(() => window.__game.director.log.some((r) => r.step === 'release' && /cracked/.test(r.text)), 15000, 'crack');
    await sleep(400);
    await shot('17_stairs_glimpse');
    await sleep(800);
    await shot('18_stairs_glimpse2');
    const okStairs = await waitState(['P2_STAIRS'], 20000);
    beat('stairs scene -> P2_STAIRS', okStairs, (await lastSays(4)).join(' '));
    await linkTo('CAM7', { prefer: 3 });
    await waitSaid('P2-GAP-Q', 20000);
    await idle(); await sleep(1200);
    const s1 = await showNote('A TORCH AND A GLOVED HAND');
    beat('gap note read', s1 && s1.ok, s1 ? `"${s1.text}"` : 'none');
  }
  await afterTurn(60000);
  log('  says', (await lastSays(8)).join(' '), '| pending', await pendingLine(), '| state', await state());
  await shot('15_p2_investigate');
  for (let i = 0; i < 4 && !(await ev(() => window.__game.director.state === 'P2_GATE')); i++) {
    const p = await pendingLine();
    if (p) { await thumbs('thumbsup'); await afterTurn(60000); }
    else { const n = await showNote('STILL KNOCKING'); log('  extra note', n && n.text); await afterTurn(60000); }
    log('  says', (await lastSays(6)).join(' '), '| pending', await pendingLine(), '| state', await state());
  }
  const okGate = await waitState(['P2_GATE'], 30000);
  beat(`P2 branch ${BRANCH} -> gate open`, okGate, (await lastSays(10)).join(' '));
  await sleep(2500);
  await shot('16_gate_open');

  }
  if (on('exit')) {
  /* ---------------- gate -> EXIT */
  await sleep(3000);
  await teleport(11.5, 10.5, Math.PI);
  await sleep(800);
  await teleport(11.5, 13.5, Math.PI);
  const okExit = await waitState(['EXIT'], 30000);
  beat('B1 gate -> EXIT', okExit);
  await waitFor(() => !window.__game.director.debug.story.S.exit || window.__game.player.enabled, 10000, 'exit fade-in');
  const tArrive = Date.now();
  await sleep(700);
  await shot('19_exit_arrive');
  await waitFor(() => window.__game.world.dave.visible, 6000, 'dave visible');
  const daveAt = (Date.now() - tArrive) / 1000;
  beat('street door opening at arrival', await ev(() => window.__game.director.log.some((r) => /S-001 -> released/.test(r.text))));
  beat('Dave out of the stairwell', await ev(() => window.__game.world.dave.visible), `${daveAt.toFixed(1)}s after arrival`);
  await page.keyboard.down('KeyW');
  const track = [];
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    const s = await ev(() => { const g = window.__game, d = g.world.dave.position(); return { pz: +g.player.position.z.toFixed(2), dz: +d.z.toFixed(2), dx: +d.x.toFixed(2), st: g.director.state }; });
    track.push(s);
    if (i === 4) await shot('20_exit_dave_running');
    if (i === 8) await shot('21_exit_dave_near');
    if (s.st !== 'EXIT') break;
    if (s.pz > 19.5) break;
  }
  await page.keyboard.up('KeyW');
  log('  track', JSON.stringify(track));
  const tCross = (Date.now() - tArrive) / 1000;
  await shot('22_exit_crossed');
  const okEnd = await waitState(['END'], 40000);
  const tEnd = (Date.now() - tArrive) / 1000;
  beat('crossed -> END', okEnd, `crossed ${tCross.toFixed(1)}s, end card ${tEnd.toFixed(1)}s after arrival (subScale ${SUB})`);
  await sleep(2500);
  await shot('23_end_card');
  beat('DAVE-01 said', await said('DAVE-01'));
  await sleep(1500);
  await page.mouse.click(640, 400);
  const fin = await waitFor(() => window.__game.finished, 10000, 'finished');
  beat('end card click -> finished', fin);
  }
} catch (e) {
  log('HARNESS ERROR', e.stack || e);
  results.fails.push('harness: ' + e.message);
  await shot('zz_error').catch(() => {});
}

const dump = await ev(() => ({
  log: window.__game.director.log, events: window.__events, camlog: window.__camlog, feed: { calls: window.__feed.calls, stops: window.__feed.stops },
  stats: window.__game.director.stats ? window.__game.director.stats() : null, fps: window.__game.fps, failed: window.__game.failed,
})).catch((e) => ({ err: String(e) }));
fs.writeFileSync(`${OUT}/dump.json`, JSON.stringify({ results, ...dump }, null, 1));
log('RESULTS', JSON.stringify({ beats: results.beats.length, fails: results.fails, errors: results.errors.slice(0, 20), failedRequests: results.failedRequests.slice(0, 20) }, null, 1));
await browser.close();
process.exit(0);
