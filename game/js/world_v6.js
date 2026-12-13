// world_v6.js [world]: the story set pieces added on top of the levels world.js builds.
//   B2: the lift (sliding door LIFT-B2 in the lobby's back wall, the car, call panel, floor
//       indicator), the breaker board in D-203, the key board in D-207, bins + the red-tagged key
//       ring in D-205, the fire stair foot behind D-208 (steps, EXIT sign, alarm bell + strobe).
//   B1: Kemi's slip (hidden until shown), Kemi (the `dave` figure) standing beside D-106,
//       lights for circuit 4.
//   EXIT: the lift car behind L-G, the fire landing behind D-009, a strobe for the alarm.
//   All levels: talking-camera FX (bright LED blink, glow, small light; the red floor patch on
//   the camera's zone only while no camera sees the player, i.e. FIND / blind spots).
// Light budget: lights that are off for long stretches (circuit-4 tubes, alarm strobes, Kemi's
// head torch) are also hidden (visible=false) so they drop out of the per-fragment light loop; they
// switch at story moments only (one shader-variant compile the first time).
// world.js calls installV6(ctx) and wires the returned functions into its public API.

import * as THREE from 'three';
import { LEVELS, CAMERAS, TIMING, BREAKERS, KEY_BOARD, KEY_RING, SLIP_TEXT, LIFT_TAG_TEXT, JOB_SHEET_TEXT, JOB_SHEET_PS, DB_PLATE, cameraSees } from './layout.js';
import { V, dirOf, toV3, quad, rightOf, hRect, vRect, box, cyl, beamBetween, sprite } from './world_parts.js';
import { createDaveFigure } from './figures.js';
import * as DV from './world_v6_decals.js';

const LIFT_SEC = 1.5;

