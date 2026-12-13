// Render cost per quality tier:  MODE=swift|gpu Q=q=low SCRIPT=tests/shots/perf.mjs bash tests/shots/run.sh
// Times render + a 1 px readPixels sync at a few spots and prints draw calls / tris / shader programs.
import puppeteer from 'puppeteer-core';
const MODE = process.env.MODE || 'swift';
const URL0 = process.env.URL || 'http://127.0.0.1:8791/';
const Q = process.env.Q || '';
const CHROME = process.env.CHROME || process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
const args = MODE === 'swift'
  ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : ['--use-angle=gl', '--use-gl=angle', '--ignore-gpu-blocklist', '--enable-gpu'];   // WSL: D3D12 via ANGLE GL
const [W, H] = MODE === 'swift' ? [960, 540] : [1280, 720];
const b = await puppeteer.launch({ executablePath: CHROME, args, protocolTimeout: 600000 });
const p = await b.newPage();
await p.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
await p.goto(URL0 + '?' + ['start=FREE&nowebcam=1&novoice=1', Q].filter(Boolean).join('&'), { waitUntil: 'load', timeout: 120000 });
await p.waitForFunction(() => window.__game && window.__game.ready, { timeout: 300000, polling: 500 });
await p.evaluate(() => { const g = window.__game; g.player.enabled = false; });
await new Promise((r) => setTimeout(r, 1500));
console.log('BOOTED');
const head = await p.evaluate(() => {
  const g = window.__game, gl = g.renderer.getContext(), d = gl.getExtension('WEBGL_debug_renderer_info');
  return { gpu: d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : '?', tier: g.quality?.tier, dpr: g.renderer.getPixelRatio(),
    aa: gl.getContextAttributes().antialias, shadows: g.renderer.shadowMap.enabled };
});
console.log('HEAD', JSON.stringify(head));
const N = MODE === 'swift' ? 6 : 40;
for (const [name, lvl, x, z] of [['B2spawn', 'B2', null, null], ['B2mid', 'B2', -4, 6], ['B1', 'B1', 18, -6], ['EXIT', 'EXIT', 0, 1.5]]) {
  const r = await p.evaluate(async (lvl, x, z, N) => {
    const g = window.__game, R = g.renderer, gl = R.getContext(), L = g.layout.LEVELS[lvl];
    if (g.world.level !== lvl) g.world.setLevel(lvl);
    const [sx, , sz] = L.spawn.position, yaw = L.spawn.yaw, ex = x ?? sx, ez = z ?? sz, c = g.camera;
    c.position.set(ex, 1.6, ez); c.lookAt(ex - Math.sin(yaw) * 5, 1.3, ez - Math.cos(yaw) * 5); c.updateMatrixWorld();
    await new Promise((res) => setTimeout(res, 1500));
    const px = new Uint8Array(4);
    const one = () => { R.render(g.scene, g.camera); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
    one(); one();
    const ts = [];
    for (let i = 0; i < N; i++) { const t = performance.now(); one(); ts.push(performance.now() - t); }
    ts.sort((a, b) => a - b);
    R.render(g.scene, g.camera);
    return { ms: +ts[ts.length >> 1].toFixed(2), calls: R.info.render.calls, tris: R.info.render.triangles, programs: R.info.programs.length };
  }, lvl, x, z, N);
  console.log('PERF', name, JSON.stringify(r));
}
const progs = await p.evaluate(() => { const m = {}; for (const pr of window.__game.renderer.info.programs) m[pr.name] = (m[pr.name] || 0) + 1; return m; });
console.log('PROGRAMS', JSON.stringify(progs));
console.log('errors', errs.length, errs.slice(0, 3).join(' | '));
await b.close();
