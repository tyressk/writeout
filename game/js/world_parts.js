// world_parts.js [world]: geometry helpers and the low-poly pieces world.js places (cars,
// bikes, room props, the gloved hand; people are in figures.js). Static pieces return vertex-coloured
// BufferGeometries that world.js merges per material; animated ones return Object3Ds.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const Y = new THREE.Vector3(0, 1, 0);
export const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
export const DIRS = { N: [0, 0, -1], S: [0, 0, 1], E: [1, 0, 0], W: [-1, 0, 0] };
export const dirOf = (k) => V(...DIRS[k]);
export const toV3 = (a) => V(a[0], a[1] ?? 0, a[2] ?? 0);

/** Parallelogram o, o+A, o+A+B, o+B; front side = A x B. */
export function quad(o, A, B, uv = [0, 1, 0, 1]) {
  const [u0, u1, v0, v1] = uv;
  const p1 = o.clone().add(A), p2 = p1.clone().add(B), p3 = o.clone().add(B);
  const n = V().crossVectors(A, B).normalize();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([o, p1, p2, p3].flatMap((v) => v.toArray()), 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([n, n, n, n].flatMap((v) => v.toArray()), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([u0, v0, u1, v0, u1, v1, u0, v1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

/** Viewer's right when looking at a vertical surface whose front faces `n`. */
export const rightOf = (n) => V().crossVectors(n.clone().negate(), Y).normalize();

/**
 * Vertical rectangle facing `n` on the plane at coordinate `c` (z for N/S facing, x for E/W),
 * spanning [a,b] along the other axis and [y0,y1]. UVs in metres / tile so segments around
 * openings continue the texture.
 */
export function vRect(n, c, a, b, y0, y1, tu = 1, tv = 1) {
  const R = rightOf(n);
  const alongX = Math.abs(R.x) > 0.5;
  const sg = alongX ? Math.sign(R.x) : Math.sign(R.z);
  const s = sg > 0 ? a : b;
  const o = alongX ? V(s, y0, c) : V(c, y0, s);
  const w = b - a, u0 = (s * sg) / tu;
  return quad(o, R.multiplyScalar(w), V(0, y1 - y0, 0), [u0, u0 + w / tu, y0 / tv, y1 / tv]);
}

/** Horizontal rectangle; up=true faces +Y. UV in metres / tile. */
export function hRect(x0, x1, z0, z1, y, up = true, tile = 1) {
  return up
    ? quad(V(x0, y, z1), V(x1 - x0, 0, 0), V(0, 0, z0 - z1), [x0 / tile, x1 / tile, -z1 / tile, -z0 / tile])
    : quad(V(x0, y, z0), V(x1 - x0, 0, 0), V(0, 0, z1 - z0), [x0 / tile, x1 / tile, z0 / tile, z1 / tile]);
}

export function colorize(g, hex) {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export function box(w, h, d, x, y, z, hex, m = null) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  if (m) g.applyMatrix4(m);
  return hex == null ? g : colorize(g, hex);
}

export function cyl(r, len, x, y, z, hex, { axis = 'y', seg = 10, m = null, r2 = r } = {}) {
  const g = new THREE.CylinderGeometry(r2, r, len, seg);
  if (axis === 'x') g.rotateZ(Math.PI / 2);
  if (axis === 'z') g.rotateX(Math.PI / 2);
  g.translate(x, y, z);
  if (m) g.applyMatrix4(m);
  return colorize(g, hex);
}

/** Box from p0 to p1 (a limb, a pole, a tube): thickness t. */
export function beamBetween(p0, p1, t, hex, t2 = t) {
  const o = new THREE.Object3D();
  o.position.copy(p0).add(p1).multiplyScalar(0.5);
  o.lookAt(p1);
  o.updateMatrix();
  return box(t, t2, p0.distanceTo(p1), 0, 0, 0, hex, o.matrix);
}

/** Normalise to non-indexed position/normal/uv/color so any set of pieces can be merged. */
function clean(g) {
  const src = g.index ? g.toNonIndexed() : g;
  const out = new THREE.BufferGeometry();
  const n = src.attributes.position.count;
  out.setAttribute('position', src.attributes.position);
  if (src.attributes.normal) out.setAttribute('normal', src.attributes.normal);
  out.setAttribute('uv', src.attributes.uv || new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
  if (src.attributes.color) out.setAttribute('color', src.attributes.color);
  else colorize(out, 0xffffff);
  if (!out.attributes.normal) out.computeVertexNormals();
  return out;
}

/** Per-material geometry lists, merged once per level. */
export function makeBuckets() {
  const m = new Map();
  return {
    add(key, g) { if (!m.has(key)) m.set(key, []); m.get(key).push(g); },
    build(group, mats) {
      for (const [key, list] of m) {
        if (!mats[key]) { console.warn('[world] no material', key); continue; }
        const g = mergeGeometries(list.map(clean), false);
        list.forEach((x) => x.dispose());
        if (!g) { console.warn('[world] merge failed', key); continue; }
        const mesh = new THREE.Mesh(g, mats[key]);
        mesh.name = key;
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
      }
    },
  };
}

export function mergeColored(list) { return mergeGeometries(list.map(clean), false); }

export function sprite(map, color, scale, opacity = 1) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  }));
  s.material.toneMapped = false;
  s.scale.setScalar(scale);
  return s;
}

/** Additive light cone (a torch beam) along -Y from the origin, `len` long, `r` wide at the end. */
export function beamCone(len, r, k = 0.03, color = [1, 0.95, 0.85]) {
  const cg = new THREE.ConeGeometry(r, len, 20, 6, true);
  cg.translate(0, -len / 2, 0);
  const pos = cg.attributes.position, col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const f = k * (1 - Math.min(1, -pos.getY(i) / len)) ** 2;
    col[i * 3] = f * color[0]; col[i * 3 + 1] = f * color[1]; col[i * 3 + 2] = f * color[2];
  }
  cg.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mesh = new THREE.Mesh(cg, new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false, side: THREE.DoubleSide,
  }));
  return mesh;
}

