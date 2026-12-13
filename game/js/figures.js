// figures.js [faces]: the low-poly people. Kemi and the night guard, and
// the player as Dave sees them on his CCTV desk (desk_view.js). Modelled facing -Z (yaw 0), feet at y=0.
//
// Faces: each head carries one small plane on its front with a painted CanvasTexture (eyes, brows,
// nose shadow, mouth; Kemi's tied-back hairline, the guard's stubble and cap-peak shadow). One shared
// material per look, lit like the props: one extra draw call per figure. The player figure can show
// a face crop instead (faces.js: browser memory only, already CCTV-treated) via setFace(canvas).
//
// look: 'kemi' (CCTV engineer, hi-vis orange vest, hair tied back, lanyard, tool bag, hand torch),
//       'guard' (night guard: dark navy uniform, peaked cap, radio + keys on the belt, torch),
//       'maint' (a maintenance man; not used by the story).
// pose(phase, amp, lean): walk/run cycle; amp 0 = standing, breathing. `torchUp` (default true for
// guard/maint): the right forearm is raised so the torch points forward.
// Extra API (all figures): head (anchor at the head centre), setFace(canvas|null), holdPaper(texture|null),
// setAppearance({top, legs, skin, hair, length, glasses, beard, hat}).

import * as THREE from 'three';
import { box, mergeColored, beamBetween, V } from './world_parts.js';
import { quality } from './quality.js';

const LOOKS = {
  maint: { top: 0x22324a, legs: 0x22324a, stripe: 0xd8e04a, silver: 0xc8ccd0, skin: 0xb08060, hat: 0x1a1d22, boot: 0x16120e, glove: 0x2a2a22, torchUp: true },
  kemi: { top: 0x2a2d33, legs: 0x23262c, vest: 0xff7a1a, stripe: 0xff7a1a, silver: 0xd8dcdf, skin: 0x4e3222, hat: 0x141210, boot: 0x1a1612, glove: 0x4e3222, torchUp: false },
  guard: { top: 0x1b2333, legs: 0x161c28, stripe: 0x1b2333, silver: 0x9aa4b4, skin: 0xc49272, hat: 0x10141c, boot: 0x0e0e10, glove: 0xc49272, torchUp: true },
  // the player as a CCTV figure: a plain hoodie and jeans (setAppearance recolours it)
  player: { top: 0x3c4452, legs: 0x26303e, skin: 0xb3876a, hat: 0x2a1d14, boot: 0x1c1c1e, glove: 0xb3876a, torchUp: false,
    hair: 'dark brown', length: 'short', glasses: false, beard: false, beanie: false },
};
export const HAIR_COLOURS = {
  black: 0x15120f, 'dark brown': 0x35231a, 'light brown': 0x75533a, blonde: 0xc2a25e, red: 0x8a3a1c,
  grey: 0x8a8a88, white: 0xd8d8d4, none: null,
};

