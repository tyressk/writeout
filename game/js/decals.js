// decals.js [world]: canvas art for signs, door leaves, the bike-store cage, the gate grille and
// Dave's note. Split out of textures.js (size). Everything is drawn on canvases: no image files.
//
// Signs share one atlas texture (signAtlas) so every level's signs merge into one or two draw
// calls. Door leaves get their own small texture each (they move). Dave's note and the plate
// keep their own canvas because ui.closeUp() shows that same canvas large.

import * as THREE from 'three';
import { rng, makeCanvas, toTexture, grain, blotch, rgba, FONTS, drawExitSign } from './textures.js';

const { SANS } = FONTS;
const MONO = '"DejaVu Sans Mono", "Liberation Mono", monospace';

export function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** Centred text that shrinks to fit maxW. */
export function fitText(ctx, text, cx, cy, size, maxW, weight = 'bold', font = SANS) {
  let s = size;
  ctx.font = `${weight} ${s}px ${font}`;
  while (ctx.measureText(text).width > maxW && s > 8) { s -= 2; ctx.font = `${weight} ${s}px ${font}`; }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy);
}

export function screw(ctx, x, y, r = 6, hole = false) {
  if (hole) {
    ctx.fillStyle = 'rgba(15,15,14,0.95)'; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(200,190,170,0.35)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y, r + 2, 0, Math.PI * 2); ctx.stroke();
    return;
  }
  const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, 1, x, y, r);
  g.addColorStop(0, '#e2e2de'); g.addColorStop(1, '#5a5b5e');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
}

export function tape(ctx, x, y, w, h, rot) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
  ctx.fillStyle = 'rgba(214,205,160,0.78)'; ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.restore();
}

/** Marker-style handwriting with any letters: per-glyph jitter on a bold sans. */
export function scrawl(ctx, text, x, y, size, r, { color = '#141418', align = 'left' } = {}) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.font = `bold ${size}px ${SANS}`;
  ctx.textBaseline = 'alphabetic';
  let w = 0;
  for (const ch of text) w += ctx.measureText(ch).width * 0.96;
  let cx = align === 'center' ? x - w / 2 : x;
  for (const ch of text) {
    const cw = ctx.measureText(ch).width * 0.96;
    ctx.save();
    ctx.translate(cx + cw / 2, y + (r() - 0.5) * size * 0.08);
    ctx.rotate((r() - 0.5) * 0.12);
    ctx.scale(1 + (r() - 0.5) * 0.08, 1 + (r() - 0.5) * 0.1);
    ctx.fillText(ch, -cw / 2, 0);
    ctx.restore();
    cx += cw;
  }
  ctx.restore();
  return w;
}

// ---------------------------------------------------------------------------
// Sign atlas
// ---------------------------------------------------------------------------
const ATLAS_W = 2048;

const ITEMS = [];
const item = (key, w, h, draw) => ITEMS.push({ key, w, h, draw });

