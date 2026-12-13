// Visual audit screenshots (needs chrome-headless-shell + puppeteer-core in ~/browser-tools).
// Run via tests/shots/run.sh (serves game/ statically, no backend, no models, no real webcam).
// Phase 1: free camera, story not started (title hidden): fixed views of every level.
// Phase 2: story started at FREE with a fake (synthetic) camera device: CCTV inset + desk console.
// Usage: OUT=/tmp/shots/x URL=http://127.0.0.1:8791/ ONLY=regex node shoot.mjs
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const OUT = process.env.OUT || '/tmp/shots/cur';
const URL0 = process.env.URL || 'http://127.0.0.1:8791/';
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const Q = process.env.Q || '';                         // extra query, e.g. "quality=high"
const W = Number(process.env.W || 1280), H = Number(process.env.H || 720);
const CHROME = process.env.CHROME || process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), ...a);

// [name, level, eye [x,y,z], target [x,y,z], opts]  opts: fov, setup (list of actions run before)
// actions: open:ID  close:ID  kemi:x,z,yaw  guard:x,z,yaw  lightsB1  seeing:CAM  unchain  slip
const S = (name, level, eye, at, o = {}) => ({ name, level, eye, at, ...o });
const SHOTS = [
  // ---------- B2
  S('b2_spawn', 'B2', [-11, 1.6, -7.6], [-11, 1.2, -12]),
  S('b2_spawn_back', 'B2', [-11, 1.6, -7.6], [-11, 1.2, 0]),
  S('b2_fov_top', 'B2', [0, 36, 0.01], [0, 0, 0], { fov: 70 }),
  S('b2_fov_top_seeing', 'B2', [0, 36, 0.01], [0, 0, 0], { fov: 70, setup: ['seeing:CAM2', 'seeing:CAM4', 'seeing:CAM1', 'seeing:CAM3'] }),
  S('b2_fov_oblique_cam2', 'B2', [-8, 7, 16], [2, 0, 7], { setup: ['unseeing'] }),
  S('b2_fov_eye_cam2', 'B2', [-1, 1.6, 10.4], [5, 0.3, 4]),
  S('b2_fov_eye_cam2_wall', 'B2', [6, 1.6, 12.5], [12, 0.2, 9]),
  S('b2_fov_oblique_cam4', 'B2', [10, 6, -2], [17, 0, 6]),
  S('b2_fov_eye_cam4', 'B2', [14, 1.6, 1], [18, 0.2, 8]),
  S('b2_fov_oblique_cam1', 'B2', [-6, 7, -2], [0, 0, -11]),
  S('b2_fov_eye_cam1', 'B2', [-3, 1.6, -6], [0, 0.2, -12]),
  S('b2_fov_oblique_cam3', 'B2', [-12, 6, 2], [-19, 0, 2]),
  S('b2_fov_eye_cam3', 'B2', [-13, 1.6, -1], [-19, 0.2, 3]),
  // what each CCTV camera itself sees (Dave's view)
  S('cctv_CAM1', 'B2', [2.2, 2.7, -13.75], [-1, 0, -9], { fov: 80 }),
  S('cctv_CAM2', 'B2', [-4, 2.8, 13.8], [4, 0, 9], { fov: 80 }),
  S('cctv_CAM3', 'B2', [-16.42, 2.7, 2.0], [-20, 0, 2], { fov: 90 }),
  S('cctv_CAM4', 'B2', [12.9, 2.7, 4.6], [18, 0, 8], { fov: 80 }),
  // cars
  S('car_yellow_rear', 'B2', [-9.3, 1.5, -8.0], [-11, 0.7, -11.4]),
  S('car_yellow_side', 'B2', [-8.0, 1.2, -11.2], [-11, 0.7, -11.6]),
  S('car_yellow_front', 'B2', [-11.8, 1.4, -13.0], [-11, 0.7, -11.0], { fov: 80 }),
  S('car_row_north', 'B2', [-2, 1.6, -6], [-8, 0.6, -11.6], { fov: 75 }),
  S('car_south_side', 'B2', [-11.5, 1.3, 8.8], [-14, 0.7, 11.8]),
  S('car_east_bays', 'B2', [13.5, 1.6, -3], [17.6, 0.7, -8.5]),
  S('car_low_front', 'B2', [8, 0.9, -8.6], [8, 0.7, -11.6]),
  // ramp shutter SH-B2
  S('exit_ramp_shutter_closed', 'B2', [1, 1.6, 13], [1, 1.2, 7]),
  S('exit_ramp_shutter_open', 'B2', [1, 1.6, 13], [1, 1.2, 4], { setup: ['open:SH-B2'] }),
  S('exit_ramp_inside', 'B2', [1, 1.6, 8.6], [1, 2.2, -1], { setup: ['open:SH-B2'] }),
  S('exit_ramp_side_angle', 'B2', [-4.5, 1.6, 10.5], [1.5, 1.2, 6]),
  S('exit_ramp_top_from_above', 'B2', [1, 2.6, 6], [1, 2.4, -2]),
  // lift lobby D-206
  S('lift_lobby_closed', 'B2', [0, 1.6, -10], [0, 1.2, -14]),
  S('lift_lobby_open', 'B2', [0, 1.6, -11], [0, 1.4, -17.3], { setup: ['open:D-206'] }),
  S('lift_lobby_inside', 'B2', [-0.6, 1.6, -14.6], [0.2, 1.5, -17.3], { fov: 75 }),
  S('lift_symbol_triangle', 'B2', [0.36, 1.9, -16.3], [0.36, 2.2, -17.25], { fov: 50 }),
  S('lift_lobby_sidewalls', 'B2', [0.9, 1.6, -15.0], [-1.6, 1.2, -16.2], { fov: 80 }),
  S('lift_car_open', 'B2', [0, 1.6, -15.2], [0, 1.2, -19.4], { setup: ['open:LIFT-B2'] }),
  // fire stair D-208
  S('exit_fire_closed', 'B2', [18.5, 1.6, 10.5], [18.5, 1.3, 14]),
  S('exit_fire_symbols', 'B2', [18.3, 1.5, 12.2], [18.3, 1.3, 14], { fov: 75 }),
  S('exit_fire_open', 'B2', [18.5, 1.6, 11.0], [18.5, 1.4, 17], { setup: ['unchain', 'open:D-208'] }),
  S('exit_fire_open_angle', 'B2', [16.5, 1.6, 12.0], [18.8, 1.4, 16]),
  S('exit_fire_sill', 'B2', [18.5, 1.6, 14.1], [18.5, 1.7, 17]),
  S('exit_fire_shaft_turn', 'B2', [18.6, 1.65, 15.2], [20.5, 2.9, 18.4]),
  S('exit_fire_shaft_up', 'B2', [18.5, 1.6, 15.6], [18.5, 4.5, 17.0]),
  S('exit_fire_shaft_left', 'B2', [18.5, 1.6, 15.3], [16.0, 1.6, 16.5]),
  S('b2_corner_se_overview', 'B2', [12, 2.6, 6], [19, 0.6, 14]),
  S('b2_door_rooms_D204_cage', 'B2', [16.5, 1.6, 0.7], [21.5, 1.0, 0.7], { setup: ['open:D-204'] }),
  S('b2_door_D201_open', 'B2', [-17, 1.6, -2], [-21.5, 1.0, -2], { setup: ['open:D-201'] }),
  S('b2_door_D203_open', 'B2', [-3.5, 1.6, -11], [-3.5, 1.2, -16], { setup: ['open:D-203'] }),
  // ---------- B1 (dark as played)
  S('b1_spawn_dark', 'B1', [18, 1.6, -6], [10, 1.2, -6]),
  S('b1_fov_top', 'B1', [0, 34, 0.01], [0, 0, 0], { fov: 70 }),
  S('b1_d106_closed', 'B1', [-16, 1.6, -3.0], [-16, 1.2, -7]),
  S('b1_d106_symbols', 'B1', [-16, 1.5, -5.4], [-16, 1.2, -7], { fov: 70 }),
  S('b1_kemi', 'B1', [-15.5, 1.6, -3.5], [-14.8, 1.1, -6.2], { setup: ['open:D-106', 'kemi:-14.8,-6.2,1.5708'] }),
  S('b1_d106_open_inside', 'B1', [-16, 1.6, -5.6], [-16, 1.6, -10]),
  S('b1_lit', 'B1', [10, 1.6, 0], [-10, 1.0, 0], { setup: ['lightsB1'] }),
  S('b1_lit_cars', 'B1', [-1, 1.6, 6], [-7, 0.6, 9.8], { fov: 75 }),
  S('b1_d106_lit', 'B1', [-14, 1.6, -2.5], [-16, 1.2, -7]),
  S('b1_gate_open', 'B1', [11.5, 1.6, 7], [11.5, 1.4, 16], { setup: ['open:G-B1'] }),
  S('b1_gate_angle', 'B1', [7, 1.6, 9], [12, 1.4, 13.5]),
  S('b1_rampdown_east', 'B1', [15, 1.6, -6], [20, 1.0, -6]),
  S('b1_fov_top_lit', 'B1', [0, 34, 0.01], [0, 0, 0], { fov: 70 }),
  S('cctv_CAM6', 'B1', [7.4, 2.7, -6], [12, 0, -3], { fov: 80 }),
  S('cctv_CAM7', 'B1', [-19.8, 2.7, -3], [-15, 0, -4.5], { fov: 80 }),
  // ---------- EXIT (ground)
  S('g_spawn', 'EXIT', [0, 1.6, 1.5], [0, 1.2, 10]),
  S('g_back_north', 'EXIT', [0, 1.6, 10], [0, 1.0, 0]),
  S('g_street_open', 'EXIT', [0, 1.6, 9], [0, 1.4, 25], { setup: ['open:S-001', 'guard:1.2,16.4,0'] }),
  S('g_guard_close', 'EXIT', [0.6, 1.6, 13.6], [1.2, 1.5, 16.4], { fov: 60 }),
  S('g_doors_open_west', 'EXIT', [2, 1.6, 6], [-7, 1.2, 6], { setup: ['open:D-006', 'open:L-G', 'open:D-009'] }),
  S('g_lift_open_east', 'EXIT', [-2, 1.6, 5], [7.5, 1.2, 5]),
  S('g_fire_open_east', 'EXIT', [-2, 1.6, 12], [7.5, 1.2, 12]),
  S('g_fire_open_inside', 'EXIT', [5.5, 1.6, 12], [8.3, 1.4, 12.8], { fov: 80 }),
  S('g_street_outside', 'EXIT', [0, 1.6, 20], [0, 1.4, 35]),
  S('g_street_lookback', 'EXIT', [2, 1.6, 26], [0, 1.4, 14]),
  S('cctv_CAM10', 'EXIT', [5.75, 2.9, 14], [0, 0, 8], { fov: 80 }),
  // ---------- 3d details: car shadows from above, ramp turns, the D-106 stair, the ramp down
  S('car_top_shadow', 'B2', [-9.5, 6.5, -6.5], [-11, 0, -11.6], { fov: 60 }),
  S('car_row_south', 'B2', [-11, 1.5, 6.5], [-4, 0.7, 11.8], { fov: 75 }),
  S('exit_ramp_landing', 'B2', [1.2, 3.1, 1.6], [4.6, 2.5, -0.2], { setup: ['open:SH-B2'] }),
  S('b1_d106_stairs_up', 'B1', [-16, 1.6, -6.4], [-16.1, 2.4, -10.5], { fov: 75, setup: ['open:D-106'] }),
  S('b1_gate_ramp_lit', 'B1', [11.5, 1.6, 10], [11.5, 1.9, 20], { setup: ['open:G-B1', 'lightsB1'] }),
  S('g_ramp_down', 'EXIT', [0.5, 1.6, 3.2], [0, 0.4, -4]),
];

