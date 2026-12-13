// faces.js: the player's face on Dave's CCTV figure (desk_view.js), found by the 1B (MiniCPM-V 4.7).
//
// When a camera links the player (and then at most every 25 s while linked, slower after a success), with
// the webcam on, the detector idle, no paper raised and the setting on: one webcam frame is drawn into an
// offscreen canvas (never mirrored), JPEG'd in memory and sent to /api/face (two-pass face box + hair,
// length, glasses, beard, hat). The face is cropped from that same canvas (a square 1.3x the box), drawn
// small (quality faceTex px) with a heavy CCTV treatment (grey or night-green, 5 levels, scanlines,
// grain) that hides a box that is off by a little. Top colour = the pixel mean under the box, skin = the
// inner box mean. Subscribers get {canvas, appearance} (canvas null = no photo: the procedural face).
//
// Privacy: the frame and the crop live only in browser memory. Nothing is stored (only the on/off flag in
// localStorage['writeout.face']), posted anywhere else or logged; the capture canvas is cleared after use.
// Fallbacks: no face / timeout / busy -> keep the previous result (or the procedural face); head cut off ->
// procedural head; no webcam or typed notes only -> the neutral avatar.

import { meanAbsDiff, paperFrac } from './webcam.js';

const KEY = 'writeout.face';
const FIRST_DELAY = 1.5;     // s after a link (auto-exposure settles, the player stops moving)
const GAP_FAIL = 25;         // s between tries
const GAP_OK = 90;           // s after a good face (a face does not change; the 1B is kept free for notes)
const MAX_OK = 3;            // good faces per session; after that only the appearance labels could change
const MAX_TRIES = 10;        // real tries per session (busy skips not counted): a webcam that always cuts the head off stops costing 1B time
const STILL_DIFF = 4.0;      // mean grey diff between two 64x36 frames ~0.5 s apart: "low motion"
const PAPER_MAX = 0.18;      // share of the hold box that looks like paper: someone is raising a note

export const NEUTRAL = Object.freeze({ top: 0x3c4452, skin: 0xb3876a, hair: 'dark brown', length: 'short', glasses: false, beard: false, hat: false, source: 'neutral' });

// ---- pure helpers (node-testable) ----------------------------------------------------------------
/** Square crop (pixels) 1.3x the larger side of a 0-1000 box, clamped inside a w x h frame. */
export function cropSquare(box, w, h, k = 1.3) {
  const [x1, y1, x2, y2] = box.map((v, i) => (v / 1000) * (i % 2 ? h : w));
  const side = Math.min(w, h, Math.max(8, k * Math.max(x2 - x1, y2 - y1)));
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
  const x = Math.min(Math.max(0, cx - side / 2), w - side), y = Math.min(Math.max(0, cy - side / 2), h - side);
  return { x: Math.round(x), y: Math.round(y), s: Math.round(side) };
}
/** Human-readable appearance for the desk row: "short dark brown hair, glasses". */
export function describe(a) {
  if (!a) return '';
  const hair = a.length === 'bald' || a.hair === 'none' ? 'no hair' : `${a.length && a.length !== 'short' ? a.length + ' ' : 'short '}${a.hair || ''} hair`.replace(/\s+/g, ' ').trim();
  return [hair, a.glasses && 'glasses', a.beard && 'beard', a.hat && 'hat'].filter(Boolean).join(', ');
}
const toHex = (r, g, b) => ((Math.round(r) & 255) << 16) | ((Math.round(g) & 255) << 8) | (Math.round(b) & 255);
function meanRGB(ctx, x, y, w, h) {
  if (w < 2 || h < 2) return null;
  const d = ctx.getImageData(Math.round(x), Math.round(y), Math.round(w), Math.round(h)).data;
  let r = 0, g = 0, b = 0;
  const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
  return n ? [r / n, g / n, b / n] : null;
}

/**
 * The CCTV treatment: contrast stretch, 5 levels, scanlines, grain, as a duotone of the head's skin tone (dark
 * shadow -> lit skin) so the crop sits on the figure's head box without a grey "photo" square; the edge fades
 * into the exact skin colour. Night-look cameras get a green cast (the desk feed grades every picture anyway).
 */
