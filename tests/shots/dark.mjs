// Lights-out route: B2 lit (photoluminescent arrows faint) vs lights cut (arrows glowing, hidden exit, maglock
// LED green), the CAM2 inset in night look, the vestibule, Frank's job sheet. Static game.
//   SCRIPT=tests/shots/dark.mjs OUT=/tmp/shots/dark Q=q=medium bash tests/shots/run.sh
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const OUT = process.env.OUT || '/tmp/shots/dark';
const URL0 = process.env.URL || 'http://127.0.0.1:8791/';
const Q = process.env.Q || 'q=medium';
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
await page.goto(URL0 + `?nowebcam=1&${Q}`, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => window.__game && window.__game.ready, { timeout: 240000, polling: 500 });
await page.evaluate(() => {
  const g = window.__game;
  document.getElementById('start')?.classList.remove('on');
  g.player.update = () => {}; g.player.enabled = false;
  g.world.setLevel('B2');
});
const frames = (n = 3) => page.evaluate((n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
const view = (eye, at, fov) => page.evaluate((s) => {
  const c = window.__game.camera;
  c.fov = s.fov; c.updateProjectionMatrix(); c.position.set(...s.eye); c.lookAt(...s.at); c.updateMatrixWorld();
}, { eye, at, fov });

const VIEWS = [
  ['aisle', [-4, 1.6, 8.6], [-20, 1.0, 10.8], 70],
  ['door', [-16.2, 1.6, 10.2], [-20, 1.1, 11.6], 62],
  ['bay', [-12.5, 1.6, 3.5], [-20, 0.6, 11.2], 70],
];
const shootAll = async (tag) => {
  for (const [name, eye, at, fov] of VIEWS) {
    await view(eye, at, fov); await sleep(600); await frames(3);
    await page.screenshot({ path: `${OUT}/${tag}_${name}.jpg`, type: 'jpeg', quality: 85 });
    console.log('shot', tag, name);
  }
};
const q = await page.evaluate(() => window.__game.quality?.tier || window.__game.quality?.name || '?');
console.log('quality', JSON.stringify(q));
await shootAll('lit');
await page.evaluate(async () => {
  const w = window.__game.world;
  await w.setDark('B2', true);
  w.setMaglock(false);
});
await sleep(2500); await frames(4);
await shootAll('dark');
console.log('dark debug', JSON.stringify(await page.evaluate(() => window.__game.world.debugState?.().dark ?? null)));
// the door opened, the vestibule
await page.evaluate(() => window.__game.world.openDoor('EX-B2'));
await sleep(1500);
await view([-18.6, 1.6, 11.6], [-22.5, 1.4, 11.6], 70); await sleep(500); await frames(3);
await page.screenshot({ path: `${OUT}/dark_open.jpg`, type: 'jpeg', quality: 85 });
// CAM2 inset, night look
await page.evaluate(() => window.__game.ui.inset.show('CAM2', { look: 'night' }));
await sleep(2000);
await page.screenshot({ path: `${OUT}/dark_inset.jpg`, type: 'jpeg', quality: 85 });
await page.evaluate(() => window.__game.ui.inset.hide?.());
// back on
await page.evaluate(async () => { await window.__game.world.setDark('B2', false); });
await sleep(1200); await view(...VIEWS[1].slice(1)); await frames(3);
await page.screenshot({ path: `${OUT}/relit_door.jpg`, type: 'jpeg', quality: 85 });
await page.evaluate((id) => { const g = window.__game; g.ui.closeUp('jobSheet', g.world.closeUpCanvas('jobSheet')); });
await sleep(600); await frames(2);
await page.screenshot({ path: `${OUT}/closeup_jobSheet.jpg`, type: 'jpeg', quality: 85 });
console.log('errors', errors.length, JSON.stringify(errors.slice(0, 8)));
await browser.close();
