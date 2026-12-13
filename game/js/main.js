// main.js: bootstrap. Creates speaker.js (edge arrow, shown only while no camera sees you) when present. ARCHITECTURE.md "main.js".
//
// Order: lines.json + world.json -> ui (title card up first, so nothing flashes during the ~1 s world
// build) -> renderer/scene/camera -> world (every level's shaders precompiled under the title) ->
// api, webcam, detector, player, audio, links -> director. director.start() owns the title click:
// inside that gesture it inits audio and locks the pointer; the webcam is not kept on (links.js turns
// it on only while a live camera links the player).
// Frame loop (capped at 60 fps): player, links, world, director, render, each guarded so one failing
// module logs once and the rest keep running. window.__game exposes everything for tests.
//
// URL switches (never needed to play): ?q=low|medium|high render quality (quality.js; else the stored
// choice, else auto), ?tm=none|aces tone mapping, ?exp=1.5 exposure, ?dpr=1.25 pixel-ratio cap (overrides
// the tier's), ?fps=60 frame cap (0 = uncapped). F3 in game cycles the quality. Story switches are read by the director
// (?fast=1, ?start=, ?judge=1, ?nowebcam=1, ?novoice=1, ?debug=1 = F4/F6-F10 test keys).

import * as THREE from 'three';
import * as layout from './layout.js';
import { createUI } from './ui.js';
import { createWorld } from './world.js';
import { createWebcam } from './webcam.js';
import { createAudio } from './audio.js';
import { createPlayer } from './player.js';
import { createLinks } from './links.js';
import { createDetector } from './detector.js';
import { createDirector } from './director.js';
import { createApi } from './api.js';
import { quality, fetchSystem } from './quality.js';
import { addTypingSettings } from './typing_mode.js';
import { installCrashReport } from './crash_report.js';
try { installCrashReport(); } catch (e) { console.warn('[main] crash report', e && e.message); }

const params = new URLSearchParams(location.search);
const TONE = params.get('tm') === 'none' ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
const EXPOSURE = Number(params.get('exp')) || 1.5;
const DPR_URL = Number(params.get('dpr')) || 0;   // ?dpr= overrides the tier's cap
const dprCap = () => DPR_URL || quality.p.dprCap;
const FPS_CAP = params.has('fps') ? Number(params.get('fps')) || 0 : 60;
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
const timings = { module: Math.round(performance.now()) };

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

