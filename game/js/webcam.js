// webcam.js: the player's real webcam. ON only while one of the guard's cameras links the player
// (links.js calls start() on link and stop() a little after unlink, so the webcam light is off the
// rest of the time). This module owns the stream, the clean captures sent to the backend and the
// cheap motion sampler the detector's stillness gate reads. It draws nothing: ui.js renders the
// CCTV inset from `video`.
//
// Never mirrored: it is a security camera, not a selfie view, so the paper reads the right way round
// for the player and the models alike.

import { typingOn } from './typing_mode.js';
import { TIMING, HOLD_BOX } from './layout.js';

const THUMB_W = 64, THUMB_H = 36;    // motion sampler resolution (grey)
// Stillness gate numbers: consecutive-frame difference below STILL_DIFF grey levels
// (mean abs, 0..255) counts as still; more than RAISE_FRAC of the thumbnail differing from the empty
// baseline by more than PIXEL_DIFF counts as "something raised".
export const MOTION = {
  // 2.0: a hand-held paper sways ~1 mm (mean diff 0.8-1.5); sensor noise alone stays under 0.9.
  STILL_DIFF: 2.0,
  PIXEL_DIFF: 24,
  RAISE_FRAC: 0.06,
  BIG_FRAC: 0.35,        // a frame-to-frame jump this big = "big motion" (paper swapped, player moved)
  FALLBACK_SEC: 3.0,     // still this long without a rise -> gate opens anyway (paper already up at link time)
  RAISED_FALLBACK_SEC: 2.0,   // raised this long with only small motion -> gate opens (presence decides)
  RAISED_MAX_DIFF: 5.0,       //   "small motion" = frame diff under this
  SOFT_DIFF: 8.0,        // "steady" also needs the mean frame diff under this (no fast swings = no blur)
  BASELINE_SEC: 0.5,     // first still stretch after start becomes the empty baseline
  ADAPT_SEC: 2.0,        // still and not raised this long -> baseline follows slowly (lighting drift)
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Pure helpers (node-testable).
export function meanAbsDiff(a, b) {
  if (!a || !b || a.length !== b.length) return 255;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}
export function changedFrac(a, b, thr = MOTION.PIXEL_DIFF) {
  if (!a || !b || a.length !== b.length) return 0;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > thr) n++;
  return n / a.length;
}
// Paper detector (pure): share of HOLD_BOX pixels in the grey thumbnail g (w x h) that are bright
// (>= luma, auto-lowered in dim pictures) and, when an empty baseline exists, differ from it by more
// than pixDiff (a white wall behind the player is not a paper).
export function paperLuma(g, luma = TIMING.PAPER_WHITE_LUMA || 170) {
  if (!g || !g.length) return luma;
  let s = 0;
  for (let i = 0; i < g.length; i++) s += g[i];
  return Math.min(luma, Math.max(95, s / g.length + 50));
}
export function paperFrac(g, base, w, h, box = HOLD_BOX, luma = TIMING.PAPER_WHITE_LUMA || 170, pixDiff = MOTION.PIXEL_DIFF) {
  if (!g || g.length !== w * h) return 0;
  const thr = paperLuma(g, luma);
  const x0 = Math.floor(box.x * w), x1 = Math.ceil((box.x + box.w) * w);
  const y0 = Math.floor(box.y * h), y1 = Math.ceil((box.y + box.h) * h);
  let n = 0, hit = 0;
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
      const i = y * w + x;
      n++;
      if (g[i] >= thr && (!base || Math.abs(g[i] - base[i]) > pixDiff)) hit++;
    }
  }
  return n ? hit / n : 0;
}

export function holdBoxPx(w, h, box = HOLD_BOX) {
  return { x: Math.round(box.x * w), y: Math.round(box.y * h), w: Math.round(box.w * w), h: Math.round(box.h * h) };
}