export function cctvTreat(ctx, n, { look = 'color', skin = null, seed = 1 } = {}) {
  const img = ctx.getImageData(0, 0, n, n), d = img.data;
  const L = new Float32Array(n * n);
  const hist = new Uint32Array(256);
  for (let i = 0, j = 0; j < L.length; i += 4, j++) { L[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; hist[L[j] | 0]++; }
  const pct = (q) => { let c = 0; for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= q * L.length) return v; } return 255; };
  const lo = pct(0.04), hi = Math.max(lo + 24, pct(0.97));
  const sk = skin == null ? [176, 136, 110] : [(skin >> 16) & 255, (skin >> 8) & 255, skin & 255];
  const dark = sk.map((c) => c * 0.18), light = sk.map((c) => Math.min(255, c * 1.3 + 18));
  const tint = look === 'night' ? [0.75, 1.0, 0.78] : [1, 1, 1];
  let a = seed >>> 0;
  const rnd = () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const j = y * n + x, i = j * 4;
      let v = Math.min(1, Math.max(0, (L[j] - lo) / (hi - lo)));
      v = Math.round(v * 4) / 4;                                    // 5 levels
      if (y % 2) v *= 0.86;                                         // scanlines
      v = Math.min(1, Math.max(0, v + (rnd() - 0.5) * 0.08));       // grain
      // oval fade into the skin tone (the plane's edge meets the head box)
      const dx = (x + 0.5) / n - 0.5, dy = (y + 0.5) / n - 0.52;
      const r = Math.sqrt(dx * dx / 0.2 + dy * dy / 0.26);
      const f = Math.min(1, Math.max(0, (r - 0.8) / 0.28));
      for (let k = 0; k < 3; k++) {
        const c = (dark[k] + (light[k] - dark[k]) * v) * (1 - f) + sk[k] * f;
        d[i + k] = Math.min(255, Math.max(0, c * tint[k]));
      }
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