// Pillar column labels A1-A6 (players write "by A3").
for (let i = 1; i <= 6; i++) {
  item(`A${i}`, 200, 150, (c, w, h) => {
    c.fillStyle = '#16191c'; rrect(c, 2, 2, w - 4, h - 4, 14); c.fill();
    c.fillStyle = '#e0b31c'; c.fillRect(10, 10, w - 20, 12);
    c.fillStyle = '#f4f2ea'; fitText(c, `A${i}`, w / 2, h / 2 + 10, 96, w - 30);
  });
}
// Bay numbers 10-20 painted on the east wall.
for (let n = 10; n <= 20; n++) {
  item(`bay${n}`, 180, 130, (c, w, h) => {
    c.fillStyle = '#1b1d20'; c.fillRect(0, 0, w, h);
    c.strokeStyle = '#e8e4d8'; c.lineWidth = 6; c.strokeRect(8, 8, w - 16, h - 16);
    c.fillStyle = '#f0ece0'; fitText(c, String(n), w / 2, h / 2 + 4, 92, w - 36);
  });
}
item('EAST', 460, 150, (c, w, h) => {
  c.fillStyle = '#1f4f8a'; rrect(c, 2, 2, w - 4, h - 4, 12); c.fill();
  c.strokeStyle = '#eef3fa'; c.lineWidth = 6; rrect(c, 12, 12, w - 24, h - 24, 8); c.stroke();
  c.fillStyle = '#ffffff'; fitText(c, 'EAST', w / 2 - 10, h / 2 + 4, 100, w - 140);
  // little compass "E" arrow head
  c.beginPath(); c.moveTo(w - 70, h / 2 - 26); c.lineTo(w - 30, h / 2); c.lineTo(w - 70, h / 2 + 26); c.closePath(); c.fill();
});
for (const [lv, col] of [['B2', '#2d5c86'], ['B1', '#9c4f1a']]) {
  item(`LEVEL-${lv}`, 300, 300, (c, w, h) => {
    c.fillStyle = '#e8e4d8'; rrect(c, 4, 4, w - 8, h - 8, 20); c.fill();
    c.fillStyle = col; fitText(c, lv, w / 2, h / 2 + 10, 170, w - 40);
    c.font = `bold 34px ${SANS}`; c.fillText('LEVEL', w / 2, 46);
  });
}
item('LIFTS', 420, 120, (c, w, h) => {
  c.fillStyle = '#1d2a3c'; c.fillRect(0, 0, w, h);
  c.fillStyle = '#f2f2ea'; fitText(c, 'LIFTS', w / 2 + 40, h / 2 + 3, 72, w - 160);
  for (const [y, s] of [[h / 2 - 8, -1], [h / 2 + 8, 1]]) {
    c.beginPath(); c.moveTo(40, y); c.lineTo(80, y); c.lineTo(60, y + s * 28); c.closePath(); c.fill();
  }
});
item('EXIT', 512, 192, (c, w, h) => drawExitSign(c, w, h));
item('WAYOUT', 520, 130, (c, w, h) => {
  c.fillStyle = '#0b9a45'; c.fillRect(0, 0, w, h);
  c.strokeStyle = '#e8fff0'; c.lineWidth = 5; c.strokeRect(8, 8, w - 16, h - 16);
  c.fillStyle = '#f4fff6'; fitText(c, 'WAY OUT', w / 2, h / 2 + 3, 76, w - 60);
});
// The bike store's own sign, taken down and leaning against the workbench (the cage outside has none).
item('BIKESTORE', 520, 140, (c, w, h) => {
  c.fillStyle = '#2459a8'; rrect(c, 2, 2, w - 4, h - 4, 10); c.fill();
  c.strokeStyle = '#e8eef8'; c.lineWidth = 5; rrect(c, 10, 10, w - 20, h - 20, 6); c.stroke();
  c.fillStyle = '#ffffff'; fitText(c, 'BIKE STORE', w / 2 + 40, h / 2 + 3, 64, w - 150);
  c.strokeStyle = '#ffffff'; c.lineWidth = 6;
  for (const x of [48, 96]) { c.beginPath(); c.arc(x, h / 2 + 14, 20, 0, Math.PI * 2); c.stroke(); }
  c.beginPath(); c.moveTo(48, h / 2 + 14); c.lineTo(70, h / 2 - 16); c.lineTo(96, h / 2 + 14); c.moveTo(70, h / 2 - 16); c.lineTo(66, h / 2 - 26); c.stroke();
  screw(c, 22, 22, 5); screw(c, w - 22, h - 22, 5);
});
item('RAMP', 320, 140, (c, w, h) => {   // marker on cardboard (cut out by alphaTest)
  scrawl(c, 'RAMP', w / 2, h - 30, 104, rng(41), { align: 'center' });
});
// Where the plate was: a clean (unfaded) rectangle of paint and four screw holes.
item('plateOutline', 360, 240, (c, w, h) => {
  c.fillStyle = '#b9b7ae'; c.fillRect(0, 0, w, h);
  const r = rng(43);
  for (let i = 0; i < 400; i++) { c.fillStyle = rgba(r() < 0.5 ? '#ffffff' : '#7a786f', 0.06); c.fillRect(r() * w, r() * h, 3, 2); }
  c.strokeStyle = 'rgba(60,56,48,0.55)'; c.lineWidth = 5; c.strokeRect(3, 3, w - 6, h - 6);
  for (const [x, y] of [[26, 26], [w - 26, 26], [26, h - 26], [w - 26, h - 26]]) screw(c, x, y, 7, true);
});
item('keypad', 180, 270, (c, w, h) => {
  c.fillStyle = '#2b2e31'; rrect(c, 2, 2, w - 4, h - 4, 12); c.fill();
  c.fillStyle = '#0e1a10'; c.fillRect(18, 18, w - 36, 52);
  c.fillStyle = '#5cff8a'; c.font = `bold 26px ${MONO}`; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText('CODE ____', w / 2, 45);
  const keys = '123456789*0#';
  for (let i = 0; i < 12; i++) {
    const x = 24 + (i % 3) * 46, y = 88 + Math.floor(i / 3) * 42;
    c.fillStyle = '#8a8d90'; rrect(c, x, y, 38, 34, 5); c.fill();
    c.fillStyle = '#1a1a1a'; c.font = `bold 20px ${SANS}`; c.fillText(keys[i], x + 19, y + 18);
  }
  c.fillStyle = '#ff3020'; c.beginPath(); c.arc(w - 26, h - 14, 6, 0, Math.PI * 2); c.fill();
});
item('wetPaint', 220, 300, (c, w, h) => {
  c.fillStyle = '#f2f0e8'; c.fillRect(6, 6, w - 12, h - 12);
  c.fillStyle = '#c4161c'; fitText(c, 'WET', w / 2, 90, 84, w - 30);
  fitText(c, 'PAINT', w / 2, 170, 74, w - 30);
  c.fillStyle = '#1a1a1a'; fitText(c, 'DO NOT TOUCH', w / 2, 236, 26, w - 30);
  c.fillStyle = 'rgba(214,205,160,0.85)'; c.fillRect(0, 0, 60, 20); c.fillRect(w - 60, 0, 60, 20);
});
item('STAIRS', 300, 100, (c, w, h) => {
  c.fillStyle = '#e8e6de'; c.fillRect(0, 0, w, h);
  c.fillStyle = '#1a1a1a'; fitText(c, 'STAIRS', w / 2, h / 2 + 3, 60, w - 30);
});
item('NOENTRY', 300, 110, (c, w, h) => {
  c.fillStyle = '#b3161c'; c.fillRect(0, 0, w, h);
  c.fillStyle = '#ffffff'; fitText(c, 'NO ENTRY', w / 2, h / 2 + 3, 58, w - 30);
});
item('CCTV', 260, 200, (c, w, h) => {
  c.fillStyle = '#e0b31c'; c.fillRect(0, 0, w, h);
  c.fillStyle = '#141414'; c.fillRect(0, 0, w, 50);
  c.fillStyle = '#e0b31c'; fitText(c, 'CCTV', w / 2, 27, 36, w - 20);
  c.fillStyle = '#141414'; fitText(c, 'IN OPERATION', w / 2, 92, 30, w - 20);
  c.font = `bold 20px ${SANS}`; c.fillText('24 HOUR SECURITY', w / 2, 140); c.fillText('DESK: LEVEL 0', w / 2, 170);
});

