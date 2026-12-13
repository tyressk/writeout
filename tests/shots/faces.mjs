// Face screenshots (needs chrome-headless-shell + puppeteer-core in ~/browser-tools; no backend, no models,
// no real webcam). NPC faces (Kemi, the night guard) as played and close up, the player figure Dave sees (painted
// face, a procedural TEST face through the CCTV treatment, holding a note), and the desk main feed with the test
// face on the figure. faces.debugFace() draws shapes only: no photo is ever used here.
// Run: SCRIPT=tests/shots/faces.mjs bash tests/shots/run.sh   (TIERS=low,high by default; ONLY=regex)
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const OUT = process.env.OUT || '/tmp/shots/faces';
const URL0 = process.env.URL || 'http://127.0.0.1:8791/';
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const TIERS = (process.env.TIERS || 'low,high').split(',');
const W = Number(process.env.W || 1280), H = Number(process.env.H || 720);
const CHROME = process.env.CHROME || process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), ...a);

// MODE=gpu: the real GPU through WSL's d3d12 mesa driver (faster); default swiftshader.
const MODE = process.env.MODE || 'swift';
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, protocolTimeout: 300000,
  env: MODE === 'gpu' ? { ...process.env, GALLIUM_DRIVER: 'd3d12', MESA_D3D12_DEFAULT_ADAPTER_NAME: 'NVIDIA' } : process.env,
  args: [...(MODE === 'gpu' ? ['--use-angle=gl', '--use-gl=angle', '--enable-gpu'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--ignore-gpu-blocklist', '--no-sandbox',
    '--autoplay-policy=no-user-gesture-required', '--disable-accelerated-2d-canvas', `--window-size=${W},${H}`],
});
const errors = [];
const frames = (page, n = 3) => page.evaluate((n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);

async function freePage(tier) {
  const page = await browser.newPage();
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error' || /\[faces\]|\[desk\]|figure/.test(m.text())) errors.push(`${tier}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => errors.push(`${tier}: PAGEERROR ${e.message}`));
  await page.goto(`${URL0}?nowebcam=1&q=${tier}`, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(() => window.__game && window.__game.ready, { timeout: 240000, polling: 500 });
  await page.evaluate(() => {
    const g = window.__game;
    document.getElementById('start')?.classList.remove('on');
    g.player.update = () => {};
    g.player.enabled = false;
  });
  return page;
}
async function shot(page, name, tier) {
  if (ONLY && !ONLY.test(name)) return;
  await sleep(500); await frames(page, 3);
  await page.screenshot({ path: `${OUT}/${name}_${tier}.jpg`, type: 'jpeg', quality: 85 });
  log('shot', name, tier);
}
// camera at [eye] looking at [at] on `level`
const view = (page, level, eye, at, fov = 70) => page.evaluate(({ level, eye, at, fov }) => {
  const g = window.__game;
  if (g.world.level !== level) g.world.setLevel(level);
  const c = g.camera; c.fov = fov; c.updateProjectionMatrix();
  c.position.set(...eye); c.lookAt(...at); c.updateMatrixWorld();
}, { level, eye, at, fov });
// close-up of a named figure's face: from `dist` m in front of the head, slightly off-axis
const faceView = (page, name, dist = 0.75, side = 0.18, fov = 45) => page.evaluate(({ name, dist, side, fov }) => {
  const g = window.__game, T = g.THREE;
  let fig = null;
  g.scene.traverse((o) => { if (!fig && o.name === name && o.visible !== false) fig = o; });
  if (!fig) throw new Error('no figure ' + name);
  fig.updateMatrixWorld(true);
  const head = fig.getObjectByName('head');
  const hp = head.getWorldPosition(new T.Vector3());
  const fwd = new T.Vector3(0, 0, -1).applyQuaternion(fig.getWorldQuaternion(new T.Quaternion())).setY(0).normalize();
  const right = new T.Vector3(-fwd.z, 0, fwd.x);
  const c = g.camera; c.fov = fov; c.updateProjectionMatrix();
  c.position.copy(hp).addScaledVector(fwd, dist).addScaledVector(right, side).add(new T.Vector3(0, 0.02, 0));
  c.lookAt(hp.x, hp.y - 0.12, hp.z); c.updateMatrixWorld();
}, { name, dist, side, fov });

for (const tier of TIERS) {
  const page = await freePage(tier);
  log('loaded', tier, JSON.stringify(await page.evaluate(() => ({ q: window.__game.quality?.tier, t: window.__game.timings }))));
  try {
    // ---- Kemi behind D-106 (B1, lights on so the face is judged, then as played)
    await page.evaluate(async () => {
      const w = window.__game.world;
      w.setLevel('B1');
      await Promise.race([w.openDoor('D-106'), new Promise((r) => setTimeout(r, 6000))]);
      w.kemi.showAt('B1', [-14.8, -6.2], 1.5708);
    });
    await view(page, 'B1', [-15.5, 1.6, -3.5], [-14.8, 1.1, -6.2]);
    await shot(page, 'b1_kemi', tier);
    await faceView(page, 'kemi', 0.8, 0.2);
    await shot(page, 'b1_kemi_face', tier);
    await page.evaluate(() => window.__game.world.setLevelLights('B1', true));
    await faceView(page, 'kemi', 1.6, 0.5, 50);
    await shot(page, 'b1_kemi_face_lit', tier);
    // ---- the night guard (ground floor street door)
    await page.evaluate(async () => {
      const w = window.__game.world;
      w.setLevel('EXIT');
      await Promise.race([w.openDoor('S-001'), new Promise((r) => setTimeout(r, 6000))]);
      w.guard.showAt('EXIT', [1.2, 16.4], 0);
    });
    await view(page, 'EXIT', [0.6, 1.6, 13.6], [1.2, 1.5, 16.4], 60);
    await shot(page, 'g_guard_close', tier);
    await faceView(page, 'nightGuard', 0.8, -0.2);
    await shot(page, 'g_guard_face', tier);
    // ---- the player figure Dave sees (own figure, B2 lit strip): painted face, test face, holding a note
    await page.evaluate(async () => {
      const g = window.__game, w = g.world;
      w.setLevel('B2');
      const { createPlayerFigure } = await import('./js/figures.js');
      const fig = createPlayerFigure(w.materials.props);
      fig.root.position.set(-6, 0, -6.5); fig.root.rotation.y = 0;
      g.scene.add(fig.root);
      window.__wp3fig = fig;
    });
    await faceView(page, 'playerFig', 1.9, 0.6, 50);
    await shot(page, 'player_fig_painted', tier);
    await page.evaluate(() => {
      const fig = window.__wp3fig, f = window.__game.faces;
      f.debugFace();
      fig.setFace(f.current.canvas); fig.setAppearance(f.current.appearance);
    });
    await faceView(page, 'playerFig', 1.9, 0.6, 50);
    await shot(page, 'player_fig_testface', tier);
    await faceView(page, 'playerFig', 0.7, 0.15, 45);
    await shot(page, 'player_fig_testface_close', tier);
    await page.evaluate(() => {
      const g = window.__game, T = g.THREE, fig = window.__wp3fig;
      const c = document.createElement('canvas'); c.width = 320; c.height = 224;
      const x = c.getContext('2d'); x.fillStyle = '#efede4'; x.fillRect(0, 0, 320, 224);
      x.fillStyle = '#1b1b1f'; x.font = 'bold 70px sans-serif'; x.textAlign = 'center'; x.fillText('OPEN', 160, 95); x.fillText('204', 160, 180);
      const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace;
      fig.holdPaper(t); fig.pose(0, 0, 0);
    });
    await faceView(page, 'playerFig', 2.0, 0.4, 50);
    await shot(page, 'player_fig_paper', tier);
    await page.evaluate(() => {
      const g = window.__game, fig = window.__wp3fig;
      fig.holdPaper(null); fig.setFace(null);
      fig.setAppearance({ hair: 'blonde', length: 'long', glasses: true, beard: false, hat: false, top: 0x2a6a3a });
      fig.pose(0.8, 0.8, 0.1);
    });
    await faceView(page, 'playerFig', 1.9, 0.9, 50);
    await shot(page, 'player_fig_variant', tier);
    await page.evaluate(() => { const g = window.__game; g.scene.remove(window.__wp3fig.root); });
    // ---- the desk: main feed with the test face on the player figure
    if (!ONLY || ONLY.test('desk_face')) {
      const ok = await page.evaluate(() => {
        const g = window.__game;
        if (!g.deskView) return false;
        g.faces.debugFace();
        g.deskView.debugDemo({ speed: 1 }).catch(() => {});
        return true;
      });
      if (ok) {
        await sleep(3200);
        await shot(page, 'desk_face', tier);
        const st = await page.evaluate(() => {
          const d = window.__game.deskView, f = d.figure;
          return { feed: d.stats?.(), fig: !!f, photo: f?.hasPhoto, faceStats: window.__game.faces.stats };
        });
        log('desk', JSON.stringify(st));
      }
    }
  } catch (e) {
    errors.push(`${tier}: ${String(e.message).slice(0, 200)}`);
    log('FAIL', tier, e.message);
  }
  await page.close();
}
console.log('errors', errors.length, JSON.stringify(errors.slice(0, 12)));
await browser.close();
