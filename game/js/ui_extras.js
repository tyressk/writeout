// ui_extras.js: overlay pieces split out of ui.js. Pure DOM, no three.js.
//   createPointer(root)     the talking-camera marker: an arrow at the screen edge (label "CAM 4")
//                           or a pulsing ring around the camera when it is on screen. speaker.js
//                           computes where; this only draws.
//   createThumbsChip(host)  "thumbs up = yes / thumbs down = no" chip under the subtitle while the
//                           guard waits for a thumbs answer.
//   closeUpHTML(id)         fallback close-ups (when the world has no canvas for them): breakers,
//                           keyBoard, keyRing, daveSlip.  closeUpCaption(id): the line under one.
// Contract: ARCHITECTURE.md "UI" (pointer, closeUp). Nothing here throws into game flow.

import { BREAKERS, KEY_BOARD, KEY_RING, DAVE_SLIP_TEXT, LIFT_TAG_TEXT, JOB_SHEET_TEXT, JOB_SHEET_PS, DB_PLATE } from './layout.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ----- the talking-camera pointer ------------------------------------------------------------
// pointer({mode: 'ring'|'edge'|'off', x, y, angle, label, alpha})
//   x, y   CSS px (viewport): the ring centre, or the arrow tip position on the screen edge
//   angle  radians, screen space (0 = pointing right, +PI/2 = pointing down)
export function createPointer(root) {
  const el = document.createElement('div');
  el.className = 'pointer';
  el.innerHTML = `
    <div class="ptr-edge"><svg class="ptr-arrow" viewBox="0 0 48 48" aria-hidden="true">
      <path class="ptr-glow" d="M10 8 L40 24 L10 40 L18 24 Z"/><path d="M10 8 L40 24 L10 40 L18 24 Z"/></svg></div>
    <div class="ptr-ring"><i></i><i></i></div>
    <div class="ptr-label"><b></b><span></span></div>`;
  root.appendChild(el);
  const arrow = el.querySelector('.ptr-edge');
  const label = el.querySelector('.ptr-label span');
  let mode = 'off', lastLabel = '';
  function set({ mode: m = 'off', x = 0, y = 0, angle = 0, label: lb = '', alpha = 1 } = {}) {
    if (m !== 'ring' && m !== 'edge') m = 'off';
    if (m !== mode) { mode = m; el.className = `pointer ${m === 'off' ? '' : `on ${m}`}`; }
    if (m === 'off') return;
    if (lb !== lastLabel) { lastLabel = lb; label.textContent = lb; }
    el.style.opacity = String(clamp(Number(alpha) || 0, 0, 1));
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    if (m === 'edge') {
      arrow.style.transform = `translate(-50%, -50%) rotate(${angle}rad)`;
      // The label sits on the inner side of the arrow (away from the edge it points at).
      const lx = -Math.cos(angle) * 74, ly = -Math.sin(angle) * 42;
      el.style.setProperty('--lx', `${Math.round(lx)}px`);
      el.style.setProperty('--ly', `${Math.round(ly)}px`);
    } else {
      el.style.setProperty('--lx', '0px');
      el.style.setProperty('--ly', '44px');
    }
  }
  return { set, get mode() { return mode; }, el };
}

// ----- thumbs chip --------------------------------------------------------------------------
// Two shaded 3D hands that turn slowly ("do this with your real hand"; a flat chip looks like a button
// to click), shown only while a camera sees you (setOnCamera).
const HAND_SVG = (id) => `<svg viewBox="0 0 64 64" aria-hidden="true"><defs>
  <linearGradient id="sk${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffe0c2"/><stop offset=".55" stop-color="#e6ab7f"/><stop offset="1" stop-color="#a8673f"/></linearGradient>
  <linearGradient id="sl${id}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#5d6b7a"/><stop offset="1" stop-color="#2b333c"/></linearGradient></defs>
  <rect x="44" y="30" width="12" height="24" rx="3" fill="url(#sl${id})"/>
  <path d="M21 31 C18 21 19 11 25 7.5 C30 5 34.5 8.5 33.5 13.5 L31 29 Z" fill="url(#sk${id})" stroke="#6b3f24" stroke-width="1.4"/>
  <rect x="13" y="26" width="34" height="30" rx="9" fill="url(#sk${id})" stroke="#6b3f24" stroke-width="1.4"/>
  <path d="M19 35.5 H44 M18 42.5 H44 M19 49.5 H43" stroke="#8a5233" stroke-width="1.3" stroke-linecap="round" fill="none" opacity=".8"/>
  <ellipse cx="24" cy="31" rx="7" ry="3" fill="#fff" opacity=".28"/><ellipse cx="27" cy="12" rx="2.2" ry="3.4" fill="#fff" opacity=".35"/></svg>`;
