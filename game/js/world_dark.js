// world_dark.js [world]: the lights-out route's set pieces (layout.js LEVELS.B2.darkExit, the EX-B2 door).
//   B2: photoluminescent wayfinding (a low strip on the walls with arrows, chevrons on the floor, a small running-man
//       sign over EX-B2) that reads as faded pale paint under the tubes and glows green once the lights are cut; the
//       emergency exit's push bar, its maglock status LED (red locked / green released), the foot of the emergency
//       stair behind it; three emergency bulkheads (and their point lights) that only light while B2 is dark.
//   api.setDark(on): the B2 lighting circuit off (tubes die row by row, the main lights leave the shader, the bulkheads
//       come on, the strip fades up to its glow) or back on (a stutter, then lit). api.setMaglock(locked).
// Cheap on every tier: two basic materials (one canvas each), a handful of sprites, 3 point lights that are only in
// the shader while the 9 main lights are out (the light count goes down in the dark).

import * as THREE from 'three';
import { LEVELS, DOORS } from './layout.js';
import { V, dirOf, quad, rightOf, box, sprite } from './world_parts.js';
import { makeCanvas, toTexture } from './textures.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// under the tubes: a pale, slightly yellow-grey strip, the floor chevrons like worn paint; in the dark: green glow
const LIT = { strip: new THREE.Color(0xb4b6a6), stripOp: 0.5, arrow: new THREE.Color(0xbfc0b0), arrowOp: 0.2, sign: new THREE.Color(0x9b9e92) };
const GLOW = new THREE.Color(0x7dffa0);
const SWITCH_SEC = 0.9;     // tubes going out, east to west (the corner last)
const GLOW_SEC = 1.8;       // eyes adjusting: the strip fades up to its full glow
const STRIP = { y0: 0.24, y1: 0.33, tile: 0.5 };   // m

