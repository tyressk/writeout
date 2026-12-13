// textures.js: canvas-generated textures for the garage (no external image files).
// Every generator is deterministic (seeded) so screenshots and runs look the same.
// Colour maps are tagged sRGB; data maps (roughness) stay linear.

import * as THREE from 'three';

const SANS = '"DejaVu Sans", "Liberation Sans", "Fira Sans", Arial, sans-serif';
const SANS_BOLD = `bold 100px ${SANS}`;

let maxAniso = 4;
/** world.js passes renderer.capabilities.getMaxAnisotropy() so floors stay crisp at grazing angles. */
export function setAnisotropy(n) { maxAniso = Math.max(1, n | 0); }

export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  // CPU-backed: these canvases are drawn once and read back (grain), so a GPU canvas only
  // adds slow readbacks. Later getContext('2d') calls return this same context.
  c.getContext('2d', { willReadFrequently: true });
  return c;
}

export function toTexture(c, { wrap = true, srgb = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (wrap) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = maxAniso;
  t.needsUpdate = true;
  return t;
}

// Per-pixel grain. Tileable by construction (independent per pixel).
export function grain(ctx, w, h, amount, r) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (r() - 0.5) * amount;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
}

// Soft blotch drawn at every wrapped offset so the texture tiles without seams.
export function blotch(ctx, w, h, x, y, rad, color, alpha, wrap = true) {
  const offs = wrap ? [-1, 0, 1] : [0];
  for (const ox of offs) for (const oy of offs) {
    const cx = x + ox * w, cy = y + oy * h;
    if (cx + rad < 0 || cx - rad > w || cy + rad < 0 || cy - rad > h) continue;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, rgba(color, alpha));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
}

export function rgba(c, a) {
  const [r, g, b] = typeof c === 'string' ? hexToRgb(c) : c;
  return `rgba(${r},${g},${b},${a})`;
}
export function hexToRgb(h) {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function concreteBase(ctx, w, h, r, { base = '#8a8984', dark = '#3a3a36', light = '#b4b2aa', blotches = 60, speck = 900 } = {}) {
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < blotches; i++) {
    const rad = (0.05 + r() * 0.25) * w;
    blotch(ctx, w, h, r() * w, r() * h, rad, r() < 0.55 ? dark : light, 0.05 + r() * 0.12);
  }
  // Aggregate specks.
  for (let i = 0; i < speck; i++) {
    ctx.fillStyle = rgba(r() < 0.5 ? dark : light, 0.15 + r() * 0.35);
    const s = 1 + r() * 2.5;
    ctx.fillRect(r() * w, r() * h, s, s);
  }
  grain(ctx, w, h, 22, r);
}

function crack(ctx, x, y, len, r, color = 'rgba(30,30,28,0.55)') {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  let a = r() * Math.PI * 2;
  for (let i = 0; i < len; i++) {
    a += (r() - 0.5) * 0.9;
    x += Math.cos(a) * 6; y += Math.sin(a) * 6;
    ctx.lineTo(x, y);
  }
  ctx.stroke();
}

/** Floor / ceiling concrete. One tile = `metres` m; `joints` draws saw-cut lines on the tile edges. */
export function concreteTexture({ size = 1024, seed = 1, base, dark, light, joints = true, cracks = 4, jointEvery = 1 } = {}) {
  const c = makeCanvas(size, size), ctx = c.getContext('2d'), r = rng(seed);
  concreteBase(ctx, size, size, r, { base, dark, light });
  for (let i = 0; i < cracks; i++) crack(ctx, r() * size, r() * size, 10 + r() * 30, r);
  if (joints) {
    ctx.fillStyle = 'rgba(20,20,18,0.55)';
    const step = size / jointEvery;
    for (let k = 0; k < jointEvery; k++) {
      ctx.fillRect(k * step, 0, 3, size);
      ctx.fillRect(0, k * step, size, 3);
    }
  }
  return toTexture(c);
}

/**
 * Perimeter wall: one tile is `tileM` m wide and the full wall height tall (v = y / height).
 * Painted band at the bottom in the level colour, the level sign painted big, grime streaks.
 */