export function createFaces({ webcam, api, links, detector, ui, quality, layout } = {}) {
  const subs = new Set();
  let enabled = readFlag();
  let canvas = null;                   // the CCTV-treated face crop (faceTex px), browser memory only
  let appearance = { ...NEUTRAL };
  let busy = false, gen = 0, okCount = 0;
  let nextAt = Infinity, clock = 0;    // s (update-driven); Infinity = not linked / nothing planned
  let lastThumb = null, thumbAt = 0, settingAdded = false, settingTry = 0;
  const stats = { tries: 0, faces: 0, none: 0, skipped: 0, errors: 0, lastMs: 0, last: null };

  function readFlag() { try { return globalThis.localStorage?.getItem(KEY) !== '0'; } catch { return true; } }
  function writeFlag(v) { try { globalThis.localStorage?.setItem(KEY, v ? '1' : '0'); } catch { /* private mode */ } }
  const faceTex = () => { try { return quality?.p?.faceTex || 64; } catch { return 64; } };
  const emit = () => {
    const ev = { canvas: enabled ? canvas : null, appearance: { ...appearance } };
    for (const cb of [...subs]) { try { cb(ev); } catch (e) { console.warn('[faces] subscriber', e); } }
  };
  const row = (text, ok = true, ms) => { try { ui?.console?.row?.({ src: 'V4.7', step: 'face', text, ok, ms }); } catch { /* ui optional */ } };

  function dropCanvas() { if (canvas) { canvas.width = 0; canvas.height = 0; } canvas = null; }

  function setEnabled(v) {
    v = !!v;
    if (v === enabled) return;
    enabled = v;
    writeFlag(v);
    gen++;                              // an in-flight run is discarded
    if (!v) { dropCanvas(); appearance = { ...NEUTRAL }; }   // off = nothing from the webcam on the figure (colours and labels too)
    else if (links?.linked) nextAt = clock + FIRST_DELAY;
    emit();
  }

  function addSetting() {
    if (settingAdded || typeof ui?.addSetting !== 'function') return;
    settingAdded = true;
    ui.addSetting({
      id: 'face', label: "Show my face on Dave's CCTV",
      options: [{ v: 'on', label: 'On' }, { v: 'off', label: 'Off' }],
      get: () => (enabled ? 'on' : 'off'), set: (v) => setEnabled(v === 'on' || v === true),
      note: 'stays in this browser',
    });
  }
  addSetting();

  const camLook = (cam) => {
    const c = cam && layout?.CAMERAS?.[cam];
    return (c && (c.look || layout.LEVELS?.[c.level]?.look)) === 'night' ? 'night' : 'color';
  };

  try {
    // A new link starts the first try, but never cuts short the wait after a try (otherwise walking from
    // camera to camera would restart a full 4-call face run on almost every link).
    links?.onLink?.(() => {
      if (okCount >= MAX_OK || stats.tries - stats.skipped >= MAX_TRIES) return;
      nextAt = Number.isFinite(nextAt) ? Math.max(nextAt, clock + FIRST_DELAY) : clock + FIRST_DELAY;
    });
    links?.onUnlink?.(() => { /* keep the plan: it only runs while linked */ });
  } catch { /* links optional */ }

  // Everything that must hold for a capture right now ("is the player just standing there?").
  function canRun() {
    if (!enabled || busy || !webcam?.active || !links?.linked) return false;
    if (!detector || !detector.enabled || detector.busy) return false;
    const ds = typeof detector.debugState === 'function' ? detector.debugState() : null;
    if (ds && (ds.showingOpen || ds.paused > 0)) return false;
    const g = typeof webcam.frame === 'function' ? webcam.frame() : null;
    if (!g || !lastThumb || clock - thumbAt < 0.3) return false;
    if (meanAbsDiff(g, lastThumb) > STILL_DIFF) return false;
    if (paperFrac(g, null, 64, 36) > PAPER_MAX) return false;
    return true;
  }

  async function run(cam) {
    busy = true;
    const my = ++gen;
    stats.tries++;
    const t0 = performance.now();
    let grab = document.createElement('canvas');
    try {
      const v = webcam.video, vw = v?.videoWidth || 0, vh = v?.videoHeight || 0;
      if (!vw || !vh) return fail('no picture');
      const k = Math.min(1, 640 / Math.max(vw, vh));
      const w = Math.round(vw * k), h = Math.round(vh * k);
      grab.width = w; grab.height = h;
      const g = grab.getContext('2d', { willReadFrequently: true });
      g.drawImage(v, 0, 0, w, h);                          // never mirrored (a security camera)
      let jpeg = grab.toDataURL('image/jpeg', 0.85);       // in memory only: sent once, then dropped
      let r;
      try { r = await api.face(jpeg); } finally { jpeg = null; }
      if (my !== gen) return;                              // turned off / reset meanwhile
      const ms = Math.round(performance.now() - t0);
      stats.lastMs = ms; stats.last = { face: r.face, head_cut: r.head_cut, skipped: r.skipped, ms: r.ms };
      if (r.skipped) { stats.skipped++; nextAt = clock + 6; return; }   // the 1B was busy: soon, not 25 s
      if (r.error && !r.face) { stats.errors++; return fail(r.error, ms); }
      const labels = { hair: r.hair || appearance.hair, length: r.length || appearance.length, glasses: r.glasses, beard: r.beard, hat: r.hat };
      if (!r.face || !r.box) {
        stats.none++;
        row(`FACE none seen · ${(ms / 1000).toFixed(1)} s`, false, ms);
        nextAt = stats.tries - stats.skipped >= MAX_TRIES ? Infinity : clock + GAP_FAIL;
        return;
      }
      const [x1, y1, x2, y2] = r.box.map((b, i) => (b / 1000) * (i % 2 ? h : w));
      const bw = x2 - x1, bh = y2 - y1;
      const skinRGB = meanRGB(g, x1 + bw * 0.3, y1 + bh * 0.35, bw * 0.4, bh * 0.35);
      const below = y2 + bh * 0.25, stripH = Math.min(h - below, bh * 0.5);
      const topRGB = stripH > 4 ? meanRGB(g, Math.max(0, x1 - bw * 0.2), below, Math.min(w, x2 + bw * 0.2) - Math.max(0, x1 - bw * 0.2), stripH) : null;
      const next = { ...appearance, ...labels, source: 'labels' };
      if (skinRGB) next.skin = toHex(...skinRGB);
      if (topRGB) next.top = toHex(...topRGB);
      if (r.head_cut) {
        // the head is cut off at the top of the frame: the crop would be half a face -> the painted head
        appearance = next;
        stats.faces++;
        row(`FACE ${(ms / 1000).toFixed(1)} s · ${describe(next)} (head cut off: drawn face)`, true, ms);
        nextAt = stats.tries - stats.skipped >= MAX_TRIES ? Infinity : clock + GAP_FAIL;
        emit();
        return;
      }
      const n = faceTex();
      const sq = cropSquare(r.box, w, h);
      const out = canvas && canvas.width === n ? canvas : document.createElement('canvas');
      out.width = n; out.height = n;
      const oc = out.getContext('2d', { willReadFrequently: true });
      oc.imageSmoothingEnabled = true; oc.imageSmoothingQuality = 'high';
      oc.drawImage(grab, sq.x, sq.y, sq.s, sq.s, 0, 0, n, n);
      cctvTreat(oc, n, { look: camLook(cam), skin: next.skin, seed: (Date.now() & 0xffff) + 1 });
      canvas = out;
      next.source = 'photo';
      appearance = next;
      stats.faces++; okCount++;
      row(`FACE ${(ms / 1000).toFixed(1)} s · ${describe(next)}`, true, ms);
      nextAt = okCount >= MAX_OK || stats.tries - stats.skipped >= MAX_TRIES ? Infinity : clock + GAP_OK;
      emit();
    } catch (e) {
      stats.errors++;
      fail(String(e?.message || e).slice(0, 80));
    } finally {
      grab.width = 0; grab.height = 0; grab = null;          // drop the frame
      busy = false;
    }
  }
  function fail(why, ms) {
    nextAt = stats.tries - stats.skipped >= MAX_TRIES ? Infinity : clock + GAP_FAIL;
    if (ms != null) row(`FACE skipped · ${String(why).slice(0, 60)}`, false, ms);
  }

  return {
    update(dt) {
      clock += dt;
      if (!settingAdded && (settingTry += dt) > 1) { settingTry = 0; addSetting(); }
      if (!links?.linked || !webcam?.active) { lastThumb = null; return; }
      // a rolling grey thumbnail ~0.5 s old for the stillness check (webcam.frame(): a copy, no side effects)
      if (clock - thumbAt >= 0.5) {
        if (clock >= nextAt && canRun()) { const cam = links.linked; run(cam); }
        const f = typeof webcam.frame === 'function' ? webcam.frame() : null;
        if (f) { lastThumb = f; thumbAt = clock; }
      }
    },
    subscribe(cb) {
      if (typeof cb !== 'function') return () => {};
      subs.add(cb);
      try { cb({ canvas: enabled ? canvas : null, appearance: { ...appearance } }); } catch (e) { console.warn('[faces] subscriber', e); }
      return () => subs.delete(cb);
    },
    /** Screenshots / demos: a procedural test face (drawn shapes, never a photo) through the same treatment. */
    debugFace({ look = 'color' } = {}) {
      const n = faceTex();
      const out = document.createElement('canvas');
      out.width = n; out.height = n;
      const c = out.getContext('2d', { willReadFrequently: true });
      drawTestFace(c, n);
      cctvTreat(c, n, { look, skin: 0xb3876a, seed: 7 });
      dropCanvas();
      canvas = out;
      appearance = { ...appearance, top: 0x7a2a2a, skin: 0xb3876a, hair: 'dark brown', length: 'short', glasses: true, beard: false, hat: false, source: 'photo' };
      emit();
      return out;
    },
    /** Neutral avatar again (no photo, default colours). */
    reset() { gen++; dropCanvas(); appearance = { ...NEUTRAL }; okCount = 0; stats.tries = 0; stats.skipped = 0; nextAt = Infinity; emit(); },
    runNow() { if (!busy && webcam?.active) return run(links?.linked || null); return null; },
    get current() { return { canvas: enabled ? canvas : null, appearance: { ...appearance } }; },
    get enabled() { return enabled; },
    set enabled(v) { setEnabled(v); },
    get busy() { return busy; },
    get stats() { return { ...stats, okCount, nextIn: Number.isFinite(nextAt) ? Math.max(0, nextAt - clock) : null }; },
  };
}