// ---------------------------------------------------------------------------
// Cars (front = -Z at yaw 0, like the player). One side profile per model (THREE.Shape: bumper, bonnet,
// sloped windscreen, roof, rear slope / boot), extruded across the car with a small bevel; a narrower
// greenhouse on top carries inset glass panes (the gaps between panes are the A/B/C pillars). Wheels sit
// in arch cut-outs with dark liners behind; grey hubcaps; plain plates (no badges or logos).
// Returns { car: painted body + lamps (Standard), props: tyres / trim (merged with props), glass, shadow }.
// `hatchback` = the player's yellow car. Models: hatchback | saloon | estate | van (else hashed by position).
// ---------------------------------------------------------------------------
const CAR_MODELS = {
  //          length, roof, belt, bonnet (front of windscreen from the nose), screen run, roof end (from the tail), rear type
  hatchback: { L: 3.95, roof: 1.46, belt: 0.95, bonnet: 0.86, ws: 0.78, tail: 0.5, rear: 'hatch', nose: 0.72 },
  saloon: { L: 4.3, roof: 1.41, belt: 0.93, bonnet: 1.12, ws: 0.8, tail: 1.08, rear: 'boot', nose: 0.7 },
  estate: { L: 4.3, roof: 1.46, belt: 0.94, bonnet: 1.05, ws: 0.74, tail: 0.18, rear: 'estate', nose: 0.71 },
  van: { L: 4.3, roof: 1.92, belt: 1.08, bonnet: 0.62, ws: 0.5, tail: 0.04, rear: 'van', nose: 0.9 },
};
const MODEL_ORDER = ['saloon', 'estate', 'saloon', 'van', 'hatchback', 'estate'];
export function carModelFor(c) {
  if (c.model && CAR_MODELS[c.model]) return c.model;
  const h = Math.abs(Math.round(c.at[0] * 7.3 + c.at[1] * 13.1)) % MODEL_ORDER.length;
  return MODEL_ORDER[h];
}

/** The radial-gradient texture for the contact shadow quads under cars (shared by all of them). */
let carShadowTex = null;
export function carShadowTexture() {
  if (carShadowTex) return carShadowTex;
  // a soft rounded rectangle (the car's footprint, blurred): darkest under the sills, fading out past them
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const x = c.getContext('2d');
  x.filter = 'blur(6px)';
  x.fillStyle = '#fff';
  x.beginPath();
  if (x.roundRect) x.roundRect(9, 11, 46, 106, 12); else x.rect(9, 11, 46, 106);   // reaches ~0.2 m past the body: a visible fringe
  x.fill();
  carShadowTex = new THREE.CanvasTexture(c);
  return carShadowTex;
}