async function boot() {
  // GET /api/system (this machine's cores, RAM, GPU, where the models run) races the JSON loads with a
  // 600 ms cap, so the Auto quality pick knows it before the world is built and load time stays the same.
  const sysP = fetchSystem('/api/system', 600);
  const [lines, records] = await Promise.all([
    getJSON('data/lines.json'),
    getJSON('data/world.json').catch((e) => { console.warn('[main] world.json', e); return null; }),
  ]);
  timings.json = Math.round(performance.now());
  await quality.useSystem(sysP);
  timings.system = Math.round(performance.now());
  const ui = createUI({ lines });
  timings.ui = Math.round(performance.now());
  ui.startStatus('loading…');
  document.getElementById('boot')?.remove();

  // ---------------- renderer / scene / camera ----------------
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: quality.p.antialias, powerPreference: 'high-performance' });
  } catch (e) {
    ui.startStatus('WebGL is not available in this browser. Try Chrome or Firefox with hardware acceleration on.');
    console.error('[main] WebGL init failed', e);
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap()));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = TONE;
  renderer.toneMappingExposure = EXPOSURE;
  renderer.shadowMap.enabled = !!quality.p.shadows;   // High: one spot-light shadow per level
  renderer.shadowMap.type = THREE.PCFShadowMap;
  (document.getElementById('stage') || document.body).appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 200);
  scene.add(camera);   // the AudioListener child gets its world matrix with the scene each frame

  await nextFrame(); await nextFrame();   // let the title card paint before the synchronous world build
  timings.painted = Math.round(performance.now());

  const world = createWorld({ scene, renderer, quality });
  timings.world = Math.round(performance.now());
  const api = createApi({ base: '' });
  const webcam = createWebcam();
  const player = createPlayer({ camera, domElement: renderer.domElement, world });
  // Default speaker when no camera is linked: the linked / last-seen one on this level, else the nearest live one.
  let links = null;
  const defaultCam = () => {
    const lvl = world.level;
    const ok = (c) => c && layout.CAMERAS[c] && layout.CAMERAS[c].level === lvl && layout.CAMERAS[c].live !== false;
    if (links && ok(links.linked)) return links.linked;
    if (links && ok(links.lastSeen)) return links.lastSeen;
    const p = player.position;
    return layout.nearestLiveCamera(lvl, p.x, p.z);
  };
  const audio = createAudio({ camera, world, ui, lines, defaultCam });
  const detector = createDetector({ webcam, api, ui, audio, world });
  links = createLinks({ player, world, webcam, detector, ui, audio });
  links.enabled = false;
  player.enabled = false;
  const sp = layout.LEVELS.B2.spawn;
  player.teleport(sp.position, sp.yaw);
  player.footsteps?.((running) => audio.footstep?.(running));

  // Light counts differ per level, so each level has its own shader programs: compile them all now
  // (under the title card) instead of hitching on the first frame after a fade.
  for (const id of layout.LEVEL_ORDER) {
    try { world.setLevel(id); renderer.compile(scene, camera); } catch (e) { console.warn('[main] precompile', id, e); }
  }
  world.setLevel('B2');
  timings.compiled = Math.round(performance.now());

  // speaker.js is optional: if it is missing or fails to load, the edge arrow is off.
  let speaker = null;
  try {
    const mod = await import('./speaker.js');
    speaker = mod.createSpeaker({ camera, world, audio, ui, links });
  } catch (e) { console.warn('[main] speaker.js not loaded (edge arrow off)', e && e.message); }
  const director = createDirector({ world, player, audio, webcam, links, detector, ui, api, lines, records, speaker });
  const inPlay = () => !['BOOT', 'TITLE', 'END'].includes(director.state);

  // Optional modules (faces: the player's face on Dave's CCTV figure; desk_view: Dave's desk with live
  // feeds). Loaded like speaker.js: a missing or failing module only logs.
  let faces = null, deskView = null;
  try { faces = (await import('./faces.js')).createFaces({ THREE, world, webcam, api, links, detector, ui, quality, layout }); } catch (e) { console.warn('[main] faces.js', e?.message); }
  try { deskView = (await import('./desk_view.js')).createDeskView({ THREE, renderer, scene, camera, world, player, links, director, ui, layout, quality, faces, records }); } catch (e) { console.warn('[main] desk_view.js', e?.message); }

  // ---------------- quality tier ----------------
  // Runtime-safe parts apply now (pixel ratio, light budget, shadows); antialiasing, materials and
  // texture sizes were fixed when the world was built and need a reload (title: reload at once).
  const applyQuality = () => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap()));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = !!quality.p.shadows;
    try { world.applyQuality?.(); } catch (e) { console.warn('[main] world.applyQuality', e); }
    try { renderer.compile(scene, camera); } catch (e) { console.warn('[main] compile after quality change', e); }
  };
  quality.onChange(() => applyQuality());
  try { addTypingSettings(ui); } catch (e) { console.warn('[main] typing settings', e?.message); }   // typing mode: type notes
  const qualityNote = (t) => `Quality: ${quality.label(t)}${quality.needsReload(quality.built, t) ? ' (antialiasing and textures apply on restart)' : ''}`;
  // Auto check after play starts: skip 1 s (level fade, shader warm-up), sample 4 s; median under
  // 40 fps -> one step down. Only while the tier is Auto; never raises.
  const autoCheck = { on: false, t0: 0, dts: [], last: 0 };
  const armAutoCheck = () => Object.assign(autoCheck, { on: quality.auto && quality.tier !== 'low', t0: 0, dts: [], last: 0 });
  armAutoCheck();
  try {
    ui.addSetting?.({
      id: 'quality', label: 'Quality',
      options: [{ v: 'auto', label: 'Auto' }, ...quality.TIERS.map((v) => ({ v, label: quality.label(v) }))],
      get: () => (quality.auto ? 'auto' : quality.tier),
      set: (v) => {
        const old = quality.tier;
        if (v === 'auto') { quality.useAuto(); armAutoCheck(); } else if (!quality.set(v, { reason: 'user' })) return;
        if (!inPlay() && quality.needsReload(quality.built, quality.tier)) { location.reload(); return; }
        if (inPlay() && quality.tier !== old) ui.hint(qualityNote(quality.tier), 3500);
      },
      note: () => `${quality.autoNote()}. Low for older or software graphics; High adds shadows and sharper detail.`,
    });
  } catch (e) { console.warn('[main] quality setting', e); }
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'F3' || e.repeat || ui.promptOpen) return;
    e.preventDefault();
    const t = quality.next();
    quality.set(t, { reason: 'user' });
    ui.refreshSettings?.();
    if (!inPlay() && quality.needsReload(quality.built, t)) { location.reload(); return; }
    ui.hint(qualityNote(t), 3500);
  });
  const autoStep = (nowMs) => {
    if (!autoCheck.on || !inPlay() || document.hidden) return;
    if (!autoCheck.t0) { autoCheck.t0 = nowMs; autoCheck.last = nowMs; return; }
    const dt = nowMs - autoCheck.last;
    autoCheck.last = nowMs;
    if (nowMs - autoCheck.t0 < 1000) return;
    autoCheck.dts.push(dt);
    if (nowMs - autoCheck.t0 < 5000) return;
    autoCheck.on = false;
    const d = autoCheck.dts.sort((a, b) => a - b)[autoCheck.dts.length >> 1] || 16;
    const fpsMed = Math.round(1000 / d);
    const slow = FPS_CAP > 0 ? Math.min(40, 0.8 * FPS_CAP) : 40;   // ?fps=30 is a cap, not a slow GPU
    const lower = fpsMed < slow && quality.auto ? quality.lower() : null;
    quality.noteFps(fpsMed, !!lower);
    if (window.__game) window.__game.autoFps = fpsMed;
    if (lower && quality.set(lower, { reason: 'auto', persist: false })) ui.hint(`Quality lowered to ${quality.label(lower)} (${fpsMed} fps). Change it on the title or with F3.`, 6000);
  };

  // Pointer lock is lost on Esc / the F10 prompt / alt-tab: a click on the view re-locks.
  renderer.domElement.addEventListener('click', () => {
    if (inPlay() && !ui.promptOpen && !player.isLocked()) player.lock();
  });
  player.controls?.addEventListener?.('unlock', () => {
    if (inPlay() && !ui.promptOpen) ui.hint(lines.hints?.['HINT-CLICK'] || 'Click to look around.', 2500);
  });

  // ---------------- hidden tab ----------------
  // rAF stops in a hidden tab, so links.update() (which turns the webcam off after an unlink) stops
  // too, while the detector's timers keep reading notes. Hidden: drop the link, webcam off, detector
  // paused. Visible again: links relinks normally on the next frames.
  let hidPause = false;
  document.addEventListener('visibilitychange', () => {
    try {
      if (document.hidden) {
        links.reset();
        webcam.stop();
        if (!hidPause) { detector.pause(); hidPause = true; }
      } else if (hidPause) {
        hidPause = false;
        detector.resume();
      }
    } catch (e) { console.warn('[main] visibilitychange', e); }
  });

  // ---------------- resize ----------------
  window.addEventListener('resize', () => {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap()));
    renderer.setSize(w, h);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
  });

  // ---------------- frame loop ----------------
  const failed = new Set();
  const step = (name, fn) => {
    try { fn(); } catch (e) { if (!failed.has(name)) { failed.add(name); console.error(`[main] ${name} failed in the frame loop`, e); } }
  };
  const fps = { value: 0, frames: 0, t0: performance.now() };
  // Frame cap on a deadline (not "time since the last frame"): a 144 Hz display then renders every
  // 2nd-3rd vsync and averages 60 fps instead of dropping to 48 (75 Hz: 60, not 37.5).
  const frameMs = FPS_CAP > 0 ? 1000 / FPS_CAP : 0;
  let next = 0;
  let last = performance.now(), lastClock = '';
  function frame(nowMs) {
    requestAnimationFrame(frame);
    if (frameMs) {
      if (nowMs < next - 1.5) return;                       // 1.5 ms slack: a 60 Hz display never drops to 30
      next = Math.max(next + frameMs, nowMs - frameMs);
    }
    const dt = Math.min(Math.max((nowMs - last) / 1000, 0), 0.1);   // tab switches -> no big jumps
    last = nowMs;
    step('player', () => player.update(dt));
    step('links', () => links.update(dt));
    step('world', () => world.update(dt, nowMs / 1000));
    if (speaker) step('speaker', () => speaker.update(dt));
    step('director', () => director.update(dt));
    step('clock', () => { const c = director.clock(); if (c !== lastClock) { lastClock = c; ui.inset.clock(c); } });
    if (faces) step('faces', () => faces.update(dt));
    if (deskView) step('desk', () => deskView.update(dt, nowMs));
    if (deskView?.ownsFrame) step('deskRender', () => deskView.render(nowMs));
    else step('render', () => renderer.render(scene, camera));
    step('autoQuality', () => autoStep(nowMs));
    fps.frames += 1;
    if (nowMs - fps.t0 >= 1000) { fps.value = Math.round((fps.frames * 1000) / (nowMs - fps.t0)); fps.frames = 0; fps.t0 = nowMs; }
  }
  requestAnimationFrame(frame);

  window.__game = {
    THREE, renderer, scene, camera, world, player, audio, webcam, links, detector, ui, api, director, speaker,
    lines, records, layout, timings, quality, faces, deskView, ready: true, finished: false,
    get fps() { return fps.value; },
    get failed() { return [...failed]; },
  };

  ui.startStatus('');
  api.health().then((h) => {
    if (['TITLE', 'BOOT'].includes(director.state)) {
      if (!h.ok) ui.startStatus('Backend offline: Dave runs on rules only. Start the game with ./play.sh');
      else if (!(h.ocr && h.jev && h.v47)) ui.startStatus(`Model servers down (${['ocr', 'jev', 'v47'].filter((k) => !h[k]).join(', ')}): rules only.`);
    }
  });

  director.start().then(() => { window.__game.finished = true; }, (e) => console.error('[main] director.start failed', e));
}

boot().catch((e) => {
  console.error('[main] boot failed', e);
  const s = document.querySelector('.start-status') || document.getElementById('boot');
  if (s) s.textContent = `Failed to start: ${(e && e.message) || e}`;
});
