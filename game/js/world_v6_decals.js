// world_v6_decals.js [world]: canvas art for the world_v6.js props. Each close-up prop keeps its own canvas
// because ui.closeUp() shows that same canvas large (breakers, keyBoard, keyRing, daveSlip).
// Everything drawn on canvases: no image files.

import { rng, makeCanvas, toTexture, grain, blotch, FONTS, drawExitSign } from './textures.js';
import { rrect, fitText, screw, scrawl, tape } from './decals.js';

const { SANS } = FONTS;

/** Breaker board (12 breakers, 2 rows of 6, handwritten labels; tripped = handle down + orange flag). */
export function breakerCanvas(BREAKERS) {
  const w = 1024, h = 860;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(81);
  ctx.fillStyle = '#b9bcb8'; ctx.fillRect(0, 0, w, h);
  grain(ctx, w, h, 10, r);
  ctx.strokeStyle = '#6d706c'; ctx.lineWidth = 14; ctx.strokeRect(7, 7, w - 14, h - 14);
  for (const [x, y] of [[34, 34], [w - 34, 34], [34, h - 34], [w - 34, h - 34]]) screw(ctx, x, y, 9);
  // header
  ctx.fillStyle = '#1a1a1a'; fitText(ctx, 'DB-B2  DISTRIBUTION BOARD', w / 2, 74, 44, w - 140);
  ctx.fillStyle = '#e8c020'; ctx.fillRect(60, 108, w - 120, 36);
  ctx.fillStyle = '#111'; fitText(ctx, 'DANGER 400V  -  AUTHORISED PERSONS ONLY', w / 2, 127, 26, w - 160);
  const tripped = new Set(BREAKERS.tripped || []);
  const cols = 6, cw = (w - 120) / cols;
  for (let i = 0; i < 12; i++) {
    const n = i + 1, row = i < 6 ? 0 : 1, col = i % 6;
    const x0 = 60 + col * cw, y0 = 190 + row * 330;
    const cx = x0 + cw / 2;
    // DIN rail strip
    if (col === 0) { ctx.fillStyle = '#8b8e8a'; ctx.fillRect(60, y0 + 40, w - 120, 150); }
    // breaker body
    ctx.fillStyle = '#f2f0ea'; rrect(ctx, cx - 52, y0 + 20, 104, 190, 8); ctx.fill();
    ctx.strokeStyle = '#5a5c58'; ctx.lineWidth = 3; ctx.stroke();
    // number
    ctx.fillStyle = '#222'; fitText(ctx, String(n), cx, y0 + 42, 30, 80);
    // handle slot + handle
    ctx.fillStyle = '#2a2a2a'; ctx.fillRect(cx - 18, y0 + 62, 36, 110);
    const down = tripped.has(n);
    ctx.fillStyle = n === 10 ? '#c0281e' : '#3a3d40';
    ctx.fillRect(cx - 14, down ? y0 + 122 : y0 + 66, 28, 46);
    ctx.fillStyle = '#ddd'; ctx.font = `bold 18px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('ON', cx, y0 + 186);
    // orange flag on a tripped breaker
    if (down) {
      ctx.fillStyle = '#ff7a10';
      ctx.beginPath(); ctx.moveTo(cx + 26, y0 + 70); ctx.lineTo(cx + 74, y0 + 84); ctx.lineTo(cx + 26, y0 + 100); ctx.closePath(); ctx.fill();
      ctx.fillRect(cx + 22, y0 + 66, 6, 60);
    }
    // handwritten label on masking tape under it
    ctx.fillStyle = 'rgba(226,214,170,0.95)';
    ctx.save(); ctx.translate(cx, y0 + 250); ctx.rotate((r() - 0.5) * 0.06); ctx.fillRect(-72, -26, 144, 54); ctx.restore();
    const lab = BREAKERS.labels[n] || '';
    const size = lab.length > 7 ? 24 : 30;
    scrawl(ctx, lab, cx, y0 + 262, size, r, { align: 'center' });
  }
  return c;
}

/** Key board: hooks with tags; a hook with key:false is empty (its tag still hangs there). */
export function keyBoardCanvas(KEY_BOARD) {
  const w = 1024, h = 720;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(83);
  ctx.fillStyle = '#c9b48c'; ctx.fillRect(0, 0, w, h);          // plywood
  for (let i = 0; i < 40; i++) blotch(ctx, w, h, r() * w, r() * h, 30 + r() * 90, '#8a7350', 0.05, false);
  ctx.strokeStyle = 'rgba(110,85,50,0.25)'; ctx.lineWidth = 2;
  for (let y = 10; y < h; y += 14 + r() * 10) { ctx.beginPath(); ctx.moveTo(0, y); ctx.bezierCurveTo(w * 0.3, y + 6, w * 0.6, y - 6, w, y + 3); ctx.stroke(); }
  grain(ctx, w, h, 9, r);
  ctx.fillStyle = '#1b1b1b'; fitText(ctx, 'KEYS - SIGN OUT IN BOOK', w / 2, 70, 46, w - 120);
  const hooks = KEY_BOARD.hooks, n = hooks.length, step = (w - 140) / n;
  hooks.forEach((hk, i) => {
    const x = 70 + step * (i + 0.5), y = 190;
    // hook
    ctx.fillStyle = '#4a4c4e'; ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#8a8c8e'; ctx.lineWidth = 9; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + 40); ctx.arc(x + 14, y + 40, 14, Math.PI, 0, true); ctx.stroke();
    // label tag screwed above the hook
    const red = hk.tagColor === 'red';
    ctx.fillStyle = red ? '#c2261c' : '#f0ece0'; rrect(ctx, x - 70, y - 100, 140, 56, 8); ctx.fill();
    ctx.fillStyle = red ? '#fff' : '#111'; fitText(ctx, hk.tag, x, y - 72, 30, 126);
    if (hk.key) {
      // a ring with 2 keys hanging
      ctx.strokeStyle = '#b8b8b0'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(x + 14, y + 86, 30, 0, Math.PI * 2); ctx.stroke();
      for (const [dx, rot] of [[-4, -0.25], [26, 0.2]]) {
        ctx.save(); ctx.translate(x + dx, y + 112); ctx.rotate(rot);
        ctx.fillStyle = '#c9a640'; ctx.beginPath(); ctx.arc(0, 0, 16, 0, Math.PI * 2); ctx.fill();
        ctx.fillRect(-5, 10, 10, 90); ctx.fillRect(5, 70, 12, 8); ctx.fillRect(5, 86, 9, 8);
        ctx.restore();
      }
    } else {
      // empty: a clean shadow where the key ring used to hang
      ctx.fillStyle = 'rgba(70,50,25,0.22)'; ctx.beginPath(); ctx.ellipse(x + 14, y + 130, 34, 70, 0, 0, Math.PI * 2); ctx.fill();
    }
  });
  // sign-out sheet pinned at the bottom
  ctx.fillStyle = '#f4f2ea'; ctx.fillRect(140, 440, w - 280, 250);
  ctx.strokeStyle = 'rgba(80,110,160,0.4)'; ctx.lineWidth = 2;
  for (let y = 490; y < 690; y += 40) { ctx.beginPath(); ctx.moveTo(150, y); ctx.lineTo(w - 150, y); ctx.stroke(); }
  ctx.fillStyle = '#222'; ctx.font = `bold 26px ${SANS}`; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText('KEY        NAME          OUT     IN', 160, 478);
  scrawl(ctx, 'BINS    M. SANTOS   19:30  20:10', 160, 522, 26, r);
  scrawl(ctx, 'PUMP    D.O.        18:45  19:20', 160, 562, 26, r);
  return c;
}

/** The fire-door key ring (close-up when you pick it up): 3 keys, red FIRE B2 tag. */
export function keyRingCanvas(KEY_RING) {
  const w = 900, h = 640;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(85);
  // green plastic bin lid
  ctx.fillStyle = '#245a2e'; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 4;
  for (let x = 40; x < w; x += 80) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  grain(ctx, w, h, 12, r);
  const cx = 360, cy = 300;
  ctx.strokeStyle = '#c8c8c0'; ctx.lineWidth = 10; ctx.beginPath(); ctx.arc(cx, cy, 70, 0, Math.PI * 2); ctx.stroke();
  for (let i = 0; i < (KEY_RING.keys || 3); i++) {
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(-0.5 + i * 0.55); ctx.translate(0, 70);
    ctx.fillStyle = i === 1 ? '#b0b4b8' : '#c9a640';
    ctx.beginPath(); ctx.arc(0, 26, 26, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#245a2e'; ctx.beginPath(); ctx.arc(0, 20, 8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = i === 1 ? '#b0b4b8' : '#c9a640';
    ctx.fillRect(-8, 46, 16, 150); ctx.fillRect(8, 140, 20, 12); ctx.fillRect(8, 166, 14, 12);
    ctx.restore();
  }
  // red tag
  ctx.save(); ctx.translate(cx + 60, cy - 40); ctx.rotate(-0.35);
  ctx.strokeStyle = '#ddd'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(-50, 30); ctx.lineTo(20, 10); ctx.stroke();
  ctx.fillStyle = KEY_RING.tagColor === 'red' ? '#c2261c' : '#e0d8c0'; rrect(ctx, 10, -60, 300, 130, 16); ctx.fill();
  ctx.fillStyle = '#fff'; fitText(ctx, KEY_RING.tag, 160, 5, 64, 270);
  ctx.restore();
  return c;
}

/** Kemi's slip: a torn page slid under the door, marker capitals. */
export function slipCanvas(text) {
  // wrap: break after sentences and before the name ("KEMI" or "DAVE") and "BADGE"
  const lines = [];
  const parts = text.replace(/\s+((?:KEMI|DAVE)\b)/, '\n$1').replace(/\s+(BADGE\b)/, '\n$1').split('\n');
  for (const part of parts) {
    for (const sent of part.split(/(?<=\.)\s+/)) {
      let cur = '';
      for (const word of sent.split(/\s+/)) {
        const t = cur ? cur + ' ' + word : word;
        if (t.length > 17) { lines.push(cur); cur = word; } else cur = t;
      }
      if (cur) lines.push(cur);
    }
  }
  // the page grows with the text (11 lines with the lights line); world_v6 sizes the mesh by this aspect
  const w = 768, h = Math.max(900, 98 + (lines.length - 1) * 92 + 80);
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(87);
  ctx.fillStyle = '#eeeae0'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 20; i++) blotch(ctx, w, h, r() * w, r() * h, 40 + r() * 100, '#9a9178', 0.05, false);
  ctx.strokeStyle = 'rgba(120,150,190,0.3)'; ctx.lineWidth = 2;
  for (let y = 110; y < h - 30; y += 92) { ctx.beginPath(); ctx.moveTo(20, y); ctx.lineTo(w - 20, y); ctx.stroke(); }
  ctx.textAlign = 'left';
  let y = 98;
  for (const ln of lines) { scrawl(ctx, ln, 28 + (r() - 0.5) * 8, y, 60, r); y += 92; }
  grain(ctx, w, h, 8, r);
  // torn bottom edge
  ctx.fillStyle = 'rgba(0,0,0,1)'; ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath(); ctx.moveTo(0, h);
  for (let x = 0; x <= w; x += 24) ctx.lineTo(x, h - 12 - r() * 18);
  ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  return c;
}

/** Lift call panel (plate with an up button and a LED ring; drawn dark, the LED is a mesh). */
export function liftPanelCanvas() {
  const w = 128, h = 256;
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  ctx.fillStyle = '#9a9ea2'; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#5a5e62'; ctx.lineWidth = 6; ctx.strokeRect(3, 3, w - 6, h - 6);
  ctx.fillStyle = '#2a2c2e'; ctx.beginPath(); ctx.arc(w / 2, 150, 34, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#d8dadc'; ctx.beginPath(); ctx.moveTo(w / 2, 128); ctx.lineTo(w / 2 + 18, 160); ctx.lineTo(w / 2 - 18, 160); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#111'; fitText(ctx, 'CALL', w / 2, 60, 26, 100);
  return toTexture(c, { wrap: false });
}

/** Lift floor indicator above the door: "--" when dead, "B2" when here. */
export function liftIndicatorCanvas() {
  const c = makeCanvas(256, 96);
  return c;
}
export function drawLiftIndicator(c, text, on) {
  const ctx = c.getContext('2d'), w = c.width, h = c.height;
  ctx.fillStyle = '#0a0a0a'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = on ? '#ff4a2a' : '#3a1a14';
  ctx.font = `bold 64px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + 3);
}