/** Clip a convex polygon [[u, v]...] to u0 <= u <= u1. */
function clipU(poly, u0, u1) {
  const cut = (pts, keep, at) => {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], ia = keep(a[0]), ib = keep(b[0]);
      if (ia) out.push(a);
      if (ia !== ib) { const t = (at - a[0]) / (b[0] - a[0]); out.push([at, a[1] + t * (b[1] - a[1])]); }
    }
    return out;
  };
  return cut(cut(poly, (u) => u >= u0, u0), (u) => u <= u1, u1);
}
/** Shrink a convex polygon towards its centroid by `d` metres (good enough for small insets). */
function inset(poly, d) {
  const n = poly.length, out = [];
  for (let i = 0; i < n; i++) {
    const p = poly[(i + n - 1) % n], c = poly[i], q = poly[(i + 1) % n];
    const e1 = [c[0] - p[0], c[1] - p[1]], e2 = [q[0] - c[0], q[1] - c[1]];
    const l1 = Math.hypot(...e1) || 1, l2 = Math.hypot(...e2) || 1;
    const n1 = [-e1[1] / l1, e1[0] / l1], n2 = [-e2[1] / l2, e2[0] / l2];   // left normals (CCW polygon -> inward)
    const bx = n1[0] + n2[0], by = n1[1] + n2[1], bl = Math.hypot(bx, by) || 1;
    const k = d / Math.max(0.35, (bx * n1[0] + by * n1[1]) / bl);
    out.push([c[0] + (bx / bl) * k, c[1] + (by / bl) * k]);
  }
  return out;
}