let atlasCache = null;

/**
 * The shared sign atlas. uv(key) -> [u0, u1, v0, v1] for quad(); aspect(key) = w / h.
 * Items are packed in shelves with an 8 px gutter so mipmaps do not bleed between signs.
 */
export function signAtlas() {
  if (atlasCache) return atlasCache;
  const PAD = 8;
  const order = [...ITEMS].sort((a, b) => b.h - a.h);
  let x = PAD, y = PAD, rowH = 0;
  for (const it of order) {
    if (x + it.w + PAD > ATLAS_W) { x = PAD; y += rowH + PAD; rowH = 0; }
    it.x = x; it.y = y;
    x += it.w + PAD; rowH = Math.max(rowH, it.h);
  }
  const H = Math.ceil((y + rowH + PAD) / 4) * 4;
  const cv = makeCanvas(ATLAS_W, H), ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, ATLAS_W, H);
  const map = {};
  for (const it of order) {
    ctx.save();
    ctx.translate(it.x, it.y);
    ctx.beginPath(); ctx.rect(0, 0, it.w, it.h); ctx.clip();
    it.draw(ctx, it.w, it.h);
    ctx.restore();
    const e = 0.75;   // half-texel inset
    map[it.key] = { uv: [(it.x + e) / ATLAS_W, (it.x + it.w - e) / ATLAS_W, 1 - (it.y + it.h - e) / H, 1 - (it.y + e) / H], aspect: it.w / it.h };
  }
  const texture = toTexture(cv, { wrap: false });
  atlasCache = {
    texture, canvas: cv,
    has: (k) => !!map[k],
    uv: (k) => (map[k] || map.STAIRS).uv,
    aspect: (k) => (map[k] || map.STAIRS).aspect,
  };
  return atlasCache;
}

// ---------------------------------------------------------------------------
// Door number plates (Dave's door system only knows these 3-digit codes; layout door
// `code`). One small brushed-metal plate per door, black digits, four corner screws. Own atlas
// (not the sign atlas): one cell per code with the metal colour bled to the cell edges, so the
// mip levels that make the digits unreadable from across the floor never pull in another sign.
// Cell art is 240 x 160 px for a 0.12 x 0.08 m plate (2000 px/m: sharp at arm's length);
// digits ~73 px tall = ~3.7 cm. Legibility at range is set by the plate size (world.js DOOR_PLATE).
// ---------------------------------------------------------------------------
export const DOOR_PLATE_PX = { w: 240, h: 160, pad: 8 };