// Head: box 0.22 x 0.25 x 0.23 centred on y 1.73; the face plane covers its front (painted edge = skin).
const HEAD_Y = 1.73, FACE_W = 0.22, FACE_H = 0.25, FACE_Z = -0.117;   // the whole head front, 2 mm proud
const hex = (v, d) => (typeof v === 'number' ? v : typeof v === 'string' && /^#?[0-9a-f]{6}$/i.test(v) ? parseInt(v.replace('#', ''), 16) : d);
const css = (h) => '#' + (h >>> 0).toString(16).padStart(6, '0');
const mix = (a, b, t) => {
  const ca = new THREE.Color(a), cb = new THREE.Color(b);
  return ca.lerp(cb, t).getHex();
};

// ---------------------------------------------------------------------------
// Painted faces (procedural: never a photo)
// ---------------------------------------------------------------------------
const FACE_STYLE = {
  kemi: { brow: 0x1a120c, eye: 0x120c08, lip: 0x4a2a20, hairLine: 0x141210, hairDepth: 0.26, stubble: false, cap: false, faceK: 0.84 },   // faceK: the front plane catches more light than the neck box
  guard: { brow: 0x4a3426, eye: 0x1c1712, lip: 0x8a5a4a, hairLine: null, stubble: true, cap: true },
  maint: { brow: 0x3a2a1e, eye: 0x1a1410, lip: 0x7a4a3a, hairLine: null, stubble: false, cap: true },
  player: { brow: 0x2a1c14, eye: 0x18120e, lip: 0x7a4a3a, hairLine: null, stubble: false, cap: false },
};

/** Paint a stylised face into a w x h canvas: skin, shading, brows, eyes, nose shadow, mouth. */
export function paintFace(cv, look, { skin, hair = null, glasses = false, beard = false } = {}) {
  const S = FACE_STYLE[look] || FACE_STYLE.player;
  const w = cv.width, h = cv.height, g = cv.getContext('2d');
  const sk = new THREE.Color(skin);
  const fk = S.faceK ?? 1;
  const shade = (k, a = 1) => `rgba(${Math.round(sk.r * 255 * k * fk)},${Math.round(sk.g * 255 * k * fk)},${Math.round(sk.b * 255 * k * fk)},${a})`;
  // CanvasTexture colours are sRGB; THREE.Color(hex) holds linear values: draw in sRGB.
  const srgb = (hx, a = 1) => { const c = new THREE.Color(hx).convertLinearToSRGB(); return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`; };
  sk.convertLinearToSRGB();
  g.fillStyle = shade(1); g.fillRect(0, 0, w, h);
  // volume: darker at the sides and under the jaw (the edge matches the head box colour)
  let gr = g.createLinearGradient(0, 0, w, 0);
  gr.addColorStop(0, shade(1)); gr.addColorStop(0.18, shade(1.06)); gr.addColorStop(0.5, shade(1.1)); gr.addColorStop(0.82, shade(1.06)); gr.addColorStop(1, shade(1));
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  gr = g.createLinearGradient(0, h * 0.78, 0, h);
  gr.addColorStop(0, shade(1, 0)); gr.addColorStop(1, shade(0.78, 0.9));
  g.fillStyle = gr; g.fillRect(0, h * 0.78, w, h * 0.22);
  const ell = (x, y, rx, ry, fill) => { g.beginPath(); g.ellipse(x * w, y * h, rx * w, ry * h, 0, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); };
  // hairline (Kemi: hair pulled back, a smooth arc) / cap-peak shadow band (guard)
  if (S.hairLine != null || hair != null) {
    g.fillStyle = srgb(hair ?? S.hairLine);
    g.beginPath(); g.moveTo(0, 0); g.lineTo(w, 0); g.lineTo(w, h * 0.3);
    g.quadraticCurveTo(w * 0.86, h * (S.hairDepth ?? 0.16), w * 0.5, h * (S.hairDepth ?? 0.16) - h * 0.02);
    g.quadraticCurveTo(w * 0.14, h * (S.hairDepth ?? 0.16), 0, h * 0.3); g.closePath(); g.fill();
  }
  if (S.cap) {
    gr = g.createLinearGradient(0, 0, 0, h * 0.34);
    gr.addColorStop(0, 'rgba(0,0,0,0.75)'); gr.addColorStop(0.55, 'rgba(0,0,0,0.35)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, h * 0.34);
  }
  // brows
  g.strokeStyle = srgb(S.brow); g.lineCap = 'round'; g.lineWidth = Math.max(1.5, h * 0.035);
  for (const s of [-1, 1]) {
    g.beginPath(); g.moveTo(w * (0.5 + s * 0.09), h * 0.37); g.quadraticCurveTo(w * (0.5 + s * 0.2), h * 0.33, w * (0.5 + s * 0.3), h * 0.37); g.stroke();
  }
  // eye sockets (soft shadow), whites, irises
  for (const s of [-1, 1]) {
    const ex = 0.5 + s * 0.2;
    ell(ex, 0.445, 0.12, 0.06, shade(0.82, 0.6));
    ell(ex, 0.45, 0.08, 0.032, 'rgba(232,228,220,0.95)');
    ell(ex + s * 0.005, 0.452, 0.038, 0.034, srgb(S.eye));
    ell(ex - 0.012, 0.44, 0.012, 0.01, 'rgba(255,255,255,0.7)');
  }
  // nose: a shadow down one side and under the tip
  gr = g.createLinearGradient(w * 0.47, 0, w * 0.58, 0);
  gr.addColorStop(0, shade(1, 0)); gr.addColorStop(1, shade(0.75, 0.55));
  g.fillStyle = gr; g.fillRect(w * 0.47, h * 0.47, w * 0.08, h * 0.16);
  ell(0.5, 0.635, 0.085, 0.026, shade(0.68, 0.7));
  // stubble / beard
  if (S.stubble || beard) {
    const rnd = mulberry(look.length * 97 + (beard ? 7 : 0));
    const dens = beard ? 0.55 : 0.28;
    g.fillStyle = beard && hair != null ? srgb(hair, 0.55) : shade(0.55, 0.5);
    const cell = Math.max(1, Math.round(w / 64));
    for (let y = h * 0.66; y < h; y += cell) {
      for (let x = w * 0.12; x < w * 0.88; x += cell) {
        const yy = (y - h * 0.62) / (h * 0.38), xx = (x - w / 2) / (w * 0.4);
        if (xx * xx * 0.6 + (1 - yy) * (1 - yy) * 0.5 > 0.62) continue;
        if (Math.abs(xx) < 0.32 && y > h * 0.7 && y < h * 0.8) continue;   // keep the lips clear
        if (rnd() < dens) g.fillRect(x, y, cell, cell);
      }
    }
  }
  // mouth
  g.strokeStyle = srgb(S.lip); g.lineWidth = Math.max(1.5, h * 0.03);
  g.beginPath(); g.moveTo(w * 0.38, h * 0.745); g.quadraticCurveTo(w * 0.5, h * 0.765, w * 0.62, h * 0.745); g.stroke();
  ell(0.5, 0.79, 0.07, 0.012, shade(0.82, 0.6));
  if (glasses) {
    g.strokeStyle = 'rgba(20,20,22,0.95)'; g.lineWidth = Math.max(1.2, h * 0.025);
    for (const s of [-1, 1]) { g.beginPath(); g.ellipse(w * (0.5 + s * 0.2), h * 0.45, w * 0.12, h * 0.065, 0, 0, Math.PI * 2); g.stroke(); }
    g.beginPath(); g.moveTo(w * 0.38, h * 0.44); g.lineTo(w * 0.62, h * 0.44); g.stroke();
  }
  return cv;
}
function mulberry(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function faceSize() {
  try { return quality.params(quality.built).npcFaceTex || 128; } catch { return 128; }
}
function newCanvas(w, h) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  return cv;
}
function faceMaterial(propsMat, map, emissive = 0) {
  // a clone of the props material (same class and lighting on every tier: Lambert on Low, Standard
  // otherwise), textured; the plane's vertex colours are white
  const m = propsMat && typeof propsMat.clone === 'function' ? propsMat.clone() : new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0 });
  m.vertexColors = true;
  m.map = map;
  if (emissive > 0) { m.emissive = new THREE.Color(0xffffff); m.emissiveMap = map; m.emissiveIntensity = emissive; }
  return m;
}
// One material per NPC look (shared by every figure of that look).
const sharedFaces = new Map();
function npcFaceMaterial(propsMat, look, skin) {
  const key = `${look}:${propsMat?.isMeshLambertMaterial ? 'l' : 's'}`;
  if (sharedFaces.has(key)) return sharedFaces.get(key);
  const n = faceSize();
  const cv = paintFace(newCanvas(n, Math.round(n * 1.14)), look, { skin });
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  const m = faceMaterial(propsMat, tex);
  sharedFaces.set(key, m);
  return m;
}
function facePlane(mat) {
  const g = new THREE.PlaneGeometry(FACE_W, FACE_H);
  g.rotateY(Math.PI);            // front faces -Z (the figure's front), texture not mirrored
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
  const m = new THREE.Mesh(g, mat);
  m.position.set(0, HEAD_Y, FACE_Z);
  m.frustumCulled = false;
  m.castShadow = true;
  m.name = 'face';
  return m;
}

// ---------------------------------------------------------------------------
// Body pieces per look (vertex-coloured, merged)
// ---------------------------------------------------------------------------
function hairGeos(C) {
  const col = HAIR_COLOURS[C.hair] ?? null, out = [];
  if (C.beanie) {
    out.push(box(0.245, 0.13, 0.25, 0, 1.86, 0.005, C.hat), box(0.25, 0.035, 0.255, 0, 1.8, 0.005, mix(C.hat, 0xffffff, 0.1)));
    if (col != null && C.length !== 'bald' && C.length !== 'short') out.push(box(0.24, 0.12, 0.05, 0, 1.72, 0.105, col));
    return out;
  }
  if (col == null || C.length === 'bald') return out;
  out.push(box(0.235, 0.05, 0.235, 0, 1.878, 0.0, col), box(0.235, 0.14, 0.04, 0, 1.8, 0.105, col));   // top + back
  if (C.length === 'chin length' || C.length === 'shoulder length' || C.length === 'long') {
    for (const s of [-1, 1]) out.push(box(0.03, C.length === 'chin length' ? 0.2 : 0.24, 0.2, s * 0.12, 1.75 - (C.length === 'chin length' ? 0 : 0.02), 0.025, col));
    out.push(box(0.24, 0.22, 0.04, 0, 1.73, 0.12, col));
  }
  if (C.length === 'shoulder length') out.push(box(0.26, 0.22, 0.05, 0, 1.56, 0.13, col));
  if (C.length === 'long') out.push(box(0.27, 0.42, 0.05, 0, 1.46, 0.14, col));
  return out;
}

function torsoGeos(look, C, photo) {
  const torso = [
    box(0.46, 0.62, 0.28, 0, 1.22, 0, C.top),
    box(0.40, 0.16, 0.26, 0, 0.92, 0, C.legs),
    box(0.13, 0.08, 0.13, 0, 1.57, 0, C.skin),
    box(0.22, 0.25, 0.23, 0, 1.73, 0, C.skin),
  ];
  if (look === 'maint') {
    torso.push(box(0.47, 0.06, 0.29, 0, 1.12, 0, C.stripe), box(0.47, 0.025, 0.29, 0, 1.12, 0, C.silver),
      box(0.47, 0.06, 0.29, 0, 1.36, 0, C.stripe), box(0.24, 0.12, 0.25, 0, 1.86, 0.01, C.hat),
      box(0.06, 0.04, 0.03, 0, 1.78, -0.125, 0xeeeeee), box(0.25, 0.03, 0.03, 0, 1.78, -0.11, 0x222222));
  } else if (look === 'kemi') {
    // hi-vis vest over a dark top: orange panels front and back, two silver bands, ID lanyard
    torso.push(box(0.475, 0.5, 0.295, 0, 1.25, 0, C.vest),
      box(0.48, 0.035, 0.3, 0, 1.12, 0, C.silver), box(0.48, 0.035, 0.3, 0, 1.32, 0, C.silver),
      box(0.07, 0.09, 0.01, 0.1, 1.42, -0.152, 0xf2f2ee),                 // badge on the vest
      box(0.05, 0.02, 0.012, 0.1, 1.475, -0.153, 0x2a4f9a),               // badge clip
      // lanyard: round the neck, over the vest's top edge, down to the badge clip
      beamBetween(V(-0.07, 1.537, 0.0), V(-0.06, 1.537, -0.152), 0.016, 0x2a4f9a, 0.006),
      beamBetween(V(0.07, 1.537, 0.0), V(0.06, 1.537, -0.152), 0.016, 0x2a4f9a, 0.006),
      beamBetween(V(-0.06, 1.535, -0.154), V(0.088, 1.478, -0.156), 0.016, 0x2a4f9a, 0.005),
      beamBetween(V(0.06, 1.535, -0.154), V(0.112, 1.478, -0.156), 0.016, 0x2a4f9a, 0.005),
      box(0.24, 0.1, 0.25, 0, 1.84, 0.015, C.hat), box(0.12, 0.1, 0.1, 0, 1.8, 0.15, C.hat),   // hair, tied back
      box(0.16, 0.05, 0.04, 0.32, 1.42, 0.02, 0x2a2a2a));                 // bag strap over the shoulder
  } else if (look === 'guard') {
    // navy uniform: shoulder epaulettes, a breast badge, belt with radio and keys, peaked cap
    torso.push(box(0.48, 0.06, 0.3, 0, 0.98, 0, 0x0c0c0e),               // belt
      box(0.08, 0.14, 0.06, -0.2, 1.0, -0.12, 0x1a1a1a), box(0.012, 0.1, 0.012, -0.18, 1.12, -0.12, 0x1a1a1a),   // radio + aerial
      box(0.06, 0.05, 0.02, 0.17, 0.92, -0.15, 0xc9a640), box(0.03, 0.06, 0.01, 0.19, 0.87, -0.16, 0xb8bcc0), // keys
      box(0.07, 0.07, 0.01, 0.11, 1.4, -0.145, 0xc9a640),                // badge
      box(0.12, 0.03, 0.3, -0.19, 1.53, 0, 0x2c3850), box(0.12, 0.03, 0.3, 0.19, 1.53, 0, 0x2c3850),
      box(0.26, 0.08, 0.27, 0, 1.87, 0.005, C.hat), box(0.26, 0.02, 0.1, 0, 1.83, -0.16, 0x0a0a0a),   // cap + peak
      box(0.27, 0.025, 0.275, 0, 1.845, 0.005, 0xb8bcc0));                // cap band
  } else if (look === 'player') {
    // hoodie: kangaroo pocket, cuffed hem, hood folded down the back, two drawstrings; jeans
    const dark = mix(C.top, 0x000000, 0.25);
    torso.push(box(0.47, 0.07, 0.29, 0, 0.93, 0, dark),                  // hem band
      box(0.3, 0.14, 0.012, 0, 1.08, -0.146, dark),                       // pocket
      box(0.34, 0.12, 0.12, 0, 1.5, 0.15, dark), box(0.3, 0.1, 0.1, 0, 1.59, 0.13, C.top),   // hood
      box(0.012, 0.13, 0.012, -0.05, 1.42, -0.148, 0xd8d8d0), box(0.012, 0.13, 0.012, 0.05, 1.42, -0.148, 0xd8d8d0));
    torso.push(...hairGeos(C));
    if (!photo) {   // a photo face already shows glasses / a beard: geometry would cover it
      if (C.glasses) torso.push(box(0.21, 0.03, 0.012, 0, 1.755, -0.124, 0x18181a), box(0.012, 0.03, 0.2, -0.112, 1.76, -0.02, 0x18181a), box(0.012, 0.03, 0.2, 0.112, 1.76, -0.02, 0x18181a));
      if (C.beard) torso.push(box(0.2, 0.08, 0.03, 0, 1.64, -0.118, HAIR_COLOURS[C.hair] ?? 0x2a1d14));
    }
  }
  return torso;
}

// ---------------------------------------------------------------------------
// Figure builder (shared by NPCs and the player)
// ---------------------------------------------------------------------------
function buildFigure(propsMat, look, C0) {
  const C = { ...C0 };
  const mesh = (geos) => { const m = new THREE.Mesh(mergeColored(geos), propsMat); m.frustumCulled = false; m.castShadow = true; return m; };
  const regeo = (m, geos) => { m.geometry.dispose(); m.geometry = mergeColored(geos); };
  const root = new THREE.Group();
  root.name = look === 'guard' ? 'nightGuard' : look === 'kemi' ? 'kemi' : look === 'player' ? 'playerFig' : 'dave';
  const body = new THREE.Group();          // bobs and leans
  root.add(body);
  let photo = false;
  const torsoMesh = mesh(torsoGeos(look, C, photo));
  body.add(torsoMesh);
  const limbGeos = (len, t, hex2, extra = []) => [box(t, len, t, 0, -len / 2, 0, hex2), ...extra];
  const limb = (geos) => { const g = new THREE.Group(); g.add(mesh(geos)); return g; };
  const legs = [], arms = [];
  const legBand = () => (look === 'maint' ? [box(0.175, 0.05, 0.175, 0, -0.3, 0, C.stripe)] : []);
  const armBand = () => (look === 'maint' ? [box(0.125, 0.05, 0.125, 0, -0.2, 0, C.stripe)] : []);
  const cuff = () => (look === 'player' ? [box(0.115, 0.05, 0.115, 0, -0.28, 0, mix(C.top, 0x000000, 0.25))] : []);
  const shoe = () => (look === 'player' ? [box(0.16, 0.09, 0.29, 0, -0.45, -0.05, C.boot), box(0.165, 0.025, 0.295, 0, -0.49, -0.05, 0xd8d8d0)]
    : [box(0.16, 0.1, 0.28, 0, -0.45, -0.05, C.boot)]);
  const parts = {
    thigh: () => limbGeos(0.46, 0.17, C.legs, legBand()),
    shin: () => limbGeos(0.44, 0.15, C.legs, shoe()),
    upper: () => limbGeos(0.32, 0.12, C.top, armBand()),
    fore: () => limbGeos(0.3, 0.1, C.top, [...cuff(), box(0.11, 0.1, 0.12, 0, -0.32, 0, C.glove)]),
  };
  for (const s of [-1, 1]) {
    const thigh = limb(parts.thigh());
    thigh.position.set(s * 0.11, 0.9, 0);
    const shin = limb(parts.shin());
    shin.position.set(0, -0.46, 0);
    thigh.add(shin);
    body.add(thigh);
    legs.push({ thigh, shin, s });
    const upper = limb(parts.upper());
    upper.position.set(s * 0.29, 1.48, 0);
    const fore = limb(parts.fore());
    fore.position.set(0, -0.32, 0);
    upper.add(fore);
    body.add(upper);
    arms.push({ upper, fore, s });
  }
  if (look === 'kemi') {   // tool bag in the left hand
    const bag = mesh([box(0.36, 0.22, 0.14, 0, -0.13, 0, 0x1e1f22), box(0.37, 0.03, 0.15, 0, -0.05, 0, 0xff7a1a), box(0.2, 0.08, 0.02, 0, 0.02, 0, 0x2a2a2a)]);
    bag.position.set(0, -0.38, 0);
    arms[0].fore.add(bag);
  }
  // the hand torch in the right hand (s = +1 -> arms[1]): it points out of the fist along the
  // forearm (local -Y), so with the forearm raised level the beam goes forward. The player has none.
  const torch = new THREE.Group();
  if (look !== 'player') torch.add(mesh([box(0.05, 0.2, 0.05, 0, -0.06, 0, 0x2a2a2a), box(0.07, 0.04, 0.07, 0, -0.17, 0, 0x4a4a4a)]));
  torch.position.set(0, -0.34, -0.02);
  arms[1].fore.add(torch);
  const tip = new THREE.Object3D();
  tip.position.set(0, -0.2, 0);
  torch.add(tip);
  const head = new THREE.Object3D();
  head.name = 'head';
  head.position.set(0, HEAD_Y, 0);
  body.add(head);

  // face plane: shared painted material for NPCs; the player's own (procedural or a photo crop)
  let faceMesh, ownFace = null;
  const npc = look !== 'player';
  if (npc) {
    faceMesh = facePlane(npcFaceMaterial(propsMat, look, C.skin));
  } else {
    const n = Math.max(64, faceSize());
    ownFace = { cv: newCanvas(n, Math.round(n * 1.14)), tex: null, photoTex: null };
    ownFace.tex = new THREE.CanvasTexture(ownFace.cv);
    ownFace.tex.colorSpace = THREE.SRGBColorSpace;
    faceMesh = facePlane(faceMaterial(propsMat, ownFace.tex));
  }
  body.add(faceMesh);
  const paintOwn = () => {
    if (!ownFace) return;
    paintFace(ownFace.cv, 'player', { skin: C.skin, hair: C.length === 'bald' || C.beanie ? null : HAIR_COLOURS[C.hair] ?? null, glasses: C.glasses, beard: C.beard });
    ownFace.tex.needsUpdate = true;
  };
  paintOwn();

  // paper held up in both hands (holdPaper)
  let paper = null;
  const st = { torchUp: C.torchUp, holding: false };

  // Rotation signs: +x swings a hanging limb forward (toward -Z, his front).
  function pose(phase, amp, lean) {
    const sw = Math.sin(phase);
    for (const L of legs) {
      const p = L.s > 0 ? sw : -sw;
      L.thigh.rotation.x = p * 0.85 * amp;
      L.shin.rotation.x = -Math.max(0, Math.sin(phase + (L.s > 0 ? 0 : Math.PI) + 1.2)) * 1.3 * amp;   // knee kicks back
    }
    for (const A of arms) {
      const p = A.s > 0 ? -sw : sw;
      if (st.holding) {           // both forearms raised, the paper at chest height
        A.upper.rotation.x = 0.5 + p * 0.04 * amp;     // hands at (+-0.167, 1.337, -0.44): on the paper's edges
        A.fore.rotation.x = 1.45;
        A.upper.rotation.z = A.s * -0.35;
        continue;
      }
      if (A.s > 0 && st.torchUp) {   // torch arm: raised forward, small swing
        A.upper.rotation.x = 0.45 + p * 0.25 * amp;
        A.fore.rotation.x = 0.95;
      } else if (look === 'kemi' && A.s < 0) {   // bag arm: hangs, small swing
        A.upper.rotation.x = p * 0.3 * amp;
        A.fore.rotation.x = 0.05;
      } else {
        A.upper.rotation.x = p * 0.8 * amp;
        A.fore.rotation.x = (0.9 + 0.3 * p) * amp + 0.1;
      }
      A.upper.rotation.z = A.s * 0.08;
    }
    body.position.y = Math.abs(Math.cos(phase)) * 0.07 * amp;
    body.rotation.x = -lean;
  }
  pose(0, 0, 0);

  function rebuild() {
    regeo(torsoMesh, torsoGeos(look, C, photo));
    for (const L of legs) { regeo(L.thigh.children[0], parts.thigh()); regeo(L.shin.children[0], parts.shin()); }
    for (const A of arms) { regeo(A.upper.children[0], parts.upper()); regeo(A.fore.children[0], parts.fore()); }
  }

  return {
    root, body, pose, tip, torch, look, head,
    get torchUp() { return st.torchUp; },
    set torchUp(v) { st.torchUp = !!v; },
    get hasPhoto() { return photo; },
    /** A face canvas (CCTV-treated crop, browser memory only) on the face plane; null = the painted face. */
    setFace(canvas) {
      if (canvas && typeof canvas.getContext === 'function') {
        let m = faceMesh.material;
        if (npc) { m = faceMaterial(propsMat, null); faceMesh.material = m; ownFace = ownFace || { cv: null, tex: null, photoTex: null }; }
        if (!ownFace.photoTex || ownFace.photoTex.image !== canvas) {
          ownFace.photoTex?.dispose();
          ownFace.photoTex = new THREE.CanvasTexture(canvas);
          ownFace.photoTex.colorSpace = THREE.SRGBColorSpace;
        }
        ownFace.photoTex.needsUpdate = true;
        if (m.map !== ownFace.photoTex) {
          m.map = ownFace.photoTex;
          // a touch of self-light so the face still reads in a dim car park (CCTV gain)
          m.emissive = new THREE.Color(0xffffff); m.emissiveMap = ownFace.photoTex; m.emissiveIntensity = 0.12;
          m.needsUpdate = true;
        }
        if (!photo) { photo = true; if (look === 'player') rebuild(); }
        return;
      }
      // back to the painted face; the photo texture is dropped
      if (ownFace?.photoTex) { ownFace.photoTex.dispose(); ownFace.photoTex = null; }
      if (npc) { if (faceMesh.material !== npcFaceMaterial(propsMat, look, C.skin)) { faceMesh.material.dispose(); faceMesh.material = npcFaceMaterial(propsMat, look, C.skin); } }
      else {
        const m = faceMesh.material;
        m.map = ownFace.tex; m.emissiveMap = null; m.emissive = new THREE.Color(0x000000); m.emissiveIntensity = 1; m.needsUpdate = true;
      }
      if (photo) { photo = false; if (look === 'player') rebuild(); }
      paintOwn();
    },
    /** Both hands hold up a 0.3 x 0.21 paper showing `texture` (the player's own note); null lowers it. */
    holdPaper(texture) {
      if (!texture) {
        st.holding = false;
        if (paper) paper.visible = false;
        return;
      }
      if (!paper) {
        const g = new THREE.PlaneGeometry(0.3, 0.21);
        g.rotateY(Math.PI);
        const back = new THREE.PlaneGeometry(0.3, 0.21);
        const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, emissive: 0xffffff, emissiveIntensity: 0.25 });
        paper = new THREE.Group();
        const front = new THREE.Mesh(g, mat);
        const rear = new THREE.Mesh(back, new THREE.MeshStandardMaterial({ color: 0xe8e6de, roughness: 0.9 }));
        rear.position.z = 0.002;
        paper.add(front, rear);
        paper.userData.front = front;
        paper.position.set(0, 1.35, -0.465);
        paper.rotation.x = -0.05;
        for (const m of paper.children) { m.frustumCulled = false; m.castShadow = true; }
        body.add(paper);
      }
      const fm = paper.userData.front.material;
      if (fm.map !== texture) { fm.map = texture; fm.emissiveMap = texture; fm.needsUpdate = true; }
      paper.visible = true;
      st.holding = true;
    },
    /** {top, legs, skin: hex|'#rrggbb'; hair: colour name; length; glasses, beard, hat: bool} (unknown keys ignored). */
    setAppearance(a = {}) {
      if (!a || typeof a !== 'object') return;
      const prev = JSON.stringify(C);
      if (a.top != null) C.top = hex(a.top, C.top);
      if (a.legs != null) C.legs = hex(a.legs, C.legs);
      if (a.skin != null) { C.skin = hex(a.skin, C.skin); C.glove = C.skin; }
      if (look === 'player') {
        if (typeof a.hair === 'string' && a.hair in HAIR_COLOURS) C.hair = a.hair;
        if (typeof a.length === 'string') C.length = a.length;
        if (a.glasses != null) C.glasses = !!a.glasses;
        if (a.beard != null) C.beard = !!a.beard;
        if (a.hat != null) C.beanie = !!a.hat;
      }
      if (JSON.stringify(C) === prev) return;
      rebuild();
      if (!photo) paintOwn();
    },
    get appearance() { return { ...C }; },
  };
}

export function createDaveFigure(propsMat, look = 'kemi') {
  const k = LOOKS[look] ? look : 'kemi';
  return buildFigure(propsMat, k === 'player' ? 'kemi' : k, LOOKS[k === 'player' ? 'kemi' : k]);
}

/** The player as Dave sees them on CCTV: a plain hoodie figure with the same API. */
export function createPlayerFigure(propsMat) {
  return buildFigure(propsMat, 'player', LOOKS.player);
}