/** Generic printed sign (white on colour), for the fire stair and the electrical room. */
export function signCanvas(lines, { bg = '#f2f0ea', fg = '#111', w = 512, h = 256, border = '#222' } = {}) {
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = border; ctx.lineWidth = 8; ctx.strokeRect(4, 4, w - 8, h - 8);
  ctx.fillStyle = fg;
  lines.forEach((ln, i) => fitText(ctx, ln, w / 2, (h * (i + 0.5)) / lines.length + 2, Math.min(90, h / lines.length * 0.7), w - 40));
  return c;
}

export function exitSignCanvas() {
  const c = makeCanvas(512, 192);
  drawExitSign(c.getContext('2d'), 512, 192);
  return c;
}

/* ------------------------------------------------------------------ building symbols (pictograms, no text) */
// The player draws these for Dave (agent6/draw.py); each matches its symbols.DESC line on the server.

/** EN 81 landing door unlock: a brushed-steel round escutcheon, a dark triangle inside a circle (the drop-key hole). */
export function dropKeyCanvas() {
  const S = 256, c = makeCanvas(S, S), ctx = c.getContext('2d'), m = S / 2, r = rng(17);
  ctx.clearRect(0, 0, S, S);
  const g = ctx.createRadialGradient(m - 30, m - 30, 10, m, m, m);
  g.addColorStop(0, '#e4e7ea'); g.addColorStop(1, '#8d9297');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(m, m, m - 4, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(60,64,68,0.35)'; ctx.lineWidth = 1;
  for (let i = 0; i < 70; i++) { const y = r() * S; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(S, y + (r() - 0.5) * 4); ctx.stroke(); }
  ctx.strokeStyle = '#4a4e52'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(m, m, m - 6, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#16181a'; ctx.beginPath(); ctx.arc(m, m, 74, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#c9cdd1'; ctx.beginPath(); ctx.arc(m, m, 62, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#0e0f10';
  ctx.beginPath(); ctx.moveTo(m, m - 48); ctx.lineTo(m + 44, m + 30); ctx.lineTo(m - 44, m + 30); ctx.closePath(); ctx.fill();
  for (const a of [0.8, 2.4, 4.0, 5.5]) screw(ctx, m + Math.cos(a) * (m - 22), m + Math.sin(a) * (m - 22), 7);
  return c;
}

/** The lift's service light: an amber spanner on black (dim when off). */
export function serviceIconCanvas(on = false) {
  const S = 128, c = makeCanvas(S, S), ctx = c.getContext('2d');
  ctx.fillStyle = '#0b0b0b'; ctx.fillRect(0, 0, S, S);
  ctx.strokeStyle = '#3a3a3a'; ctx.lineWidth = 6; ctx.strokeRect(3, 3, S - 6, S - 6);
  const col = on ? '#ffb020' : '#4a3a12';
  ctx.save(); ctx.translate(S / 2, S / 2); ctx.rotate(-Math.PI / 4);
  ctx.fillStyle = col; rrect(ctx, -7, -6, 14, 50, 6); ctx.fill();
  ctx.beginPath(); ctx.arc(0, -22, 20, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#0b0b0b'; ctx.fillRect(-7, -46, 14, 26);
  ctx.restore();
  return c;
}

/** Green emergency door release (break glass): a white square, a white door (tall rectangle, handle dot) and an arrow
 *  pointing out of it. */
export function doorReleaseCanvas() {
  const S = 256, c = makeCanvas(S, S), ctx = c.getContext('2d');
  ctx.fillStyle = '#0a8f3c'; rrect(ctx, 0, 0, S, S, 22); ctx.fill();
  ctx.fillStyle = '#f4f6f4'; rrect(ctx, 30, 30, S - 60, S - 60, 8); ctx.fill();
  ctx.fillStyle = '#0a8f3c'; rrect(ctx, 40, 40, S - 80, S - 80, 6); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff'; ctx.lineWidth = 9; ctx.lineJoin = 'round';
  ctx.strokeRect(70, 64, 62, 128);                         // the door
  ctx.beginPath(); ctx.arc(120, 132, 6, 0, Math.PI * 2); ctx.fill();   // its handle
  ctx.lineWidth = 12; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(150, 128); ctx.lineTo(196, 128); ctx.stroke();   // the arrow, out of the door
  ctx.beginPath(); ctx.moveTo(206, 128); ctx.lineTo(182, 108); ctx.lineTo(182, 148); ctx.closePath(); ctx.fill();
  return c;
}

/** Red fire alarm call point (ISO 7010 F005 style): a white square, a hand with a finger pressing a dot, short rays. */
export function callPointCanvas() {
  const S = 256, c = makeCanvas(S, S), ctx = c.getContext('2d');
  ctx.fillStyle = '#c8102e'; rrect(ctx, 0, 0, S, S, 22); ctx.fill();
  ctx.fillStyle = '#f4f4f4'; rrect(ctx, 30, 30, S - 60, S - 60, 8); ctx.fill();
  ctx.fillStyle = '#c8102e'; rrect(ctx, 40, 40, S - 80, S - 80, 6); ctx.fill();
  const cx = 150, cy = 92;
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx, cy, 14, 0, Math.PI * 2); ctx.fill();     // the dot
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 7; ctx.lineCap = 'round';
  for (const a of [-2.6, -1.9, -1.2, -0.5, 0.2]) {                                              // short rays
    ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * 24, cy + Math.sin(a) * 24); ctx.lineTo(cx + Math.cos(a) * 40, cy + Math.sin(a) * 40); ctx.stroke();
  }
  ctx.fillStyle = '#fff';
  rrect(ctx, cx - 8, cy + 14, 16, 62, 8); ctx.fill();               // the pointing finger, up to the dot
  rrect(ctx, cx - 58, cy + 58, 74, 74, 18); ctx.fill();              // the hand
  for (let i = 0; i < 3; i++) { rrect(ctx, cx - 58 + i * 16, cy + 44, 14, 30, 7); ctx.fill(); }   // folded fingers
  rrect(ctx, cx - 76, cy + 80, 26, 14, 7); ctx.fill();               // the thumb
  return c;
}

export { toTexture };

// ---------------------------------------------------------------------------------------- lift-power clues
/** Split a note into lines that fit maxW at `size` (sentences start a line; "- NAME" at the end is the signature). */
function noteLines(ctx, text, maxW, size) {
  const sig = text.match(/\s+-\s*([A-Z][A-Z .']*)$/);
  const body = sig ? text.slice(0, sig.index) : text;
  ctx.font = `bold ${size}px ${SANS}`;
  const width = (s) => [...s].reduce((a, ch) => a + ctx.measureText(ch).width * 0.96, 0);   // scrawl's advance
  const out = [];
  for (const sent of body.split(/(?<=[.?])\s+|(?<=\s-)\s+/).filter(Boolean)) {   // "2023 -" keeps its dash
    let cur = '';
    for (const word of sent.split(/\s+/)) {
      const t = cur ? `${cur} ${word}` : word;
      if (cur && width(t) > maxW) { out.push(cur); cur = word; } else cur = t;
    }
    if (cur) out.push(cur);
  }
  return { lines: out, sig: sig ? `- ${sig[1].trim()}` : null };
}

/** Frank's tag by the dead lift call button: a manila card, marker capitals, taped on (layout LIFT_TAG_TEXT). */
export function liftTagCanvas(text) {
  const w = 760, h = 900;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(91);
  ctx.fillStyle = '#e4cf98'; rrect(ctx, 0, 0, w, h, 26); ctx.fill();
  for (let i = 0; i < 14; i++) blotch(ctx, w, h, r() * w, r() * h, 40 + r() * 120, '#a88a4c', 0.05 + r() * 0.05, false);
  // reinforced string hole at the top
  ctx.fillStyle = '#c9b27a'; ctx.beginPath(); ctx.arc(w / 2, 62, 34, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#2a2622'; ctx.beginPath(); ctx.arc(w / 2, 62, 15, 0, Math.PI * 2); ctx.fill();
  const size = 54, lh = 72;
  ctx.textAlign = 'left';
  const { lines, sig } = noteLines(ctx, text, w - 90, size);
  let y = 170;
  lines.forEach((ln, i) => {
    const red = i === 0;                          // "LIFT DEAD?" in red, the rest black marker
    const tw = scrawl(ctx, ln, 44 + (r() - 0.5) * 8, y, red ? 64 : size, r, { color: red ? '#b3201a' : '#16161a' });
    if (red) { ctx.fillStyle = '#b3201a'; ctx.fillRect(44, y + 12, tw, 6); }
    y += red ? lh + 14 : lh;
  });
  if (sig) scrawl(ctx, sig, w * 0.66, Math.min(y + 30, h - 40), 56, r, { align: 'center' });
  grain(ctx, w, h, 8, r);
  tape(ctx, 70, 24, 170, 44, -0.35); tape(ctx, w - 70, 24, 170, 44, 0.35);
  return c;
}

/** The engraved DB-B2 plate on the electrical room door (close-up; the door texture draws a small copy). */
export function dbPlateCanvas(DB_PLATE) {
  const w = 900, h = 380;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(93);
  ctx.fillStyle = '#d9a514'; ctx.fillRect(0, 0, w, h);               // the yellow door round it
  grain(ctx, w, h, 8, r);
  ctx.fillStyle = '#f3f1ea'; rrect(ctx, 50, 50, w - 100, h - 100, 18); ctx.fill();
  ctx.strokeStyle = '#1c1c1c'; ctx.lineWidth = 8; rrect(ctx, 66, 66, w - 132, h - 132, 12); ctx.stroke();
  for (const x of [96, w - 96]) screw(ctx, x, h / 2, 12);
  ctx.fillStyle = '#121212'; fitText(ctx, DB_PLATE.title, w / 2, 160, 132, w - 300);
  ctx.fillStyle = '#2a2a2a'; fitText(ctx, DB_PLATE.sub, w / 2, 256, 50, w - 260);
  return c;
}

/** Frank's clipboard: a printed MAINTENANCE JOB SHEET, the job in his marker (layout JOB_SHEET_TEXT). */
export function jobSheetCanvas(text, ps = '') {
  const w = 780, h = 1040;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(95);
  ctx.fillStyle = '#7a5434'; rrect(ctx, 0, 0, w, h, 24); ctx.fill();         // hardboard
  grain(ctx, w, h, 14, r);
  ctx.fillStyle = '#f4f2ec'; ctx.fillRect(44, 92, w - 88, h - 130);           // the sheet
  for (let i = 0; i < 10; i++) blotch(ctx, w, h, 44 + r() * (w - 88), 92 + r() * (h - 130), 30 + r() * 90, '#a89f86', 0.04, false);
  ctx.fillStyle = '#9ea2a6'; rrect(ctx, w / 2 - 150, 20, 300, 120, 16); ctx.fill();   // steel clip
  ctx.fillStyle = '#6a6e72'; rrect(ctx, w / 2 - 110, 56, 220, 48, 10); ctx.fill();
  // printed header + boxes
  ctx.fillStyle = '#1a1a1a'; fitText(ctx, 'MAINTENANCE JOB SHEET', w / 2, 182, 46, w - 140);
  ctx.fillRect(70, 214, w - 140, 4);
  // the job in marker: "JOB:" printed, the rest written; "NOT DONE." last, circled in red
  const body = text.replace(/^JOB:\s*/, '');
  const notDone = body.match(/\s*-\s*(NOT DONE\.?)$/);
  const main = notDone ? body.slice(0, notDone.index) : body;
  ctx.fillStyle = '#555'; ctx.font = `bold 34px ${SANS}`; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText('JOB:', 70, 290);
  const { lines } = noteLines(ctx, main, w - 170, 58);
  let y = 300;
  for (const ln of lines) { y += 78; scrawl(ctx, ln, 80 + (r() - 0.5) * 8, y, 58, r, { color: '#14204a' }); }
  if (notDone) {
    y += 120;
    const tw = scrawl(ctx, notDone[1], 140, y, 70, r, { color: '#b3201a' });
    ctx.strokeStyle = '#b3201a'; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.ellipse(140 + tw / 2, y - 24, tw / 2 + 34, 60, -0.05, 0, Math.PI * 2); ctx.stroke();
  }
  // a pencil afterthought under the job (layout JOB_SHEET_PS), smaller and fainter than the marker
  if (ps) { y += 104; scrawl(ctx, ps, 96, Math.min(y, h - 150), 40, r, { color: '#5a5a58' }); }
  ctx.fillStyle = '#555'; ctx.font = `bold 30px ${SANS}`; ctx.textAlign = 'left';
  ctx.fillText('ENGINEER:', 70, h - 90);
  scrawl(ctx, 'FRANK', 270, h - 88, 52, r, { color: '#14204a' });
  return c;
}