export function doorPlateAtlas(codes) {
  const list = [...new Set((codes || []).map(String))];
  const { w: PW, h: PH, pad } = DOOR_PLATE_PX, CW = PW + 2 * pad, CH = PH + 2 * pad;
  const cols = Math.max(1, Math.min(4, list.length)), rows = Math.max(1, Math.ceil(list.length / cols));
  const W = cols * CW, H = rows * CH;
  const cv = makeCanvas(W, H), ctx = cv.getContext('2d');
  const map = {};
  list.forEach((code, i) => {
    const x0 = (i % cols) * CW, y0 = Math.floor(i / cols) * CH, x = x0 + pad, y = y0 + pad;
    const r = rng(9100 + i * 31);
    ctx.fillStyle = '#a9adb1'; ctx.fillRect(x0, y0, CW, CH);                 // bleed: plate edge colour
    const g = ctx.createLinearGradient(x, y, x + PW, y + PH);                 // brushed aluminium
    g.addColorStop(0, '#d3d6d9'); g.addColorStop(0.55, '#bfc3c7'); g.addColorStop(1, '#cdd0d3');
    ctx.fillStyle = g; ctx.fillRect(x, y, PW, PH);
    for (let k = 0; k < 140; k++) {                                            // brush streaks
      ctx.fillStyle = rgba(r() < 0.5 ? '#ffffff' : '#7d8186', 0.05 + r() * 0.08);
      ctx.fillRect(x + r() * PW * 0.9, y + r() * PH, 20 + r() * 90, 1);
    }
    ctx.strokeStyle = 'rgba(40,42,46,0.75)'; ctx.lineWidth = 4; ctx.strokeRect(x + 2, y + 2, PW - 4, PH - 4);      // bevel
    ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 2; ctx.strokeRect(x + 6, y + 6, PW - 12, PH - 12);
    for (const [sx, sy] of [[14, 14], [PW - 14, 14], [14, PH - 14], [PW - 14, PH - 14]]) screw(ctx, x + sx, y + sy, 5);
    ctx.fillStyle = '#111214';                                                // engraved, filled black
    fitText(ctx, code, x + PW / 2, y + PH / 2 + 4, 100, PW - 44, 'bold', SANS);
    const e = 0.75;
    map[code] = [(x + e) / W, (x + PW - e) / W, 1 - (y + PH - e) / H, 1 - (y + e) / H];
  });
  const texture = toTexture(cv, { wrap: false });
  return { texture, canvas: cv, has: (c) => !!map[String(c)], uv: (c) => map[String(c)] || [0, 1, 0, 1] };
}

// ---------------------------------------------------------------------------
// Door leaves (w x h metres -> canvas at ~256 px/m). Both faces use the same map.
// ---------------------------------------------------------------------------
const DOOR_COLORS = {
  blue: '#2f5f96', grey: '#6f7377', yellow: '#d4ac1a', red: '#a3241d', brown: '#6b4a2e', green: '#2f8a3a',
  wall: '#8d8b84',   // the lights-out emergency exit, painted like the concrete round it
};

function signPlate(ctx, cx, cy, w, h, text, { bg = '#f1efe8', fg = '#141414', border = '#2a2a2a' } = {}) {
  ctx.fillStyle = bg; rrect(ctx, cx - w / 2, cy - h / 2, w, h, 6); ctx.fill();
  ctx.strokeStyle = border; ctx.lineWidth = 3; rrect(ctx, cx - w / 2 + 5, cy - h / 2 + 5, w - 10, h - 10, 4); ctx.stroke();
  ctx.fillStyle = fg; fitText(ctx, text, cx, cy + 2, h * 0.55, w - 24);
  screw(ctx, cx - w / 2 + 12, cy, 3.5); screw(ctx, cx + w / 2 - 12, cy, 3.5);
}

/**
 * door: { id, kind, color, sign, width, height }. Returns a texture for both faces.
 * Signs are what the player sees tonight (layout `sign` = reality), never the records.
 */