export function carGeometry(c, y0 = 0, { seg = 18 } = {}) {
  const m = new THREE.Matrix4().makeRotationY(c.yaw).setPosition(c.at[0], y0, c.at[1]);
  const t = c.tint, model = carModelFor(c), S = CAR_MODELS[model];
  const car = [], props = [], glass = [];
  const lowPoly = seg <= 12;                                               // Low tier: no bevels, no mirrors
  const L = S.L, hl = L / 2, BW = 1.7, BEV = lowPoly ? 0 : 0.03, GW = BW - 0.2;   // body width (+2 bevels = 1.76)
  const R = 0.31, WY = 0.31, inset0 = model === 'van' ? 0.68 : 0.74;      // wheel radius / centre height
  const wf = hl - inset0, wr = -hl + inset0 + (model === 'van' ? 0.05 : 0);  // wheel centres along u (front +)
  const AR = R + 0.05;                                                    // arch radius
  // u = forward (front of the car = +u = world -z), v = height
  const uWs = hl - S.bonnet, uTop = uWs - S.ws, uEnd = -hl + S.tail;
  const prof = [];
  const P = (u, v) => prof.push([u, v]);
  const AS = lowPoly ? 5 : 6;
  const arch = (uc) => { for (let k = 0; k <= AS; k++) { const a = Math.PI * (1 - k / AS); P(uc + Math.cos(a) * AR, WY + Math.sin(a) * AR * 0.98); } };   // rear -> front, over the wheel
  // bottom edge, rear to front (arches cut in), then up the nose, over the top, down the tail
  P(-hl + 0.02, 0.24);
  arch(wr);
  arch(wf);
  P(hl - 0.03, 0.24);
  P(hl, 0.36); P(hl, S.nose - 0.06); P(hl - 0.1, S.nose);                 // nose, bonnet front edge
  P(uWs + 0.05, S.belt + 0.01);                                           // bonnet rises to the screen base
  if (S.rear === 'boot') {
    P(-hl + S.tail - 0.35, S.belt + 0.04);                                // (greenhouse sits on this line)
    P(-hl + 0.1, S.belt + 0.02); P(-hl, S.belt - 0.1);
  } else if (S.rear === 'hatch') {
    P(-hl + 0.1, S.belt + 0.02); P(-hl, S.belt - 0.1);
  } else {
    P(-hl + 0.02, S.belt + 0.02); P(-hl, S.belt - 0.06);
  }
  P(-hl, 0.36);
  // the shape must be CCW in (u, v): it is (bottom rear->front, top front->rear)
  const shape = new THREE.Shape(prof.map(([u, v]) => new THREE.Vector2(u, v)));
  const extrude = (shp, width, bevel) => {
    const g = new THREE.ExtrudeGeometry(shp, { depth: width, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, steps: 1, curveSegments: 4 });
    g.rotateY(Math.PI / 2);          // (u, v, w) -> (w, v, -u): u forward = world -z
    g.translate(-width / 2, 0, 0);
    g.deleteAttribute('uv');
    return g;
  };
  car.push(colorize(extrude(shape, BW, BEV), t).applyMatrix4(m));
  // greenhouse: screen base -> screen top -> roof end -> rear base (narrower, sits on the belt line)
  const beltR = S.rear === 'boot' ? S.belt + 0.04 : S.belt + 0.02;
  const rearBase = S.rear === 'boot' ? -hl + S.tail - 0.35 : S.rear === 'hatch' ? -hl + 0.1 : -hl + 0.02;
  const gh = [[uWs, S.belt], [uTop, S.roof], [uEnd, S.roof], [rearBase, beltR]];
  const gShape = new THREE.Shape([gh[3], gh[0], gh[1], gh[2]].map(([u, v]) => new THREE.Vector2(u, v)));
  car.push(colorize(extrude(gShape, GW, lowPoly ? 0 : 0.025), t).applyMatrix4(m));
  // glass: side panes per side (pillars = the gaps), windscreen and rear screen
  const side = inset(gh, 0.055);
  const uA = Math.max(...side.map((p) => p[0])), uC = Math.min(...side.map((p) => p[0]));
  const panes = model === 'van' ? [[uA - 0.6, uA]]
    : model === 'estate' ? [[uA - 0.95, uA], [uA - 1.88, uA - 1.03], [uC, uA - 1.96]]
      : [[(uA + uC) / 2 + 0.05, uA], [uC, (uA + uC) / 2 - 0.04]];
  const sideX = GW / 2 + (lowPoly ? 0 : 0.025) + 0.004;
  for (const sx of [-1, 1]) {
    for (const [u0, u1] of panes) {
      const pl = clipU(side, u0, u1);
      if (pl.length < 3) continue;
      const g = new THREE.ShapeGeometry(new THREE.Shape(pl.map(([u, v]) => new THREE.Vector2(u, v))));
      g.rotateY(Math.PI / 2);                                              // faces +x
      if (sx < 0) g.rotateY(Math.PI);                                      // the other side faces -x (u mirrored back below)
      if (sx < 0) g.scale(1, 1, -1);
      g.translate(sx * sideX, 0, 0);
      g.deleteAttribute('uv');
      if (sx < 0) { const idx = g.index.array; for (let i = 0; i < idx.length; i += 3) { const k = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = k; } g.computeVertexNormals(); }
      glass.push(g.applyMatrix4(m));
    }
  }
  // sloped screens: quads just proud of the greenhouse front / rear faces
  const screen = (a, b, out) => {
    const hw = GW / 2 - 0.05;
    const n = new THREE.Vector2(b[1] - a[1], -(b[0] - a[0])).normalize().multiplyScalar(out);
    const ta = [a[0] + (b[0] - a[0]) * 0.06 + n.x, a[1] + (b[1] - a[1]) * 0.06 + n.y], tb = [a[0] + (b[0] - a[0]) * 0.92 + n.x, a[1] + (b[1] - a[1]) * 0.92 + n.y];
    const W = (u, v, x) => V(x, v, -u);
    const o = W(ta[0], ta[1], -hw), A = V(2 * hw, 0, 0), B = W(tb[0], tb[1], -hw).sub(o);
    let g = quad(o, A, B);
    const nrm = V().fromBufferAttribute(g.attributes.normal, 0);
    const want = V(0, n.y, -n.x);
    if (nrm.dot(want) < 0) g = quad(o.clone().add(A), A.clone().negate(), B);
    glass.push(g.applyMatrix4(m));
  };
  screen(gh[0], gh[1], 0.03);                   // windscreen (front face of the greenhouse)
  screen(gh[2], gh[3], 0.03);                   // rear screen
  // wheels: tyre (side + outer cap), grey hubcap, dark arch liner per axle inside the body
  const TW = 0.21, tx = BW / 2 + BEV - TW / 2 + 0.01;
  for (const uc of [wf, wr]) {
    props.push(box(BW - 0.12, AR, 2 * AR - 0.02, 0, WY + AR / 2, -uc, 0x0b0b0c, m));
    for (const sx of [-1, 1]) {
      const ty = new THREE.CylinderGeometry(R, R, TW, seg, 1, true);
      ty.rotateZ(Math.PI / 2).translate(sx * tx, WY, -uc);
      props.push(colorize(ty, 0x141414).applyMatrix4(m));
      const cap = new THREE.CircleGeometry(R, seg);
      cap.rotateY(sx * Math.PI / 2).translate(sx * (tx + TW / 2), WY, -uc);
      props.push(colorize(cap, 0x1c1c1c).applyMatrix4(m));
      const hub = new THREE.CircleGeometry(R * 0.56, Math.max(6, seg >> 1));
      hub.rotateY(sx * Math.PI / 2).translate(sx * (tx + TW / 2 + 0.006), WY, -uc);
      props.push(colorize(hub, 0x7c8084).applyMatrix4(m));
    }
  }
  // bumpers (flush, dark), lamps, plates; front = -z
  const fz = -hl - BEV, rz = hl + BEV;                                    // nose / tail faces (bevel included)
  props.push(box(BW + 0.06, 0.17, 0.1, 0, 0.32, fz + 0.01, 0x2b2c2e, m));
  props.push(box(BW + 0.06, 0.17, 0.1, 0, 0.32, rz - 0.01, 0x2b2c2e, m));
  const face = (x0, x1, y0f, y1f, z, hex, out) => {      // quad on a vertical face at z, facing out (+1 rear / -1 front)
    const g = out > 0 ? quad(V(x0, y0f, z), V(x1 - x0, 0, 0), V(0, y1f - y0f, 0)) : quad(V(x1, y0f, z), V(x0 - x1, 0, 0), V(0, y1f - y0f, 0));
    car.push(colorize(g, hex).applyMatrix4(m));
  };
  const ny = S.nose - 0.1, ty0 = Math.min(S.belt - 0.26, 0.86);
  for (const sx of [-1, 1]) {
    face(sx > 0 ? 0.5 : -0.82, sx > 0 ? 0.82 : -0.5, ny - 0.12, ny, fz - 0.004, 0xdfe3df, -1);     // headlights
    face(sx > 0 ? 0.52 : -0.83, sx > 0 ? 0.83 : -0.52, ty0, ty0 + 0.15, rz + 0.004, 0x9a1014, 1); // tail lights
    if (!lowPoly) face(sx > 0 ? 0.52 : -0.6, sx > 0 ? 0.6 : -0.52, ty0, ty0 + 0.15, rz + 0.005, 0xc87a1c, 1);   // indicators
    if (!lowPoly) props.push(box(0.12, 0.09, 0.16, sx * (GW / 2 + 0.1), S.belt + 0.08, -(uWs - 0.12), t, m));   // door mirror
  }
  face(-0.42, 0.42, ny - 0.11, ny - 0.01, fz - 0.004, 0x1a1b1c, -1);      // grille
  face(-0.26, 0.26, 0.28, 0.39, fz - 0.045, 0xe6e6de, -1);               // plates: plain, no badges
  face(-0.26, 0.26, 0.28, 0.39, rz + 0.045, 0xe6e6de, 1);
  // door shut lines, handles and a dark sill between the arches, on both sides
  const dark = new THREE.Color(t).multiplyScalar(0.3).getHex(), sx0 = BW / 2 + BEV + 0.003;
  const sidePanel = (sx, u0, u1, v0, v1, hex) => {
    const g = sx > 0 ? quad(V(sx0, v0, -u0), V(0, 0, u0 - u1), V(0, v1 - v0, 0)) : quad(V(-sx0, v0, -u1), V(0, 0, u1 - u0), V(0, v1 - v0, 0));
    car.push(colorize(g, hex).applyMatrix4(m));
  };
  const seams = model === 'van' ? [uWs - 0.02, uA - 0.66] : model === 'estate' ? [uWs - 0.02, uA - 0.99, uA - 1.92]
    : [uWs - 0.02, (uA + uC) / 2, uC - 0.08];
  for (const sx of [-1, 1]) {
    for (const u of lowPoly ? seams.slice(1, 2) : seams) sidePanel(sx, u - 0.007, u + 0.007, 0.36, S.belt - 0.02, dark);
    if (!lowPoly) sidePanel(sx, wr + AR + 0.04, wf - AR - 0.04, 0.3, 0.37, 0x1d1e20);
    if (!lowPoly) for (const u of seams.slice(1, 3)) sidePanel(sx, u + 0.1, u + 0.24, S.belt - 0.14, S.belt - 0.1, 0x2a2b2c);
  }
  if (S.rear !== 'boot' && !lowPoly) face(-0.6, 0.6, ty0 + 0.19, ty0 + 0.2, rz + 0.004, dark, 1);   // tailgate shut line
  // contact shadow: one quad a little larger than the footprint
  const sh = quad(V(-1.3, 0.006, hl + 0.55), V(2.6, 0, 0), V(0, 0, -(L + 1.1)));
  sh.applyMatrix4(m);
  return { car, props, glass, shadow: sh, model };
}

