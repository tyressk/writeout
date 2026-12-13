// ui.js: every piece of 2D overlay. Pure DOM + 2D canvas, no three.js.
//   subtitles (speaker label, caption slot above, grey result tags below), hints, the CCTV inset
//   (drawn here from webcam.video: look, grain, burned-in clock, dashed HOLD_BOX frame, brackets,
//   freeze + scanline, thumb icon, "already read" tick, NO SIGNAL), the processing indicator, the
//   guard's desk console (Tab / F2), close-ups, fades, cards, the title card, the DESK LOG end card
//   and the F10 typed-note prompt.
// The markup lives here (not in index.html) so a test page can import this module alone.
// Contract: ARCHITECTURE.md "UI". Game-flow calls never reject.
// Also: inset.showCrop (what the reader got + a coaching word) and inset.pulseBox, pointer() for the
// talking-camera arrow/ring (speaker.js), thumbsPrompt() chip, close-ups breakers / keyBoard /
// keyRing / daveSlip, endCard({route}). The pointer, the chip and the fallback close-ups live in ui_extras.js.

import { TIMING, HOLD_BOX, CLOCK_START, DAVE_NOTE_TEXT, PLATE } from './layout.js';
import { createPointer, createThumbsChip, closeUpHTML, closeUpCaption } from './ui_extras.js';
import { modelLines, chainLine } from './model_stats.js';

const TEMPLATE = `
  <div id="fade" class="fade"></div>
  <div id="closeup" class="closeup"><div class="closeup-box"><div class="closeup-body"></div><div class="closeup-cap"></div></div></div>
  <div id="hint" class="hint"></div>
  <div id="subs" class="subs" aria-live="polite">
    <div class="captions"></div>
    <div class="subtitle"></div>
    <div class="tags"></div>
  </div>
  <div id="inset" class="inset">
    <div class="inset-screen">
      <canvas width="480" height="270"></canvas>
      <div class="inset-scan"></div>
      <div class="inset-rec"><b></b>REC</div>
      <div class="brackets"><i></i><i></i><i></i><i></i><div class="scanline"></div></div>
      <div class="inset-thumb"></div>
      <div class="inset-tick"><svg viewBox="0 0 24 24"><path d="M4 12.5l5 5L20 6.5"/></svg>already read</div>
      <div class="inset-nosignal">NO SIGNAL<small>webcam off &middot; F10: type a note</small></div>
    </div>
  </div>
  <div id="proc" class="proc"><b></b><span class="proc-label">reading</span><i class="dots"><s>.</s><s>.</s><s>.</s></i></div>
  <div id="desk" class="desk">
    <div class="desk-head"><span class="desk-title">DAVE · REMOTE CONTROL DESK</span><span class="desk-status"></span></div>
    <div class="desk-banner"></div>
    <div class="desk-crop"></div>
    <div class="desk-rows"></div>
    <div class="desk-keys">Tab/F2 close &middot; Shift+F2 detail</div>
  </div>
  <div id="msglog" class="msglog mini"><div class="msglog-head">MESSAGE LOG <span>L to close &middot; mouse wheel to scroll</span></div><div class="msglog-rows"></div></div>
  <div id="loghint" class="loghint"><kbd>L</kbd> full message log</div>
  <div id="card" class="card"></div>
  <div id="endcard" class="endcard"></div>
  <div id="start" class="start on">
    <div class="start-inner">
      <h1 class="title">WRITE OUT</h1>
      <div class="start-check"></div>
      <p class="start-controls">
        <span><kbd>WASD</kbd> move</span><span>mouse look</span><span><kbd>SHIFT</kbd> run</span>
        <span>hold notes and thumbs up to your webcam</span><span><kbd>Tab</kbd> Dave's desk</span><span><kbd>L</kbd> message log</span><span><kbd>E</kbd> look closer</span>
      </p>
      <div class="start-settings settings"></div>
      <p class="start-click">click to start</p>
      <p class="start-status"></p>
    </div>
    <p class="start-credit"></p>
  </div>
  <div id="prompt" class="prompt">
    <form class="prompt-box" autocomplete="off">
      <label class="prompt-label"></label>
      <textarea class="prompt-input" rows="2" spellcheck="false"></textarea>
      <div class="prompt-help"><kbd>ENTER</kbd> hold it up &nbsp; <kbd>ESC</kbd> cancel &nbsp; /up /down /side /none = thumbs</div>
    </form>
  </div>
`;

const KEY_RE = /\b(SPACE|WASD|Shift|SHIFT|ESC|ENTER|Tab|F\d{1,2})\b/g;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const INSET_VIDEO_MS = 1000;   // = detector.js IDLE_POLL: one picture per model scan
const nextFrame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isTitle = l => l.length <= 32 && l === l.toUpperCase() && /[A-Z]/.test(l);
const safe = fn => (...a) => { try { return fn(...a); } catch (e) { console.warn('[ui]', e); } };

// ----- pure helpers (node-testable) ------------------------------------------------------
export function readingTime(text) {
  const n = String(text ?? '').length;
  return clamp(TIMING.SUB_BASE + n / TIMING.SUB_CPS, TIMING.SUB_MIN, TIMING.SUB_MAX);
}
export function camLabel(id) {
  const m = /^CAM\s*(\d+)$/i.exec(String(id || ''));
  return m ? `CAM ${m[1]}` : String(id || 'CAM');
}
function clockSec(s) {
  const [h, m, x] = String(s).split(':').map(Number);
  return (h || 0) * 3600 + (m || 0) * 60 + (x || 0);
}
export function fmtClock(sec) {
  const s = ((Math.floor(sec) % 86400) + 86400) % 86400;
  const p = n => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}