export function doorTexture(door, seed = 9) {
  const ppm = 256;
  const w = Math.round(Math.min(door.width, 1.25) * ppm), h = Math.round(door.height * ppm);
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(seed);
  const col = DOOR_COLORS[door.color] || DOOR_COLORS.grey;
  ctx.fillStyle = col; ctx.fillRect(0, 0, w, h);
  if (door.kind === 'wood') {
    for (let i = 0; i < 90; i++) {
      ctx.strokeStyle = rgba(r() < 0.5 ? '#3a2614' : '#8a643e', 0.18 + r() * 0.2);
      ctx.lineWidth = 1 + r() * 3;
      const x = r() * w;
      ctx.beginPath(); ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x + (r() - 0.5) * 30, h * 0.3, x + (r() - 0.5) * 30, h * 0.7, x + (r() - 0.5) * 16, h); ctx.stroke();
    }
    grain(ctx, w, h, 12, r);
  } else {
    grain(ctx, w, h, 9, r);
    const inset = (x, y, iw, ih) => {
      ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.lineWidth = 3; ctx.strokeRect(x, y, iw, ih);
      ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.lineWidth = 2; ctx.strokeRect(x + 3, y + 3, iw, ih);
    };
    inset(24, 24, w - 48, h * 0.4);
    inset(24, h * 0.48, w - 48, h * 0.4);
  }
  // kick plate + wear
  ctx.fillStyle = 'rgba(150,152,154,0.9)'; ctx.fillRect(8, h - 58, w - 16, 48);
  ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.strokeRect(8, h - 58, w - 16, 48);
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = rgba(r() < 0.5 ? '#2a2a28' : '#5a3a20', 0.08 + r() * 0.25);
    ctx.fillRect(r() * w, h * (0.6 + r() * 0.4), 3 + r() * 20, 1 + r() * 3);
  }
  blotch(ctx, w, h, w * 0.86, h * 0.5, 40, '#1c1b18', 0.3, false);
  const sy = h * 0.3;
  switch (door.sign) {
    case 'PUMP ROOM': case 'CLEANER': case 'STAIRS':
      signPlate(ctx, w / 2, sy, w * 0.72, 62, door.sign); break;
    case 'DANGER HIGH VOLTAGE': {
      const pw = w * 0.78, ph = 200, x0 = w / 2 - pw / 2, y0 = sy - 90;
      ctx.fillStyle = '#f4f2ea'; ctx.fillRect(x0, y0, pw, ph);
      ctx.strokeStyle = '#111'; ctx.lineWidth = 4; ctx.strokeRect(x0 + 4, y0 + 4, pw - 8, ph - 8);
      ctx.fillStyle = '#111'; ctx.beginPath(); ctx.moveTo(w / 2, y0 + 14); ctx.lineTo(w / 2 + 52, y0 + 102); ctx.lineTo(w / 2 - 52, y0 + 102); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#f2c21c'; ctx.beginPath(); ctx.moveTo(w / 2, y0 + 28); ctx.lineTo(w / 2 + 40, y0 + 95); ctx.lineTo(w / 2 - 40, y0 + 95); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#111'; ctx.beginPath(); ctx.moveTo(w / 2 + 6, y0 + 44); ctx.lineTo(w / 2 - 12, y0 + 72); ctx.lineTo(w / 2 + 2, y0 + 70); ctx.lineTo(w / 2 - 6, y0 + 90); ctx.lineTo(w / 2 + 14, y0 + 62); ctx.lineTo(w / 2, y0 + 64); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#c4161c'; ctx.fillRect(x0 + 10, y0 + 112, pw - 20, 36);
      ctx.fillStyle = '#fff'; fitText(ctx, 'DANGER', w / 2, y0 + 131, 28, pw - 30);
      ctx.fillStyle = '#111'; fitText(ctx, 'HIGH VOLTAGE', w / 2, y0 + 172, 24, pw - 24);
      // the engraved DB-B2 plate under it (layout DB_PLATE; close-up 'dbPlate' shows it large)
      if (door.boardPlate) {
        const bw = w * 0.62, bh = 62, bx = w / 2 - bw / 2, by = y0 + ph + 16;
        ctx.fillStyle = '#f3f1ea'; rrect(ctx, bx, by, bw, bh, 5); ctx.fill();
        ctx.strokeStyle = '#1c1c1c'; ctx.lineWidth = 3; rrect(ctx, bx + 4, by + 4, bw - 8, bh - 8, 3); ctx.stroke();
        screw(ctx, bx + 10, by + bh / 2, 3); screw(ctx, bx + bw - 10, by + bh / 2, 3);
        ctx.fillStyle = '#121212'; fitText(ctx, 'DB-B2', w / 2, by + 24, 28, bw - 40);
        ctx.fillStyle = '#2a2a2a'; fitText(ctx, 'DISTRIBUTION BOARD', w / 2, by + 47, 12, bw - 30);
      }
      break;
    }
    case 'RECYCLING': {   // new green-and-white sign (the records say REFUSE)
      const pw = w * 0.8, ph = 120, x0 = w / 2 - pw / 2, y0 = sy - 60;
      ctx.fillStyle = '#1f8a43'; rrect(ctx, x0, y0, pw, ph, 8); ctx.fill();
      ctx.fillStyle = '#ffffff'; rrect(ctx, x0 + 6, y0 + 72, pw - 12, 42, 4); ctx.fill();
      ctx.fillStyle = '#1f8a43'; fitText(ctx, 'RECYCLING', w / 2, y0 + 94, 30, pw - 24);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 7;
      for (let k = 0; k < 3; k++) {
        const a = k * 2.094 - 1.57;
        ctx.beginPath(); ctx.arc(w / 2, y0 + 38, 22, a + 0.25, a + 1.75); ctx.stroke();
      }
      break;
    }
    case 'FIRE EXIT': {
      const pw = w * 0.8, x0 = w / 2 - pw / 2;
      ctx.fillStyle = '#0b9a45'; ctx.fillRect(x0, sy - 40, pw, 80);
      ctx.fillStyle = '#fff'; fitText(ctx, 'FIRE EXIT', w / 2, sy + 2, 34, pw - 20);
      ctx.fillStyle = '#f2f0e8'; ctx.fillRect(x0 + 20, sy + 60, pw - 40, 46);
      ctx.fillStyle = '#c4161c'; fitText(ctx, 'KEEP CLEAR', w / 2, sy + 84, 22, pw - 60);
      ctx.fillStyle = '#b5b8ba'; ctx.fillRect(18, h * 0.5, w - 36, 22);   // push bar
      break;
    }
    default: break;
  }
  return toTexture(c, { wrap: false });
}