// A drawn test face for screenshots (shapes only).
function drawTestFace(c, n) {
  c.fillStyle = '#5a6068'; c.fillRect(0, 0, n, n);
  const e = (x, y, rx, ry, f) => { c.beginPath(); c.ellipse(x * n, y * n, rx * n, ry * n, 0, 0, Math.PI * 2); c.fillStyle = f; c.fill(); };
  e(0.5, 0.56, 0.3, 0.38, '#c09070');                         // face
  c.fillStyle = '#2a1a12'; c.beginPath(); c.ellipse(0.5 * n, 0.3 * n, 0.33 * n, 0.2 * n, 0, Math.PI, 0); c.fill();   // hair
  c.fillRect(0.17 * n, 0.28 * n, 0.66 * n, 0.07 * n);
  for (const s of [-1, 1]) {
    e(0.5 + s * 0.12, 0.5, 0.06, 0.035, '#f0ece4'); e(0.5 + s * 0.12, 0.5, 0.028, 0.03, '#2a1e18');
    c.strokeStyle = '#1a1a1a'; c.lineWidth = n * 0.025; c.beginPath(); c.ellipse((0.5 + s * 0.12) * n, 0.5 * n, 0.085 * n, 0.06 * n, 0, 0, Math.PI * 2); c.stroke();
    c.strokeStyle = '#3a2418'; c.lineWidth = n * 0.03; c.beginPath(); c.moveTo((0.5 + s * 0.05) * n, 0.42 * n); c.lineTo((0.5 + s * 0.19) * n, 0.41 * n); c.stroke();
  }
  e(0.5, 0.64, 0.05, 0.025, '#9a6a52');                         // nose
  c.strokeStyle = '#6a3a30'; c.lineWidth = n * 0.03; c.beginPath(); c.moveTo(0.4 * n, 0.75 * n); c.quadraticCurveTo(0.5 * n, 0.79 * n, 0.6 * n, 0.75 * n); c.stroke();
  e(0.5, 1.02, 0.4, 0.14, '#7a2a2a');                          // collar
}