export function wallTexture({ seed = 2, band = '#2d5c86', sign = 'B2', tileM = 10, height = 3, ppm = 160 } = {}) {
  const w = tileM * ppm, h = Math.round(height * ppm);
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(seed);
  concreteBase(ctx, w, h, r, { base: '#9a9890', blotches: 40, speck: 1400 });
  // Formwork tie holes in a grid.
  ctx.fillStyle = 'rgba(40,40,38,0.6)';
  for (let x = 0.6; x < tileM; x += 1.2) for (let y = 0.45; y < height; y += 0.9) {
    ctx.beginPath(); ctx.arc(x * ppm, h - y * ppm, 3.5, 0, Math.PI * 2); ctx.fill();
  }
  // Painted band (1.1 m) with a thin white pinstripe.
  const bandTop = h - 1.1 * ppm;
  ctx.fillStyle = band;
  ctx.fillRect(0, bandTop, w, h - bandTop);
  ctx.fillStyle = '#d8d4c8';
  ctx.fillRect(0, bandTop - 0.07 * ppm, w, 0.04 * ppm);
  // Scuffs and the dark kick zone near the floor.
  const g = ctx.createLinearGradient(0, h - 0.35 * ppm, 0, h);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(10,10,8,0.55)');
  ctx.fillStyle = g; ctx.fillRect(0, h - 0.35 * ppm, w, 0.35 * ppm);
  for (let i = 0; i < 30; i++) {
    ctx.fillStyle = rgba('#1a1a18', 0.1 + r() * 0.25);
    ctx.fillRect(r() * w, h - (0.1 + r() * 0.9) * ppm, 20 + r() * 120, 2 + r() * 5);
  }
  // Level sign: white disc with the letters, in the band colour.
  if (sign) {
    const cx = w * 0.3, cy = h - 1.85 * ppm, rad = 0.42 * ppm;
    ctx.fillStyle = '#e6e2d6';
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = band;
    ctx.font = `bold ${Math.round(rad * 1.05)}px ${SANS}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(sign, cx, cy + rad * 0.05);
  }
  // Water streaks running down from the ceiling.
  for (let i = 0; i < 26; i++) {
    const x = r() * w, len = (0.4 + r() * 1.8) * ppm, wd = 4 + r() * 18;
    const sg = ctx.createLinearGradient(0, 0, 0, len);
    sg.addColorStop(0, rgba('#2c2a24', 0.35 * r() + 0.1)); sg.addColorStop(1, 'rgba(44,42,36,0)');
    ctx.fillStyle = sg; ctx.fillRect(x, 0, wd, len);
  }
  grain(ctx, w, h, 10, r);
  const t = toTexture(c);
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** Pillar side (0.7 m x 3 m): hazard base, painted shaft, level band with the sign letters. */
export function pillarTexture({ seed = 3, band = '#2d5c86', sign = 'B2' } = {}) {
  const w = 256, h = 1024, ppm = h / 3;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(seed);
  concreteBase(ctx, w, h, r, { base: '#a7a59d', blotches: 12, speck: 300 });
  // Light paint over the lower 2.7 m.
  ctx.fillStyle = 'rgba(214,210,200,0.85)';
  ctx.fillRect(0, h - 2.7 * ppm, w, 2.7 * ppm);
  // Hazard stripes (0..0.6 m).
  const hz = 0.6 * ppm;
  ctx.save();
  ctx.beginPath(); ctx.rect(0, h - hz, w, hz); ctx.clip();
  ctx.fillStyle = '#e0b31c'; ctx.fillRect(0, h - hz, w, hz);
  ctx.fillStyle = '#141414';
  for (let x = -hz; x < w + hz; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, h); ctx.lineTo(x + 32, h); ctx.lineTo(x + 32 + hz, h - hz); ctx.lineTo(x + hz, h - hz);
    ctx.fill();
  }
  ctx.restore();
  // Level band with the sign.
  const by = h - 2.25 * ppm, bh = 0.62 * ppm;
  ctx.fillStyle = band; ctx.fillRect(0, by, w, bh);
  ctx.fillStyle = '#f0ece0';
  ctx.font = `bold ${Math.round(bh * 0.78)}px ${SANS}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(sign, w / 2, by + bh * 0.54);
  // Scuffs and chips (cars brush pillars).
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = rgba(r() < 0.5 ? '#2a2a28' : '#6a6862', 0.15 + r() * 0.4);
    ctx.fillRect(r() * w, h - (0.2 + r() * 1.2) * ppm, 4 + r() * 40, 2 + r() * 4);
  }
  grain(ctx, w, h, 12, r);
  const t = toTexture(c, { wrap: false });
  return t;
}

