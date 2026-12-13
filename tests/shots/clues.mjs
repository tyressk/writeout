// Lift-power clues: in-world views + the close-up overlays of Frank's lift tag, the DB-B2 door plate,
// Frank's job sheet and Kemi's slip (with its lights line). Static game (no backend / models / webcam).
//   SCRIPT=tests/shots/clues.mjs OUT=/tmp/shots/clues bash tests/shots/run.sh
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const OUT = process.env.OUT || '/tmp/shots/clues';
const URL0 = process.env.URL || 'http://127.0.0.1:8791/';
const W = 1280, H = 720;
const CHROME = process.env.CHROME || process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 300000,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-accelerated-2d-canvas', `--window-size=${W},${H}`] });
const errors = [];
const page = await browser.newPage();
await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
await page.goto(URL0 + '?nowebcam=1', { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => window.__game && window.__game.ready, { timeout: 240000, polling: 500 });
await page.evaluate(() => {
  const g = window.__game;
  document.getElementById('start')?.classList.remove('on');
  g.player.update = () => {}; g.player.enabled = false;
});
const frames = (n = 3) => page.evaluate((n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);

// [name, level, eye, at, fov, setup]
const VIEWS = [
  ['world_liftTag', 'B2', [1.05, 1.55, -16.45], [1.32, 1.18, -17.29], 45, ['open:D-206']],
  ['world_liftTag_wide', 'B2', [-0.6, 1.6, -14.6], [0.6, 1.3, -17.3], 70, ['open:D-206']],
  ['world_dbPlate', 'B2', [-3.5, 1.45, -12.9], [-3.5, 1.05, -14], 55, []],
  ['world_jobSheet', 'B2', [21.6, 1.6, -1.75], [21.7, 1.3, -2.74], 50, ['open:D-204']],
  ['world_slip', 'B1', [-15.7, 1.0, -6.05], [-15.8, 0.0, -6.7], 55, ['slip', 'lightsB1']],
];
for (const [name, level, eye, at, fov, setup] of VIEWS) {
  await page.evaluate(async (s) => {
    const g = window.__game, w = g.world;
    if (w.level !== s.level) w.setLevel(s.level);
    const waits = [];
    for (const a of s.setup) {
      const [k, v] = a.split(':');
      if (k === 'open') waits.push(w.openDoor(v));
      else if (k === 'slip') w.showDaveSlip(true);
      else if (k === 'lightsB1') w.setLevelLights('B1', true);
    }
    await Promise.race([Promise.all(waits), new Promise((r) => setTimeout(r, 8000))]);
    const c = g.camera;
    c.fov = s.fov; c.updateProjectionMatrix();
    c.position.set(...s.eye); c.lookAt(...s.at); c.updateMatrixWorld();
  }, { level, eye, at, fov, setup });
  await sleep(900); await frames(3);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log('shot', name);
}
// the close-up overlays (ui.closeUp shows the same canvas the world uses)
for (const id of ['liftTag', 'dbPlate', 'jobSheet', 'daveSlip']) {
  await page.evaluate((id) => { const g = window.__game; g.ui.closeUp(id, g.world.closeUpCanvas(id)); }, id);
  await sleep(500); await frames(2);
  await page.screenshot({ path: `${OUT}/closeup_${id}.png` });
  console.log('shot closeup', id);
}
await page.evaluate(() => window.__game.ui.closeUp(null));
console.log('errors', errors.length, JSON.stringify(errors.slice(0, 8)));
await browser.close();