export function installV6(ctx) {
  const { M, glowTex, gates, buildRoom, reveal } = ctx;

  // close-up canvases (ui.closeUp shows these same canvases)
  const canv = {
    breakers: DV.breakerCanvas(BREAKERS),
    keyBoard: DV.keyBoardCanvas(KEY_BOARD),
    keyRing: DV.keyRingCanvas(KEY_RING),
    daveSlip: DV.slipCanvas(SLIP_TEXT),
    // lift-power clues (decals.js draws the DB-B2 plate on the D-203 door leaf itself)
    liftTag: DV.liftTagCanvas(LIFT_TAG_TEXT),
    jobSheet: DV.jobSheetCanvas(JOB_SHEET_TEXT, JOB_SHEET_PS),
    dbPlate: DV.dbPlateCanvas(DB_PLATE),
  };
  const tex = (c) => DV.toTexture(c, { wrap: false });
  const flat = (map, emissive = 0.1) => new THREE.MeshStandardMaterial({ map, roughness: 0.8, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: emissive });
  const steel = new THREE.MeshStandardMaterial({ color: 0x9ea3a8, roughness: 0.35, metalness: 0.6 });

  const st = {
    liftPower: false, alarm: false, slip: null, ring: null, b1Dave: null,
    panelLed: null, carLight: null, indicator: null, indText: '', strobes: [], serviceIcon: null, liftFault: false,
  };

  // Wall symbols: a real building symbol on the wall (layout.js symbolProps; pictograms only, no text). Door release
  // and call point are boxes proud of the wall; the drop-key escutcheon and the service light are flat plates. The
  // faces glow a little (emissive) so they read on dark B1.
  function addSymbol(B, L, sp) {
    const n = dirOf(sp.facing), p = toV3(sp.at), w = sp.size;
    if (sp.sym === 'door' || sp.sym === 'hand') {
      const depth = 0.05, c = p.clone().addScaledVector(n, depth / 2);
      B.add('props', box(Math.abs(n.z) ? w : depth, w, Math.abs(n.z) ? depth : w, c.x, c.y, c.z, sp.sym === 'door' ? 0x0a8f3c : 0xc8102e));
      const face = p.clone().addScaledVector(n, depth);
      L.group.add(new THREE.Mesh(card(face, n, w * 0.98, w * 0.98), flat(tex(sp.sym === 'door' ? DV.doorReleaseCanvas() : DV.callPointCanvas()), 0.25)));
      return;
    }
    if (sp.sym === 'triangle') {
      const t = tex(DV.dropKeyCanvas());
      const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.35, metalness: 0.5, transparent: true, alphaTest: 0.3,
        emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.12 });
      L.group.add(new THREE.Mesh(card(p, n, w, w), m));
      return;
    }
    if (sp.sym === 'wrench') {
      const m = new THREE.MeshBasicMaterial({ map: tex(DV.serviceIconCanvas(true)), color: 0x3a3a3a, toneMapped: false });
      L.group.add(new THREE.Mesh(card(p, n, w, w), m));
      if (sp.lit === 'fault') st.serviceIcon = m;
    }
  }

  /** Quad centred at p facing n, w x h metres. */
  function card(p, n, w, h) {
    const R = rightOf(n);
    return quad(p.clone().addScaledVector(R, -w / 2).add(V(0, -h / 2, 0)).addScaledVector(n, 0.004), R.clone().multiplyScalar(w), V(0, h, 0));
  }

  // ---- sliding (lift) doors: two steel panels that slide apart inside the wall thickness ----
  function slidingDoor(L, { id, c, n, width, height, depth = 0.2 }) {
    const R = rightOf(n), half = width / 2;
    const mid = c.clone().addScaledVector(n, -depth / 2);
    const panels = [-1, 1].map((s) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(half - 0.01, height - 0.02, 0.04), steel);
      m.rotation.y = Math.atan2(n.x, n.z);
      const base = mid.clone().addScaledVector(R, s * half / 2).setY((height - 0.02) / 2);
      m.position.copy(base);
      L.group.add(m);
      return { m, base, s };
    });
    // the seam (dark line) so a closed lift reads as two doors
    const g = gates[id] = {
      id, kind: 'door', level: L.id, value: 0, state: 'closed', anim: null, full: 1, sec: LIFT_SEC, sliding: true,
      apply: (a) => { for (const p of panels) p.m.position.copy(p.base).addScaledVector(R, p.s * a * (half - 0.04)); },
    };
    g.apply(0);
    return g;
  }

  /** Lift car interior props (handrail, light panel, mirror strip, button column). */
  function carInterior(B, L, car, doorN) {
    const [x0, x1] = car.x, [z0, z1] = car.z, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const back = doorN.clone().negate();               // from the door into the car
    const bp = V(cx, 0, cz).addScaledVector(back, (Math.abs(back.x) ? (x1 - x0) : (z1 - z0)) / 2 - 0.03);
    B.add('props', box(Math.abs(back.x) ? 0.02 : (x1 - x0) * 0.8, 2.0, Math.abs(back.x) ? (z1 - z0) * 0.8 : 0.02, bp.x, 1.2, bp.z, 0x8c9298));   // brushed steel back panel
    const rail = bp.clone().addScaledVector(back, -0.06);
    B.add('props', box(Math.abs(back.x) ? 0.04 : (x1 - x0) - 0.2, 0.04, Math.abs(back.x) ? (z1 - z0) - 0.2 : 0.04, rail.x, 0.95, rail.z, 0xc8ccd0));
    const lm = new THREE.MeshBasicMaterial({ color: 0x222222, toneMapped: false });
    const light = new THREE.Mesh(hRect(cx - 0.4, cx + 0.4, cz - 0.4, cz + 0.4, 2.38, false), lm);
    L.group.add(light);
    return lm;
  }

  // =========================================================================
  // B2
  // =========================================================================
  function buildB2(B, L) {
    const def = L.def;
    // ---- the lift ----
    for (const f of def.lifts || []) {
      const n = dirOf('S'), c = V(f.at[0], 0, f.at[1]);
      reveal(B, c, n, f.width, f.height, f.box.z[1] - f.box.z[0]);
      buildRoom(B, f.car, 'S', { at: [f.at[0], f.car.z[1]], width: f.width, height: f.height }, { ceil: 2.4 });
      slidingDoor(L, { id: f.id, c, n, width: f.width, height: f.height, depth: f.box.z[1] - f.box.z[0] });
      st.carLight = carInterior(B, L, f.car, n);
      // steel surround + indicator + call panel
      const fz = c.z + 0.02;
      for (const s of [-1, 1]) B.add('props', box(0.12, f.height + 0.12, 0.05, c.x + s * (f.width / 2 + 0.06), (f.height + 0.12) / 2, fz, 0xa8adb2));
      B.add('props', box(f.width + 0.24, 0.12, 0.05, c.x, f.height + 0.06, fz, 0xa8adb2));
      st.indCanvas = DV.liftIndicatorCanvas();
      DV.drawLiftIndicator(st.indCanvas, '--', false);
      st.indTex = tex(st.indCanvas);
      L.group.add(new THREE.Mesh(card(V(c.x, f.height + 0.32, fz + 0.01), n, 0.4, 0.15), new THREE.MeshBasicMaterial({ map: st.indTex, toneMapped: false })));
      const cp = toV3(f.callPanel);
      L.group.add(new THREE.Mesh(card(cp, n, 0.13, 0.26), flat(DV.liftPanelCanvas(), 0.05)));
      st.panelLed = new THREE.MeshBasicMaterial({ color: 0x2a0a06, toneMapped: false });
      const led = new THREE.Mesh(new THREE.RingGeometry(0.026, 0.036, 16), st.panelLed);
      led.position.copy(cp).add(V(0, -0.035, 0.008));
      L.group.add(led);
      // an OUT OF SERVICE sheet that the power-on makes a lie (taped to the surround)
      L.group.add(new THREE.Mesh(card(V(c.x - f.width / 2 - 0.3, 1.5, fz + 0.01), n, 0.24, 0.3),
        flat(tex(DV.signCanvas(['LIFT', 'OUT OF', 'SERVICE'], { w: 256, h: 320, border: '#c22' })), 0.06)));
    }

    // ---- Frank's tag by the call button (D-206) and his clipboard in the workshop (D-204) ----
    if (def.liftTag) {
      const t = def.liftTag, n = dirOf(t.facing), [tw, th] = t.size;
      L.group.add(new THREE.Mesh(card(toV3(t.position), n, tw, th), flat(tex(canv.liftTag), 0.14)));
    }
    if (def.jobSheet) {
      const j = def.jobSheet, n = dirOf(j.facing), p = toV3(j.position), [jw, jh] = j.size;
      B.add('props', cyl(0.004, 0.03, p.x, p.y + jh / 2 + 0.02, p.z + n.z * 0.015, 0x8a8c90, { axis: 'z' }));   // the nail
      L.group.add(new THREE.Mesh(card(p.clone().addScaledVector(n, 0.012), n, jw, jh), flat(tex(canv.jobSheet), 0.14)));
    }

    // ---- breaker board in D-203 ----
    const bb = def.breakerBoard;
    if (bb) {
      const n = dirOf(bb.facing), p = toV3(bb.position);
      const bw = 0.84, bh = bw * 860 / 1024;
      const R = rightOf(n);
      B.add('props', box(Math.abs(n.z) ? bw + 0.06 : 0.1, bh + 0.06, Math.abs(n.z) ? 0.1 : bw + 0.06, p.x + n.x * 0.05, p.y, p.z + n.z * 0.05, 0x7d817c));
      const face = p.clone().addScaledVector(n, 0.101);
      L.group.add(new THREE.Mesh(card(face, n, bw, bh), flat(tex(canv.breakers), 0.18)));
      // the open enclosure door, swung 110 deg to the left
      const hinge = face.clone().addScaledVector(R, -bw / 2 - 0.02);
      const dg = new THREE.Mesh(new THREE.BoxGeometry(bw, bh + 0.04, 0.02).translate(-bw / 2, 0, 0), new THREE.MeshStandardMaterial({ color: 0x7d817c, roughness: 0.6 }));
      dg.position.copy(hinge);
      dg.rotation.y = Math.atan2(n.x, n.z) - 1.9;
      L.group.add(dg);
      // bright orange flags proud of the tripped breakers (readable from the doorway)
      const cw = (1024 - 120) / 6;
      for (const k of BREAKERS.tripped) {
        const i = k - 1, row = i < 6 ? 0 : 1, col = i % 6;
        const u = (60 + col * cw + cw / 2 + 50) / 1024, v = (190 + row * 330 + 85) / 860;
        const q = face.clone().addScaledVector(R, (u - 0.5) * bw).add(V(0, (0.5 - v) * bh, 0)).addScaledVector(n, 0.012);
        B.add('glow', box(Math.abs(n.z) ? 0.045 : 0.02, 0.035, Math.abs(n.z) ? 0.02 : 0.045, q.x, q.y, q.z, 0xff7a10));
      }
      // cable tray up to the ceiling
      B.add('props', box(0.2, 1.0, 0.08, p.x, p.y + bh / 2 + 0.55, p.z + n.z * 0.04, 0x5a5d5a));
      B.add('props', box(0.5, 1.2, 0.35, p.x - 0.75, 0.6, p.z + n.z * 0.25, 0x8a8c88));   // a small cabinet beside it
    }

    // ---- key board in D-207 (+ shelves on the side wall, not in front of it) ----
    const kb = def.keyBoard;
    if (kb) {
      const n = dirOf(kb.facing), p = toV3(kb.position);
      const bw = 0.8, bh = bw * 720 / 1024;
      L.group.add(new THREE.Mesh(card(p.clone().addScaledVector(n, 0.02), n, bw, bh), flat(tex(canv.keyBoard), 0.16)));
      B.add('props', box(Math.abs(n.x) ? 0.02 : bw + 0.04, bh + 0.04, Math.abs(n.x) ? bw + 0.04 : 0.02, p.x + n.x * 0.01, p.y, p.z + n.z * 0.01, 0x6a5232));
      const d = def.doors.find((x) => x.id === kb.room);
      if (d?.room) {
        const sz = d.room.z[0] + 0.25, sx = (d.room.x[0] + d.room.x[1]) / 2 + 0.1;
        for (const y of [0.4, 1.0, 1.6]) B.add('props', box(1.2, 0.04, 0.4, sx, y, sz, 0x7a7a72));
        for (const ox of [-0.58, 0.58]) B.add('props', box(0.04, 1.9, 0.4, sx + ox, 0.95, sz, 0x5a5a56));
        B.add('props', box(0.3, 0.3, 0.25, sx - 0.3, 0.57, sz, 0x2a6aa8), box(0.25, 0.35, 0.25, sx + 0.2, 1.2, sz, 0xd8d0b0));
      }
    }

    // ---- bins in D-205; the key ring on the near bin's lid ----
    const kr = def.keyRing;
    if (kr) {
      const [x, y, z] = kr.position;
      const lid = y - 0.005;
      B.add('props', box(0.62, lid - 0.05, 0.7, x, (lid - 0.05) / 2, z, 0x2c6b38));
      B.add('props', box(0.66, 0.05, 0.74, x, lid - 0.025, z - 0.01, 0x245a2e));
      B.add('props', box(0.62, lid - 0.05, 0.7, x, (lid - 0.05) / 2, z - 0.85, 0x353a3e));
      B.add('props', box(0.66, 0.05, 0.74, x, lid - 0.025, z - 0.86, 0x2a2e32));
      B.add('props', box(0.4, 0.3, 0.3, x - 1.0, 0.15, z + 0.2, 0x8a7a5a));
      const ring = new THREE.Group();
      const mk = (g, hex, emi = 0) => new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: hex, roughness: 0.3, metalness: 0.7, emissive: hex, emissiveIntensity: emi }));
      ring.add(mk(new THREE.TorusGeometry(0.035, 0.005, 6, 18).rotateX(Math.PI / 2), 0xc8c8c0));
      for (let i = 0; i < (KEY_RING.keys || 3); i++) {
        const k = mk(new THREE.BoxGeometry(0.018, 0.004, 0.07).translate(0, 0, 0.065), i === 1 ? 0xb0b4b8 : 0xc9a640);
        k.rotation.y = -0.6 + i * 0.6;
        ring.add(k);
      }
      const tag = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.004, 0.045), new THREE.MeshStandardMaterial({ color: 0xc2261c, roughness: 0.6, emissive: 0xc2261c, emissiveIntensity: 0.35 }));
      tag.position.set(-0.07, 0, -0.03);
      tag.rotation.y = 0.4;
      ring.add(tag);
      ring.position.set(x, y + 0.004, z);
      ring.scale.setScalar(1.6);   // a bit larger than life: it has to be spotted from the door
      L.group.add(ring);
      st.ring = ring;
    }

    // ---- the fire stair foot behind D-208; alarm bell + strobe ----
    const fd = def.doors.find((d) => d.id === 'D-208');
    if (fd?.room) {
      // A stair shaft, so the fire exit reads as a real way out (world.js leaves this room to this file): a
      // 1 m foot landing, 9 risers up to a half landing (1.53 m), then the next flight turns left (east) and
      // climbs out of sight; walls run up to 6 m, so through the door you see the stair keep going. Lit by a
      // bulkhead (its light only while the door is open: light budget). fd.room = the walkable foot + first
      // flight (layout.js).
      const r = fd.room, [x0, x1] = r.x, cx = (x0 + x1) / 2, w = x1 - x0;
      const RISE = 0.17, GO = 0.275, N1 = 9, N2 = 10, H = 6.0;
      const foot = r.z[0] + 1.0, LZ = foot + (N1 - 1) * GO, LH = N1 * RISE;   // half landing front edge / height
      const zB = LZ + 1.8, x2 = x1 + 0.3, xE = x2 + N2 * GO + 1.1;           // back wall; flight 2 start; east end
      const da = fd.at[0] - fd.width / 2, db = fd.at[0] + fd.width / 2;
      const S = dirOf('S'), Nn = dirOf('N'), E = dirOf('E'), W = dirOf('W');
      // walls (inward faces): door side (opening), west, east of flight 1, north of flight 2, back, east end
      B.add('room', vRect(S, r.z[0], x0, da, 0, H, 2, 2));
      B.add('room', vRect(S, r.z[0], db, x1, 0, H, 2, 2));
      B.add('room', vRect(S, r.z[0], da, db, fd.height, H, 2, 2));
      B.add('room', vRect(E, x0, r.z[0], zB, 0, H, 2, 2));
      B.add('room', vRect(W, x1, r.z[0], LZ, 0, H, 2, 2));
      B.add('room', vRect(S, LZ, x1, xE, 0, H, 2, 2));
      B.add('room', vRect(Nn, zB, x0, xE, 0, H, 2, 2));
      B.add('room', vRect(W, xE, LZ, zB, 0, H, 2, 2));
      B.add('room', hRect(x0, xE, r.z[0], zB, H, false, 2));
      B.add('roomFloor', hRect(x0, x1, r.z[0], foot + 0.01, 0.002, true, 2));
      // flight 1 (south): solid concrete steps with yellow nosings, then the half landing
      const STEP = 0x8a8780, NOSE = 0xd8b42a;
      for (let i = 0; i < N1 - 1; i++) {
        const h = RISE * (i + 1), z = foot + i * GO;
        B.add('props', box(w, h, GO, cx, h / 2, z + GO / 2, STEP));
        B.add('props', box(w, 0.02, 0.05, cx, h + 0.006, z + 0.025, NOSE));
      }
      B.add('props', box(x2 - x0, LH, zB - LZ, (x0 + x2) / 2, LH / 2, (LZ + zB) / 2, STEP));
      B.add('props', box(w, 0.02, 0.05, cx, LH + 0.006, LZ + 0.025, NOSE));
      // flight 2 (east, up out of sight) and the landing above it
      for (let j = 0; j < N2; j++) {
        const h = LH + RISE * (j + 1), x = x2 + j * GO;
        B.add('props', box(GO, h, zB - LZ, x + GO / 2, h / 2, (LZ + zB) / 2, STEP));
        B.add('props', box(0.05, 0.02, zB - LZ, x + 0.025, h + 0.006, (LZ + zB) / 2, NOSE));
      }
      const xT = x2 + N2 * GO, hT = LH + N2 * RISE;
      B.add('props', box(xE - xT, hT, zB - LZ, (xT + xE) / 2, hT / 2, (LZ + zB) / 2, STEP));
      // handrails (green), 0.9 m over the pitch line: left side going up (east wall, round the corner onto
      // flight 2's north wall), and the west wall of flight 1
      const RAIL = 0x2c7a3a, rail = (pts) => { for (let k = 1; k < pts.length; k++) B.add('props', beamBetween(V(...pts[k - 1]), V(...pts[k]), 0.045, RAIL)); };
      const pitch = (s) => RISE + 0.9 + (s * RISE) / GO;   // s = metres past the first nosing
      rail([[x1 - 0.06, pitch(0), foot - 0.3], [x1 - 0.06, pitch(0), foot], [x1 - 0.06, pitch(LZ - foot), LZ - 0.06],
        [x1 + 0.06, pitch(LZ - foot), LZ + 0.06], [x2, pitch(LZ - foot), LZ + 0.06], [xT, pitch(LZ - foot) + N2 * RISE, LZ + 0.06]]);
      rail([[x0 + 0.06, pitch(0), foot - 0.3], [x0 + 0.06, pitch(0), foot], [x0 + 0.06, pitch(LZ - foot), LZ - 0.06], [x0 + 0.06, pitch(LZ - foot), zB - 0.06]]);
      for (const [x, z, y] of [[x1 - 0.06, foot, pitch(0)], [x1 - 0.06, LZ - 0.5, pitch(LZ - 0.5 - foot)], [x0 + 0.06, foot, pitch(0)], [x0 + 0.06, LZ - 0.5, pitch(LZ - 0.5 - foot)]]) {
        B.add('props', box(0.12, 0.03, 0.03, x, y - 0.05, z, 0x5a5d5a));   // brackets
      }
      // signs on the half-landing wall, straight through the door: FIRE STAIR / UP TO STREET with an
      // up-left arrow (the way the stair turns), the green EXIT sign above it
      const up = DV.signCanvas(['FIRE STAIR', 'UP TO STREET'], { bg: '#0b9a45', fg: '#fff', border: '#e8fff0', w: 640, h: 300 });
      {
        const c2 = up.getContext('2d');   // shrink the text block to the right, draw the arrow on the left
        const t = DV.signCanvas(['FIRE STAIR', 'UP TO STREET'], { bg: '#0b9a45', fg: '#fff', border: '#0b9a45', w: 470, h: 260 });
        c2.fillStyle = '#0b9a45'; c2.fillRect(12, 12, 616, 276);
        c2.drawImage(t, 160, 20);
        c2.strokeStyle = '#fff'; c2.fillStyle = '#fff'; c2.lineWidth = 26; c2.lineCap = 'round';
        c2.beginPath(); c2.moveTo(140, 230); c2.lineTo(66, 104); c2.stroke();
        c2.beginPath(); c2.moveTo(40, 60); c2.lineTo(128, 86); c2.lineTo(52, 148); c2.closePath(); c2.fill();
      }
      L.group.add(new THREE.Mesh(card(V(cx - 0.05, LH + 0.75, zB - 0.01), Nn, 1.0, 0.47), flat(tex(up), 0.45)));
      const exitTex = tex(DV.exitSignCanvas());
      L.group.add(new THREE.Mesh(card(V(cx - 0.05, LH + 1.3, zB - 0.01), Nn, 0.6, 0.225), new THREE.MeshBasicMaterial({ map: exitTex, toneMapped: false })));
      const g = sprite(glowTex, 0x22ff66, 1.0, 0.35);
      g.position.set(cx - 0.05, LH + 1.3, zB - 0.12);
      L.group.add(g);
      // the level marker at the foot (west wall, facing the door's swing side)
      L.group.add(new THREE.Mesh(card(V(x0 + 0.01, 1.55, foot - 0.45), E, 0.42, 0.3),
        flat(tex(DV.signCanvas(['B2', 'EXIT AT G'], { bg: '#f2f0ea', fg: '#111', border: '#222', w: 360, h: 256 })), 0.2)));
      // bulkhead lights: over the half landing (west wall) and up the second flight
      const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff6e0, toneMapped: false });
      for (const [x, y, z, n] of [[x0 + 0.06, LH + 2.0, LZ + 0.9, E], [x2 + 1.4, hT + 1.6, zB - 0.06, Nn]]) {
        const lm = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(n.x) ? 0.08 : 0.34, 0.14, Math.abs(n.x) ? 0.34 : 0.08), lampMat);
        lm.position.set(x, y, z);
        L.group.add(lm);
        const lg = sprite(glowTex, 0xfff0d0, 1.3, 0.5);
        lg.position.set(x + n.x * 0.15, y, z + n.z * 0.15);
        L.group.add(lg);
      }
      const sl = new THREE.PointLight(0xfff2dc, 0, 5.0, 1.5);   // reach 5 m: lights the shaft, not the garage floor
      sl.position.set(cx + 0.2, LH + 1.9, LZ + 1.1);
      sl.visible = false;   // on only while D-208 is open (update): no extra light in B2's shader the rest of the game
      L.group.add(sl);
      st.stairLight = { light: sl, on: 9 };
      // exit-side push bar sign on the garage face
      L.group.add(new THREE.Mesh(card(V(fd.at[0] - 0.85, 1.55, fd.at[1] - 0.01), dirOf('N'), 0.4, 0.28),
        flat(tex(DV.signCanvas(['FIRE DOOR', 'ALARMED', 'KEEP SHUT'], { bg: '#c22', fg: '#fff', border: '#fff', w: 360, h: 256 })), 0.25)));
      // the illegal part, made visible: a chain across the door between two wall eyes, padlocked in the
      // middle. Hidden when the player unlocks it with the key (api.unchainFireDoor).
      {
        const cg = new THREE.Group(), z = fd.at[1] - 0.07, x0 = fd.at[0] - 0.62, x1 = fd.at[0] + 0.62;
        const steel = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.35, metalness: 0.85 });
        const linkGeo = new THREE.TorusGeometry(0.03, 0.007, 6, 12);
        const yAt = (t) => 1.08 - 0.16 * Math.sin(Math.PI * t);          // sags to the middle
        const n = 26;
        for (let i = 0; i <= n; i++) {
          const t = i / n, l = new THREE.Mesh(linkGeo, steel);
          l.position.set(x0 + (x1 - x0) * t, yAt(t), z);
          l.rotation.x = i % 2 ? Math.PI / 2 : 0;   // alternate links
          l.rotation.z = Math.atan(-0.16 * Math.PI * Math.cos(Math.PI * t) / (x1 - x0));
          cg.add(l);
        }
        for (const x of [x0, x1]) {   // wall eyes
          const plate = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.1, 0.012), steel);
          plate.position.set(x, yAt(x === x0 ? 0 : 1), z + 0.05);
          cg.add(plate);
        }
        const brass = new THREE.MeshStandardMaterial({ color: 0xb8902e, roughness: 0.3, metalness: 0.9 });
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.065, 0.028), brass);
        body.position.set(fd.at[0], yAt(0.5) - 0.07, z - 0.005);
        const shackle = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.006, 6, 14, Math.PI), steel);
        shackle.position.set(fd.at[0], yAt(0.5) - 0.037, z - 0.005);
        cg.add(body, shackle);
        cg.name = 'fireChain';
        L.group.add(cg);
        st.fireChain = cg;
      }
    }
    for (const d of def.doors) for (const p of d.props || []) if (p.type === 'alarmBell') addBell(B, L, toV3(p.at), dirOf('N'));
    for (const sp of def.symbolProps || []) addSymbol(B, L, sp);
  }

  function addBell(B, L, p, n) {
    B.add('props', cyl(0.15, 0.06, p.x, p.y, p.z - n.z * 0.0 + n.z * 0.03, 0xb01a14, { axis: Math.abs(n.z) ? 'z' : 'x', seg: 18 }));
    B.add('props', cyl(0.05, 0.05, p.x, p.y, p.z + n.z * 0.08, 0x8a8a8a, { axis: Math.abs(n.z) ? 'z' : 'x' }));
    const sp = sprite(glowTex, 0xff1a10, 1.6, 0);
    sp.position.copy(p).addScaledVector(n, 0.2);
    L.group.add(sp);
    const light = new THREE.PointLight(0xff2010, 0, 9, 1.4);
    light.visible = false;          // only while the alarm rings
    light.position.copy(p).addScaledVector(n, 0.4);
    L.group.add(light);
    st.strobes.push({ level: L.id, sp, light });
  }

  // =========================================================================
  // B1
  // =========================================================================
  function buildB1(B, L) {
    const def = L.def;
    // Dave's slip on the floor (hidden until showDaveSlip(true))
    const ds = def.daveSlip;
    if (ds) {
      const sw = 0.26, sh = sw * canv.daveSlip.height / canv.daveSlip.width;
      const slip = new THREE.Mesh(new THREE.PlaneGeometry(sw, sh).rotateX(-Math.PI / 2),
        new THREE.MeshStandardMaterial({ map: tex(canv.daveSlip), roughness: 0.9, emissive: 0xffffff, emissiveMap: tex(canv.daveSlip), emissiveIntensity: 0.35, transparent: true, alphaTest: 0.3 }));
      slip.position.set(ds.position[0], ds.position[1] + 0.004, ds.position[2]);
      slip.rotation.y = 0.35;
      slip.visible = false;
      L.group.add(slip);
      st.slip = slip;
    }
    // Kemi standing beside the stair door (dave.showAt('B1', ...)): hi-vis vest, tool bag
    const fig = createDaveFigure(M.props, 'kemi');
    fig.root.visible = false;
    L.group.add(fig.root);
    const torch = new THREE.PointLight(0xfff0d0, 0, 5, 1.5);   // her torch lights her in the dark
    torch.visible = false;
    torch.position.set(0, 1.5, -0.6);   // held out in front: 0.3 m from her head it washes her face peach and her hair white (Standard specular)
    fig.root.add(torch);
    st.b1Dave = { fig, torch };
    // circuit 4: ceiling lights (tagged 'main': off until setLevelLights('B1', true))
    for (const [x, z] of [[-10, 0], [0, 0], [10, 0], [-3, -9], [10, -9], [-3, 9], [12, 8]]) {
      const pl = new THREE.PointLight(0xeef3ff, 0, 15, 1.6);
      pl.position.set(x, 2.6, z);
      L.group.add(pl);
      L.points.push({ light: pl, on: 8, tag: 'main' });
    }
    L.hemi.onV6 = 1.1;
    for (const sp of def.symbolProps || []) addSymbol(B, L, sp);
  }

  // =========================================================================
  // EXIT: lift car behind L-G, fire landing behind D-009, strobe
  // =========================================================================
  function buildExit(B, L) {
    const def = L.def;
    const lg = def.doors.find((d) => d.id === 'L-G');
    if (lg?.room) {
      const lm = carInterior(B, L, lg.room, dirOf('W'));
      lm.color.setHex(0xfff4e0);
      L.group.add(new THREE.Mesh(card(V(def.bounds.x[1] - 0.01, lg.height + 0.3, lg.at[1]), dirOf('W'), 0.6, 0.2),
        flat(tex(DV.signCanvas(['LIFT'], { bg: '#1d2a3a', fg: '#fff', border: '#9ab', w: 384, h: 128 })), 0.5)));
    }
    const fd = def.doors.find((d) => d.id === 'D-009');
    if (fd) {
      L.group.add(new THREE.Mesh(card(V(def.bounds.x[1] - 0.01, fd.height + 0.3, fd.at[1]), dirOf('W'), 0.5, 0.19),
        new THREE.MeshBasicMaterial({ map: tex(DV.exitSignCanvas()), toneMapped: false })));
    }
    if (fd?.room) {
      const r = fd.room, cz = (r.z[0] + r.z[1]) / 2;
      // the top of the flight you came up: a rail round the stair hole at the far end
      B.add('dark', hRect(r.x[1] - 0.9, r.x[1] - 0.02, r.z[0] + 0.05, r.z[1] - 0.05, 0.004));
      B.add('props', beamBetween(V(r.x[1] - 0.95, 0.95, r.z[0] + 0.05), V(r.x[1] - 0.95, 0.95, r.z[1] - 0.05), 0.04, 0x2c7a3a));
      for (const zz of [r.z[0] + 0.08, cz, r.z[1] - 0.08]) B.add('props', box(0.04, 0.95, 0.04, r.x[1] - 0.95, 0.475, zz, 0x2c7a3a));
      addBell(B, L, V(def.bounds.x[1] - 0.03, 2.55, fd.at[1] + 0.85), dirOf('W'));
    }
  }

  // =========================================================================
  // Talking-camera FX (per level): glow + light (moved to the talking cam), floor patches
  // =========================================================================
  function buildTalkFx(L) {
    const glow = sprite(glowTex, 0xff2a18, 0.9, 0);
    const light = new THREE.PointLight(0xff3020, 0, 4.5, 1.5);
    L.group.add(glow, light);
    const patches = {};
    for (const c of L.def.cameras || []) {
      if (!c.live || !c.linkable || !c.zone) continue;
      const geo = patchGeometry(c);
      if (!geo) continue;
      const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
      const m = new THREE.Mesh(geo, mat);
      m.visible = false;
      m.renderOrder = 3;
      L.group.add(m);
      patches[c.id] = m;
    }
    L.talkFx = { glow, light, patches };
  }

  /** The camera's link zone as 0.5 m floor cells (cameraSees with all doors shut). */
  function patchGeometry(c) {
    const CELL = 0.5, [cx, , cz] = c.position, reach = c.zone.reach;
    const lx = c.lookAt[0] - cx, lz = c.lookAt[2] - cz, ln = Math.hypot(lx, lz) || 1;
    const cosA = Math.cos((c.zone.halfAngle * Math.PI) / 180);
    const cells = new Map();
    for (let x = Math.floor((cx - reach) / CELL) * CELL; x <= cx + reach; x += CELL) {
      for (let z = Math.floor((cz - reach) / CELL) * CELL; z <= cz + reach; z += CELL) {
        const px = x + CELL / 2, pz = z + CELL / 2, dx = px - cx, dz = pz - cz, d = Math.hypot(dx, dz);
        if (d > reach || d < 0.3 || (dx * lx + dz * lz) / (d * ln) < cosA) continue;
        if (!cameraSees(c.id, px, pz)) continue;
        cells.set(`${Math.round(x / CELL)},${Math.round(z / CELL)}`, { x, z, d });
      }
    }
    if (!cells.size) return null;
    const pos = [], col = [], idx = [];
    for (const [k, e] of cells) {
      const [i, j] = k.split(',').map(Number);
      const edge = ['-1,0', '1,0', '0,-1', '0,1'].some((o) => { const [a, b] = o.split(',').map(Number); return !cells.has(`${i + a},${j + b}`); });
      const k0 = (edge ? 0.45 : 1) * (1 - 0.45 * (e.d / reach));
      const b = pos.length / 3;
      pos.push(e.x + 0.03, 0.012, e.z + 0.03, e.x + CELL - 0.03, 0.012, e.z + 0.03, e.x + CELL - 0.03, 0.012, e.z + CELL - 0.03, e.x + 0.03, 0.012, e.z + CELL - 0.03);
      for (let q = 0; q < 4; q++) col.push(k0, k0 * 0.08, k0 * 0.05);
      idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    return g;
  }

  /** Per frame (current level only): LEDs of all cams on it, talk glow/light/patch, strobes, lift. */
  function update(L, camsOnLevel, t) {
    const hz = TIMING.LED_BLINK_HZ || 4;
    const fx = L.talkFx;
    let talker = null;
    for (const c of camsOnLevel) {
      if (!c.led) continue;
      let op, sc = 1;
      if (c.talking) {
        const on = (t * hz) % 1 < 0.5;
        op = on ? 1 : 0.25; sc = on ? 2.0 : 1.1;
        if (!talker) talker = c;
      } else if (c.linked || c.seeing) { op = 1; sc = 1.7; }          // sees you: solid and bright
      else if (c.near) { op = 0.75 + 0.25 * Math.sin((t + c.phase) * 3); sc = 1.4; }   // nearby: glowing
      else op = ((t + c.phase) % 1.6) < 0.18 ? 1 : 0.4;
      c.led.material.opacity = op;
      c.led.scale.setScalar(c.base * sc);
      if (c.halo) {   // big halo: seeing you = steady, nearby = slow pulse, talking = the talk glow does it
        const h = c.talking ? 0 : (c.linked || c.seeing) ? 0.9 : c.near ? 0.6 + 0.25 * Math.sin((t + c.phase) * 3.2) : 0;
        c.halo.material.opacity = h;
        c.halo.visible = h > 0.01;
        c.halo.scale.setScalar((c.linked || c.seeing) ? 1.6 : 1.4);   // seen from 20+ m away, so keep it big
      }
    }
    if (fx) {
      const on = talker && (t * hz) % 1 < 0.5;
      if (talker) { fx.glow.position.copy(talker.led.position); fx.light.position.copy(talker.led.position); }
      fx.glow.material.opacity = talker ? (on ? 0.95 : 0.25) : 0;
      fx.glow.scale.setScalar(on ? 1.1 : 0.7);
      fx.light.intensity = talker ? (on ? 4 : 0.8) : 0;
      const anyLinked = camsOnLevel.some((c) => c.linked);   // any camera sees you -> no patch
      for (const [id, m] of Object.entries(fx.patches)) {
        const show = !!talker && talker.id === id && !anyLinked;
        m.visible = show;
        if (show) m.material.opacity = 0.32 + 0.22 * Math.sin(t * Math.PI * 2 * 0.8);
      }
    }
    if (L.id === 'B2' && st.stairLight) {   // the fire stair bulkhead: lit while D-208 is (being) opened
      const on = (gates['D-208']?.value || 0) > 0.01;
      if (st.stairLight.light.visible !== on) { st.stairLight.light.visible = on; st.stairLight.light.intensity = on ? st.stairLight.on : 0; }
    }
    for (const s of st.strobes) {
      if (s.level !== L.id) continue;
      const on = st.alarm && (t * 3) % 1 < 0.35;
      s.sp.material.opacity = on ? 1 : 0;
      s.light.visible = st.alarm;
      s.light.intensity = on ? 14 : 0;
    }
    if (L.id === 'B2' && st.indCanvas) {
      const g = gates['LIFT-B2'];
      const txt = !st.liftPower ? '--' : (g && g.value > 0.01 ? 'B2' : 'G');
      if (txt !== st.indText) { st.indText = txt; DV.drawLiftIndicator(st.indCanvas, txt, st.liftPower); st.indTex.needsUpdate = true; }
    }
  }

  const api = {
    setLiftPower(on) {
      st.liftPower = !!on;
      if (st.panelLed) st.panelLed.color.setHex(on ? 0xffb020 : 0x2a0a06);
      if (st.carLight) st.carLight.color.setHex(on ? 0xfff4e0 : 0x222222);
    },
    get liftPower() { return st.liftPower; },
    // the lift's landing door fault: the amber service light (spanner) above the call panel
    setLiftFault(on) {
      st.liftFault = !!on;
      if (st.serviceIcon) st.serviceIcon.color.setHex(on ? 0xffffff : 0x3a3a3a);
    },
    showDaveSlip(on) { if (st.slip) st.slip.visible = !!on; },
    hideKeyRing() { if (st.ring) st.ring.visible = false; },
    unchainFireDoor() { if (st.fireChain) st.fireChain.visible = false; },
    showKeyRing() { if (st.ring) st.ring.visible = true; },
    alarmStrobe(on) { st.alarm = !!on; },
    get alarm() { return st.alarm; },
    showB1Dave(at, yaw) {
      const d = st.b1Dave;
      if (!d) return;
      d.fig.root.position.set(at[0], 0, at[1]);
      d.fig.root.rotation.y = yaw ?? 0;
      d.fig.pose(0, 0, 0);
      d.fig.root.visible = true;
      d.torch.visible = true;
      d.torch.intensity = 2;
    },
    hideB1Dave() { const d = st.b1Dave; if (d) { d.fig.root.visible = false; d.torch.intensity = 0; d.torch.visible = false; } },
    get b1DaveVisible() { return !!st.b1Dave?.fig.root.visible; },
    closeUpCanvas: (id) => canv[id] || null,
    objectPositions: {
      breakers: () => toV3(LEVELS.B2.breakerBoard.position),
      keyBoard: () => toV3(LEVELS.B2.keyBoard.position),
      keyRing: () => toV3(LEVELS.B2.keyRing.position),
      daveSlip: () => toV3(LEVELS.B1.daveSlip.position),
      liftTag: () => toV3(LEVELS.B2.liftTag.position),
      jobSheet: () => toV3(LEVELS.B2.jobSheet.position),
      liftDoor: () => { const f = LEVELS.B2.lifts[0]; return V(f.at[0], 1.2, f.at[1]); },
      fireDoor: () => { const d = LEVELS.B2.doors.find((x) => x.id === 'D-208'); return V(d.at[0], 1.2, d.at[1]); },
      alarmBell: () => toV3(LEVELS.B2.doors.find((x) => x.id === 'D-208').props.find((p) => p.type === 'alarmBell').at),
    },
    reset() {
      api.setLiftPower(false); api.setLiftFault(false); api.showDaveSlip(false); api.showKeyRing(); api.alarmStrobe(false); api.hideB1Dave();
      if (st.fireChain) st.fireChain.visible = true;   // the chain comes back on a reset
    },
    debug() { return { liftPower: st.liftPower, liftFault: st.liftFault, alarm: st.alarm, slip: !!st.slip?.visible, keyRing: !!st.ring?.visible, b1Dave: api.b1DaveVisible }; },
  };

  return { buildB2, buildB1, buildExit, buildTalkFx, slidingDoor, update, api, CAMERAS };
}
