// Dave's desk view screenshots + perf (needs chrome-headless-shell + puppeteer-core in ~/browser-tools).
// Free page (no story, no backend, no webcam): deskView.debugDemo() plays a scripted exchange (a drawn
// note, OCR, JEV, 1B, open D-204, reset circuit 7, call the lift, look CAM1).
//   OUT=/tmp/shots/desk URL=http://127.0.0.1:8793/ MODE=gpu|swift TIERS=low,medium,high node desk.mjs
// Per tier: desk shots (timed set on medium), then perf: average frame time (update + render + a 1 px
// readPixels sync) with the desk closed vs open, same spot.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const OUT = process.env.OUT || '/tmp/shots/desk';
const URL0 = process.env.URL || 'http://127.0.0.1:8793/';
const MODE = process.env.MODE || 'gpu';
const TIERS = (process.env.TIERS || 'low,medium,high').split(',').filter(Boolean);
const W = Number(process.env.W || (MODE === 'swift' ? 960 : 1280)), H = Number(process.env.H || (MODE === 'swift' ? 540 : 720));
const SHOTS = process.env.SHOTS !== '0';
const CHROME = process.env.CHROME || process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), ...a);
const args = MODE === 'swift'
  ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : (process.env.GPUARGS || '--use-angle=gl --use-gl=angle --ignore-gpu-blocklist --enable-gpu').split(' ');
// WSL: mesa's d3d12 driver reaches the real GPU (the NVIDIA adapter) through GL.
const env = MODE === 'swift' ? process.env : { ...process.env, GALLIUM_DRIVER: 'd3d12', MESA_D3D12_DEFAULT_ADAPTER_NAME: 'NVIDIA' };
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, protocolTimeout: 300000, env,
  args: [...args, '--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', `--window-size=${W},${H}`],
});
const errors = [];
const results = {};
async function openPage(query) {
  const page = await browser.newPage();
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
  await page.goto(URL0 + '?' + query, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(() => window.__game && window.__game.ready, { timeout: 240000, polling: 500 });
  return page;
}
const shot = async (page, name) => { await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 85 }); log('shot', name); };