function drawStains(ctx, stains, X, Z, ppm) {
  for (const s of stains) {
    if (s.type === 'stain') {
      ctx.fillStyle = rgba(s.color || '#16140f', s.alpha ?? 0.35);
      ctx.beginPath();
      ctx.ellipse(X(s.x), Z(s.z), s.rx * ppm, s.rz * ppm, s.rot || 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = rgba('#141210', s.alpha ?? 0.18);
      ctx.lineWidth = 0.2 * ppm;
      ctx.beginPath();
      ctx.moveTo(X(s.pts[0][0]), Z(s.pts[0][1]));
      for (let i = 1; i < s.pts.length - 1; i++) {
        const mx = (s.pts[i][0] + s.pts[i + 1][0]) / 2, mz = (s.pts[i][1] + s.pts[i + 1][1]) / 2;
        ctx.quadraticCurveTo(X(s.pts[i][0]), Z(s.pts[i][1]), X(mx), Z(mz));
      }
      const L = s.pts[s.pts.length - 1];
      ctx.lineTo(X(L[0]), Z(L[1]));
      ctx.stroke();
    }
  }
}

/** Floor overlay (transparent): bay lines, arrows, text, hatching, stains, drains in metre coords. */
export function markingsTexture({ bounds, ppm = 48, items = [], seed = 5 }) {
  const [x0, x1] = bounds.x, [z0, z1] = bounds.z;
  const w = Math.round((x1 - x0) * ppm), h = Math.round((z1 - z0) * ppm);
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(seed);
  const X = x => (x - x0) * ppm, Z = z => (z - z0) * ppm;
  ctx.lineCap = 'butt';

  const paint = [], stains = [];
  for (const it of items) (it.type === 'stain' || it.type === 'tyre' ? stains : paint).push(it);

  // Stains first (under the paint), blurred so they look soaked in. Drawn at quarter
  // resolution and blurred once on the way up: a canvas blur per stain on the full-size
  // floor canvas takes seconds.
  const q = 4, sc = makeCanvas(Math.ceil(w / q), Math.ceil(h / q)), sctx = sc.getContext('2d');
  sctx.scale(1 / q, 1 / q);
  drawStains(sctx, stains, X, Z, ppm);
  ctx.save();
  ctx.filter = 'blur(3px)';
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(sc, 0, 0, w, h);
  ctx.restore();

  for (const it of paint) {
    ctx.save();
    switch (it.type) {
      case 'line': {
        ctx.strokeStyle = it.color || '#e8e4d8';
        ctx.lineWidth = (it.width || 0.1) * ppm;
        if (it.dash) ctx.setLineDash(it.dash.map(d => d * ppm));
        ctx.beginPath(); ctx.moveTo(X(it.x0), Z(it.z0)); ctx.lineTo(X(it.x1), Z(it.z1)); ctx.stroke();
        break;
      }
      case 'rect': {
        ctx.fillStyle = it.color;
        ctx.fillRect(X(it.x[0]), Z(it.z[0]), (it.x[1] - it.x[0]) * ppm, (it.z[1] - it.z[0]) * ppm);
        break;
      }
      case 'hatch': {
        const rx = X(it.x[0]), rz = Z(it.z[0]), rw = (it.x[1] - it.x[0]) * ppm, rh = (it.z[1] - it.z[0]) * ppm;
        ctx.beginPath(); ctx.rect(rx, rz, rw, rh); ctx.clip();
        ctx.strokeStyle = it.color || '#d9a91a';
        ctx.lineWidth = 0.12 * ppm;
        ctx.strokeRect(rx, rz, rw, rh);
        const step = 0.5 * ppm;
        for (let k = -rh; k < rw + rh; k += step) {
          ctx.beginPath(); ctx.moveTo(rx + k, rz); ctx.lineTo(rx + k - rh, rz + rh); ctx.stroke();
        }
        break;
      }
      case 'arrow': {
        // Painted lane arrow pointing along `angle` (0 = +X), `len` metres long.
        ctx.translate(X(it.x), Z(it.z));
        ctx.rotate(it.angle || 0);
        const L = (it.len || 3) * ppm, W = 0.35 * ppm, H = 0.9 * ppm;
        ctx.fillStyle = it.color || '#e8e4d8';
        ctx.beginPath();
        ctx.moveTo(-L / 2, -W / 2); ctx.lineTo(L / 2 - H, -W / 2); ctx.lineTo(L / 2 - H, -H / 1.6);
        ctx.lineTo(L / 2, 0); ctx.lineTo(L / 2 - H, H / 1.6); ctx.lineTo(L / 2 - H, W / 2); ctx.lineTo(-L / 2, W / 2);
        ctx.closePath(); ctx.fill();
        break;
      }
      case 'text': {
        ctx.translate(X(it.x), Z(it.z));
        ctx.rotate(it.angle || 0);
        ctx.fillStyle = it.color || '#e8e4d8';
        ctx.font = `bold ${Math.round((it.size || 1) * ppm)}px ${SANS}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        if (it.stretch) ctx.scale(1, it.stretch);
        ctx.fillText(it.text, 0, 0);
        break;
      }
      case 'drain': {
        const dw = (it.w || 0.5) * ppm, dh = (it.h || 0.3) * ppm;
        ctx.translate(X(it.x), Z(it.z));
        ctx.fillStyle = 'rgba(25,25,24,0.95)'; ctx.fillRect(-dw / 2, -dh / 2, dw, dh);
        ctx.fillStyle = 'rgba(90,88,84,0.95)';
        for (let k = 0; k < 7; k++) ctx.fillRect(-dw / 2 + (k + 0.5) * dw / 7 - 1.5, -dh / 2 + 2, 3, dh - 4);
        break;
      }
    }
    ctx.restore();
  }

  // Worn paint: punch holes in the alpha so lines look tyre-worn.
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  const holes = Math.round(w * h / 90);
  for (let i = 0; i < holes; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.2 + r() * 0.6})`;
    const s = 1 + r() * 3;
    ctx.fillRect(r() * w, r() * h, s, s);
  }
  ctx.restore();
  return toTexture(c, { wrap: false });
}

/** Rolling shutter curtain: horizontal corrugation, bottom rail at v = 0. */
export function shutterTexture({ seed = 7, tint = '#8d9196', ribs = 34, label = '' } = {}) {
  const w = 512, h = 1024;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(seed);
  const rail = 40;
  const rh = (h - rail) / ribs;
  const [tr, tg, tb] = hexToRgb(tint);
  for (let i = 0; i < ribs; i++) {
    const y = i * rh;
    const g = ctx.createLinearGradient(0, y, 0, y + rh);
    const k = (f) => `rgb(${Math.round(tr * f)},${Math.round(tg * f)},${Math.round(tb * f)})`;
    g.addColorStop(0, k(0.55)); g.addColorStop(0.18, k(1.12)); g.addColorStop(0.55, k(0.92));
    g.addColorStop(0.85, k(0.7)); g.addColorStop(1, k(0.42));
    ctx.fillStyle = g; ctx.fillRect(0, y, w, rh);
  }
  // Bottom rail with rubber seal.
  ctx.fillStyle = '#4a4c4f'; ctx.fillRect(0, h - rail, w, rail);
  ctx.fillStyle = '#151515'; ctx.fillRect(0, h - 10, w, 10);
  ctx.fillStyle = '#6a6d70'; ctx.fillRect(0, h - rail, w, 4);
  // Grime, rust spots, vertical streaks.
  for (let i = 0; i < 50; i++) blotch(ctx, w, h, r() * w, h * (0.55 + r() * 0.45), 10 + r() * 50, r() < 0.4 ? '#6a3a18' : '#2a2a26', 0.08 + r() * 0.18, false);
  for (let i = 0; i < 30; i++) {
    ctx.fillStyle = rgba('#2a2620', 0.06 + r() * 0.12);
    ctx.fillRect(r() * w, r() * h * 0.6, 2 + r() * 6, h * (0.2 + r() * 0.4));
  }
  if (label) {
    ctx.fillStyle = 'rgba(230,200,40,0.85)';
    ctx.font = `bold 70px ${SANS}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, w / 2, h * 0.52);
  }
  grain(ctx, w, h, 14, r);
  const t = toTexture(c);
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// ---------------------------------------------------------------------------
// The code plate. Rendered at ~4000 px/m: legible within ~1.5 m, mush beyond
// a few metres once mipmapping kicks in (that's the point: you have to walk up).
// ---------------------------------------------------------------------------

// Marker glyphs as strokes in a unit box (x right, y down), with relative widths.
const GLYPHS = {
  K: { w: 0.72, s: [[[0.1, 0.02], [0.08, 0.98]], [[0.78, 0.0], [0.42, 0.33], [0.12, 0.58]], [[0.3, 0.45], [0.6, 0.72], [0.84, 1.0]]] },
  R: { w: 0.72, s: [[[0.12, 1.0], [0.1, 0.02]], [[0.1, 0.04], [0.55, -0.02], [0.82, 0.16], [0.76, 0.38], [0.45, 0.5], [0.14, 0.52]], [[0.36, 0.5], [0.62, 0.74], [0.86, 1.0]]] },
  4: { w: 0.78, s: [[[0.6, 0.0], [0.04, 0.68]], [[0.04, 0.68], [0.5, 0.67], [0.94, 0.64]], [[0.68, 0.24], [0.67, 0.62], [0.69, 1.02]]] },
  X: { w: 0.8, s: [[[0.06, 0.0], [0.5, 0.52], [0.92, 1.0]], [[0.9, 0.02], [0.48, 0.48], [0.06, 1.0]]] },
  '-': { w: 0.5, s: [[[0.08, 0.52], [0.42, 0.5]]] },
};

export function strokePath(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  if (pts.length === 2) { ctx.lineTo(pts[1][0], pts[1][1]); return; }
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  const L = pts[pts.length - 1];
  ctx.lineTo(L[0], L[1]);
}

/** Draws `text` as marker handwriting with its baseline-left at (x, y), cap height `size`. */
export function handwrite(ctx, text, x, y, size, r, { color = '#0d0d10', slant = -0.08, width = 0.14 } = {}) {
  let cx = x;
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (!g) { cx += size * 0.5; continue; }
    const jy = (r() - 0.5) * size * 0.08, js = 1 + (r() - 0.5) * 0.1;
    const map = ([u, v]) => {
      const px = cx + (u + (r() - 0.5) * 0.04) * size * js + (1 - v) * size * slant * -1;
      const py = y - size + jy + (v + (r() - 0.5) * 0.03) * size * js;
      return [px, py];
    };
    for (const s of g.s) {
      const pts = s.map(map);
      // Two passes: a slightly translucent wide pass then the core, like a felt tip.
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.strokeStyle = rgba(color, 0.55);
      ctx.lineWidth = size * width * 1.18;
      strokePath(ctx, pts); ctx.stroke();
      ctx.strokeStyle = rgba(color, 0.92);
      ctx.lineWidth = size * width;
      strokePath(ctx, pts); ctx.stroke();
    }
    cx += (g.w + 0.16) * size * js;
  }
  return cx;
}

export function measureHand(text, size) {
  let w = 0;
  for (const ch of text) w += ((GLYPHS[ch]?.w ?? 0.34) + 0.16) * size;
  return w;
}

// The RAMP plate on the workbench, mid re-engraving. The old (wrong) code is ground off: a
// bright swirled band of scuffed metal where it was, nothing readable. The new code is freshly
// engraved, big and dark (legible at ~1 m), with a strip of masking tape "NEW CODE" in marker.
// `handwritten` is a fallback for `code`.
export function plateTexture({ code, handwritten, small = 'RAMP B2-B1', tape = 'NEW CODE', groundOff = true, seed = 11 } = {}) {
  code = code || handwritten || 'H7K-4MR';
  const w = 1024, h = 670;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(seed);
  // Brushed aluminium.
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#b9bbb8'); g.addColorStop(0.5, '#a3a5a2'); g.addColorStop(1, '#b0b1ad');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 1400; i++) {
    ctx.fillStyle = rgba(r() < 0.5 ? '#ffffff' : '#555555', 0.05 + r() * 0.08);
    ctx.fillRect(r() * w, r() * h, 40 + r() * 260, 1);
  }
  grain(ctx, w, h, 10, r);
  // Bevelled edge and corner screw holes (unscrewed from the wall: holes, no screws).
  ctx.strokeStyle = 'rgba(40,40,40,0.6)'; ctx.lineWidth = 8; ctx.strokeRect(4, 4, w - 8, h - 8);
  ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 3; ctx.strokeRect(12, 12, w - 24, h - 24);
  for (const [sx, sy] of [[40, 40], [w - 40, 40], [40, h - 40], [w - 40, h - 40]]) {
    ctx.fillStyle = '#2a2b2d'; ctx.beginPath(); ctx.arc(sx, sy, 12, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sx, sy, 14, 0.6, 2.6); ctx.stroke();
  }
  for (let i = 0; i < 14; i++) blotch(ctx, w, h, r() * w, r() * h, 30 + r() * 90, '#3a3830', 0.05 + r() * 0.07, false);

  // The ground-off band where the old code was (lower half): bright, swirled grinder marks.
  if (groundOff) {
    const bx = 150, by = 352, bw = w - 300, bh = 120;
    const gg = ctx.createLinearGradient(0, by, 0, by + bh);
    gg.addColorStop(0, '#c9cbc8'); gg.addColorStop(0.5, '#dfe1de'); gg.addColorStop(1, '#c4c6c3');
    ctx.fillStyle = gg;
    ctx.beginPath(); ctx.ellipse(bx + bw / 2, by + bh / 2, bw / 2, bh / 2, 0, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 260; i++) {
      const cx = bx + 30 + r() * (bw - 60), cy = by + 20 + r() * (bh - 40), rad = 18 + r() * 40;
      ctx.strokeStyle = rgba(r() < 0.5 ? '#ffffff' : '#7a7c79', 0.18 + r() * 0.25);
      ctx.beginPath(); ctx.arc(cx, cy, rad, r() * 6, r() * 6 + 1.2); ctx.stroke();
    }
    // a few ghost marks of the old engraving: too shallow to read
    ctx.fillStyle = 'rgba(70,70,70,0.18)';
    for (let i = 0; i < 9; i++) ctx.fillRect(bx + 120 + i * 70 + r() * 10, by + 40 + r() * 30, 6 + r() * 10, 10 + r() * 20);
  }

  // The new code: engraved (dark cut, light lower-right lip), big monospace. Above the band.
  const cy = 262, size = 190;
  ctx.font = `bold ${size}px "DejaVu Sans Mono", "Liberation Mono", "Fira Mono", monospace`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  let fs = size;
  while (ctx.measureText(code).width > w - 140 && fs > 60) { fs -= 6; ctx.font = `bold ${fs}px "DejaVu Sans Mono", "Liberation Mono", monospace`; }
  ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.fillText(code, w / 2 + 3, cy + 3);
  ctx.fillStyle = '#17181a'; ctx.fillText(code, w / 2, cy);
  ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillText(code, w / 2 - 1, cy - 2);   // fresh, slightly shiny cut

  // Small engraved label (also fresh) under the band.
  ctx.fillStyle = 'rgba(30,30,30,0.9)';
  ctx.font = `bold 52px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(small, w / 2, 540);
  ctx.fillStyle = 'rgba(30,30,30,0.6)';
  ctx.font = `30px ${SANS}`;
  ctx.fillText('DOOR CODE', w / 2, 600);

  // Masking tape strip, top left, marker "NEW CODE" with an arrow down to the code.
  if (tape) {
    ctx.save(); ctx.translate(250, 62); ctx.rotate(-0.06);
    ctx.fillStyle = 'rgba(226,214,160,0.93)'; ctx.fillRect(-170, -36, 340, 72);
    ctx.strokeStyle = 'rgba(150,140,100,0.5)'; ctx.lineWidth = 2;
    for (let x = -170; x <= 170; x += 340) { ctx.beginPath(); for (let y = -36; y <= 36; y += 8) ctx.lineTo(x + (r() - 0.5) * 6, y); ctx.stroke(); }
    // marker capitals (per-letter jitter; the stroke glyph set only covers K R 4 X -)
    ctx.fillStyle = '#141418'; ctx.font = `bold 50px ${SANS}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    const tw = ctx.measureText(tape).width;
    let tx = -tw / 2;
    for (const ch of tape) {
      const cw = ctx.measureText(ch).width;
      ctx.save(); ctx.translate(tx + cw / 2, 2 + (r() - 0.5) * 5); ctx.rotate((r() - 0.5) * 0.12);
      ctx.fillText(ch, 0, 0); ctx.restore();
      tx += cw;
    }
    ctx.restore();
  }
  return toTexture(c, { wrap: false });
}

/** EXIT sign face: green field, white running figure + EXIT (512 x 192 design units). */
export function drawExitSign(ctx, w = 512, h = 192) {
  ctx.save();
  ctx.scale(w / 512, h / 192);
  ctx.fillStyle = '#0b9a45'; ctx.fillRect(0, 0, 512, 192);
  ctx.strokeStyle = '#e8fff0'; ctx.lineWidth = 6; ctx.strokeRect(8, 8, 496, 176);
  ctx.strokeStyle = '#f4fff6'; ctx.fillStyle = '#f4fff6'; ctx.lineWidth = 15; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.arc(88, 48, 14, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.moveTo(80, 72); ctx.lineTo(70, 112); ctx.lineTo(46, 150); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(70, 112); ctx.lineTo(100, 128); ctx.lineTo(108, 160); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(48, 96); ctx.lineTo(80, 76); ctx.lineTo(112, 98); ctx.stroke();
  ctx.lineWidth = 7; ctx.strokeRect(128, 34, 52, 126);
  ctx.font = `bold 108px ${SANS}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText('EXIT', 210, 102);
  ctx.restore();
}

/** Dead lift front (1.6 m x 2.6 m) with a taped OUT OF ORDER sheet. */
export function elevatorTexture({ seed = 13, level = 'B1' } = {}) {
  const w = 512, h = 832;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(seed);
  ctx.fillStyle = '#5d5f60'; ctx.fillRect(0, 0, w, h);
  // Doors (brushed steel).
  const dx = 70, dy = 130, dw = 372, dh = h - dy;
  for (let side = 0; side < 2; side++) {
    const x = dx + side * dw / 2;
    const g = ctx.createLinearGradient(x, 0, x + dw / 2, 0);
    g.addColorStop(0, '#9da1a3'); g.addColorStop(0.5, '#b7bbbd'); g.addColorStop(1, '#8e9294');
    ctx.fillStyle = g; ctx.fillRect(x, dy, dw / 2, dh);
    for (let i = 0; i < 300; i++) {
      ctx.fillStyle = rgba('#ffffff', 0.04 + r() * 0.05);
      ctx.fillRect(x, dy + r() * dh, dw / 2, 1);
    }
  }
  ctx.fillStyle = '#1a1a1a'; ctx.fillRect(dx + dw / 2 - 2, dy, 4, dh);
  ctx.strokeStyle = '#3a3c3d'; ctx.lineWidth = 10; ctx.strokeRect(dx - 5, dy - 5, dw + 10, dh + 10);
  // Dead floor indicator.
  ctx.fillStyle = '#101010'; ctx.fillRect(w / 2 - 70, 40, 140, 56);
  ctx.fillStyle = '#2a0c0c'; ctx.font = `bold 40px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(level, w / 2, 69);
  // Grime on the lower doors.
  for (let i = 0; i < 20; i++) blotch(ctx, w, h, dx + r() * dw, h - r() * 200, 20 + r() * 50, '#2a2824', 0.1 + r() * 0.15, false);
  // Taped sheet.
  ctx.save();
  ctx.translate(w / 2 + 6, 420); ctx.rotate(-0.04);
  ctx.fillStyle = '#ecebe4'; ctx.fillRect(-90, -62, 180, 124);
  ctx.fillStyle = 'rgba(220,215,170,0.8)';
  ctx.fillRect(-100, -70, 40, 16); ctx.fillRect(60, -70, 40, 16);
  ctx.fillStyle = '#1a1a1a'; ctx.font = `bold 30px ${SANS}`;
  ctx.fillText('OUT OF', 0, -20); ctx.fillText('ORDER', 0, 18);
  ctx.font = `16px ${SANS}`; ctx.fillText('sorry - mgmt', 0, 48);
  ctx.restore();
  grain(ctx, w, h, 10, r);
  return toTexture(c, { wrap: false });
}

/** Wet asphalt colour map (one tile = 8 m). */
export function asphaltTexture({ seed = 17, size = 1024 } = {}) {
  const c = makeCanvas(size, size), ctx = c.getContext('2d'), r = rng(seed);
  concreteBase(ctx, size, size, r, { base: '#2a2a2c', dark: '#111113', light: '#4a4a4c', blotches: 50, speck: 6000 });
  return toTexture(c);
}

/** Roughness map for the asphalt: puddles are near-mirror (dark = smooth). Linear data. */
export function puddleRoughness({ seed = 19, size = 512 } = {}) {
  const c = makeCanvas(size, size), ctx = c.getContext('2d'), r = rng(seed);
  // Puddles drawn at quarter size, then blurred once while scaling up (cheap soft edges).
  const q = 4, sm = makeCanvas(size / q, size / q), sx = sm.getContext('2d');
  sx.fillStyle = 'rgb(120,120,120)'; sx.fillRect(0, 0, size / q, size / q);
  sx.scale(1 / q, 1 / q);
  for (let i = 0; i < 14; i++) {
    sx.fillStyle = `rgb(${18 + r() * 20 | 0},${18 + r() * 20 | 0},${18 + r() * 20 | 0})`;
    const x = r() * size, y = r() * size, rx = 20 + r() * 90, ry = 10 + r() * 50, rot = r() * 3;
    for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) {
      sx.beginPath(); sx.ellipse(x + ox, y + oy, rx, ry, rot, 0, Math.PI * 2); sx.fill();
    }
  }
  ctx.fillStyle = 'rgb(120,120,120)'; ctx.fillRect(0, 0, size, size);
  ctx.filter = 'blur(3px)';
  ctx.drawImage(sm, 0, 0, size, size);
  ctx.filter = 'none';
  grain(ctx, size, size, 30, r);
  return toTexture(c, { srgb: false });
}

/** Building across the street: colour + emissive (a few lit windows). Covers 40 m x 14 m. */
export function facadeTextures({ seed = 23 } = {}) {
  const w = 1024, h = 360, ppm = w / 40;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), r = rng(seed);
  const e = makeCanvas(w, h), ectx = e.getContext('2d');
  ctx.fillStyle = '#2b2622'; ctx.fillRect(0, 0, w, h);
  ectx.fillStyle = '#000'; ectx.fillRect(0, 0, w, h);
  // Brick-like noise.
  for (let i = 0; i < 4000; i++) {
    ctx.fillStyle = rgba(r() < 0.5 ? '#3a302a' : '#1e1a17', 0.4);
    ctx.fillRect(r() * w, r() * h, 6, 2);
  }
  // Ground floor: shop with a closed shutter and a lit sign.
  const gfTop = h - 3.6 * ppm;
  ctx.fillStyle = '#1b1b1d'; ctx.fillRect(0, gfTop, w, h - gfTop);
  for (let k = 0; k < 4; k++) {
    const sx = (2 + k * 10) * ppm, sw = 6 * ppm;
    ctx.fillStyle = '#4a4d52'; ctx.fillRect(sx, gfTop + 0.8 * ppm, sw, 2.8 * ppm);
    ctx.fillStyle = '#3a3d42';
    for (let y = gfTop + 0.8 * ppm; y < h; y += 4) ctx.fillRect(sx, y, sw, 1);
  }
  ectx.fillStyle = '#c84a20'; ectx.fillRect(13 * ppm, gfTop + 0.15 * ppm, 7 * ppm, 0.5 * ppm);
  ctx.fillStyle = '#5a2a18'; ctx.fillRect(13 * ppm, gfTop + 0.15 * ppm, 7 * ppm, 0.5 * ppm);
  ectx.fillStyle = '#ffd9a0'; ectx.font = `bold ${Math.round(0.38 * ppm)}px ${SANS}`;
  ectx.textAlign = 'center'; ectx.textBaseline = 'middle';
  ectx.fillText('24H LAUNDRY', 16.5 * ppm, gfTop + 0.41 * ppm);
  // Upper windows.
  for (let fl = 0; fl < 3; fl++) for (let k = 0; k < 13; k++) {
    const wx = (1.2 + k * 3) * ppm, wy = gfTop - (fl + 1) * 3.2 * ppm + 0.9 * ppm, ww = 1.4 * ppm, wh = 1.7 * ppm;
    ctx.fillStyle = '#0d0f14'; ctx.fillRect(wx, wy, ww, wh);
    ctx.fillStyle = '#3a3532'; ctx.fillRect(wx - 3, wy + wh, ww + 6, 4);
    if (r() < 0.22) {
      const warm = r() < 0.7;
      ectx.fillStyle = warm ? `rgb(${200 + r() * 40 | 0},${140 + r() * 40 | 0},${70 + r() * 30 | 0})` : '#7a9ac8';
      ectx.fillRect(wx, wy, ww, wh);
      ectx.fillStyle = 'rgba(0,0,0,0.5)'; ectx.fillRect(wx + ww * 0.45, wy, ww * 0.1, wh);
      ctx.fillStyle = '#6a5a40'; ctx.fillRect(wx, wy, ww, wh);
    }
  }
  return { map: toTexture(c, { wrap: false }), emissive: toTexture(e, { wrap: false }) };
}

/** Night sky behind the facade: city glow at the bottom. */
export function skyTexture() {
  const c = makeCanvas(16, 256), ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#020308'); g.addColorStop(0.65, '#0b0d18'); g.addColorStop(1, '#3a2a22');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 16, 256);
  return toTexture(c, { wrap: false });
}

/** Radial glow for sprites (LEDs, lamps). White; tint via material colour. */
export function glowTexture() {
  const s = 128, c = makeCanvas(s, s), ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.15, 'rgba(255,255,255,0.7)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.18)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, s, s);
  return toTexture(c, { wrap: false });
}

/** Soft linear falloff (opaque at v=0 edge, clear at v=1), for light leaks and wet reflections. */
export function falloffTexture({ streak = false } = {}) {
  const w = 64, h = 256, c = makeCanvas(w, h), ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, h, 0, 0);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.3, 'rgba(255,255,255,0.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  // Fade the sides so it has no hard edges.
  ctx.globalCompositeOperation = 'destination-in';
  const s = ctx.createLinearGradient(0, 0, w, 0);
  s.addColorStop(0, 'rgba(0,0,0,0)'); s.addColorStop(streak ? 0.5 : 0.15, 'rgba(0,0,0,1)');
  s.addColorStop(streak ? 0.5 : 0.85, 'rgba(0,0,0,1)'); s.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = s; ctx.fillRect(0, 0, w, h);
  if (streak) {
    // Broken up like light on rippled water.
    ctx.globalCompositeOperation = 'destination-out';
    const r = rng(29);
    for (let i = 0; i < 70; i++) { ctx.fillStyle = `rgba(0,0,0,${0.3 + r() * 0.6})`; ctx.fillRect(0, r() * h, w, 1 + r() * 4); }
  }
  return toTexture(c, { wrap: false });
}

// ---------------------------------------------------------------------------
// Floor markings per level (metre coordinates, drawn by markingsTexture). `def` is a
// LEVELS entry from layout.js. Canvas angle: 0 = text reads for someone facing
// north (-Z); PI/2 = facing east; -PI/2 = facing west; PI = facing south.
// ---------------------------------------------------------------------------

/** Bay lines along a wall row: every car gets a bay centred on it, empty bays fill the gaps. */
function rowBays(items, { x: [x0, x1], z: [za, zb], cars = [], avoid = [] }) {
  const occ = cars.map((c) => [c - 1.25, c + 1.25]).concat(avoid).sort((a, b) => a[0] - b[0]);
  const edges = new Set();
  for (const c of cars) { edges.add(+(c - 1.25).toFixed(2)); edges.add(+(c + 1.25).toFixed(2)); }
  let cur = x0;
  const fill = (to) => { for (let e = cur; e + 2.5 <= to + 1e-6; e += 2.5) { edges.add(+e.toFixed(2)); edges.add(+(e + 2.5).toFixed(2)); } };
  for (const [a, b] of occ) { if (a > cur) fill(a); cur = Math.max(cur, b); }
  fill(x1);
  for (const e of edges) items.push({ type: 'line', x0: e, z0: za, x1: e, z1: zb, width: 0.1 });
}

export function markingItems(id, def, seed = 7) {
  const items = [];
  const r = rng(seed);
  const yellow = '#d9b21c';
  const line = (x0, z0, x1, z1, extra = {}) => items.push({ type: 'line', x0, z0, x1, z1, width: 0.1, ...extra });
  const carStains = () => {
    for (const c of def.cars || []) {
      items.push({ type: 'stain', x: c.at[0], z: c.at[1], rx: 1.0, rz: 2.2, alpha: 0.5, color: '#0b0a08', rot: Math.abs(Math.sin(c.yaw)) > 0.5 ? Math.PI / 2 : 0 });
      items.push({ type: 'stain', x: c.at[0] + (r() - 0.5), z: c.at[1] + (r() - 0.5) * 2, rx: 0.35, rz: 0.5, alpha: 0.4 });
    }
  };
  const randomStains = (n, xr, zr) => {
    for (let i = 0; i < n; i++) items.push({ type: 'stain', x: xr[0] + r() * (xr[1] - xr[0]), z: zr[0] + r() * (zr[1] - zr[0]), rx: 0.2 + r() * 0.6, rz: 0.3 + r() * 0.7, alpha: 0.12 + r() * 0.22, rot: r() * 3 });
  };
  const tyres = (n, xr, zc) => {
    for (let i = 0; i < n; i++) {
      const x = xr[0] + r() * (xr[1] - xr[0]), s = r() < 0.5 ? -1 : 1;
      items.push({ type: 'tyre', pts: [[x - 4, zc + s * 0.6], [x, zc + s * 1.2], [x + 2.2, zc + s * 2.6], [x + 2.6, zc + s * 4]], alpha: 0.1 });
    }
  };
  const xsOf = (pred) => (def.cars || []).filter(pred).map((c) => c.at[0]);

  if (id === 'EXIT') {
    line(-2.8, 1.0, -2.8, 17.4, { color: yellow, width: 0.12 });
    line(2.8, 1.0, 2.8, 17.4, { color: yellow, width: 0.12 });
    items.push({ type: 'arrow', x: 0, z: 6.0, angle: Math.PI / 2, len: 3 });
    items.push({ type: 'text', text: 'SLOW', x: 0, z: 10.5, size: 0.9, angle: Math.PI, stretch: 1.6 });
    items.push({ type: 'drain', x: -1.6, z: 17.3, w: 0.6, h: 0.3 }, { type: 'drain', x: 1.6, z: 17.3, w: 0.6, h: 0.3 });
    randomStains(9, [-4, 4], [1, 16]);
    items.push({ type: 'stain', x: 0, z: 17.6, rx: 3.4, rz: 1.2, alpha: 0.38, color: '#0e0d0b' });   // wet patch under the door
    return items;
  }

  if (id === 'B2') {
    // North row (cars nose to the north wall); doors D-203 / D-206 keep their bit of wall clear.
    rowBays(items, { x: [-19.7, 15.2], z: [-14, -9.2], cars: xsOf((c) => c.at[1] < -9), avoid: [[-4.5, 1.4]] });
    // South row; the aisle in front of the shutter / plant room stays clear.
    rowBays(items, { x: [-19.7, 15.2], z: [9.2, 14], cars: xsOf((c) => c.at[1] > 9), avoid: [[-2.6, 6.8]] });
    // East bays 10 (south) .. 20 (north): lines, numbers on the floor (read facing east), 14-16 hatched.
    const bays = def.bays || [];
    for (const b of bays) for (const e of [b.z - 1.15, b.z + 1.15]) line(15.5, e, 20, e);
    const hz = bays.filter((b) => b.hatched).map((b) => b.z);
    if (hz.length) items.push({ type: 'hatch', x: [15.5, 20], z: [Math.min(...hz) - 1.15, Math.max(...hz) + 1.15] });
    for (const b of bays) items.push({ type: 'text', text: String(b.n), x: 16.05, z: b.z, size: 0.62, angle: Math.PI / 2, stretch: 1.3 });
    // Lanes.
    for (const x of [-12, -1, 6.5]) items.push({ type: 'arrow', x, z: -6.4, angle: 0, len: 3 });
    for (const x of [-10, 9.5]) items.push({ type: 'arrow', x, z: 7.0, angle: Math.PI, len: 3 });
    items.push({ type: 'arrow', x: 1.0, z: 10.4, angle: -Math.PI / 2, len: 2.2 });
    items.push({ type: 'text', text: 'RAMP', x: 1.0, z: 12.4, size: 0.8, stretch: 1.6 });
    items.push({ type: 'text', text: 'B2', x: -6.2, z: 0.5, size: 1.5, stretch: 1.5 });
    items.push({ type: 'line', x0: -14, z0: -5.0, x1: 14, z1: -5.0, color: yellow, width: 0.12, dash: [1.6, 1.4] });
    // Props painted on the floor: drains, the pump-room puddle.
    for (const d of def.doors) for (const p of d.props || []) {
      if (p.type === 'drain') items.push({ type: 'drain', x: p.at[0], z: p.at[1], w: 0.5, h: 0.32 });
      if (p.type === 'puddle') items.push({ type: 'stain', x: p.at[0], z: p.at[1], rx: p.r, rz: p.r * 0.7, alpha: 0.45, color: '#0c0c0b', rot: 0.4 });
    }
    items.push({ type: 'drain', x: -6, z: 8.6 }, { type: 'drain', x: 10.5, z: -7.2 });
    carStains();
    randomStains(16, [-19, 15], [-13.5, 13.5]);
    tyres(6, [-16, 10], -6);
    return items;
  }

  // B1 (dark): the hop corridor at z -3.5 from the arrival (east) to the junction (west).
  line(18.5, -3.5, -12.5, -3.5, { color: yellow, width: 0.12, dash: [1.6, 1.4] });
  for (const x of [13, 3, -7]) items.push({ type: 'arrow', x, z: -2.6, angle: Math.PI, len: 3 });
  items.push({ type: 'text', text: 'STAIRS', x: -16, z: -5.3, size: 0.55, stretch: 1.6 });
  items.push({ type: 'hatch', x: [-16.75, -15.25], z: [-6.95, -6.0] });
  items.push({ type: 'hatch', x: [18.0, 19.9], z: [-8.5, -3.5] });
  items.push({ type: 'arrow', x: 11.5, z: 7.2, angle: Math.PI / 2, len: 3 });
  items.push({ type: 'text', text: 'EXIT', x: 11.5, z: 4.8, size: 0.9, angle: Math.PI, stretch: 1.6 });
  items.push({ type: 'text', text: 'B1', x: 16.6, z: 0.5, size: 1.5, angle: -Math.PI / 2, stretch: 1.5 });
  rowBays(items, { x: [-12.6, 17.6], z: [-12, -7.4], cars: xsOf((c) => c.at[1] < -7) });
  rowBays(items, { x: [-19.7, 19.7], z: [7.4, 12], cars: xsOf((c) => c.at[1] > 7), avoid: [[8.6, 14.4]] });
  carStains();
  randomStains(14, [-19, 19], [-11.5, 11.5]);
  for (const [x, z] of [[-10.5, 7.1], [3.5, -7.1]]) items.push({ type: 'drain', x, z });
  return items;
}

export const FONTS = { SANS, SANS_BOLD };