// ---------------------------------------------------------------------------
// Bikes: frame in the plane through `at` along `dir` (unit vector on XZ).
// ---------------------------------------------------------------------------
export function bikeGeometry(at, dir, tint, lean = 0.06) {
  const out = [];
  const o = new THREE.Object3D();
  o.position.set(at[0], 0, at[1]);
  o.rotation.y = Math.atan2(dir.x, dir.z);
  o.rotateZ(lean);
  o.updateMatrix();
  const m = o.matrix;
  const P = (x, y, z) => V(x, y, z).applyMatrix4(m);
  const wheel = (z) => {
    const g = new THREE.TorusGeometry(0.33, 0.028, 6, 18);
    g.rotateY(Math.PI / 2);
    g.translate(0, 0.35, z);
    g.applyMatrix4(m);
    out.push(colorize(g, 0x151515));
    out.push(beamBetween(P(0, 0.35, z - 0.3), P(0, 0.35, z + 0.3), 0.01, 0x8a8a8a));
  };
  wheel(-0.52); wheel(0.52);
  const rear = P(0, 0.35, 0.52), front = P(0, 0.35, -0.52), bb = P(0, 0.33, 0.08), seat = P(0, 0.82, 0.18), head = P(0, 0.85, -0.38);
  const t = 0.035;
  out.push(beamBetween(rear, bb, t, tint), beamBetween(rear, seat, t, tint), beamBetween(bb, seat, t, tint));
  out.push(beamBetween(bb, head, t, tint), beamBetween(seat, head, t, tint), beamBetween(head, front, t, 0x9a9a9a));
  out.push(beamBetween(P(0, 0.82, 0.18), P(0, 0.92, 0.22), 0.025, 0x777777));
  out.push(box(0.12, 0.05, 0.26, 0, 0.95, 0.24, 0x1a1a1a, m));
  out.push(beamBetween(P(-0.25, 1.0, -0.42), P(0.25, 1.0, -0.42), 0.028, 0x2a2a2a));
  out.push(beamBetween(head, P(0, 1.0, -0.42), 0.03, 0x9a9a9a));
  return out;
}