// Warm the browser's GPU process first (its first canvas can take a minute in WSL), so the game page's
// boot timings measure the game, not the browser starting up.
{
  const w = await browser.newPage();
  await w.goto(URL0 + 'nothere.html').catch(() => {});
  await w.evaluate(() => { const c = document.createElement('canvas'); c.getContext('2d').fillRect(0, 0, 1, 1); document.createElement('canvas').getContext('webgl2'); });
  await w.close();
  log('gpu warm');
}
for (const tier of TIERS) {
  const page = await openPage(`nowebcam=1&q=${tier}`);
  const info = await page.evaluate(() => {
    const g = window.__game, gl = g.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return { gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '?', tier: g.quality?.tier, timings: g.timings, desk: !!g.deskView };
  });
  log(tier, JSON.stringify(info));
  if (SHOTS && tier === TIERS[0]) await shot(page, `title_${tier}`);
  await page.evaluate(() => {
    const g = window.__game;
    document.getElementById('start')?.classList.remove('on');
    g.player.enabled = false;
  });
  await sleep(800);
  // Tab toggles the desk exactly once per key press (ui.js and the director both listen; deduped)
  const keys = await page.evaluate(() => {
    const g = window.__game, out = [];
    const press = (code, shift = false) => window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, shiftKey: shift, bubbles: true }));
    for (const k of ['Tab', 'Tab', 'F2', 'F2']) { press(k); out.push(`${k}:${g.ui.console.open ? 'open' : 'closed'}/${g.deskView.open ? 'view' : '-'}`); }
    return out.join(' ');
  });
  log('keys', keys);
  // baseline: the normal render before the desk was ever opened (same spot as the perf below)
  const before = await page.evaluate((MODE) => {
    const g = window.__game, R = g.renderer, gl = R.getContext(), px = new Uint8Array(4);
    g.world.setLevel('B2'); g.player.teleport([15.4, 0, 6.6], 0);
    const N = MODE === 'swift' ? 16 : 120;
    for (let i = 0; i < 3; i++) { R.render(g.scene, g.camera); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
    const t = performance.now();
    for (let i = 0; i < N; i++) { R.render(g.scene, g.camera); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
    return { ms: +((performance.now() - t) / N).toFixed(2), programs: R.info.programs.length };
  }, MODE);
  log('closed before any desk', tier, before);
  // ---- the demo
  // a procedural test face (never a photo) on the player figure, as faces.js would give it
  await page.evaluate(() => { try { window.__game.faces?.debugFace?.(); } catch (e) { console.warn('debugFace', e); } });
  await page.evaluate(() => { window.__demo = window.__game.deskView.debugDemo(); });
  if (SHOTS) {
    const t = Date.now();
    const at = async (ms, name) => { const w = ms - (Date.now() - t); if (w > 0) await sleep(w); await shot(page, name); };
    if (tier === 'medium') {
      await at(500, `desk_${tier}_t05`);
      await at(1500, `desk_${tier}_t15`);
      await at(3000, `desk_${tier}_t30`);
      await at(4300, `desk_${tier}_brk7`);
      await at(6900, `desk_${tier}_lift`);
      await at(9600, `desk_${tier}_look`);
    } else {
      await at(3000, `desk_${tier}_t30`);
      await at(5000, `desk_${tier}_brk7`);
    }
  }
  await page.evaluate(() => window.__demo);
  if (SHOTS) {
    // the PTZ zoom on the figure's head after a new face (test face: drawn shapes, never a photo)
    await page.evaluate(() => {
      const g = window.__game, c = g.layout.CAMERAS.CAM4;
      g.player.teleport([14.5, 0, 5.8], g.layout.yawTowards(14.5, 5.8, c.position[0], c.position[2]));
      g.faces?.debugFace?.();
      g.deskView.debugZoom(6500, 'CAM4');
    });
    await sleep(2300);
    await shot(page, `desk_${tier}_facezoom`);
    await sleep(4600);
  }
  if (SHOTS && tier === 'medium') {
    // the webcam inset docks at the bottom of the records column (static: no webcam here)
    await page.evaluate(() => window.__game.ui.inset.show('CAM4'));
    await sleep(1500);
    await shot(page, `desk_${tier}_inset`);
    await page.evaluate(() => window.__game.ui.inset.hide());
    // B1 (dark, IR cameras, CAM8 frozen) and the ground floor
    for (const [lvl, x, z, name] of [['B1', -14.5, -3.6, 'b1'], ['EXIT', 0.5, 9, 'g']]) {
      await page.evaluate((lvl, x, z) => {
        const g = window.__game;
        g.world.setLevel(lvl);
        g.player.teleport([x, 0, z], 0);
      }, lvl, x, z);
      await sleep(2500);
      await shot(page, `desk_${tier}_${name}`);
    }
    await page.evaluate(() => { const g = window.__game; g.world.setLevel('B2'); g.player.teleport([15.4, 0, 6.6], 0); });
    await sleep(800);
  }
  // ---- perf: same spot, desk closed vs open (no demo running)
  const perf = await page.evaluate(async (MODE) => {
    const g = window.__game, R = g.renderer, gl = R.getContext(), D = g.deskView;
    const px = new Uint8Array(4), peaks = [];
    const N = MODE === 'swift' ? 30 : 120;
    const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const run = (open) => {
      g.ui.console.open = open;
      // simulated 60 fps clock: the desk renders its feeds at the tier's rates, as in play
      let sim = performance.now() + 5000;
      let worst = 0;
      const frame = () => { const f0 = performance.now(); sim += 1000 / 60; if (D.ownsFrame) { D.update(1 / 60, sim); D.render(sim); } else R.render(g.scene, g.camera); sync(); worst = Math.max(worst, performance.now() - f0); };
      for (let i = 0; i < 4; i++) frame();
      worst = 0;
      const t = performance.now();
      for (let i = 0; i < N; i++) frame();
      const ms = (performance.now() - t) / N;
      peaks.push(+worst.toFixed(1));
      R.render(g.scene, g.camera);
      return +ms.toFixed(2);
    };
    const closed = run(false), open = run(true), closed2 = run(false), open2 = run(true);
    g.ui.console.open = true;
    return { closed: Math.min(closed, closed2), open: Math.min(open, open2), all: [closed, open, closed2, open2], peaks, calls: R.info.render.calls, programs: R.info.programs.length, stats: D.stats() };
  }, MODE);
  perf.before = before;
  results[tier] = perf;
  log('perf', tier, JSON.stringify(perf));
  if (SHOTS && tier === 'medium') {
    // closing restores the normal view in the same frame
    await page.evaluate(() => { window.__game.ui.console.open = false; });
    await sleep(400);
    await shot(page, `desk_${tier}_closed`);
  }
  await page.close();
}
fs.writeFileSync(`${OUT}/perf_${MODE}.json`, JSON.stringify(results, null, 1));
console.log('errors', errors.length, JSON.stringify(errors.slice(0, 12)));
await browser.close();