function noWebcamParam() {   // also typing mode (typing_mode.js): the webcam is never opened
  try { return new URLSearchParams(location.search).get('nowebcam') === '1' || typingOn(); } catch { return false; }
}

export function createWebcam() {
  // A hidden but attached <video>: detached videos can be throttled/paused by the browser.
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.autoplay = true;
  video.setAttribute('aria-hidden', 'true');
  Object.assign(video.style, { position: 'fixed', left: '-10px', top: '-10px', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
  (document.body || document.documentElement).appendChild(video);

  const grab = document.createElement('canvas');           // captures
  const gctx = grab.getContext('2d');
  const thumb = document.createElement('canvas');           // motion sampler
  thumb.width = THUMB_W; thumb.height = THUMB_H;
  const tctx = thumb.getContext('2d', { willReadFrequently: true });

  let stream = null;
  let status = noWebcamParam() ? 'missing' : 'idle';
  let reason = status === 'missing' ? 'disabled by ?nowebcam=1' : '';
  let pending = null;          // the in-flight start() promise
  let gen = 0;                 // bumps on stop(): a start that resolves after a stop is discarded
  let failedAt = 0;

  // ----- start / stop ----------------------------------------------------------------
  function start({ retry = false } = {}) {
    if (status === 'on' && stream) return Promise.resolve(true);
    if (pending) return pending;
    if (noWebcamParam()) { status = 'missing'; return Promise.resolve(false); }
    // Denied: asking again would just fail (or nag). Missing/error: retry at most every 20 s
    // ({retry: true}, used by links while the player stays linked: every 5 s after an 'error').
    if (status === 'denied') return Promise.resolve(false);
    const gap = retry && status === 'error' ? 4500 : 20000;
    if ((status === 'missing' || status === 'error') && performance.now() - failedAt < gap) return Promise.resolve(false);
    const myGen = gen;
    status = 'starting';
    pending = (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        return fail('missing', window.isSecureContext ? 'no getUserMedia in this browser' : 'not a secure context (use http://127.0.0.1)');
      }
      let s;
      try {
        try {
          s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        } catch (e) {
          if (e?.name !== 'OverconstrainedError') throw e;
          s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }
      } catch (e) {
        if (myGen !== gen) return false;   // a stale start must not touch the newer stream
        const n = e?.name || '';
        if (n === 'NotAllowedError' || n === 'SecurityError') return fail('denied', 'webcam blocked');
        if (n === 'NotFoundError' || n === 'OverconstrainedError') return fail('missing', 'no webcam found');
        if (n === 'NotReadableError' || n === 'AbortError') return fail('error', 'webcam busy (another app?)');
        return fail('error', String(e?.message || n || e));
      }
      if (myGen !== gen) { s.getTracks().forEach(t => t.stop()); return false; }   // stopped meanwhile
      stream = s;
      video.srcObject = s;
      try { await video.play(); } catch { /* muted autoplay is allowed; keep going */ }
      const ok = await waitReady(4000, s);
      if (!ok || myGen !== gen) {
        // Only this start's own stream: a stop()+start() meanwhile may own `stream` now.
        s.getTracks().forEach(t => t.stop());
        if (myGen !== gen) return false;
        stopTracks();
        return fail('error', 'webcam gave no picture');
      }
      for (const tr of s.getVideoTracks()) {
        tr.addEventListener('ended', () => { if (stream === s) { stopTracks(); fail('error', 'webcam disconnected'); } });
      }
      status = 'on';
      reason = '';
      resetMotion(true);
      startSampler();
      return true;
    })().finally(() => { if (myGen === gen) pending = null; });
    return pending;
  }

  function fail(st, why) {
    stopTracks();
    status = st;
    reason = why;
    failedAt = performance.now();
    console.warn('[webcam]', st, why);
    return false;
  }

  function stopTracks() {
    stopSampler();
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null;
    try { video.pause(); } catch { /* */ }
    video.srcObject = null;
  }

  function stop() {
    gen++;
    pending = null;
    stopTracks();
    if (status === 'on' || status === 'starting') status = 'idle';
  }

  async function waitReady(ms, s = null) {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      if (s && video.srcObject !== s) return false;
      if (video.readyState >= 2 && video.videoWidth) return true;
      await sleep(40);
    }
    return false;
  }

  const live = () => status === 'on' && !!stream && video.readyState >= 2 && video.videoWidth > 0;

  // ----- captures --------------------------------------------------------------------
  // Full frame, clean (the backend applies the camera look/degradation itself), JPEG.
  async function capture({ maxSide = 640, quality = 0.8 } = {}) {
    if (status !== 'on' || !stream) return null;
    if (!live() && !(await waitReady(1000))) return null;
    const vw = video.videoWidth, vh = video.videoHeight;
    const k = Math.min(1, maxSide / Math.max(vw, vh));
    const w = Math.max(1, Math.round(vw * k)), h = Math.max(1, Math.round(vh * k));
    if (grab.width !== w) grab.width = w;
    if (grab.height !== h) grab.height = h;
    gctx.imageSmoothingEnabled = true;
    gctx.imageSmoothingQuality = 'high';
    gctx.drawImage(video, 0, 0, w, h);
    let dataUrl;
    try { dataUrl = grab.toDataURL('image/jpeg', quality); } catch { return null; }
    return { dataUrl, w, h };
  }

  // ----- motion sampler (stillness gate) ---------------------------------------------
  // level  = fraction of the frame that differs from the empty baseline (0..1)
  // still  = seconds the frame-to-frame difference has stayed under STILL_DIFF
  // raised = level > RAISE_FRAC (something is held up in front of the camera)
  // Extras: diff (last frame-to-frame mean abs grey diff), big (a big jump happened since the last
  // motion() call), ready (gate open: raised && still >= STILL_SEC, or the FALLBACK_SEC timer),
  // fallback (ready came from the timer), baseline (an empty baseline exists).
  let sampler = null;
  let prev = null, base = null;
  let still = 0, diff = 0, level = 0, big = false;
  let lastT = 0, stillSinceArm = 0, raisedFor = 0;
  let steady = 0, paper = 0;       // steady = s with frame-to-frame changed share <= NOTE_MOTION_TOL; paper = paperFrac()
  let adapt = 0;
  let ref = null, away = 0;        // markRef(): how far the picture has strayed from a reference frame

  function readThumb() {
    try {
      tctx.drawImage(video, 0, 0, THUMB_W, THUMB_H);
      const d = tctx.getImageData(0, 0, THUMB_W, THUMB_H).data;
      const g = new Uint8Array(THUMB_W * THUMB_H);
      for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      return g;
    } catch { return null; }
  }

  function sample() {
    if (!live()) return;
    const now = performance.now() / 1000;
    const dt = lastT ? Math.min(0.5, now - lastT) : 0;
    lastT = now;
    const g = readThumb();
    if (!g) return;
    if (prev) {
      diff = meanAbsDiff(g, prev);
      if (changedFrac(g, prev) > MOTION.BIG_FRAC) big = true;
      if (diff < MOTION.STILL_DIFF) { still += dt; stillSinceArm += dt; } else { still = 0; stillSinceArm = 0; }
      // A hand-held paper sways; "steady" tolerates that (only a small share of pixels changes).
      if (changedFrac(g, prev) <= (TIMING.NOTE_MOTION_TOL ?? 0.08) && diff < MOTION.SOFT_DIFF) steady += dt; else steady = 0;
    }
    prev = g;
    if (ref) away = Math.max(away, changedFrac(g, ref));
    paper = paperFrac(g, base, THUMB_W, THUMB_H);
    if (!base) {
      // The first still stretch after start = the empty scene (auto-exposure settles first).
      if (still >= MOTION.BASELINE_SEC) base = g.slice();
      level = 0;
      return;
    }
    level = changedFrac(g, base);
    // A raised paper that keeps swaying a little never reads as "still": count how long it has been
    // up with only small motion (a big jump restarts it).
    if (level > MOTION.RAISE_FRAC && diff < MOTION.RAISED_MAX_DIFF) raisedFor += dt; else raisedFor = 0;
    // Slow baseline follow while nothing is up and the picture is still (lighting drift).
    if (level < MOTION.RAISE_FRAC * 0.5 && still > 0) {
      adapt += dt;
      if (adapt >= MOTION.ADAPT_SEC) {
        for (let i = 0; i < g.length; i++) base[i] = (base[i] * 3 + g[i]) >> 2;
        adapt = 0;
      }
    } else adapt = 0;
  }

  function startSampler() {
    stopSampler();
    const fps = TIMING.MOTION_FPS || 10;
    sampler = setInterval(sample, Math.round(1000 / fps));
  }
  function stopSampler() { if (sampler) clearInterval(sampler); sampler = null; }

  function resetMotion(dropBaseline) {
    prev = null; still = 0; diff = 0; level = 0; big = false; lastT = 0; stillSinceArm = 0; adapt = 0; raisedFor = 0; steady = 0; paper = 0;
    if (dropBaseline) base = null;
  }

  function motion() {
    const raised = !!base && level > MOTION.RAISE_FRAC;
    const stillSec = TIMING.STILL_SEC || 0.6;
    const fallback = status === 'on' && !raised && stillSinceArm >= MOTION.FALLBACK_SEC;
    const swayed = status === 'on' && raised && raisedFor >= MOTION.RAISED_FALLBACK_SEC;
    // A raised (or paper-detected) thing held steady NOTE_STILL_SEC opens the gate; sway is OK.
    const noteSec = TIMING.NOTE_STILL_SEC ?? 0.25;
    const isPaper = status === 'on' && paper >= (TIMING.PAPER_WHITE_FRAC ?? 0.22);
    const quick = status === 'on' && (raised || isPaper) && steady >= noteSec;
    const ready = status === 'on' && ((raised && still >= stillSec) || quick || fallback || swayed);
    const out = { level, still, steady, raised, raisedFor, diff, big, ready, fallback, baseline: !!base, away, paper: isPaper, paperFrac: paper };
    big = false;
    return out;
  }

  // Re-arm the gate: still timers restart (a new rise-and-settle or the fallback timer is needed).
  // {baseline: true} additionally takes the current frame as the empty scene (call it when presence
  // said "nothing", so a moved chair or new light does not keep the gate "raised").
  // {since: frame()} = the frame presence looked at: the current frame becomes the baseline only if
  // the picture hasn't changed since (a paper raised while a "nothing" answer was in flight must not
  // become the empty scene).
  function rearmMotion({ baseline = false, since = null } = {}) {
    still = 0; stillSinceArm = 0; big = false; raisedFor = 0; steady = 0;
    if (baseline && prev && (!since || changedFrac(prev, since) <= MOTION.RAISE_FRAC * 0.5)) { base = prev.slice(); level = 0; adapt = 0; }
  }
  const frame = () => (prev ? prev.slice() : null);

  // The detector marks the frame it just read; `away` (in motion()) then reports the largest
  // fraction of the picture that has differed from it since, even while the detector was paused, so
  // a paper lowered and a new one raised during a guard turn is still noticed.
  function markRef() { ref = prev ? prev.slice() : null; away = 0; }

  return {
    start, stop, markRef,
    get status() { return status; },
    get reason() { return reason; },
    get active() { return status === 'on'; },
    video,
    capture,
    holdBox: (w, h) => holdBoxPx(w, h),
    motion, rearmMotion, frame,
    // debug: the 64x36 thumbnail canvas the gate looks at
    get thumbCanvas() { return thumb; },
    get size() { return { w: video.videoWidth || 0, h: video.videoHeight || 0 }; },
  };
}