// MODE=gpu: the real GPU through WSL's d3d12 mesa driver (faster); default swiftshader.
const MODE = process.env.MODE || 'swift';
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, protocolTimeout: 300000,
  env: MODE === 'gpu' ? { ...process.env, GALLIUM_DRIVER: 'd3d12', MESA_D3D12_DEFAULT_ADAPTER_NAME: 'NVIDIA' } : process.env,
  args: [...(MODE === 'gpu' ? ['--use-angle=gl', '--use-gl=angle', '--enable-gpu'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--ignore-gpu-blocklist', '--no-sandbox',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--disable-accelerated-2d-canvas', `--window-size=${W},${H}`],
});
const errors = [];
async function openPage(query) {
  const page = await browser.newPage();
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
  await page.goto(URL0 + '?' + [query, Q].filter(Boolean).join('&'), { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(() => window.__game && window.__game.ready, { timeout: 240000, polling: 500 });
  return page;
}
const frames = (page, n = 3) => page.evaluate((n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);

// ---------------- phase 1: free camera
async function freePage() {
  const page = await openPage('nowebcam=1');
  log('loaded', JSON.stringify(await page.evaluate(() => window.__game.timings)));
  await page.evaluate(() => {
    const g = window.__game;
    document.getElementById('start')?.classList.remove('on');
    g.player.update = () => {};            // the script drives the camera
    g.player.enabled = false;
  });
  return page;
}
if (!process.env.SKIP1) {
  let page = await freePage();
  const applied = [];                     // setup actions so far (replayed after a renderer crash)
  for (const s0 of SHOTS) {
    if (ONLY && !ONLY.test(s0.name)) continue;
    const s = { ...s0, setup: [...(s0.setup || [])] };
    const t = Date.now();
    for (let attempt = 0; attempt < 2; attempt++) {
     try {
    await page.evaluate(async (s) => {
      const g = window.__game, w = g.world;
      if (w.level !== s.level) w.setLevel(s.level);
      const waits = [];
      for (const a of s.setup || []) {
        const [k, v] = a.split(':');
        if (k === 'open') waits.push(w.openDoor(v));
        else if (k === 'close') waits.push(w.closeDoor(v));
        else if (k === 'unchain') w.unchainFireDoor();
        else if (k === 'lightsB1') w.setLevelLights('B1', true);
        else if (k === 'seeing') w.setCameraState(v, { seeing: true });
        else if (k === 'unseeing') for (const c of ['CAM1', 'CAM2', 'CAM3', 'CAM4']) w.setCameraState(c, { seeing: false });
        else if (k === 'kemi') { const [x, z, y] = v.split(',').map(Number); w.kemi.showAt(s.level, [x, z], y); }
        else if (k === 'guard') { const [x, z, y] = v.split(',').map(Number); w.guard.showAt('EXIT', [x, z], y); }
      }
      await Promise.race([Promise.all(waits), new Promise((r) => setTimeout(r, 8000))]);
      const c = g.camera;
      c.fov = s.fov || 70; c.updateProjectionMatrix();
      c.position.set(...s.eye); c.lookAt(...s.at); c.updateMatrixWorld();
    }, s);
    await sleep(700);           // fov rebuild (twice a second) + a few frames
    await frames(page, 3);
    await page.screenshot({ path: `${OUT}/${s.name}.jpg`, type: 'jpeg', quality: 82 });
    log('shot', s.name, Date.now() - t, 'ms');
    applied.push(...(s0.setup || []).map((a) => [s0.level, a]));
    break;
     } catch (e) {
      log('FAIL', s.name, String(e.message).slice(0, 120), attempt ? '(giving up)' : '(new page, retry)');
      errors.push(`${s.name}: ${String(e.message).slice(0, 120)}`);
      try { await page.close(); } catch {}
      page = await freePage();
      // replay this level's earlier setup (doors open etc.) before retrying
      s.setup = [...applied.filter(([lv]) => lv === s.level).map(([, a]) => a), ...(s0.setup || [])];
     }
    }
  }
  const info = await page.evaluate(() => {
    const g = window.__game, r = g.renderer.info;
    return { fps: g.fps, calls: r.render.calls, tris: r.render.triangles, geos: r.memory.geometries, tex: r.memory.textures, programs: r.programs?.length };
  });
  log('renderer', JSON.stringify(info));
  await page.close();
}

// ---------------- phase 2: overlays on a free page (no story: the director-run page is too slow
// under swiftshader). Desk rows are injected samples so the panel shows its real styling.
if (!process.env.SKIP2 && (!ONLY || ONLY.test('ui_'))) {
  const page = await freePage();
  await page.evaluate(() => {
    const g = window.__game, L = g.layout, c = L.CAMERAS.CAM2;
    g.world.setLevel('B2');
    const x = -1, z = 10.4;
    g.camera.fov = 70; g.camera.updateProjectionMatrix();
    g.camera.position.set(x, 1.6, z);
    g.camera.lookAt(c.position[0], 1.8, c.position[2]);
    g.world.setCameraState('CAM2', { seeing: true, linked: true, talking: true });
    g.ui.subtitle?.({ speaker: 'DAVE', text: 'I can see you on camera two. Hold your note up to the lens.' });
  });
  await sleep(1200); await frames(page, 3);
  await page.screenshot({ path: `${OUT}/ui_linked_cam2.jpg`, type: 'jpeg', quality: 82 });
  await page.evaluate(() => window.__game.ui.inset.show('CAM2'));
  await sleep(2000);
  await page.screenshot({ path: `${OUT}/ui_inset.jpg`, type: 'jpeg', quality: 82 });
  await page.evaluate(() => {
    const u = window.__game.ui;
    u.console.status({ agent: 'online', ocr: true, jev: true, v47: true, webcam: 'on' });
    const rows = [
      { src: 'CAM', step: 'link', text: 'CAM2 sees you (ramp side)' },
      { src: 'OCR', step: 'read', text: 'GREEN DOOR NO SIGN', ms: 412, badge: '1B' },
      { src: 'DAVE', step: 'say', text: 'The green one by the cage? Give me a second.' },
      { src: 'DESK', step: 'open', text: 'D-204 bike store: OPEN' },
      { src: 'GAME', step: 'note', text: 'plate seen', ok: true },
    ];
    for (const r of rows) u.console.row(r);
    u.console.open = true;
  });
  await sleep(1200);
  await page.screenshot({ path: `${OUT}/ui_desk.jpg`, type: 'jpeg', quality: 82 });
  await page.evaluate(() => window.__game.ui.console.detail(true));
  await sleep(800);
  await page.screenshot({ path: `${OUT}/ui_desk_detail.jpg`, type: 'jpeg', quality: 82 });
  log('ui shots done');
  await page.close();
}
console.log('errors', errors.length, JSON.stringify(errors.slice(0, 8)));
await browser.close();