// "00:06:19 [V4.7] see      note, note (2/2)   0.27s" as fields (the DOM lays them out in a grid).
// Is this the note-reading tag (`[read: "..."]`)? Those never reach the screen.
export function isReadTag(text) { return typeof text === 'string' && /^\s*\[\s*read\s*:/i.test(text); }

export function formatRow(row, lineText) {
  const src = String(row.src || 'GAME');
  let step = String(row.step || '');
  let text = String(row.text ?? '');
  if (src === 'SAY') {
    const id = row.line || (lineText(text) != null ? text : null) || (lineText(step) != null ? step : null);
    if (id) {   // the id goes in front of the subtitle text (ids are too long for the step column)
      const t = lineText(id);
      step = 'say';
      const rest = text === id ? '' : text.replace(id, '').trim();
      text = `${id}  ${t != null && !rest.includes(t) ? `"${t}"` : rest}`.trim();
    }
  }
  const ms = typeof row.ms === 'number' && Number.isFinite(row.ms) ? `${(row.ms / 1000).toFixed(2)}s` : '';
  return { src: `[${src}]`, step: step.slice(0, 14), text, ms };
}
// DESK LOG stats: an object (known keys get fixed wording), a string, or a list of strings.
const STAT_WORDS = [
  [['notes_read', 'notes', 'read', 'notesRead'], 'Notes read'],
  [['gestures', 'gestures_read', 'gesturesRead'], 'Thumbs read'],
  [['model_choices', 'modelChoices', 'choices'], 'Model choices'],
  [['checked', 'checked_before_acting', 'checks', 'checkedBeforeActing'], 'Checked before acting'],
  [['saidNo', 'said_no'], 'Dave said no'],
  [['askedFirst', 'asked_first'], 'Asked you first'],
  [['doors_opened', 'doorsOpened', 'opened'], 'Doors opened'],
  [['wrong_doors', 'wrong_doors_left_open', 'wrongDoors', 'wrongDoorsLeftOpen'], 'Wrong doors left open'],
];
const SENT_BACK = ['sent_back', 'rejected', 'sentBack', 'notes_rejected'];
export function formatStats(stats) {
  if (!stats) return '';
  if (typeof stats === 'string') return stats;
  if (Array.isArray(stats)) return stats.join(' · ');
  const used = new Set();
  const parts = [];
  for (const [keys, word] of STAT_WORDS) {
    const k = keys.find(x => x in stats);
    if (k === undefined) continue;
    used.add(k);
    let s = `${word} ${stats[k]}`;
    if (word === 'Notes read') {
      const r = SENT_BACK.find(x => x in stats);
      if (r !== undefined) { used.add(r); if (stats[r]) s += ` (${stats[r]} sent back as unreadable)`; }
    }
    parts.push(s);
  }
  for (const r of SENT_BACK) if (r in stats && !used.has(r)) { used.add(r); parts.push(`Sent back ${stats[r]}`); }
  for (const [k, v] of Object.entries(stats)) {
    if (used.has(k) || (typeof v !== 'number' && typeof v !== 'string')) continue;
    const w = k.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    parts.push(`${w[0].toUpperCase()}${w.slice(1)} ${v}`);
  }
  return parts.join(' · ');
}

// ----- the module --------------------------------------------------------------------------
export function createUI({ lines = null } = {}) {
  let L = lines || {};
  let root = document.getElementById('ui');
  if (!root) { root = document.createElement('div'); root.id = 'ui'; document.body.appendChild(root); }
  if (!root.querySelector('#subs')) root.insertAdjacentHTML('beforeend', TEMPLATE);
  document.getElementById('boot')?.remove();
  const $ = sel => root.querySelector(sel);
  const el = {
    fade: $('#fade'), closeup: $('#closeup'), hint: $('#hint'), subs: $('#subs'), captions: $('.captions'),
    subtitle: $('.subtitle'), tags: $('.tags'), inset: $('#inset'), proc: $('#proc'), desk: $('#desk'),
    card: $('#card'), endcard: $('#endcard'), start: $('#start'), startStatus: $('.start-status'),
    prompt: $('#prompt'), msglog: $('#msglog'), msgRows: $('.msglog-rows'), loghint: $('#loghint'),
  };
  const params = (() => { try { return new URLSearchParams(location.search); } catch { return new URLSearchParams(); } })();
  const ptr = createPointer(root);
  const chip = createThumbsChip(el.subs);
  const lineText = id => (L.lines && L.lines[id] ? L.lines[id].text : null);

  // Game clock fallback for the inset / console when nobody feeds clock(): CLOCK_START + time since
  // the start click (director.clock() uses the same rule; its value wins once given).
  let t0 = performance.now();
  let clockText = null, clockAt = 0;
  // Once fed, it runs on from the last value fed (no jump back if the feeder pauses).
  const gameClock = () => (clockText
    ? fmtClock(clockSec(clockText) + (performance.now() - clockAt) / 1000)
    : fmtClock(clockSec(CLOCK_START) + (performance.now() - t0) / 1000));

  // ===== message log (lines can go by too fast; L re-reads them) =============================
  let logOpen = false;
  // pending: the line is on screen as a subtitle; it shows in the mini log once the subtitle ends (L shows it at once)
  const logLine = safe((speaker, text, pending = false) => {
    const t = String(text || '').trim();
    if (!t) return;
    const spk = String(speaker || '').toUpperCase();
    const row = document.createElement('div');
    row.className = `msglog-row spk-${esc(spk.toLowerCase())}${pending ? ' pending' : ''}`;
    row.innerHTML = `<span class="msglog-time">${esc(gameClock())}</span><span class="msglog-spk">${esc(spk)}</span><span class="msglog-txt">${esc(t)}</span>`;
    el.msgRows.appendChild(row);
    while (el.msgRows.children.length > 300) el.msgRows.firstChild.remove();
    if (logOpen) el.msglog.scrollTop = el.msglog.scrollHeight;
    return row;
  });
  const toggleLog = safe((on) => {
    logOpen = on === undefined ? !logOpen : !!on;
    el.msglog.classList.toggle('on', logOpen);
    el.msglog.classList.toggle('mini', !logOpen);
    if (logOpen) el.msglog.scrollTop = el.msglog.scrollHeight;
  });
  window.addEventListener('wheel', (e) => { if (logOpen) el.msglog.scrollTop += e.deltaY; }, { passive: true });

  // ===== subtitles, tags, captions =========================================================
  let subTimer = null, subSafety = null, subTagEl = null, subRow = null;
  const subToLog = () => { if (subRow) { subRow.classList.remove('pending'); subRow = null; } };
  // DAVE = the remote voice (plain); GUARD / KEMI speak in person (warm colour, class inperson).
  const subtitle = safe(({ speaker = 'DAVE', text = '', tag = null } = {}) => {
    clearTimeout(subTimer); clearTimeout(subSafety);
    const spk = String(speaker || '').toUpperCase();
    el.subtitle.className = `subtitle on ${spk === 'GUARD' || spk === 'KEMI' ? 'inperson' : ''} spk-${esc(spk.toLowerCase())}`;
    if (isReadTag(tag)) tag = null;
    subToLog();
    subRow = logLine(spk, text, true) || null;
    el.subtitle.innerHTML = `<div class="sub">${spk ? `<span class="spk">${esc(spk)}</span>` : ''}<span class="txt">${esc(text)}</span></div>`;
    if (subTagEl) { expireTag(subTagEl, 8000); subTagEl = null; }
    if (tag) subTagEl = addTag(tag, 0);
    // Safety: if the caller never clears (a module died mid-line), the line still goes away.
    subSafety = setTimeout(clearSubtitle, (readingTime(text) + 20) * 1000);
  });
  const clearSubtitle = safe(() => {
    clearTimeout(subSafety);
    subToLog();
    el.subtitle.classList.remove('on');
    clearTimeout(subTimer);
    subTimer = setTimeout(() => { if (!el.subtitle.classList.contains('on')) el.subtitle.innerHTML = ''; }, 300);
    if (subTagEl) { expireTag(subTagEl, 8000); subTagEl = null; }
  });
  function addTag(text, ms = 8000) {
    const t = document.createElement('div');
    t.className = 'tag';
    t.textContent = String(text);
    el.tags.appendChild(t);
    requestAnimationFrame(() => t.classList.add('on'));
    while (el.tags.children.length > 4) el.tags.firstElementChild.remove();
    if (ms > 0) expireTag(t, ms);
    return t;
  }
  function expireTag(t, ms) {
    clearTimeout(t._timer);
    t._timer = setTimeout(() => { t.classList.remove('on'); setTimeout(() => t.remove(), 500); }, ms);
  }
  // The note reading is never shown on screen (lines.json tags.console_only ['read']): a
  // `[read: "..."]` tag is dropped here; the reading is on the Tab console and the end card only.
  const tag = safe((text, ms = 8000) => { if (text && !isReadTag(text)) addTag(text, ms); });
  const caption = safe((text, ms = 3500) => {
    if (!text) return;
    const c = document.createElement('div');
    c.className = 'caption';
    c.textContent = String(text);
    el.captions.appendChild(c);
    requestAnimationFrame(() => c.classList.add('on'));
    while (el.captions.children.length > 2) el.captions.firstElementChild.remove();
    setTimeout(() => { c.classList.remove('on'); setTimeout(() => c.remove(), 500); }, Math.max(800, ms));
  });

  // ===== hints ==============================================================================
  let hintTimer = null, startOpen = true, pendingHint = null;
  const shownHints = new Set();
  const hint = safe((text, ms = 4000) => {
    clearTimeout(hintTimer);
    if (!text) { el.hint.classList.remove('on'); return; }
    if (startOpen) { pendingHint = { text, ms }; return; }
    el.hint.innerHTML = esc(text).replace(KEY_RE, '<kbd>$1</kbd>');
    el.hint.classList.add('on');
    if (ms > 0 && Number.isFinite(ms)) hintTimer = setTimeout(() => el.hint.classList.remove('on'), ms);
  });
  const hintOnce = safe((id, text, ms = 4000) => {
    if (shownHints.has(id)) return false;
    const t = text || (L.hints && L.hints[id]);
    if (!t) return false;
    shownHints.add(id);
    hint(t, ms);
    return true;
  });

  // ===== processing indicator ===============================================================
  const processing = safe((on, label = 'reading') => {
    el.proc.querySelector('.proc-label').textContent = String(label || 'reading');
    el.proc.classList.toggle('on', !!on);
  });

  // ===== CCTV inset =========================================================================
  const inset = createInset();
  function createInset() {
    const box = el.inset;
    const screen = box.querySelector('.inset-screen');
    const canvas = box.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    const br = box.querySelector('.brackets');
    const thumbEl = box.querySelector('.inset-thumb');
    const tickEl = box.querySelector('.inset-tick');
    const noise = [0, 1, 2].map(() => ctx.createPattern(makeNoise(128), 'repeat'));
    const grainPat = ctx.createPattern(makeNoise(64, 0.5), 'repeat');

    let visible = false, video = null, look = 'color', cam = '', nosig = false;
    let frozen = false, staticUntil = 0, shownAt = 0, raf = 0, lastDraw = 0, seq = 0;
    let thumbTimer = null, tickTimer = null, shownLost = false;
    // Coaching: the crop the reader got, shown instead of the live picture until cropUntil.
    let crop = null, cropUntil = 0, pulseUntil = 0;

    function fit() {
      const vw = video?.videoWidth, vh = video?.videoHeight;
      const W = 480, H = vw && vh ? Math.round(W * vh / vw) : 270;
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; measure(); }
    }
    function measure() {
      const h = visible ? box.getBoundingClientRect().height : 0;
      root.style.setProperty('--inset-h', `${Math.round(h)}px`);
    }
    const videoLive = () => !!video && video.readyState >= 2 && video.videoWidth > 0 && !!video.srcObject;

    function drawStatic(W, H) {
      ctx.fillStyle = '#111';
      ctx.fillRect(0, 0, W, H);
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.scale(2, 2);
      ctx.translate(-Math.random() * 128, -Math.random() * 128);
      ctx.fillStyle = noise[(Math.random() * 3) | 0];
      ctx.fillRect(0, 0, W / 2 + 128, H / 2 + 128);
      ctx.restore();
      for (let i = 0; i < 3; i++) {   // rolling bands
        ctx.fillStyle = `rgba(255,255,255,${0.05 + Math.random() * 0.12})`;
        ctx.fillRect(0, Math.random() * H, W, 3 + Math.random() * 14);
      }
    }
    function drawVideo(W, H) {
      ctx.save();
      ctx.filter = look === 'night' ? 'grayscale(1) contrast(1.35) brightness(1.55)' : 'grayscale(0.88) contrast(1.15) brightness(1.03)';
      ctx.drawImage(video, 0, 0, W, H);   // never mirrored
      ctx.restore();
      if (look === 'night') {             // green-grey night vision
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = '#8fdc9a';
        ctx.fillRect(0, 0, W, H);
        ctx.globalCompositeOperation = 'screen';
        ctx.fillStyle = 'rgba(20,48,26,0.35)';
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }
      ctx.save();                         // grain
      ctx.globalAlpha = look === 'night' ? 0.34 : 0.2;
      ctx.globalCompositeOperation = 'overlay';
      ctx.translate(-Math.random() * 64, -Math.random() * 64);
      ctx.fillStyle = grainPat;
      ctx.fillRect(0, 0, W + 64, H + 64);
      ctx.restore();
      if (Math.random() < 0.08) {         // occasional sync band
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        ctx.fillRect(0, Math.random() * H, W, 4 + Math.random() * 16);
      }
    }
    function drawChrome(W, H) {
      // dashed "hold it here" frame, in frame coordinates (what is inside the dashes is what is read)
      ctx.save();
      ctx.setLineDash([9, 7]);
      const pulse = performance.now() < pulseUntil;
      if (pulse) {   // advice 'frame': the box pulses amber so the player sees where the paper goes
        const k = 0.5 + 0.5 * Math.sin(performance.now() / 1000 * Math.PI * 4);
        ctx.lineWidth = 3 + 2 * k;
        ctx.strokeStyle = `rgba(255,190,80,${0.55 + 0.45 * k})`;
      } else {
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(235,240,232,0.55)';
      }
      ctx.strokeRect(HOLD_BOX.x * W + 1, HOLD_BOX.y * H + 1, HOLD_BOX.w * W - 2, HOLD_BOX.h * H - 2);
      ctx.restore();
      // burned-in label + clock
      const label = `${camLabel(cam)} · ${shownLost ? 'NO SIGNAL' : 'LIVE'} · ${gameClock()}`;
      ctx.font = '600 15px ui-monospace, "DejaVu Sans Mono", Menlo, Consolas, monospace';
      ctx.textBaseline = 'top';
      const w = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(6, 6, w + 12, 22);
      ctx.fillStyle = look === 'night' ? 'rgba(200,255,205,0.95)' : 'rgba(238,240,232,0.95)';
      ctx.fillText(label, 12, 10);
    }
    // The crop the reader got, fitted inside the frame, an amber WHAT I SEE label and a coaching word.
    function drawCrop(W, H) {
      ctx.fillStyle = '#0b0c0d';
      ctx.fillRect(0, 0, W, H);
      const img = crop.img;
      const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
      const top = 30, bottom = crop.hint ? 34 : 8;
      const k = Math.min((W - 16) / iw, (H - top - bottom) / ih);
      const w = iw * k, h = ih * k, x = (W - w) / 2, y = top + (H - top - bottom - h) / 2;
      ctx.save();
      ctx.filter = look === 'night' ? 'grayscale(1) contrast(1.2) brightness(1.2)' : 'grayscale(0.85) contrast(1.1)';
      ctx.drawImage(img, x, y, w, h);
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,190,80,0.9)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
      ctx.font = '700 15px ui-monospace, "DejaVu Sans Mono", Menlo, Consolas, monospace';
      ctx.textBaseline = 'top';
      const lab = `${crop.label} · ${camLabel(cam)}`;
      const lw = ctx.measureText(lab).width;
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillRect(6, 6, lw + 12, 22);
      ctx.fillStyle = '#ffc25a';
      ctx.fillText(lab, 12, 10);
      if (crop.hint) {
        ctx.font = '800 17px ui-monospace, "DejaVu Sans Mono", Menlo, Consolas, monospace';
        const hw = ctx.measureText(crop.hint).width;
        const blink = Math.floor(performance.now() / 450) % 2 === 0;
        ctx.fillStyle = blink ? '#ffc25a' : 'rgba(255,194,90,0.75)';
        ctx.fillRect((W - hw) / 2 - 10, H - 30, hw + 20, 24);
        ctx.fillStyle = '#111';
        ctx.fillText(crop.hint, (W - hw) / 2, H - 26);
      }
    }
    function frame(ts) {
      raf = visible ? requestAnimationFrame(frame) : 0;
      // The live picture refreshes at the rate the model scans the webcam (detector
      // IDLE_POLL = 1 s), not 15-60 fps. Static/crop overlays still animate at ~15 fps.
      const _static = performance.now() < staticUntil || nosig || !videoLive();
      if (ts - lastDraw < ((crop || _static) ? 66 : INSET_VIDEO_MS)) return;
      lastDraw = ts;
      try {
        if (crop && performance.now() < cropUntil) {
          if (crop.img.complete && (crop.img.naturalWidth || 0) > 0) { fit(); drawCrop(canvas.width, canvas.height); }
          return;
        }
        if (crop) { crop = null; box.classList.remove('crop'); }
        if (video && videoLive()) fit();
        const W = canvas.width, H = canvas.height;
        const inStatic = performance.now() < staticUntil || nosig || !videoLive();
        if (frozen && !inStatic) return;  // keep the captured frame (clock freezes with it)
        // No picture 2.5 s after showing (webcam denied / slow / missing): say so, even if nobody calls noSignal().
        const lost = nosig || (!videoLive() && performance.now() - shownAt > 2500);
        if (lost !== shownLost) { shownLost = lost; box.classList.toggle('nosignal', lost); }
        if (inStatic) drawStatic(W, H); else drawVideo(W, H);
        drawChrome(W, H);
      } catch (e) { /* a bad frame must not kill the loop */ }
    }
    function startLoop() { if (!raf) raf = requestAnimationFrame(frame); }

    const show = (camId, { look: lk = 'color', video: v = null } = {}) => {
      try {
        const my = ++seq;
        const wasVisible = visible;
        const changed = wasVisible && camId !== cam;
        cam = camId || cam; look = lk === 'night' ? 'night' : 'color';
        if (v) video = v;
        box.classList.toggle('night', look === 'night');
        // static burst: hides the webcam start (and the cut between two cameras)
        staticUntil = performance.now() + (wasVisible ? (changed ? 250 : 0) : 450);
        if (!wasVisible) { frozen = false; brackets('off'); thumb(null); scan(false); crop = null; cropUntil = 0; box.classList.remove('crop'); }
        visible = true; shownAt = performance.now();
        root.classList.add('inset-on');
        box.classList.remove('leaving');
        box.classList.add('on');
        startLoop();
        requestAnimationFrame(measure);
        return sleep(wasVisible ? 0 : 380).then(() => { if (my === seq) measure(); });
      } catch (e) { console.warn('[ui] inset.show', e); return Promise.resolve(); }
    };
    const hide = () => {
      try {
        if (!visible) return Promise.resolve();
        const my = ++seq;
        staticUntil = performance.now() + 10000;   // drop out through static
        frozen = false;
        return sleep(260).then(() => {
          if (my !== seq) return;
          box.classList.add('leaving');
          box.classList.remove('on');
          root.classList.remove('inset-on');
          return sleep(350).then(() => {
            if (my !== seq) return;
            visible = false; video = null; crop = null; cropUntil = 0;
            box.classList.remove('leaving', 'crop');
            brackets('off'); thumb(null); scan(false);
            tickEl.classList.remove('on');
            measure();
          });
        });
      } catch (e) { console.warn('[ui] inset.hide', e); return Promise.resolve(); }
    };
    function toFrac(b) {
      if (!b) return HOLD_BOX;
      if (b.x <= 1 && b.y <= 1 && b.w <= 1 && b.h <= 1) return b;
      const W = video?.videoWidth || 1280, H = video?.videoHeight || 720;   // pixels of the video frame
      return { x: b.x / W, y: b.y / H, w: b.w / W, h: b.h / H };
    }
    function place(b) {
      br.style.left = `${b.x * 100}%`; br.style.top = `${b.y * 100}%`;
      br.style.width = `${b.w * 100}%`; br.style.height = `${b.h * 100}%`;
    }
    function brackets(mode = 'off', b) {
      if (mode === 'corners') {
        const h = HOLD_BOX, m = 0.035;
        place({ x: h.x - m, y: h.y - m, w: h.w + 2 * m, h: h.h + 2 * m });
        br.className = 'brackets corners';
      } else if (mode === 'snap') {
        br.className = 'brackets corners';
        void br.offsetWidth;
        place(toFrac(b));
        br.className = 'brackets snap';
      } else br.className = 'brackets';
    }
    function scan(on) { br.classList.toggle('scan', !!on); }
    function thumb(g) {
      clearTimeout(thumbTimer);
      if (!g || g === 'none') {
        if (g === 'none') { thumbEl.className = 'inset-thumb on none'; thumbEl.innerHTML = thumbSvg('?'); thumbTimer = setTimeout(() => thumb(null), 1500); }
        else thumbEl.className = 'inset-thumb';
        return;
      }
      const kind = g === '?' ? 'seen' : g;
      if (g === 'thumbs_up' || g === 'thumbs_down') chip.answered(g);
      thumbEl.className = `inset-thumb on ${kind}`;
      thumbEl.innerHTML = thumbSvg(g);
      if (g !== '?') thumbTimer = setTimeout(() => thumb(null), 3000);
    }
    // showCrop(dataUrl, {label, ms, hint}): freeze the inset on the crop the reader got. Only while
    // the inset is up (the webcam is on only while linked). ms <= 30 is taken as seconds.
    function showCrop(dataUrl, { label = 'WHAT I SEE', ms = (TIMING.CROP_SHOW || 2.5) * 1000, hint = '' } = {}) {
      if (!dataUrl || !visible) return false;
      const img = new Image();
      img.src = String(dataUrl);
      const dur = Number(ms) > 30 ? Number(ms) : (Number(ms) || 2.5) * 1000;
      crop = { img, label: String(label || 'WHAT I SEE').toUpperCase(), hint: String(hint || '').toUpperCase().slice(0, 24) };
      cropUntil = performance.now() + dur;
      box.classList.add('crop');
      lastDraw = 0;
      return true;
    }
    function pulseBox(ms = 2500) {
      pulseUntil = performance.now() + (Number(ms) > 30 ? Number(ms) : 2500);
      lastDraw = 0;
    }
    function tick() {
      clearTimeout(tickTimer);
      tickEl.classList.remove('on'); void tickEl.offsetWidth;
      tickEl.classList.add('on');
      tickTimer = setTimeout(() => tickEl.classList.remove('on'), 2600);
    }
    return {
      show, hide,
      get visible() { return visible; },
      get camera() { return visible ? cam : null; },
      get look() { return look; },
      clock: safe(text => { clockText = String(text); clockAt = performance.now(); }),
      noSignal: safe(on => { nosig = !!on; shownLost = nosig; box.classList.toggle('nosignal', nosig); }),
      brackets: safe(brackets),
      freeze: safe(on => { frozen = !!on; box.classList.toggle('frozen', frozen); }),
      scan: safe(scan),
      thumb: safe(thumb),
      tick: safe(tick),
      showCrop: safe(showCrop),
      pulseBox: safe(pulseBox),
      get showingCrop() { return !!crop && performance.now() < cropUntil; },
      canvas,
      _screen: screen,
      _measure: measure,
    };
  }

  // ===== desk console =======================================================================
  const deskConsole = createConsole();
  function createConsole() {
    const panel = el.desk;
    const rowsEl = panel.querySelector('.desk-rows');
    const banner = panel.querySelector('.desk-banner');
    const statusEl = panel.querySelector('.desk-status');
    const cropEl = panel.querySelector('.desk-crop');
    const handled = new WeakSet();     // one toggle per key event, whoever listens (ui and director)
    const st = {};
    const rowSubs = new Set();
    let view = null;
    // Follow the newest row unless the reader scrolled up (layout changes such as the crop thumbnail
    // appearing at the top shrink the list without a scroll event, so a pre-append "near bottom" test
    // would lose the tail).
    let stick = true;
    rowsEl.addEventListener('scroll', () => { stick = rowsEl.scrollHeight - rowsEl.scrollTop - rowsEl.clientHeight < 40; }, { passive: true });
    const follow = () => { if (stick) { rowsEl.scrollTop = rowsEl.scrollHeight; requestAnimationFrame(() => { if (stick) rowsEl.scrollTop = rowsEl.scrollHeight; }); } };
    function setOpen(on) {
      panel.classList.toggle('on', !!on);
      root.classList.toggle('desk-on', !!on);
      root.classList.toggle('deskview-on', !!on && !!view);
      if (view) { try { view.setOpen(!!on); } catch (e) { console.warn('[ui] desk view', e); } }
      inset._measure?.();
      if (on) { stick = true; follow(); }
    }
    function toggle() {
      const ev = typeof window !== 'undefined' ? window.event : null;
      if (ev && (ev.type === 'keydown' || ev.type === 'keyup')) { if (handled.has(ev)) return; handled.add(ev); }
      setOpen(!panel.classList.contains('on'));
    }
    function detail(on) {
      const ev = typeof window !== 'undefined' ? window.event : null;
      if (ev && ev.type === 'keydown') { if (handled.has(ev)) return; handled.add(ev); }
      const v = on === undefined ? !panel.classList.contains('detail') : !!on;
      panel.classList.toggle('detail', v);
      follow();
    }
    function image(dataUrl, cap = 'crop') {
      if (!dataUrl) return;
      cropEl.innerHTML = `<figure><img src="${esc(dataUrl)}" alt=""><figcaption>${esc(cap)}</figcaption></figure>`;
    }
    function row(r) {
      if (!r || typeof r !== 'object') return;
      const f = formatRow(r, lineText);
      const d = document.createElement('div');
      const src = String(r.src || 'GAME').replace(/[^A-Z0-9.]/gi, '');
      d.className = `row src-${src.replace('.', '')}${r.ok === false ? ' bad' : ''}${r.detail ? ' det' : ''}${r.typed ? ' typed' : ''}`;
      // No clock on the row: the last clock fed to the inset (the director's), not a wall-clock guess.
      const t = r.clock || r.t || r.time || clockText || gameClock();
      d.innerHTML = `<span class="c">${esc(t)}</span><span class="s">${esc(f.src)}</span><span class="p">${esc(f.step)}</span>` +
        `<span class="x">${r.badge === '1B' || r.badge === 'rule' ? `<b class="by by-${r.badge === '1B' ? 'm' : 'r'}">${r.badge}</b> ` : ''}` +
        `${esc(f.text)}${r.typed ? ' <em>TYPED</em>' : ''}</span><span class="m">${esc(f.ms)}</span>`;
      const img = r.image || r.crop_image || r.cropImage;
      if (img) {
        d.insertAdjacentHTML('beforeend', `<img class="thumbimg" src="${esc(img)}" alt="">`);
        image(img, `${t} crop`);
      }
      rowsEl.appendChild(d);
      while (rowsEl.children.length > 500) rowsEl.firstElementChild.remove();
      follow();
      for (const cb of rowSubs) { try { cb(r); } catch (e) { console.warn('[ui] console.onRow', e); } }
    }
    // The full desk view (desk_view.js): it docks this panel as its RECORDS terminal and opens with it.
    function attachView(v) {
      view = v || null;
      try { view?.mount?.(panel); } catch (e) { console.warn('[ui] desk view mount', e); }
      panel.classList.toggle('docked', !!view);
      if (view && panel.classList.contains('on')) {
        // ?judge=1 opens the panel at boot; docked, that panel is the full-screen desk, which would
        // hide the game. Start closed: Tab / F2 opens the desk with the records inside it.
        if (params.get('judge') === '1') setOpen(false);
        else { try { view.setOpen(true); } catch (e) { console.warn('[ui] desk view', e); } }
      }
    }
    function status(s = {}) {
      Object.assign(st, s);
      const parts = [];
      if ('agent' in st) parts.push(`<b class="${st.agent === 'online' || st.agent === true ? 'ok' : 'off'}">AGENT ${st.agent === 'online' || st.agent === true ? 'ONLINE' : 'OFFLINE'}</b>`);
      for (const k of ['ocr', 'jev', 'v47', 'webcam']) if (k in st) parts.push(`<span class="${st[k] === true || st[k] === 'on' || st[k] === 'online' ? 'ok' : 'off'}">${k.toUpperCase()}</span>`);
      statusEl.innerHTML = parts.join(' ');
      const offline = 'agent' in st && !(st.agent === 'online' || st.agent === true);
      banner.textContent = offline ? ((L.hints && L.hints['HINT-OFFLINE']) || 'AGENT OFFLINE: rules only') : '';
      banner.classList.toggle('on', offline);
    }
    if (params.get('judge') === '1') setOpen(true);
    return {
      toggle: safe(toggle),
      get open() { return panel.classList.contains('on'); },
      set open(v) { setOpen(v); },
      detail: safe(detail),
      get detailOn() { return panel.classList.contains('detail'); },
      row: safe(row),
      rows: safe(list => (list || []).forEach(row)),
      image: safe(image),
      status: safe(status),
      clear: safe(() => { rowsEl.innerHTML = ''; cropEl.innerHTML = ''; }),
      onRow(cb) { if (typeof cb !== 'function') return () => {}; rowSubs.add(cb); return () => rowSubs.delete(cb); },
      attachView: safe(attachView),
      get view() { return view; },
      get statusState() { return { ...st }; },
    };
  }

  // Tab / F2 toggle the desk, Shift+F2 detail rows. The director may bind the same keys: toggle()
  // dedupes per key event, so the panel flips once either way. Keys inside the F10 prompt never
  // get here (the prompt stops propagation).
  window.addEventListener('keydown', e => {
    if (startOpen || endOpen) return;
    if (e.code === 'F2' && e.shiftKey) { e.preventDefault(); deskConsole.detail(); }
    else if (e.code === 'F2' || e.code === 'Tab') { e.preventDefault(); if (!e.repeat) deskConsole.toggle(); }
  });

  // ===== close-ups ==========================================================================
  const closeUp = safe((id, canvas) => {
    const body = el.closeup.querySelector('.closeup-body');
    const cap = el.closeup.querySelector('.closeup-cap');
    if (!id) { el.closeup.classList.remove('on'); return; }
    body.innerHTML = '';
    if (canvas && canvas.width) {
      const c = document.createElement('canvas');   // a copy: the original stays a three.js texture
      c.width = canvas.width; c.height = canvas.height;
      c.getContext('2d').drawImage(canvas, 0, 0);
      body.appendChild(c);
    } else if (id === 'plate') {
      // old code ground off (scuffed strip), new code engraved, NEW CODE tape. No crossed-out code.
      body.innerHTML = `<div class="paper plate"><small>${esc(PLATE.small || '')}</small><i class="ground" aria-hidden="true"></i>` +
        `<b class="engraved">${esc(PLATE.code || PLATE.handwritten || '')}</b><em class="tape">${esc(PLATE.tape || 'NEW CODE')}</em></div>`;
    } else if (closeUpHTML(id)) {
      body.innerHTML = closeUpHTML(id);
    } else {
      body.innerHTML = `<div class="paper note">${esc(DAVE_NOTE_TEXT)}</div>`;
    }
    cap.textContent = id === 'daveNote' ? 'step back to stop reading' : closeUpCaption(id);
    el.closeup.className = `closeup on ${esc(id)}`;
  });

  // ===== fades and cards ====================================================================
  let fadeSeq = 0;
  async function fade(toBlack, ms = 1200) {
    try {
      const seq = ++fadeSeq;
      el.fade.style.transitionDuration = `${Math.max(0, ms)}ms`;
      if (ms <= 0) { el.fade.classList.toggle('on', !!toBlack); return; }
      await nextFrame();
      if (seq !== fadeSeq) return;
      el.fade.classList.toggle('on', !!toBlack);
      await sleep(ms);
    } catch (e) { console.warn('[ui] fade', e); }
  }
  let cardSeq = 0;
  async function card(list, ms = 4000) {
    try {
      const seq = ++cardSeq;
      const arr = Array.isArray(list) ? list : [String(list)];
      el.card.innerHTML = '<div class="card-inner">' + arr.map(l =>
        isTitle(String(l)) ? `<div class="card-title">${esc(l)}</div>`
          : l ? `<div class="card-line">${esc(l)}</div>` : '<div class="card-gap"></div>').join('') + '</div>';
      const f = 700;
      el.card.style.transitionDuration = `${f}ms`;
      await nextFrame();
      el.card.classList.add('on');
      await sleep(f);
      if (!(ms > 0) || !Number.isFinite(ms)) return;
      await sleep(Math.max(0, ms - 2 * f));
      if (seq !== cardSeq) return;
      el.card.classList.remove('on');
      await sleep(f);
    } catch (e) { console.warn('[ui] card', e); }
  }
  const clearCard = safe(() => { cardSeq++; el.card.classList.remove('on'); });

  // ===== DESK LOG end card ==================================================================
  let endOpen = false;
  // Also cards.cast and one epilogue line: `epilogue` = a cards.epilogue key or text; default from
  // the route / stats.kemi_released (stairs or released -> kemi_out, else kemi_left).
  function endCard({ route = null, stats = null, entries = [], epilogue = undefined, kemiReleased = undefined } = {}) {
    try {
      const C = L.cards || {};
      const cast = Array.isArray(C.cast) ? C.cast : [];
      const epi = C.epilogue || {};
      const released = kemiReleased ?? (stats && (stats.kemi_released ?? stats.kemiReleased));
      const epKey = epilogue === undefined ? (route === 'stairs' || released ? 'kemi_out' : 'kemi_left') : epilogue;
      const epText = epKey ? (epi[epKey] || (epi[epKey] === undefined && !/^kemi_/.test(epKey) ? String(epKey) : '')) : '';
      const routes = C.routes || {};
      const way = route ? (routes[route] || String(route)) : '';
      const credits = C.credits || [];
      // what each local model did and the exit's steps (buildEndCard -> stats.models / stats.chain, model_stats.js)
      const models = stats && stats.models && typeof stats.models === 'object' ? modelLines(stats.models) : [];
      const chain = stats && Array.isArray(stats.chain) ? chainLine(stats.chain) : '';
      const list = (entries || []).map(e => ({
        clock: e.clock || e.t || e.time || '', read: e.read ?? e.text ?? e.note ?? '', did: e.did ?? e.action ?? e.line ?? '',
      }));
      el.endcard.innerHTML = `<div class="end-inner">
        <div class="end-title">${esc(C.end_title || 'DESK LOG')}</div>
        ${way ? `<div class="end-route">Way out: <b>${esc(way)}</b></div>` : ''}
        ${chain ? `<div class="end-chain" title="${esc(chain)}">${esc(chain)}</div>` : ''}
        <div class="end-stats">${formatStats(stats).split(' · ').filter(Boolean).map(x => `<span>${esc(x)}</span>`).join('')}</div>
        ${models.length ? `<div class="end-models">${models.map(x => `<div>${esc(x)}</div>`).join('')}</div>` : ''}
        ${list.length ? `<div class="end-head"><span></span><span>what he read</span><span>what he did</span></div>
        <div class="end-list">${list.map(e => `<div class="end-row"><span class="c">${esc(e.clock)}</span>` +
          `<span class="r">${e.read ? `&ldquo;${esc(e.read)}&rdquo;` : ''}</span><span class="d">${esc(e.did)}</span></div>`).join('')}</div>`
        : '<div class="end-empty">No notes were read.</div>'}
        ${epText ? `<div class="end-epilogue">${esc(epText)}</div>` : ''}
        ${cast.length ? `<div class="end-cast">${cast.map(c => `<div>${esc(c)}</div>`).join('')}</div>` : ''}
        <div class="end-credits">${credits.map(c => `<div>${esc(c)}</div>`).join('')}</div>
        <button type="button" class="end-again">Play again</button></div>`;
      if (document.pointerLockElement) document.exitPointerLock?.();
      endOpen = true;
      el.endcard.classList.add('on');
      deskConsole.open = false;
      ptr.set({ mode: 'off' }); chip.set(false);
      return new Promise(resolve => {
        // "Play again" (button or Enter) starts a fresh game: a reload resets everything (title settings stay).
        // The rest of the card is free to read and scroll; a stray click does nothing. Armed after a moment so a key
        // still held from walking does not skip it.
        const again = el.endcard.querySelector('.end-again');
        setTimeout(() => {
          const done = e => {
            if (e.type === 'keydown' && e.key !== 'Enter') return;
            if (e.preventDefault) e.preventDefault();
            window.removeEventListener('keydown', done, true);
            again?.removeEventListener('click', done);
            el.endcard.classList.add('done');
            resolve();
            setTimeout(() => { try { location.reload(); } catch { /* tests */ } }, 300);
          };
          again?.addEventListener('click', done);
          window.addEventListener('keydown', done, true);
        }, 1500);
      });
    } catch (e) { console.warn('[ui] endCard', e); return Promise.resolve(); }
  }

  // ===== title card =========================================================================
  function renderStart() {
    const C = L.cards || {};
    const title = (C.title && C.title[0]) || 'WRITE OUT';
    const check = C.checklist || [
      'You need: something to write on (paper or a tablet), anything to write with, a lit room.',
      'Your webcam is only on while one of his cameras can see you.',
      'Dave can only open a door by its number: read it off the small plate beside the door.',
      'Click to start.',
    ];
    el.start.querySelector('.title').textContent = title;
    const credit = el.start.querySelector('.start-credit');
    if (credit) credit.textContent = (C.credit && C.credit[0]) || '';
    const items = check.filter(l => !/^click to start\.?$/i.test(l.trim()));
    el.start.querySelector('.start-check').innerHTML = items.map(l => {
      const m = /^You need:\s*(.*)$/i.exec(l);
      if (m) {
        const things = m[1].replace(/\.$/, '').split(/,\s*/);
        return `<div class="need">${things.map(t => `<span>${esc(t)}</span>`).join('')}</div>`;
      }
      return `<p class="check-line">${esc(l)}</p>`;
    }).join('');
  }
  renderStart();
  const startStatus = safe(text => { el.startStatus.textContent = text || ''; });
  function startScreen() {
    renderStart();
    el.start.classList.add('on');
    startOpen = true;
    return new Promise(resolve => {
      const go = e => {
        if (e.type === 'keydown' && e.key !== 'Enter') return;
        el.start.removeEventListener('click', go);
        window.removeEventListener('keydown', go);
        startOpen = false;
        t0 = performance.now();
        el.start.classList.remove('on');
        el.start.classList.add('leaving');
        setTimeout(() => el.start.classList.remove('leaving'), 900);
        if (pendingHint) { const p = pendingHint; pendingHint = null; setTimeout(() => hint(p.text, p.ms), 1500); }
        resolve();   // inside the gesture: the caller can still start audio / pointer lock / getUserMedia
      };
      el.start.addEventListener('click', go);
      window.addEventListener('keydown', go);
    });
  }

  // ===== F10 typed-note prompt ==============================================================
  const form = el.prompt.querySelector('form');
  const input = el.prompt.querySelector('.prompt-input');
  const label = el.prompt.querySelector('.prompt-label');
  let promptResolve = null;
  function closePrompt(value) {
    el.prompt.classList.remove('on');
    const r = promptResolve; promptResolve = null;
    input.blur();
    r?.(value);
  }
  for (const t of ['keydown', 'keyup', 'keypress']) {
    el.prompt.addEventListener(t, e => {
      e.stopPropagation();
      if (t !== 'keydown') return;
      if (e.key === 'Escape') { e.preventDefault(); closePrompt(null); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    });
  }
  form.addEventListener('submit', e => { e.preventDefault(); const v = input.value.trim(); closePrompt(v || null); });
  el.prompt.addEventListener('mousedown', e => { if (e.target === el.prompt) closePrompt(null); });
  function prompt(labelText = 'Type the note you would hold up') {
    try {
      if (promptResolve) closePrompt(null);
      if (document.pointerLockElement) document.exitPointerLock?.();
      label.textContent = labelText;
      input.value = '';
      el.prompt.classList.add('on');
      setTimeout(() => input.focus(), 30);
      return new Promise(r => { promptResolve = r; });
    } catch (e) { console.warn('[ui] prompt', e); return Promise.resolve(null); }
  }

  // ===== settings chips (title card + desk footer) ===========================================
  // addSetting({id, label, options:[{v,label}], get, set, note}). No options = On / Off. No get/set =
  // the value lives here (session only). Chip clicks never start the game (stopPropagation).
  const settings = [];
  const settingHosts = new Set();
  function renderSettings(host) {
    host.innerHTML = settings.map(s => {
      let cur; try { cur = s.get(); } catch { cur = undefined; }
      return `<div class="setting" data-id="${esc(s.id)}"><span class="setting-l">${esc(s.label)}</span>` +
        s.options.map((o, i) => `<button type="button" tabindex="-1" class="chip${String(o.v) === String(cur) ? ' on' : ''}" data-i="${i}">${esc(o.label)}</button>`).join('') +
        `${s.note ? `<span class="setting-n">${esc(typeof s.note === 'function' ? s.note() : s.note)}</span>` : ''}</div>`;
    }).join('');
  }
  const refreshSettings = safe(() => { for (const h of settingHosts) renderSettings(h); });
  function mountSettings(host) {
    if (!host || settingHosts.has(host)) return;
    settingHosts.add(host);
    const stop = e => e.stopPropagation();
    host.addEventListener('mousedown', stop);
    host.addEventListener('click', e => {
      e.stopPropagation();
      const b = e.target.closest?.('button.chip');
      const row = b && b.closest('.setting');
      const s = row && settings.find(x => x.id === row.dataset.id);
      if (!s) return;
      const o = s.options[Number(b.dataset.i)];
      try { s.set(o.v); } catch (err) { console.warn('[ui] setting', s.id, err); }
      b.blur();
      refreshSettings();
    });
    renderSettings(host);
  }
  function addSetting({ id, label = '', options = null, get = null, set = null, note = '' } = {}) {
    if (!id) return null;
    const opts = Array.isArray(options) && options.length ? options : [{ v: true, label: 'On' }, { v: false, label: 'Off' }];
    let local = opts[0].v;
    const s = {
      id: String(id), label: String(label || id), options: opts, note,
      get: typeof get === 'function' ? get : () => local,
      set: typeof set === 'function' ? set : v => { local = v; },
    };
    const i = settings.findIndex(x => x.id === s.id);
    if (i >= 0) settings[i] = s; else settings.push(s);
    refreshSettings();
    return { refresh: refreshSettings };
  }
  mountSettings(el.start.querySelector('.start-settings'));

  return {
    startScreen, startStatus,
    addSetting: safe(addSetting), mountSettings: safe(mountSettings), refreshSettings,
    get settings() { return settings.map(s => ({ id: s.id, label: s.label, value: (() => { try { return s.get(); } catch { return undefined; } })() })); },
    subtitle, clearSubtitle, tag, caption,
    hint, hintOnce, clearHint: () => hint(''),
    logLine, toggleLog, get logOpen() { return logOpen; },
    inset,
    processing,
    closeUp,
    // talking-camera marker (speaker.js) and the thumbs chip under a waiting question.
    pointer: safe(o => ptr.set(o || { mode: 'off' })),
    get pointerMode() { return ptr.mode; },
    thumbsPrompt: safe((on, o) => chip.set(on, o)),
    onCamera: safe((v) => chip.setOnCamera(v)),
    get thumbsPromptOn() { return chip.on; },
    console: deskConsole,
    fade, card, clearCard,
    endCard,
    get endOpen() { return endOpen; },
    prompt,
    get promptOpen() { return !!promptResolve; },
    readingTime,
    setLines: l => { L = l || {}; renderStart(); },
    clockText: () => gameClock(),
    debug: obj => console.debug('[ui.debug]', obj),   // debug hook: logs to the console
    root,
  };
}

// Thumb icon: one outline drawn pointing up, rotated for down / sideways; '?' = "seen a hand".
function thumbSvg(g) {
  const rot = g === 'thumbs_down' ? 180 : g === 'sideways' ? 90 : 0;
  if (g === '?' || g === 'none') {
    return `<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="13"/><text x="16" y="22" text-anchor="middle">?</text></svg>`;
  }
  return `<svg viewBox="0 0 32 32"><g transform="rotate(${rot} 16 16)">` +
    `<path d="M5 14h5v13H5z"/><path d="M10 15l5-9c1.6-2.2 4.2-1 3.8 1.4L18 13h7.2c2 0 3.2 1.8 2.6 3.6l-2.6 8.2c-.4 1.3-1.6 2.2-3 2.2H10z"/></g></svg>`;
}

function makeNoise(size, contrast = 1) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d', { willReadFrequently: true });   // CPU-backed: no GPU readback stall at boot
  const img = g.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 128 + (Math.random() - 0.5) * 255 * contrast;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}
