// Render cost of several builds side by side. Each RUN is "label|baseURL|query".
//   RUNS='bak|http://127.0.0.1:8796/|;low|http://127.0.0.1:8795/|q=low' MODE=swift|gpu node perf_cmp.mjs
// Per spot: median of render + 1 px readPixels (ms), draw calls, triangles; plus the real frame loop
// (uncapped, ?fps=0, each render synced by a 1 px readPixels) as mean ms per frame and the render+sync share. Per page: boot timings, programs,
// geometries, textures, estimated texture bytes, JS heap. The script drives the camera (player.update stubbed).
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const MODE = process.env.MODE || 'swift';
const OUTJ = process.env.OUTJ || `/tmp/perf_cmp_${MODE}.json`;
const CHROME = process.env.CHROME || process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
const RUNS = (process.env.RUNS || '').split(';').filter(Boolean).map((s) => { const [label, url, q] = s.split('|'); return { label, url, q }; });
const [W, H] = MODE === 'swift' ? [960, 540] : [1280, 720];
const N = Number(process.env.N || (MODE === 'swift' ? 8 : 60));
const LOOPMS = Number(process.env.LOOPMS || (MODE === 'swift' ? 3000 : 2500));
const args = MODE === 'swift'
  ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : ['--use-angle=gl', '--use-gl=angle', '--ignore-gpu-blocklist', '--enable-gpu'];
const env = MODE === 'swift' ? process.env : { ...process.env, GALLIUM_DRIVER: 'd3d12', MESA_D3D12_DEFAULT_ADAPTER_NAME: 'NVIDIA' };
const SPOTS = [
  // name, level, eye, target, setup
  ['B2spawn', 'B2', [-11, 1.6, -7.6], [-11, 1.2, -12]],
  ['B2wide', 'B2', [18.5, 1.7, 12.5], [-15, 0.5, -10]],
  ['B1spawn', 'B1', [18, 1.6, -6], [10, 1.2, -6]],
  ['EXIT', 'EXIT', [0, 1.6, 1.5], [0, 1.2, 10]],
  ['rampB2', 'B2', [1, 1.6, 8.6], [1, 2.2, -1], 'SH-B2'],
];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, protocolTimeout: 600000, env,
  args: [...args, '--no-sandbox', '--disable-gpu-vsync', '--disable-frame-rate-limit', `--window-size=${W},${H}`],
});
{ // warm the GPU process (first canvas can take a minute in WSL)
  const w = await browser.newPage();
  await w.goto('about:blank');
  await w.evaluate(() => { document.createElement('canvas').getContext('webgl2'); });
  await w.close();
}
const all = {};
for (const run of RUNS) {
  const page = await browser.newPage();
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
  const t0 = Date.now();
  await page.goto(run.url + '?' + ['nowebcam=1&novoice=1&fps=0', run.q].filter(Boolean).join('&'), { waitUntil: 'load', timeout: 180000 });
  await page.waitForFunction(() => window.__game && window.__game.ready, { timeout: 400000, polling: 500 });
  const bootMs = Date.now() - t0;
  const head = await page.evaluate(() => {
    const g = window.__game, R = g.renderer, gl = R.getContext(), d = gl.getExtension('WEBGL_debug_renderer_info');
    document.getElementById('start')?.classList.remove('on');
    g.player.update = () => {};
    g.player.enabled = false;
    return { gpu: d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : '?', tier: g.quality?.tier ?? '(none)', dpr: R.getPixelRatio(),
      aa: gl.getContextAttributes().antialias, shadows: R.shadowMap.enabled, timings: g.timings,
      buf: [gl.drawingBufferWidth, gl.drawingBufferHeight] };
  });
  log(run.label, 'boot', bootMs, JSON.stringify(head));
  const spots = {};
  for (const [name, lvl, eye, at, open] of SPOTS) {
    const r = await page.evaluate(async (lvl, eye, at, open, N, LOOPMS) => {
      const g = window.__game, R = g.renderer, gl = R.getContext(), w = g.world, c = g.camera;
      if (w.level !== lvl) w.setLevel(lvl);
      if (open) await Promise.race([w.openDoor(open), new Promise((r) => setTimeout(r, 6000))]);
      c.fov = 70; c.updateProjectionMatrix();
      c.position.set(...eye); c.lookAt(...at); c.updateMatrixWorld();
      await new Promise((res) => setTimeout(res, 1500));
      // 1) render-only, synced
      const px = new Uint8Array(4);
      const one = () => { R.render(g.scene, c); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
      one(); one();
      const ts = [];
      for (let i = 0; i < N; i++) { const t = performance.now(); one(); ts.push(performance.now() - t); }
      ts.sort((a, b) => a - b);
      R.render(g.scene, c);
      const calls = R.info.render.calls, tris = R.info.render.triangles;
      // 2) the real frame loop (uncapped, render synced): mean ms per rAF, render+sync ms inside it
      const orig = R.render;
      let sub = 0, nsub = 0;
      R.render = function (s, cam) { const t = performance.now(); orig.call(this, s, cam); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); sub += performance.now() - t; nsub++; };
      let frames = 0;
      const tA = performance.now();
      await new Promise((res) => { const f = () => { frames++; if (performance.now() - tA < LOOPMS) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      const tB = performance.now();
      R.render = orig;
      return { ms: +ts[ts.length >> 1].toFixed(2), p90: +ts[Math.floor(ts.length * 0.9)].toFixed(2), calls, tris,
        loopMs: +((tB - tA) / Math.max(1, frames)).toFixed(2), loopFps: +((frames * 1000) / (tB - tA)).toFixed(1),
        submitMs: +(sub / Math.max(1, nsub)).toFixed(2) };
    }, lvl, eye, at, open || null, N, LOOPMS);
    spots[name] = r;
    log(run.label, name, JSON.stringify(r));
  }
  const mem = await page.evaluate(() => {
    const g = window.__game, R = g.renderer, seen = new Set();
    let bytes = 0;
    g.scene.traverse((o) => {
      const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of ms) for (const k in m) {
        const t = m[k];
        if (t && t.isTexture && !seen.has(t)) {
          seen.add(t);
          const im = t.image || {};
          const wv = im.width || im.videoWidth || 0, hv = im.height || im.videoHeight || 0;
          bytes += wv * hv * 4 * (t.generateMipmaps !== false ? 4 / 3 : 1);
        }
      }
    });
    const lights = { point: 0, spot: 0, shadow: 0 };
    g.scene.traverse((o) => { if (o.isPointLight && o.visible) lights.point++; if (o.isSpotLight && o.visible) lights.spot++; if (o.isLight && o.castShadow) lights.shadow++; });
    let meshes = 0; g.scene.traverse((o) => { if (o.isMesh) meshes++; });
    return { programs: R.info.programs.length, geometries: R.info.memory.geometries, textures: R.info.memory.textures,
      texMB: +(bytes / 1048576).toFixed(1), sceneTextures: seen.size, meshes, lights,
      heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null, failed: g.failed };
  });
  log(run.label, 'mem', JSON.stringify(mem), 'errors', errs.length, errs.slice(0, 3).join(' | '));
  all[run.label] = { head, bootMs, spots, mem, errors: errs.slice(0, 6) };
  await page.close();
}
fs.writeFileSync(OUTJ, JSON.stringify(all, null, 1));
log('wrote', OUTJ);
await browser.close();