export function createThumbsChip(host) {
  const el = document.createElement('div');
  el.className = 'thumbs-chip';
  el.innerHTML = `<span class="tc-label"></span>
    <span class="tc-opt up"><span class="tc-hand">${HAND_SVG('u')}</span><b>yes</b></span>
    <span class="tc-opt down"><span class="tc-hand">${HAND_SVG('d')}</span><b>no</b></span>`;
  // No on-screen thumbs prompt: Dave's question is the cue.
  // The chip keeps its state for callers but is never shown.
  el.style.display = 'none';
  host.appendChild(el);
  const lab = el.querySelector('.tc-label');
  let on = false, onCam = true;
  const paint = () => el.classList.toggle('on', on && onCam);
  function set(v, { label = 'answer with your hand to the webcam' } = {}) {
    v = !!v;
    if (v) lab.textContent = String(label || '');
    if (v === on) return;
    on = v;
    paint();
  }
  function setOnCamera(v) { v = !!v; if (v !== onCam) { onCam = v; paint(); } }
  // A thumbs answer just seen: flash the matching option, then go away.
  function answered(g) {
    if (!on) return;
    const k = g === 'thumbs_up' ? 'up' : g === 'thumbs_down' ? 'down' : null;
    if (!k) return;
    const o = el.querySelector(`.tc-opt.${k}`);
    o.classList.add('hit');
    setTimeout(() => { o.classList.remove('hit'); set(false); }, 700);
  }
  return { set, setOnCamera, answered, get on() { return on; }, el };
}

// ----- fallback close-ups -------------------------------------------------------------------
export function closeUpCaption(id) {
  if (id === 'plate') return 'step back to put it down';
  if (id === 'keyRing') return 'you pick it up';
  if (id === 'daveSlip' || id === 'liftTag' || id === 'jobSheet') return 'step back to stop reading';
  return 'step back to stop looking';
}

export function closeUpHTML(id) {
  if (id === 'breakers') {
    const cell = n => {
      const down = BREAKERS.tripped.includes(n);
      return `<div class="brk${down ? ' down' : ''}"><span class="n">${n}</span><span class="h"><i></i></span>` +
        `${down ? '<span class="flag"></span>' : ''}<span class="l">${esc(BREAKERS.labels[n] || '')}</span></div>`;
    };
    const row = a => `<div class="brk-row">${a.map(cell).join('')}</div>`;
    return `<div class="panel breakers"><div class="panel-head">DB-B2 &middot; DISTRIBUTION</div>` +
      `${row([1, 2, 3, 4, 5, 6])}${row([7, 8, 9, 10, 11, 12])}</div>`;
  }
  if (id === 'keyBoard') {
    return `<div class="panel keyboard"><div class="panel-head">KEYS &middot; SIGN OUT IN THE BOOK</div><div class="hooks">` +
      KEY_BOARD.hooks.map(h => `<div class="hook${h.key ? '' : ' empty'}${h.tagColor === 'red' ? ' red' : ''}">` +
        `<span class="peg"></span>${h.key ? '<span class="key"></span>' : ''}<span class="ktag">${esc(h.tag)}</span></div>`).join('') +
      '</div></div>';
  }
  if (id === 'keyRing') {
    const keys = Array.from({ length: KEY_RING.keys || 3 }, (_, i) => `<span class="key k${i}"></span>`).join('');
    return `<div class="panel keyring"><div class="ring">${keys}</div>` +
      `<span class="ktag${KEY_RING.tagColor === 'red' ? ' red' : ''}">${esc(KEY_RING.tag)}</span></div>`;
  }
  if (id === 'daveSlip') {
    return `<div class="paper slip">${esc(DAVE_SLIP_TEXT)}</div>`;
  }
  // lift-power clues (the world draws canvases for these; this is the no-canvas fallback)
  if (id === 'liftTag') return `<div class="paper note">${esc(LIFT_TAG_TEXT)}</div>`;
  if (id === 'jobSheet') return `<div class="paper note"><b>MAINTENANCE JOB SHEET</b><br>${esc(JOB_SHEET_TEXT)}<br><i>${esc(JOB_SHEET_PS)}</i><br>ENGINEER: FRANK</div>`;
  if (id === 'dbPlate') return `<div class="panel"><div class="panel-head">${esc(DB_PLATE.title)} &middot; ${esc(DB_PLATE.sub)}</div></div>`;
  return null;
}