/** Glass lift-lobby door leaf: steel frame, tinted glass (alpha), push plate. */
export function glassDoorTexture() {
  const w = 256, h = 590;
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(120,150,165,0.28)'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  ctx.beginPath(); ctx.moveTo(40, 0); ctx.lineTo(90, 0); ctx.lineTo(20, h * 0.4); ctx.lineTo(0, h * 0.4); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#7c8186';
  ctx.fillRect(0, 0, w, 16); ctx.fillRect(0, h - 60, w, 60); ctx.fillRect(0, 0, 14, h); ctx.fillRect(w - 14, 0, 14, h);
  ctx.fillStyle = '#b8bcbf'; ctx.fillRect(w - 52, h * 0.45, 26, 80);
  ctx.fillStyle = 'rgba(240,240,232,0.85)'; ctx.fillRect(60, h * 0.36, 136, 34);
  ctx.fillStyle = '#222'; fitText(ctx, 'PUSH', 128, h * 0.36 + 18, 20, 120);
  return toTexture(c, { wrap: false });
}

/**
 * The freshly painted green cage. door=true: the door leaf (1.2 x 2.1 m) with the solid plate
 * where the BIKE STORE sign was (pale rectangle of the old blue paint, two screw holes) and the
 * WET PAINT sheet. door=false: one front panel (1 x 2.6 m) for the cage wall. Alpha-tested.
 */
// back: the face seen from inside the store. The door is drawn mirrored (so it lines up with the front from
// behind) but the WET PAINT words are drawn readable (mirrored, they read reversed from inside).
export function cageTexture({ door = false, seed = 31, back = false } = {}) {
  const ppm = 256, wm = door ? 1.2 : 1.0, hm = door ? 2.1 : 2.6;
  const w = Math.round(wm * ppm), h = Math.round(hm * ppm);
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(seed + (door ? 1 : 0));
  ctx.clearRect(0, 0, w, h);
  if (back) { ctx.translate(w, 0); ctx.scale(-1, 1); }
  const green = '#2e9440', dark = '#1d6a2c';
  // mesh: diamond weave
  ctx.strokeStyle = dark; ctx.lineWidth = 2.2;
  const s = 20;
  for (let k = -h; k < w + h; k += s) {
    ctx.beginPath(); ctx.moveTo(k, 0); ctx.lineTo(k + h, h); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(k, h); ctx.lineTo(k + h, 0); ctx.stroke();
  }
  ctx.strokeStyle = green; ctx.lineWidth = 1.2;
  for (let k = -h; k < w + h; k += s) { ctx.beginPath(); ctx.moveTo(k + 1, 0); ctx.lineTo(k + h + 1, h); ctx.stroke(); }
  // frame + rails, fresh glossy paint with a few drips
  const F = door ? 22 : 18;
  ctx.fillStyle = green;
  ctx.fillRect(0, 0, w, F); ctx.fillRect(0, h - F * 1.6, w, F * 1.6); ctx.fillRect(0, 0, F, h); ctx.fillRect(w - F, 0, F, h);
  ctx.fillRect(0, h * 0.5 - F / 2, w, F);
  ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(3, 0, 4, h); ctx.fillRect(0, 3, w, 3);
  ctx.fillStyle = green;
  for (let i = 0; i < 6; i++) { const x = F + r() * (w - 2 * F); ctx.fillRect(x, h * 0.5 + F / 2, 3, 8 + r() * 22); }
  if (door) {
    // Solid plate at eye height, where the sign used to be.
    const py = Math.round(h - 1.78 * ppm), ph = Math.round(0.36 * ppm);
    ctx.fillStyle = green; ctx.fillRect(F, py, w - 2 * F, ph);
    ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(F, py, w - 2 * F, 4);
    // the pale rectangle: the old blue paint the sign covered, never repainted
    const rw = Math.round(0.68 * ppm), rh = Math.round(0.18 * ppm), rx = (w - rw) / 2, ry = py + (ph - rh) / 2;
    ctx.fillStyle = '#8fa6b8'; ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeStyle = 'rgba(30,60,40,0.6)'; ctx.lineWidth = 3; ctx.strokeRect(rx, ry, rw, rh);
    screw(ctx, rx + 14, ry + rh / 2, 6, true); screw(ctx, rx + rw - 14, ry + rh / 2, 6, true);
    // WET PAINT sheet taped to the mesh
    const sw = Math.round(0.21 * ppm), sh = Math.round(0.29 * ppm), sx = w / 2 - sw / 2 - 20, sy2 = h - Math.round(1.28 * ppm);
    ctx.save(); ctx.translate(sx + sw / 2, sy2 + sh / 2); ctx.rotate(-0.04);
    ctx.fillStyle = '#f3f1ea'; ctx.fillRect(-sw / 2, -sh / 2, sw, sh);
    if (back) ctx.scale(-1, 1);   // un-mirror the words only
    ctx.fillStyle = '#c4161c'; fitText(ctx, 'WET', 0, -sh * 0.22, sw * 0.36, sw - 10); fitText(ctx, 'PAINT', 0, sh * 0.06, sw * 0.3, sw - 10);
    ctx.fillStyle = '#1a1a1a'; fitText(ctx, 'DO NOT TOUCH', 0, sh * 0.32, 10, sw - 10);
    ctx.restore();
    tape(ctx, sx + 8, sy2 + 4, 26, 10, -0.5); tape(ctx, sx + sw - 4, sy2 + 2, 26, 10, 0.5);
    // (no WORKSHOP tag on the cage: the plate sign at the shutter says where to look)
    // lock box + handle
    ctx.fillStyle = '#3c4044'; ctx.fillRect(w - F - 46, h * 0.5 - 50, 40, 100);
    ctx.fillStyle = '#9a9c9e'; ctx.fillRect(w - F - 60, h * 0.5 - 8, 50, 14);
  }
  const t = toTexture(c, { wrap: false });
  return t;
}

