// SOMEONE ON CAMERA (story/beats.js): the guard-on-CCTV beat as it plays (start=FREE&beats=fast, no backend):
// the subtitle on B2, then Dave's desk with the main feed on the B1 camera while the night guard crosses it; then
// "behind you" (caption + subtitle). Per tier: low / medium / high (medium gets the full set). Static game.
//   SCRIPT=tests/shots/beats.mjs OUT=/tmp/shots/beats bash tests/shots/run.sh
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const OUT = process.env.OUT || '/tmp/shots/beats';
const URL0 = process.env.URL || 'http://127.0.0.1:8791/';
const TIERS = (process.env.TIERS || 'medium,low,high').split(',').filter(Boolean);
const W = 1280, H = 720;
const CHROME = process.env.CHROME || process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), ...a);

// the real GPU (WSL: mesa d3d12, NVIDIA adapter), as desk.mjs: the story clock needs real frame rates (swiftshader crawls)
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 300000,
  env: { ...process.env, GALLIUM_DRIVER: 'd3d12', MESA_D3D12_DEFAULT_ADAPTER_NAME: 'NVIDIA' },
  args: [...(process.env.GPUARGS || '--use-angle=gl --use-gl=angle --ignore-gpu-blocklist --enable-gpu').split(' '), '--no-sandbox',
    '--autoplay-policy=no-user-gesture-required', `--window-size=${W},${H}`] });
{   // warm the GPU process (its first canvas can take a minute in WSL)
  const w = await browser.newPage();
  await w.goto(URL0 + 'nothere.html').catch(() => {});
  await w.evaluate(() => { document.createElement('canvas').getContext('webgl2'); });
  await w.close();
}
const errors = [];
for (const tier of TIERS) {
  const full = tier === TIERS[0];
  const page = await browser.newPage();
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${tier}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => errors.push(`${tier}: PAGEERROR ${e.message}`));
  await page.goto(URL0 + `?nowebcam=1&q=${tier}&start=FREE&beats=fast`, { waitUntil: 'load', timeout: 180000 });
  await page.waitForFunction(() => window.__game && window.__game.ready, { timeout: 240000, polling: 500 });
  const shot = async (name) => { await page.screenshot({ path: `${OUT}/${tier}_${name}.jpg`, type: 'jpeg', quality: 85 }); log('shot', tier, name); };
  // past the title card; stand in a lit spot CAM2 sees (no "behind you" here), facing the aisle
  await page.evaluate(() => {
    const g = window.__game;
    document.getElementById('start')?.click();
    document.getElementById('start')?.classList.remove('on');
  });
  await page.waitForFunction(() => window.__game.director.state === 'FREE', { timeout: 120000, polling: 500 });
  await page.evaluate(() => { const g = window.__game; g.player.teleport([4.2, 0, 9.6], Math.PI * 0.5); });
  const says = () => page.evaluate(() => (window.__game.director.log || []).filter((r) => r.src === 'DAVE' || (r.meta && r.meta.kind === 'say')).map((r) => r.meta?.id || r.text).slice(-6));
  await page.waitForFunction(() => (window.__game.director.debug.beats?.done || []).includes('guard'), { timeout: 150000, polling: 250 });
  log(tier, 'guard beat', JSON.stringify(await page.evaluate(() => window.__game.director.debug.beats)));
  await sleep(900);
  if (full) await shot('b2_subtitle');
  await page.evaluate(() => { const g = window.__game; if (!g.ui.console.open) g.ui.console.open = true; });
  for (const [ms, name] of full ? [[2600, 'desk_guard_a'], [3000, 'desk_guard_b'], [3500, 'desk_guard_c']] : [[4500, 'desk_guard']]) {
    await sleep(ms);
    log(tier, name, JSON.stringify(await page.evaluate(() => ({ patrol: window.__game.world.patrol?.debug?.(), desk: window.__game.deskView?.stats?.(), main: window.__game.deskView?.mainCamera }))));
    await shot(name);
  }
  log(tier, 'says', JSON.stringify(await says()));
  if (full) {
    await page.evaluate(() => { const g = window.__game; g.ui.console.open = false; });
    // behind you: stand still in a dim spot CAM2 sees
    await page.evaluate(() => { const g = window.__game; g.player.teleport([0, 0, 10], -Math.PI * 0.5); });
    const ok = await page.waitForFunction(() => (window.__game.director.debug.beats?.done || []).includes('behind'), { timeout: 120000, polling: 250 }).then(() => true, () => false);
    log('behind fired', ok, JSON.stringify(await page.evaluate(() => window.__game.director.debug.beats)));
    if (ok) { await sleep(1900); await shot('behind_steps'); await sleep(2600); await shot('behind_line'); }
    log('says', JSON.stringify(await says()));
  }
  await page.close();
}
console.log('errors', errors.length, JSON.stringify(errors.slice(0, 10)));
await browser.close();
