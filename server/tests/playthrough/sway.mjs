// Stillness-gate check: a note held with sensor noise and a small sway must still be read.
// Feeds from sway_feeds.py (A: random +-1 px jitter, C: smooth +-1 px sway, B: smooth +-2 px sway, all sigma 1.5
// noise). Prints per-feed frame-diff stats, whether the gate opened, and the detector activity. Run via sway.sh.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
const FEEDS = process.env.FEEDS, OUT = process.env.OUT, URL0 = process.env.URL;
const CHROME = process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now(); const log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), ...a);
{ const wb = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 300000, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--disable-accelerated-2d-canvas'] });
  const wp = await wb.newPage(); await wp.goto('about:blank'); await wp.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl2'); gl.clear(gl.COLOR_BUFFER_BIT); }); await wb.close(); log('warm'); }
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 300000,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-sandbox', '--window-size=1280,720', '--disable-accelerated-2d-canvas', '--user-data-dir=/tmp/fix-8841/profile'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
page.on('pageerror', (e) => log('PAGEERROR', e.message));
await page.evaluateOnNewDocument(() => {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d');
  const imgs = {}; let seq = null, si = 0;
  const draw = () => { const cur = seq && imgs[seq[si % seq.length]]; si++; if (cur) g.drawImage(cur, 0, 0, 1280, 720); else { g.fillStyle = '#444'; g.fillRect(0, 0, 1280, 720); } };
  setInterval(draw, 66);
  window.__feed = { add(n, u) { return new Promise((r) => { const im = new Image(); im.onload = () => { imgs[n] = im; r(true); }; im.onerror = () => r(false); im.src = u; }); },
    use(ns) { seq = [].concat(ns); si = 0; draw(); window.__feed.usedAt = performance.now() / 1000; return seq.every((n) => imgs[n]); }, usedAt: 0 };
  navigator.mediaDevices.getUserMedia = async () => { draw(); return c.captureStream(15); };
});
const ev = (fn, ...a) => page.evaluate(fn, ...a);
await page.goto(URL0, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => !!window.__feed, { timeout: 120000 });
for (const f of fs.readdirSync(FEEDS)) if (f.endsWith('.jpg') && (f.startsWith('j') || f.startsWith('empty.') || f.startsWith('note_the'))) await ev((n, u) => window.__feed.add(n, u), f.replace(/\.jpg$/, ''), 'data:image/jpeg;base64,' + fs.readFileSync(path.join(FEEDS, f)).toString('base64'));
await ev(() => window.__feed.use('empty'));
await page.waitForFunction(() => window.__game && window.__game.ready, { timeout: 120000 });
await ev(() => { const g = window.__game; g.player.lock = () => {}; window.__M = []; window.__A = [];
  const om = g.webcam.motion; g.webcam.motion = () => { const m = om(); window.__M.push({ t: performance.now() / 1000, d: +m.diff.toFixed(2), st: +m.still.toFixed(2), r: m.raised, rd: m.ready }); return m; };
  g.detector.onActivity((a) => window.__A.push({ t: performance.now() / 1000, p: a.phase })); });
await sleep(800);
await page.mouse.click(640, 400);
await page.waitForFunction(() => window.__game.director.state === 'P1_DOOR', { timeout: 30000 }).catch(() => log('no P1'));
await sleep(2500);
await ev(() => { const g = window.__game, L = g.layout, c = L.CAMERAS.CAM2, os = g.world.openSet(); const [cx, , cz] = c.position, [lx, , lz] = c.lookAt; const n = Math.hypot(lx - cx, lz - cz), ux = (lx - cx) / n, uz = (lz - cz) / n;
  for (let d = 3.5; d > 1.4; d -= 0.25) for (const off of [0, 0.4, -0.4]) { const x = cx + ux * d - uz * off, z = cz + uz * d + ux * off, yaw = L.yawTowards(x, z, cx, cz);
    if (L.roomAt('B2', x, z) || L.collidersFor('B2', os).some((b) => L.circleHitsBox(x, z, 0.4, b)) || L.linkCandidate('B2', x, z, yaw, os) !== 'CAM2') continue; g.player.teleport([x, 0, z], yaw); return; } });
await page.waitForFunction(() => window.__game.links.linked === 'CAM2' && window.__game.webcam.active, { timeout: 15000 }).catch(() => log('no link'));
log('linked');
await page.waitForFunction(() => !window.__game.director.debug.busy && !window.__game.audio.busy, { timeout: 60000 }).catch(() => {});
await sleep(2000);
const res = {};
for (const [name, n] of [['A_rand1px', 8], ['C_sway1px', 18], ['B_sway2px', 18]]) {
  const pre = name[0];
  await ev((f) => window.__feed.use(f), Array.from({ length: n }, (_, i) => `j${pre}_${i}`));
  const t0 = await ev(() => window.__feed.usedAt);
  await sleep(12000);
  const r = await ev((t0) => ({ m: window.__M.filter((x) => x.t >= t0 && x.t < t0 + 12), a: window.__A.filter((x) => x.t >= t0).map((x) => `${x.p}@${(x.t - t0).toFixed(2)}`) }), t0);
  const ds = r.m.slice(2).map((x) => x.d);
  res[name] = { meanDiff: +(ds.reduce((s, v) => s + v, 0) / ds.length).toFixed(2), fracUnder1: +(ds.filter((v) => v < 1).length / ds.length).toFixed(2), maxStill: Math.max(...r.m.map((x) => x.st)), anyReady: r.m.some((x) => x.rd), acts: r.a.slice(0, 6) };
  log(name, JSON.stringify(res[name]));
  await ev(() => window.__feed.use('empty'));
  await page.waitForFunction(() => !window.__game.director.debug.busy && !window.__game.audio.busy, { timeout: 60000 }).catch(() => {});
  await ev(() => { const p = window.__game.director.debug.pending; if (p) window.__game.director.debug.gesture('up'); });
  await sleep(4000);
  await page.waitForFunction(() => !window.__game.director.debug.busy && !window.__game.audio.busy, { timeout: 60000 }).catch(() => {});
}
fs.writeFileSync(OUT + '/ux2.json', JSON.stringify(res, null, 1));
await browser.close(); log('done');