/** Roller grille for the B1 ramp gate: bars and links, see-through (alpha-tested). */
export function grilleTexture() {
  const w = 512, h = 512;
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  for (let y = 0; y < h; y += 32) {
    const g = ctx.createLinearGradient(0, y, 0, y + 9);
    g.addColorStop(0, '#5a5e62'); g.addColorStop(0.5, '#a6aaae'); g.addColorStop(1, '#45484b');
    ctx.fillStyle = g; ctx.fillRect(0, y, w, 9);
  }
  ctx.fillStyle = '#7d8185';
  for (let y = 0; y < h; y += 32) for (let x = (y / 32) % 2 ? 0 : 16; x < w; x += 32) ctx.fillRect(x, y + 9, 5, 23);
  const t = toTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Dave's note, taped where the plate was. Big enough for the close-up; ~4600 px/m on the wall. */
export function daveNoteTexture(text) {
  const w = 1024, h = 900;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(53);
  ctx.fillStyle = '#efece2'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 30; i++) blotch(ctx, w, h, r() * w, r() * h, 40 + r() * 120, '#a89f86', 0.04 + r() * 0.05, false);
  ctx.strokeStyle = 'rgba(120,150,190,0.35)'; ctx.lineWidth = 2;
  for (let y = 124; y < h - 40; y += 98) { ctx.beginPath(); ctx.moveTo(30, y); ctx.lineTo(w - 30, y); ctx.stroke(); }
  // Marker lines, wrapped by hand.
  const lines = [];
  const sig = text.match(/\s*(-\s*DAVE.*)$/);
  const body = sig ? text.slice(0, sig.index) : text;
  for (const sent of body.split(/(?<=\.)\s+/)) {
    let cur = '';
    for (const word of sent.split(/\s+/)) {
      const t = cur ? cur + ' ' + word : word;
      if (t.length > 18) { lines.push(cur); cur = word; } else cur = t;
    }
    if (cur) lines.push(cur);
  }
  let y = 112;
  for (const ln of lines) { scrawl(ctx, ln, 46 + (r() - 0.5) * 10, y, 84, r); y += 98; }
  if (sig) scrawl(ctx, sig[1].trim(), w * 0.6, Math.min(y + 10, h - 30), 68, r, { align: 'center' });
  grain(ctx, w, h, 8, r);
  tape(ctx, 70, 26, 160, 44, -0.3); tape(ctx, w - 70, 26, 160, 44, 0.3);
  return toTexture(c, { wrap: false });
}

/**
 * The printed maintenance notice taped where the RAMP code plate was (PLATE_SIGN_TEXT; close-up
 * id 'daveNote'). A4 portrait, yellow NOTICE band, black type; the sentence that says WHERE the plate
 * is ("BEING RE-ENGRAVED IN THE WORKSHOP: ...") is bold and underlined. "- MAINTENANCE" signs it.
 */