/** The strip: a glowing band with dark chevrons pointing +u (along the strip, toward the door). */
function stripCanvas() {
  const w = 128, h = 32, c = makeCanvas(w, h), g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#26352a';
  for (const x0 of [14, 78]) {
    g.beginPath(); g.moveTo(x0, 5); g.lineTo(x0 + 16, 5); g.lineTo(x0 + 34, 16); g.lineTo(x0 + 16, 27); g.lineTo(x0, 27); g.lineTo(x0 + 18, 16); g.closePath(); g.fill();
  }
  g.fillRect(0, 0, w, 2); g.fillRect(0, h - 2, w, 2);
  return c;
}
/** A floor chevron pointing to the canvas top (+v). */
function arrowCanvas() {
  const s = 128, c = makeCanvas(s, s), g = c.getContext('2d');
  g.clearRect(0, 0, s, s);
  g.fillStyle = '#ffffff';
  for (const y0 of [18, 62]) {
    g.beginPath(); g.moveTo(64, y0); g.lineTo(112, y0 + 40); g.lineTo(92, y0 + 40); g.lineTo(64, y0 + 18); g.lineTo(36, y0 + 40); g.lineTo(16, y0 + 40); g.closePath(); g.fill();
  }
  return c;
}
/** After ISO 7010 E001: pale (glowing) ground, a green running man and a door, an arrow. */
function signCanvas() {
  const w = 256, h = 128, c = makeCanvas(w, h), g = c.getContext('2d');
  g.fillStyle = '#f2f6ea'; g.fillRect(0, 0, w, h);
  g.strokeStyle = '#1f6b3a'; g.fillStyle = '#1f6b3a'; g.lineWidth = 9; g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeRect(10, 10, w - 20, h - 20);
  g.beginPath(); g.arc(66, 34, 9, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.moveTo(60, 48); g.lineTo(52, 74); g.lineTo(36, 98); g.stroke();
  g.beginPath(); g.moveTo(52, 74); g.lineTo(72, 84); g.lineTo(76, 104); g.stroke();
  g.beginPath(); g.moveTo(38, 62); g.lineTo(60, 50); g.lineTo(80, 64); g.stroke();
  g.lineWidth = 6; g.strokeRect(96, 26, 36, 80);
  g.lineWidth = 12;
  g.beginPath(); g.moveTo(158, 66); g.lineTo(222, 66); g.stroke();
  g.beginPath(); g.moveTo(232, 66); g.lineTo(204, 42); g.lineTo(204, 90); g.closePath(); g.fill();
  return c;
}

export function installDark(ctx) {
  const { M, glowTex, gates } = ctx;
  const st = { L: null, dark: false, anim: null, glowT: 1, mats: [], sprites: [], lens: null, led: null, ledGlow: null, lights: [] };

  const tex = (c, wrap) => { const t = toTexture(c, { wrap }); if (!wrap) { t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; } return t; };
  const basic = (map, color, opacity, extra = {}) => {
    const m = new THREE.MeshBasicMaterial({ map, color: color.clone(), transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
      toneMapped: false, ...extra });
    return m;
  };

  /** A vertical strip on perimeter wall `wall` from `a` to `b` (along the wall), arrows pointing a -> b. */
  function wallStrip(def, wall, a, b) {
    const [x0, x1] = def.bounds.x, [z0, z1] = def.bounds.z, e = 0.006;
    const len = Math.abs(b - a), s = Math.sign(b - a);
    const o = wall === 'W' ? V(x0 + e, STRIP.y0, a) : wall === 'E' ? V(x1 - e, STRIP.y0, a) : wall === 'N' ? V(a, STRIP.y0, z0 + e) : V(a, STRIP.y0, z1 - e);
    const along = wall === 'W' || wall === 'E' ? V(0, 0, s * len) : V(s * len, 0, 0);
    return quad(o, along, V(0, STRIP.y1 - STRIP.y0, 0), [0, len / STRIP.tile, 0, 1]);
  }
  function floorArrow(x, z, dir, w = 0.9) {
    const F = dirOf(dir), R = V(-F.z, 0, F.x);
    const o = V(x, 0.012, z).addScaledVector(R, -w / 2).addScaledVector(F, -w / 2);
    return quad(o, R.clone().multiplyScalar(w), F.clone().multiplyScalar(w));
  }

  // =========================================================================
  // B2
  // =========================================================================
  function buildB2(B, L) {
    const def = L.def, dx = def.darkExit, d = DOORS[dx?.door];
    if (!dx || !d) return;
    st.L = L;
    const H = def.ceilingY;
    L.hemi.off = L.hemi.on * 0.2;   // lights cut: a little sky fill stays (the bulkheads do the rest), never pitch black
    const stripMat = basic(tex(stripCanvas(), true), LIT.strip, LIT.stripOp);
    const arrowMat = basic(tex(arrowCanvas(), false), LIT.arrow, LIT.arrowOp, { polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const signMat = basic(tex(signCanvas(), false), LIT.sign, 1, { transparent: false, depthWrite: true });
    st.mats = [{ m: stripMat, lit: LIT.strip, litOp: LIT.stripOp, op: 1 }, { m: arrowMat, lit: LIT.arrow, litOp: LIT.arrowOp, op: 0.95 },
      { m: signMat, lit: LIT.sign, litOp: 1, op: 1 }];
    const strips = dx.wallStrips.map((s) => wallStrip(def, s.wall, s.from, s.to));

    // ---- the door: wall + n (into the level), R (player's right facing it), c (centre on the wall line) ----
    const n = dirOf({ W: 'E', E: 'W', N: 'S', S: 'N' }[d.wall]);
    const R = rightOf(n);
    const c = d.wall === 'W' ? V(def.bounds.x[0], 0, d.at[1]) : d.wall === 'E' ? V(def.bounds.x[1], 0, d.at[1])
      : d.wall === 'N' ? V(d.at[0], 0, def.bounds.z[0]) : V(d.at[0], 0, def.bounds.z[1]);
    const face = (p, w, h) => quad(p.clone().addScaledVector(R, -w / 2).add(V(0, -h / 2, 0)).addScaledVector(n, 0.012), R.clone().multiplyScalar(w), V(0, h, 0));
    // the running-man sign over the door (small and faded under the tubes)
    L.group.add(new THREE.Mesh(face(c.clone().setY(d.height + 0.3), 0.36, 0.18), signMat));
    // push bar across the leaf (both faces), on the leaf's pivot so it swings with it
    const g = gates[d.id];
    const barMat = new THREE.MeshStandardMaterial({ color: 0xb9bdc0, roughness: 0.35, metalness: 0.6 });
    const knobMat = new THREE.MeshStandardMaterial({ color: 0x55595c, roughness: 0.5 });
    // photoluminescent tape along the bar's face (real exit hardware has it): grey under the tubes, glows in the dark
    const tapeMat = basic(null, LIT.strip, 1, { transparent: false, depthWrite: true });
    st.mats.push({ m: tapeMat, lit: LIT.strip, litOp: 1, op: 1 });
    for (const pv of g?.pivots || []) {
      const lw = pv.leafW;
      for (const s of [-1, 1]) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(lw - 0.22, 0.05, 0.04), barMat);
        bar.position.set(lw / 2, 1.0, s * 0.07);
        pv.pivot.add(bar);
        const tape = new THREE.Mesh(new THREE.BoxGeometry(lw - 0.3, 0.022, 0.004), tapeMat);
        tape.position.set(lw / 2, 1.0, s * 0.0915);
        pv.pivot.add(tape);
        for (const bx of [0.16, lw - 0.16]) {
          const k = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.08, 0.05), knobMat);
          k.position.set(bx, 1.0, s * 0.045);
          pv.pivot.add(k);
        }
      }
    }
    // the maglock on the header (garage side) and its status LED box on the latch side, chest height
    const mag = c.clone().addScaledVector(n, 0.05).addScaledVector(R, 0.18).setY(d.height - 0.06);
    B.add('props', box(Math.abs(n.x) ? 0.06 : 0.34, 0.07, Math.abs(n.x) ? 0.34 : 0.06, mag.x, mag.y, mag.z, 0x7d8185));
    const sb = c.clone().addScaledVector(R, d.width / 2 + 0.2).addScaledVector(n, 0.02).setY(1.45);
    B.add('props', box(Math.abs(n.x) ? 0.04 : 0.09, 0.13, Math.abs(n.x) ? 0.09 : 0.04, sb.x, sb.y, sb.z, 0xd8d6cf));
    st.led = new THREE.MeshBasicMaterial({ color: 0xff2a1a, toneMapped: false });
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.011, 10, 8), st.led);
    led.position.copy(sb).addScaledVector(n, 0.022).add(V(0, 0.03, 0));
    L.group.add(led);
    st.ledGlow = sprite(glowTex, 0xff3020, 0.09, 0.5);
    st.ledGlow.position.copy(led.position).addScaledVector(n, 0.01);
    L.group.add(st.ledGlow);

    // ---- behind it: the foot of the emergency stair (five steps up to the north, the shaft dark above) ----
    if (d.room) {
      const r = d.room, [rx0, rx1] = r.x, [rz0, rz1] = r.z;
      const RISE = 0.17, GO = 0.3, N = 5, w = rx1 - rx0 - 0.3, cx = (rx0 + rx1) / 2 - 0.05;
      const zFoot = rz0 + N * GO;
      for (let i = 0; i < N; i++) {
        const h = RISE * (i + 1), z1 = zFoot - i * GO;
        B.add('props', box(w, h, GO, cx, h / 2, z1 - GO / 2, 0x7e7b74));
        strips.push(quad(V(cx - w / 2 + 0.05, h + 0.004, z1 - 0.06), V(w - 0.1, 0, 0), V(0, 0, 0.05), [0, (w - 0.1) / STRIP.tile, 0, 1]));   // nosing
      }
      // the shaft goes on up out of sight: a black hole in the room's north wall over the top step
      B.add('dark', quad(V(rx1 - 0.02, RISE * N, rz0 + 0.01), V(-(rx1 - rx0) + 0.04, 0, 0), V(0, 2.6 - RISE * N, 0)));
      // EXIT sign and an up-arrow strip on the west wall of the landing, facing the door
      const sp = V(rx0 + 0.01, 1.7, (zFoot + rz1) / 2 + 0.1), En = dirOf('E'), ER = rightOf(En);
      L.group.add(new THREE.Mesh(quad(sp.clone().addScaledVector(ER, -0.3).add(V(0, -0.15, 0)), ER.clone().multiplyScalar(0.6), V(0, 0.3, 0)), signMat));
      strips.push(quad(V(rx0 + 0.012, STRIP.y0, rz1 - 0.2), V(0, 0, -(rz1 - 0.2 - zFoot)), V(0, STRIP.y1 - STRIP.y0, 0), [0, (rz1 - 0.2 - zFoot) / STRIP.tile, 0, 1]));
    }
    const sm = new THREE.Mesh(mergeGeometries(strips, false), stripMat);
    sm.name = 'darkStrips';
    L.group.add(sm);
    const am = new THREE.Mesh(mergeGeometries(dx.floorArrows.map(([x, z, dir]) => floorArrow(x, z, dir)), false), arrowMat);
    am.name = 'darkArrows';
    L.group.add(am);
    // glow halos (dark only): the sign, each floor chevron, every ~3 m of strip
    const halo = (p, size, op) => { const s = sprite(glowTex, 0x5dff86, size, 0); s.position.copy(p); s.visible = false; L.group.add(s); st.sprites.push({ s, op }); };
    halo(c.clone().setY(d.height + 0.3).addScaledVector(n, 0.12), 0.9, 0.45);
    for (const [x, z] of dx.floorArrows) halo(V(x, 0.08, z), 1.3, 0.22);
    for (const s of dx.wallStrips) {
      const k = Math.max(1, Math.round(Math.abs(s.to - s.from) / 3));
      for (let i = 0; i <= k; i++) {
        const a = s.from + ((s.to - s.from) * i) / k;
        const p = s.wall === 'W' ? V(def.bounds.x[0] + 0.1, 0.3, a) : s.wall === 'E' ? V(def.bounds.x[1] - 0.1, 0.3, a)
          : s.wall === 'N' ? V(a, 0.3, def.bounds.z[0] + 0.1) : V(a, 0.3, def.bounds.z[1] - 0.1);
        halo(p, 0.8, 0.2);
      }
    }

    // ---- emergency bulkheads: on only while the lighting is cut (tag 'dark' in world.js's light budget) ----
    st.lens = new THREE.MeshBasicMaterial({ color: 0x5a5852, toneMapped: false });
    for (const [x, z] of def.lights?.dark || []) {
      B.add('props', box(0.42, 0.12, 0.16, x, H - 0.1, z, 0xd6d3c8));
      const lens = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.03, 0.1), st.lens);
      lens.position.set(x, H - 0.17, z);
      L.group.add(lens);
      const p = new THREE.PointLight(0xffd8a8, 7, 12, 1.5);
      p.position.set(x, H - 0.4, z);
      p.visible = false;
      p.userData.prio = 7 * 12;
      L.group.add(p);
      L.points.push({ light: p, on: 7, dist: 12, tag: 'dark' });
      const sg = sprite(glowTex, 0xffc890, 1.0, 0);
      sg.position.set(x, H - 0.25, z);
      sg.visible = false;
      L.group.add(sg);
      st.sprites.push({ s: sg, op: 0.6 });
    }

    // ---- the switch (tubes out row by row / back on with a stutter) and the glow fade ----
    const col = new THREE.Color();
    L.tick.push((dt) => {
      const A = st.anim;
      if (A) {
        A.t += dt;
        if (A.off) {
          A.order.forEach((i, k) => { if (A.t >= (k / A.order.length) * SWITCH_SEC) L.tubes.setColorAt(i, col.setScalar(0.05)); });
          if (L.tubes.instanceColor) L.tubes.instanceColor.needsUpdate = true;
          if (L.brightGlow) L.brightGlow.visible = A.t < SWITCH_SEC * 0.5;
          if (A.t >= SWITCH_SEC) finish(A);
        } else {
          const seq = [[0, 0.8], [0.06, 0.05], [0.18, 0.6], [0.24, 0.05], [0.42, 1]];
          let v = 0.05;
          for (const [t0, val] of seq) if (A.t >= t0) v = val;
          L.strips.forEach((_, i) => L.tubes.setColorAt(i, col.setScalar(v)));
          if (L.tubes.instanceColor) L.tubes.instanceColor.needsUpdate = true;
          if (A.t >= 0.5) finish(A);
        }
      }
      if (st.dark && st.glowT < 1) { st.glowT = Math.min(1, st.glowT + dt / GLOW_SEC); paintGlow(); }
    });
  }

  function paintGlow() {
    const k = st.dark ? st.glowT : 0, e = k * k * (3 - 2 * k);
    for (const x of st.mats) { x.m.color.copy(x.lit).lerp(GLOW, e); x.m.opacity = x.litOp + (x.op - x.litOp) * e; }
    for (const x of st.sprites) { x.s.visible = e > 0.01; x.s.material.opacity = x.op * e; }
    if (st.lens) st.lens.color.setHex(st.dark ? 0xffe6c0 : 0x5a5852);
  }
  function finish(A) {
    st.anim = null;
    apply(A.off);
    A.done();
  }
  /** The steady state for dark (lights off) or lit, no animation. */
  function apply(off) {
    const L = st.L;
    if (!L) return;
    L.setLights(!off);    // main lights out of the shader, 'dark' bulkheads in (world.js applyLightBudget)
    st.dark = off;
    if (!off) st.glowT = 1;
    paintGlow();
  }

  const api = {
    /** B2 lighting cut (on = true) or restored. Resolves when the tubes have switched. */
    setDark(on) {
      const L = st.L, off = !!on;
      if (!L) return Promise.resolve();
      if (st.anim) { const a = st.anim; st.anim = null; a.done(); }
      if (off === st.dark && !st.anim) { apply(off); return Promise.resolve(); }
      if (off) st.glowT = 0;
      if (!L.group.visible) { apply(off); return Promise.resolve(); }
      return new Promise((resolve) => {
        // east first, the south-west corner last
        const order = L.strips.map((s, i) => [i, s.at[0]]).sort((a, b) => b[1] - a[1]).map((a) => a[0]);
        st.anim = { t: 0, off, order, done: resolve };
        setTimeout(() => { if (st.anim && st.anim.done === resolve) finish(st.anim); }, 2500);
      });
    },
    setMaglock(locked) {
      if (st.led) st.led.color.setHex(locked ? 0xff2a1a : 0x2aff5a);
      if (st.ledGlow) st.ledGlow.material.color.setHex(locked ? 0xff3020 : 0x30ff60);
    },
    isDark(levelId) { return levelId === 'B2' && (st.dark || !!(st.anim && st.anim.off)); },
    reset() { st.anim = null; apply(false); api.setMaglock(true); },
    debug() { return { dark: st.dark, glow: +st.glowT.toFixed(2), anim: !!st.anim }; },
  };
  return { buildB2, api };
}