// ---------------------------------------------------------------------------
// Room props (vertex-coloured, merged into 'props').
// ---------------------------------------------------------------------------
export function propGeometry(type, at = [0, 0], extra = {}) {
  const [x, z] = at, out = [];
  switch (type) {
    case 'mopBucket': {
      out.push(cyl(0.2, 0.34, x, 0.17, z, 0xe0b31c, { seg: 14, r2: 0.22 }));
      out.push(cyl(0.18, 0.02, x, 0.33, z, 0x3a4a52, { seg: 14 }));
      out.push(box(0.18, 0.06, 0.2, x + 0.12, 0.38, z, 0x2a2a2a));
      out.push(beamBetween(V(x - 0.05, 0.2, z), V(x - 0.25, 1.45, z + 0.3), 0.03, 0x8a6a3a));
      break;
    }
    case 'bins': {
      for (let i = 0; i < 2; i++) {
        const bx = x + i * 0.75;
        out.push(box(0.62, 1.0, 0.7, bx, 0.5, z, i ? 0x2c6b38 : 0x353a3e));
        out.push(box(0.66, 0.06, 0.74, bx, 1.03, z - 0.02, i ? 0x245a2e : 0x2a2e32));
      }
      out.push(box(0.4, 0.3, 0.3, x + 0.3, 0.15, z + 0.6, 0x8a7a5a));
      break;
    }
    case 'pump': {
      out.push(box(0.6, 0.5, 0.5, x, 0.25, z, 0x3a5a7a));
      out.push(cyl(0.12, 1.4, x + 0.45, 0.7, z, 0x5a6a6a));
      out.push(cyl(0.08, 2.6, x, 1.9, z, 0x5a6a6a, { axis: 'x' }));
      break;
    }
    case 'plant': {
      out.push(box(1.0, 1.3, 0.6, x, 0.65, z, 0x6a7072));
      out.push(box(0.6, 0.9, 0.5, x + 0.9, 0.45, z, 0x4a5a4a));
      out.push(cyl(0.1, 2.0, x + 0.4, 1.9, z, 0x7a5a3a, { axis: 'x' }));
      out.push(cyl(0.07, 1.6, x - 0.6, 1.4, z, 0x5a6a6a));
      break;
    }
    case 'cabinets': {
      for (let i = 0; i < 3; i++) out.push(box(0.6, 1.9, 0.4, x + i * 0.65, 0.95, z, 0x8a8c88));
      for (let i = 0; i < 3; i++) out.push(box(0.04, 0.3, 0.02, x + i * 0.65 + 0.2, 1.1, z - 0.21, 0x2a2a2a));
      break;
    }
    case 'shelves': {
      for (const y of [0.4, 1.0, 1.6]) out.push(box(1.2, 0.04, 0.4, x, y, z, 0x7a7a72));
      for (const sx of [-0.58, 0.58]) out.push(box(0.04, 1.9, 0.4, x + sx, 0.95, z, 0x5a5a56));
      out.push(box(0.3, 0.3, 0.25, x - 0.3, 0.57, z, 0x2a6aa8), box(0.25, 0.35, 0.25, x + 0.2, 1.2, z, 0xd8d0b0));
      break;
    }
    case 'cardboardBox': {
      const [w, h, d] = extra.size || [0.6, 0.44, 0.45], col = 0xa8834f, t = 0.012;
      out.push(box(w, t, d, x, t / 2, z, col));
      out.push(box(w, h, t, x, h / 2, z - d / 2, col), box(w, h, t, x, h / 2, z + d / 2, col));
      out.push(box(t, h, d, x - w / 2, h / 2, z, col), box(t, h, d, x + w / 2, h / 2, z, col));
      // open flaps on the far sides (the side facing the door keeps its RAMP label clear)
      out.push(beamBetween(V(x + w / 2, h, z), V(x + w / 2 + 0.16, h + 0.08, z), 0.01, 0x9c7845, 0.4));
      out.push(beamBetween(V(x, h, z + d / 2), V(x, h + 0.1, z + d / 2 + 0.14), 0.5, 0x9c7845, 0.01));
      out.push(box(w * 0.9, 0.02, d * 0.9, x, h * 0.55, z, 0x6a5a40));   // stuff inside
      break;
    }
    default: break;
  }
  return out;
}

// People (Kemi, the night guard, the player on Dave's CCTV): figures.js.

/**
 * A gloved hand curled round a door's free edge. Local frame: the edge is at x = 0, the leaf
 * is at x < 0 (0.05 thick, centred on z = 0), +z = the side the hand comes from (inside).
 */
export function gloveGeometry() {
  const c = 0x6a6250, k = 0x58513f, cuff = 0x22252a, out = [];      // worn tan work glove
  out.push(box(0.08, 0.1, 0.025, -0.04, 0, 0.045, c));               // palm on the inside face
  for (let i = 0; i < 4; i++) {
    const y = 0.039 - i * 0.026, len = i === 3 ? 0.04 : 0.055;
    out.push(box(0.028, 0.022, 0.095, 0.012, y, 0.0, i % 2 ? k : c));  // fingers over the edge
    out.push(box(len, 0.022, 0.018, -len / 2 + 0.004, y, -0.04, i % 2 ? c : k)); // curled onto the outside face
  }
  out.push(box(0.03, 0.065, 0.03, -0.035, -0.075, 0.055, c));         // thumb
  out.push(box(0.1, 0.12, 0.14, -0.04, -0.01, 0.17, cuff));           // sleeve, back into the dark
  return out;
}