export function plateSignTexture(text) {
  const w = 1024, h = 1400;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(57);
  ctx.fillStyle = '#f4f2ea'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 16; i++) blotch(ctx, w, h, r() * w, r() * h, 40 + r() * 120, '#a89f86', 0.03 + r() * 0.04, false);
  // header band
  ctx.fillStyle = '#f0c419'; ctx.fillRect(40, 50, w - 80, 170);
  ctx.fillStyle = '#141414'; ctx.fillRect(40, 50, w - 80, 14); ctx.fillRect(40, 206, w - 80, 14);
  ctx.fillStyle = '#141414'; fitText(ctx, 'NOTICE', w / 2, 138, 120, w - 160);
  // body: split into sentences on ". " / " - "; wrap by measured width
  const sig = text.match(/\s+-\s*([A-Z ]+)$/);
  const body = sig ? text.slice(0, sig.index) : text;
  const sents = body.split(/(?<=\.)\s+|\s+-\s+/).filter(Boolean);
  const wrap = (str, size, weight) => {
    ctx.font = `${weight} ${size}px ${SANS}`;
    const out = []; let cur = '';
    for (const word of str.split(/\s+/)) {
      const t = cur ? cur + ' ' + word : word;
      if (ctx.measureText(t).width > w - 150 && cur) { out.push(cur); cur = word; } else cur = t;
    }
    if (cur) out.push(cur);
    return out;
  };
  let y = 330;
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  for (const sent of sents) {
    const key = /RE-ENGRAVED|WORKSHOP|GREEN/.test(sent);
    const size = key ? 74 : 66, weight = key ? 'bold' : 'bold';
    for (const ln of wrap(sent, size, weight)) {
      ctx.font = `${weight} ${size}px ${SANS}`;
      ctx.fillStyle = key ? '#0e0e10' : '#26262a';
      ctx.fillText(ln, 75, y);
      if (key) { ctx.fillRect(75, y + 12, ctx.measureText(ln).width, 6); }
      y += size * 1.28;
    }
    y += 30;
  }
  if (sig) {
    ctx.font = `italic bold 56px ${SANS}`; ctx.textAlign = 'right'; ctx.fillStyle = '#26262a';
    ctx.fillText('- ' + sig[1].trim(), w - 80, Math.min(y + 40, h - 70));
  }
  grain(ctx, w, h, 6, r);
  tape(ctx, 90, 30, 170, 48, -0.3); tape(ctx, w - 90, 30, 170, 48, 0.3);
  tape(ctx, 90, h - 30, 170, 48, 0.3); tape(ctx, w - 90, h - 30, 170, 48, -0.3);
  return toTexture(c, { wrap: false });
}

/** Plain painted block wall for room interiors (no level band). */
export function roomWallTexture({ seed = 61, base = '#8f8c83' } = {}) {
  const s = 512, c = makeCanvas(s, s), ctx = c.getContext('2d'), r = rng(seed);
  ctx.fillStyle = base; ctx.fillRect(0, 0, s, s);
  ctx.strokeStyle = 'rgba(40,40,36,0.35)'; ctx.lineWidth = 2;
  for (let y = 0; y < s; y += 64) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(s, y); ctx.stroke();
    for (let x = (y / 64) % 2 ? 0 : 64; x < s; x += 128) { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + 64); ctx.stroke(); }
  }
  for (let i = 0; i < 20; i++) blotch(ctx, s, s, r() * s, r() * s, 20 + r() * 80, '#3a3830', 0.05 + r() * 0.08);
  grain(ctx, s, s, 14, r);
  return toTexture(c);
}

/**
 * The painted direction mark on a ramp's turn wall ("B1 ->", "EXIT ->"): worn white
 * road paint on a transparent canvas (the wall's concrete shows through). `right`: arrow points right.
 */
export function rampArrowTexture(label, right = true, seed = 83) {
  const w = 512, h = 256, c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(seed);
  ctx.fillStyle = 'rgba(236,232,220,0.92)';
  ctx.strokeStyle = 'rgba(236,232,220,0.92)';
  const tx = right ? w * 0.34 : w * 0.66;
  fitText(ctx, label, tx, h * 0.52, 150, w * 0.5);
  // the arrow: a fat shaft and a head, on the side the way turns
  ctx.save();
  ctx.translate(right ? w * 0.74 : w * 0.26, h * 0.52);
  ctx.scale(right ? 1 : -1, 1);
  ctx.beginPath();
  ctx.moveTo(-70, -22); ctx.lineTo(20, -22); ctx.lineTo(20, -62); ctx.lineTo(100, 0); ctx.lineTo(20, 62); ctx.lineTo(20, 22); ctx.lineTo(-70, 22);
  ctx.closePath(); ctx.fill();
  ctx.restore();
  // wear: knock the paint back in specks and scuffs
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 900; i++) { ctx.fillStyle = `rgba(0,0,0,${0.3 + r() * 0.6})`; const s = 1 + r() * 4; ctx.fillRect(r() * w, r() * h, s, s); }
  for (let i = 0; i < 14; i++) { ctx.fillStyle = `rgba(0,0,0,${0.15 + r() * 0.3})`; ctx.fillRect(r() * w, r() * h, 30 + r() * 120, 2 + r() * 5); }
  ctx.globalCompositeOperation = 'source-over';
  return toTexture(c, { wrap: false });
}
