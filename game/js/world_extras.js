// world_extras.js [world]: the level-specific set pieces world.js places after the shared
// structure: B2 (plate spot, the maintenance notice, the workbench with the plate being
// re-engraved, bikes, props), B1 (emergency lights, dead lift, the stairwell behind D-106 and the
// gap glimpse), EXIT (the street, rain, the leak under the street door), Kemi (the `dave`
// figure) and the night guard. Split out of world.js for size; it shares world.js's
// materials and helpers through `ctx`.

import * as THREE from 'three';
import { LEVELS, pathLength, pointAlong, arcLengthAtZ } from './layout.js';
import * as TX from './textures.js';
import {
  V, dirOf, toV3, quad, rightOf, hRect, vRect, colorize, box, cyl, beamBetween, sprite, beamCone,
  bikeGeometry, propGeometry, gloveGeometry, mergeColored,
} from './world_parts.js';
import { createDaveFigure } from './figures.js';
import * as DV from './world_v6_decals.js';

const WALL_T = 0.3;
const STREET_GAP = 0.035;    // must match world.js (the closed street door's slit)

export function installExtras(ctx) {
  const { M, glowTex, gates, scene, floorTex, rep, atlas, plateTex, noteTex, sign, buildRoom, addCar, registerShadowSpot, surf, quality: QB = {} } = ctx;

  // =========================================================================
  // B2: plate spot, RAMP box and plate, bikes, signs, props
  // =========================================================================
  function buildB2(B, L) {
    const def = L.def;
    // bay numbers on the east wall (above the cars; on the header over the cage for 14-16)
    for (const b of def.bays || []) sign(B, `bay${b.n}`, V(def.bounds.x[1] - 0.005, 2.78, b.z), dirOf('W'), 0.38);
    // the plate spot: clean outline + screw holes, the maintenance notice. No keypad on the wall: the
    // player never types a code; Dave enters it remotely.
    const ps = def.plateSpot, n = dirOf(ps.facing);
    const pp = toV3(ps.position);
    sign(B, 'plateOutline', pp.clone().add(V(0, 0.05, 0)), n, 0.34);
    const R = rightOf(n);
    const nw = 0.3, nh = nw * noteTex.image.height / noteTex.image.width;
    const nc = pp.clone().addScaledVector(R, 0.02).add(V(0, -0.06, 0)).addScaledVector(n, 0.02);
    const noteMesh = new THREE.Mesh(quad(nc.clone().addScaledVector(R, -nw / 2).add(V(0, -nh / 2, 0)), R.clone().multiplyScalar(nw), V(0, nh, 0)),
      new THREE.MeshStandardMaterial({ map: noteTex, roughness: 0.9, emissive: 0xffffff, emissiveMap: noteTex, emissiveIntensity: 0.1 }));
    noteMesh.name = 'daveNote';   // close-up id for the plate notice (PLATE_SIGN_TEXT)
    L.group.add(noteMesh);
    // CCTV sign near CAM2
    const cam2 = def.cameras.find((c) => c.id === 'CAM2');
    if (cam2) sign(B, 'CCTV', V(cam2.position[0] - 1.1, 1.9, def.bounds.z[1] - 0.005), dirOf('N'), 0.4);
    // door props in the garage
    for (const d of def.doors) for (const p of d.props || []) {
      if (p.type === 'mopBucket') propGeometry('mopBucket', p.at).forEach((g) => B.add('props', g));
      if (p.type === 'puddle') {
        const cg = new THREE.CircleGeometry(p.r, 24).rotateX(-Math.PI / 2).scale(1, 1, 0.7).translate(p.at[0], 0.006, p.at[1]);
        B.add('puddle', cg);
      }
      if (p.type === 'bikes') {
        const [za, zb] = p.z, x = parseFloat(String(p.along).split('=')[1]) || 22.7;
        const tints = [0xb02a22, 0x2a4f9a, 0x1c1c1c, 0x9a9ea2];
        const nB = 3, step = (zb - za) / nB;
        for (let i = 0; i < nB; i++) bikeGeometry([x, za + step * (i + 0.5)], V(0, 0, 1), tints[i], 0.08).forEach((g) => B.add('props', g));
        bikeGeometry([x - 0.55, zb - 0.6], V(0.35, 0, 1).normalize(), tints[3], -0.1).forEach((g) => B.add('props', g));
      }
    }
    // the workbench in the bike store ("workshop"): the RAMP plate on a stand, mid re-engraving
    // (old code ground off, new code H7K-4MR cut, NEW CODE tape), an engraving pen, a small grinder.
    // Footprint = layout plateBox (its collider); the old blue BIKE STORE sign leans against a leg.
    const pb = def.plateBox;
    if (pb) {
      const [bx, , bz] = pb.position, [sx, , sz] = pb.size;
      const topY = 0.9, steel = 0x4a4f55, wood = 0x8a6a42;
      B.add('props', box(sx, 0.04, sz, bx, topY - 0.02, bz, wood));                       // top
      for (const ox of [-1, 1]) for (const oz of [-1, 1]) B.add('props', box(0.04, topY - 0.04, 0.04, bx + ox * (sx / 2 - 0.03), (topY - 0.04) / 2, bz + oz * (sz / 2 - 0.03), steel));
      B.add('props', box(sx - 0.06, 0.02, sz - 0.06, bx, 0.22, bz, steel));                // lower shelf
      B.add('props', box(0.12, 0.08, 0.1, bx + 0.12, 0.27, bz + 0.1, 0x2a5aa8));          // grinder case on the shelf
      B.add('props', box(0.2, 0.04, 0.06, bx + 0.08, topY + 0.02, bz + 0.17, 0x2f6fc0), cyl(0.035, 0.03, bx - 0.04, topY + 0.02, bz + 0.17, 0x9a9ea2, { axis: 'x' }));  // grinder
      B.add('props', cyl(0.007, 0.14, bx - 0.1, topY + 0.01, bz - 0.17, 0x1a1a1a, { axis: 'z' }));   // engraving pen
      B.add('props', cyl(0.009, 0.03, bx - 0.1, topY + 0.01, bz - 0.09, 0xc9a640, { axis: 'z' }));
      B.add('props', box(0.08, 0.005, 0.06, bx + 0.2, topY + 0.003, bz - 0.15, 0xd9d3a8));            // tape roll-off
      for (let i = 0; i < 9; i++) B.add('props', box(0.01, 0.003, 0.006, bx - 0.15 + ((i * 37) % 23) / 60, topY + 0.002, bz - 0.05 + ((i * 53) % 17) / 70, 0xdadcd8));   // swarf
      // the old bike-store sign, leaning against the bench's back legs
      const sw = 0.5, shh = sw / atlas.aspect('BIKESTORE');
      const sgn = new THREE.Mesh(quad(V(0, 0, -sw / 2), V(0, 0, sw), V(0, shh, 0), atlas.uv('BIKESTORE')), M.signs);
      sgn.position.set(bx + sx / 2 + 0.02, 0.02, bz + 0.05);
      sgn.rotation.z = -0.25;
      L.group.add(sgn);
      // the plate on a stand, tilted back, facing into the store (east), away from the cage front,
      // so it can't be read through the mesh from outside without opening the door.
      const pw = 0.44, ph = pw * 670 / 1024;
      const plateMat = new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.4, metalness: 0.15, emissive: 0xffffff, emissiveMap: plateTex, emissiveIntensity: 0.2 });
      const pg = new THREE.Group();
      pg.position.set(bx + 0.04, topY + 0.01, bz);
      pg.rotation.set(0, Math.PI / 2, 0);
      const tilt = new THREE.Group();
      tilt.rotation.x = -0.42;
      pg.add(tilt);
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph).translate(0, ph / 2, 0), plateMat);
      plate.name = 'plate';
      tilt.add(plate);
      tilt.add(new THREE.Mesh(colorize(new THREE.BoxGeometry(pw + 0.012, ph + 0.012, 0.01).translate(0, ph / 2, -0.007), 0x3a3c3e), M.props));
      pg.add(new THREE.Mesh(colorize(new THREE.BoxGeometry(0.3, 0.03, 0.12).translate(0, 0.015, 0.06), steel), M.props));   // stand foot
      L.group.add(pg);
    }
  }

  // =========================================================================
  // B1: emergency lights, EXIT sign glow, dead lift, stairwell interior + the gap glimpse
  // =========================================================================
  function buildB1(B, L) {
    const def = L.def, H = def.ceilingY;
    if (def.patrol) buildGuard(L, { level: 'B1', def: { ...def.patrol }, always: true });   // guard-on-CCTV beat: world.patrol
    for (const [x, z] of def.lights.emergency) {
      B.add('props', box(0.42, 0.12, 0.16, x, H - 0.1, z, 0xd6d3c8));
      for (const s of [-1, 1]) B.add('glow', box(0.1, 0.07, 0.08, x + s * 0.14, H - 0.19, z, 0xffd9a0));
      const g = sprite(glowTex, 0xffc78a, 0.9, 0.55);
      g.position.set(x, H - 0.22, z);
      L.group.add(g);
    }
    sign(B, 'LEVEL-B1', V(def.bounds.x[1] - 0.005, 2.0, -1.2), dirOf('W'), 0.5);
    // dead lift
    if (def.elevator) {
      const ev = def.elevator, en = dirOf(ev.facing), ER = rightOf(en);
      const ec = V(ev.at[0], 0, ev.at[1]).addScaledVector(en, 0.01);
      L.group.add(new THREE.Mesh(quad(ec.clone().addScaledVector(ER, -0.8), ER.clone().multiplyScalar(1.6), V(0, 2.6, 0)),
        new THREE.MeshStandardMaterial({ map: TX.elevatorTexture({ level: 'B1' }), roughness: 0.5, metalness: 0.2 })));
    }
    // gate motor box (left of the gate)
    const gt = def.shutters.find((s) => s.id === 'G-B1');
    if (gt) B.add('props', box(0.5, 0.4, 0.3, gt.at[0] - gt.width / 2 - 0.6, 2.4, def.bounds.z[1] - 0.15, 0x4a4f54));
    // The stairwell behind D-106: painted concrete walls, a flight straight up from the door (8 risers, yellow nosings, rails)
    // to a half landing, the next flight turning right up the back wall and out through a hole in the
    // ceiling (the shaft walls run on up). Lit by a bulkhead over the landing once the door is opened
    // (dark while it is only cracked: the torch glimpse needs the dark). CAM8 keeps its open corner (west).
    const blk = def.blocks.find((b) => b.id === 'stairwell'), sd = def.doors.find((d) => d.id === 'D-106');
    if (blk && sd) buildStairwell(B, L, blk, sd);
    // Glimpse: a torch beam sweeping inside the stairwell (short spot + a visible cone kept inside
    // the block) and a gloved hand on the door's free edge; the crack itself glows as the beam
    // crosses it (an additive card just behind the leaf, so it only shows through the gap).
    const gp = def.stairGap;
    const torchPos = toV3(gp.torch);
    const spot = new THREE.SpotLight(0xfff0d0, 0, 2.6, 0.45, 0.5, 1.2);
    spot.visible = false;     // only in the light count while the glimpse runs (showGlimpse)
    spot.position.copy(torchPos);
    L.group.add(spot, spot.target);
    const CONE_LEN = 3.2;
    const cone = beamCone(CONE_LEN, 0.55, 0.09);
    cone.position.copy(torchPos);
    cone.visible = false;
    L.group.add(cone);
    const leakMat = new THREE.MeshBasicMaterial({ color: 0xffe2b0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
    const leak = new THREE.Mesh(quad(V(sd.at[0] - sd.width / 2, 0.05, sd.at[1] - 0.3), V(sd.width, 0, 0), V(0, sd.height - 0.1, 0)), leakMat);
    L.group.add(leak);
    // light spilling through the crack onto the floor outside: a fan from the gap, fading out
    const gx = sd.at[0] + sd.width / 2 - 0.04, gz = sd.at[1];
    const spill = new THREE.BufferGeometry();
    spill.setAttribute('position', new THREE.Float32BufferAttribute([
      gx - 0.02, 0.012, gz, gx + 0.03, 0.012, gz, gx + 0.95, 0.012, gz + 1.6, gx + 0.1, 0.012, gz + 1.7], 3));   // leans east: the torch sits west of the gap
    spill.setAttribute('color', new THREE.Float32BufferAttribute([1, 0.9, 0.72, 1, 0.9, 0.72, 0, 0, 0, 0, 0, 0], 3));
    spill.setIndex([0, 2, 1, 0, 3, 2]);
    const spillMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    L.group.add(new THREE.Mesh(spill, spillMat));
    const gloveMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, emissive: 0x2e2a22, emissiveIntensity: 1 });
    const hand = new THREE.Mesh(mergeColored(gloveGeometry()), gloveMat);
    hand.scale.setScalar(1.4);
    const gd = gates['D-106'];
    if (gd) {
      const pv = gd.pivots[0];
      hand.position.set(pv.leafW, 1.32, 0);     // above the handle, where a hand holds a door
      hand.rotation.x = Math.PI;      // glove +z (inside) -> the leaf's inside face
      pv.pivot.add(hand);
    }
    hand.visible = false;
    L.glimpse = { on: false, spot, cone, leakMat, spillMat, hand, t: 0 };
    const tgt = V(), gapX = sd.at[0] + sd.width / 2 - 0.05;
    L.tick.push((dt) => {
      const G = L.glimpse;
      if (!G.on) return;
      G.t += dt;
      // sweep across the inside of the door and the foot of the stairs; flares at the crack
      const sw = Math.sin(G.t * 2.3) * 0.85 + Math.sin(G.t * 5.9) * 0.12;
      tgt.set(sd.at[0] + sw * 1.2, 0.8 + Math.sin(G.t * 1.6) * 0.45, sd.at[1] - 0.35);
      spot.target.position.copy(tgt);
      spot.target.updateMatrixWorld();
      spot.intensity = 9;
      const d = tgt.clone().sub(torchPos);
      cone.quaternion.setFromUnitVectors(V(0, -1, 0), d.clone().normalize());
      cone.scale.set(1, (d.length() * 0.95) / CONE_LEN, 1);
      const onGap = Math.max(0, 1 - Math.abs(tgt.x - gapX) / 0.7);
      const fl = 0.85 + 0.15 * Math.sin(G.t * 31);
      leakMat.opacity = 0.45 + 0.55 * onGap * fl;
      spillMat.opacity = (0.12 + 0.5 * onGap) * fl;
    });
  }

  // =========================================================================
  // EXIT: the street beyond S-001 (wet road, streetlight, rain), the leak under the door, Dave
  // =========================================================================
  function buildExit(B, L) {
    const def = L.def;
    const z1 = def.bounds.z[1];
    for (const x of [-4.6, 4.6]) sign(B, 'WAYOUT', V(x, 2.3, z1 - 0.005), dirOf('N'), 0.9);
    // the leak under the closed street door: floor glow, bright slit, a low orange light
    const leakMat = new THREE.MeshBasicMaterial({ map: TX.falloffTexture(), color: 0xff8a2a, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const leak = new THREE.Mesh(quad(V(-3, 0.008, z1 - 0.02), V(6, 0, 0), V(0, 0, -1.3)), leakMat);
    leak.renderOrder = 2;
    L.group.add(leak);
    const slit = new THREE.Mesh(quad(V(3, 0, z1 + 0.04), V(-6, 0, 0), V(0, STREET_GAP, 0)), new THREE.MeshBasicMaterial({ color: 0xffb060, toneMapped: false }));
    L.group.add(slit);
    const leakLight = new THREE.PointLight(0xff8a35, 2.2, 6, 1.8);
    leakLight.position.set(0, 0.4, z1 - 0.6);
    L.group.add(leakLight);

    // ---- the street (z > 18): pavement 18-22, road 22-31, far pavement, a facade at 34.5 ----
    const side = new THREE.MeshStandardMaterial({ map: rep(floorTex, 20, 1), roughness: 0.6, color: 0x8a8a8a });
    const roadMat = new THREE.MeshStandardMaterial({ map: rep(TX.asphaltTexture({ size: Math.round(1024 * Math.min(QB.texScale || 1, 2)) }), 10, 1.2), roughnessMap: rep(TX.puddleRoughness({}), 10, 1.2), roughness: 1, metalness: 0.1 });
    for (const g of [hRect(-40, 40, z1, 22, 0, true, 4), hRect(-40, 40, 31, 34.5, 0, true, 4)]) {
      const pm = new THREE.Mesh(g, side);
      pm.receiveShadow = true;
      L.group.add(pm);
    }
    const road = new THREE.Mesh(quad(V(-40, -0.12, 31), V(80, 0, 0), V(0, 0, -9)), roadMat);
    road.receiveShadow = true;
    L.group.add(road);
    B.add('props', box(80, 0.14, 0.2, 0, -0.05, 22.05, 0x77756f));
    B.add('props', box(80, 0.14, 0.2, 0, -0.05, 30.95, 0x77756f));
    for (let x = -38; x < 40; x += 6) B.add('props', colorize(hRect(x, x + 3, 26.42, 26.58, -0.115), 0xbdb8a8));
    const fac = TX.facadeTextures({});
    const facMat = new THREE.MeshStandardMaterial({ map: fac.map, emissiveMap: fac.emissive, emissive: 0xffffff, roughness: 0.9 });
    facMat.color.setScalar(2.5);
    L.group.add(new THREE.Mesh(quad(V(20, 0, 34.5), V(-40, 0, 0), V(0, 14, 0)), facMat));
    for (const x of [-20, 60]) B.add('props', colorize(quad(V(x, 0, 34.6), V(-40, 0, 0), V(0, 20, 0)), 0x15130f));
    // the outside face of the garage front, around the door (seen when you step out and turn)
    B.add('props', colorize(quad(V(-40, 0, z1 + WALL_T), V(37, 0, 0), V(0, 8, 0)), 0x34322e));
    B.add('props', colorize(quad(V(3, 0, z1 + WALL_T), V(37, 0, 0), V(0, 8, 0)), 0x34322e));
    B.add('props', colorize(quad(V(-3, 2.8, z1 + WALL_T), V(6, 0, 0), V(0, 5.2, 0)), 0x34322e));
    L.group.add(new THREE.Mesh(quad(V(120, -5, 75), V(-240, 0, 0), V(0, 70, 0)), new THREE.MeshBasicMaterial({ map: TX.skyTexture(), fog: false, side: THREE.DoubleSide })));
    const wash = new THREE.SpotLight(0x8a9ac0, 90, 40, 1.0, 1.0, 1.3);
    wash.position.set(0, 1.5, 24);
    wash.target.position.set(0, 7, 34.5);
    L.group.add(wash, wash.target);
    // streetlights: sodium orange, streaky wet reflections
    const streak = TX.falloffTexture({ streak: true });
    const sl = def.street.streetlight;
    const lamps = [{ x: sl[0], z: sl[2], hx: sl[0] - 1.0, hz: sl[2] + 1.4 }, { x: -11, z: 32.6, hx: -11, hz: 31.0 }];
    for (const l of lamps) {
      const top = 6.4;
      B.add('props', cyl(0.09, top, l.x, top / 2, l.z, 0x3a3c3e));
      const head = V(l.hx, top - 0.1, l.hz);
      B.add('props', beamBetween(V(l.x, top - 0.05, l.z), head, 0.08, 0x3a3c3e));
      B.add('props', box(0.34, 0.12, 0.6, head.x, head.y, head.z, 0x2c2e30));
      B.add('glow', box(0.26, 0.03, 0.46, head.x, head.y - 0.075, head.z, 0xffb050));
      const g = sprite(glowTex, 0xffa040, 2.4, 0.8);
      g.position.copy(head).add(V(0, -0.2, 0));
      L.group.add(g);
      const spot = new THREE.SpotLight(0xffa548, 190, 22, 0.6, 0.55, 1.7);
      spot.position.copy(head).add(V(0, -0.15, 0));
      spot.target.position.set(head.x, 0, head.z);
      L.group.add(spot, spot.target);
      if (l === lamps[0]) {           // High: the street's one shadow (the guard and the door frame on the pavement)
        spot.shadow.bias = -0.0008; spot.shadow.normalBias = 0.03;
        spot.shadow.camera.near = 0.5; spot.shadow.camera.far = 14;
        registerShadowSpot?.(L, spot);
      }
      const zf = Math.min(head.z, 30.9), slen = zf - 22.2;
      if (slen > 0.5) {
        const sm = new THREE.MeshBasicMaterial({ map: streak, color: 0xff9a40, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
        L.group.add(new THREE.Mesh(quad(V(head.x - 0.6, -0.112, zf), V(1.2, 0, 0), V(0, 0, -slen)), sm));
      }
    }
    addCar(B, { at: [-7, 29.4], yaw: Math.PI / 2, tint: 0x2e3238, model: 'saloon' }, -0.12);
    // rain: CPU-updated streaks over the street (cheap: ~1000 vertices)
    const N = 520, rp = new Float32Array(N * 6), rr = TX.rng(71);
    const drops = Array.from({ length: N }, () => ({ x: -9 + rr() * 18, z: z1 + 0.3 + rr() * 14, y: rr() * 7, v: 8 + rr() * 3 }));
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    const rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0x9aa8b8, transparent: true, opacity: 0.32, fog: false, toneMapped: false }));
    rain.frustumCulled = false;
    L.group.add(rain);
    L.tick.push((dt) => {
      const sh = gates['S-001'];
      const f = sh ? sh.value : 0;
      leakMat.opacity = 0.85 * (1 - f);
      slit.visible = f < 0.02;
      leakLight.intensity = 2.2 * (1 - f) + 4.0 * f;
      for (let i = 0; i < N; i++) {
        const d = drops[i];
        d.y -= d.v * Math.min(dt, 0.05);
        if (d.y < 0) d.y += 7;
        rp[i * 6] = d.x; rp[i * 6 + 1] = d.y; rp[i * 6 + 2] = d.z;
        rp[i * 6 + 3] = d.x + 0.02; rp[i * 6 + 4] = d.y + 0.38; rp[i * 6 + 5] = d.z;
      }
      rg.attributes.position.needsUpdate = true;
    });
    buildDave(L);
    buildGuard(L);
  }

  // ---- Kemi (the `dave` run API): placed by arc length along LEVELS.EXIT.dave.path ----
  // No light of her own (the hall is lit); torch off, tool bag in hand.
  function buildDave(L) {
    const dv = L.def.dave;
    const fig = createDaveFigure(M.props, 'kemi');
    fig.root.visible = false;
    L.group.add(fig.root);
    const path = dv.path, length = pathLength(path), exitS = arcLengthAtZ(path, dv.exitLineZ);
    const st = { s: 0, lastS: 0, est: 0, phase: 0, heading: Math.PI, visible: false, look: null, override: null, idle: 0 };
    let viewer = null;
    const tmp = V(), tmp2 = V();
    const place = () => {
      const p = pointAlong(path, st.s);
      fig.root.position.set(p.x, 0, p.z);
      return p;
    };
    L.tick.push((dt) => {
      if (!st.visible || !(dt > 0)) return;
      const raw = (st.s - st.lastS) / dt;
      st.lastS = st.s;
      st.est += (raw - st.est) * (1 - Math.exp(-8 * dt));
      const spd = st.override != null ? st.override : Math.max(0, st.est);
      const amp = Math.min(1, spd / 4.2);
      st.phase += dt * (spd / 2.5) * Math.PI * 2 + dt * 1.5 * (1 - amp);
      fig.pose(st.phase, amp, 0.22 * amp);
      const p = place();
      // facing: along the path while moving; turn to the player (or `look`) when waiting
      let want = p.heading;
      st.idle = spd < 0.25 ? st.idle + dt : 0;
      if (st.idle > 0.3) {
        if (!viewer) scene.traverse((o) => { if (!viewer && o.isPerspectiveCamera) viewer = o; });
        const t = st.look || (viewer && viewer.getWorldPosition(tmp2));
        if (t) want = Math.atan2(-(t.x - p.x), -(t.z - p.z));
        if (spd < 0.25) fig.body.position.y = Math.sin(st.phase * 2) * 0.008;   // breathing
      }
      let dh = ((want - st.heading + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
      st.heading += dh * (1 - Math.exp(-(spd > 0.25 ? 14 : 5) * dt));
      fig.root.rotation.y = st.heading;
    });
    L.dave = {
      get visible() { return st.visible; },
      length, exitS,
      show() {
        st.visible = true;
        fig.root.visible = true;
        const p = place();
        st.heading = p.heading;
        st.lastS = st.s;
        fig.root.rotation.y = st.heading;
      },
      hide() { st.visible = false; fig.root.visible = false; },
      setProgress(s) {
        st.s = Math.max(0, Math.min(length, Number(s) || 0));
        if (!st.visible) { st.lastS = st.s; place(); }
      },
      get progress() { return st.s; },
      position() { const p = pointAlong(path, st.s); return { x: p.x, y: 0, z: p.z }; },
      get speed() { return st.override != null ? st.override : Math.max(0, st.est); },
      set speed(v) { st.override = v == null ? null : Math.max(0, Number(v) || 0); },
      lookAt(p) { st.look = p ? V(p.x ?? p[0], 0, p.z ?? p[2] ?? p[1]) : null; },
      reset() { this.hide(); st.s = st.lastS = st.est = 0; st.override = null; st.look = null; },
    };
  }

  // ---- the night guard (EXIT). On site, on rounds, unaware all game. No light of his own
  // (light budget): his torch is a faint additive beam. Walks with walkTo(); when standing he turns
  // to face the player (or lookAt) and lowers the torch.
  // The same guard figure walks B1 for the "guard on CCTV" beat (story/beats.js, LEVELS.B1.patrol), seen only
  // on Dave's desk feed while the player is on B2: opts.level 'B1', opts.always (its walk ticks whatever level is shown).
  function buildGuard(L, opts = {}) {
    const lvl = opts.level || 'EXIT';
    const ng = opts.def || LEVELS.EXIT.nightGuard || { start: [2.6, 23], stop: [1.2, 16.4], walkSpeed: 1.3 };
    if (!ng.start && ng.path) ng.start = ng.path[0];
    const fig = createDaveFigure(M.props, 'guard');
    fig.root.visible = false;
    L.group.add(fig.root);
    const beam = beamCone(3.2, 0.6, 0.03);   // axis -Y = the torch's axis
    fig.tip.add(beam);
    const st = { x: ng.start[0], z: ng.start[1], heading: ng.yaw ?? 0, visible: false, target: null, speed: ng.walkSpeed || 1.3,
      phase: 0, look: null, done: [], timer: null, t: 0 };
    let viewer = null;
    const tmp = V();
    const finish = () => {
      st.target = null;
      clearTimeout(st.timer); st.timer = null;
      const d = st.done; st.done = [];
      d.forEach((r) => r());
    };
    (opts.always ? (L.anyTick ||= []) : L.tick).push((dt) => {
      if (!st.visible || !(dt > 0)) return;
      st.t += dt;
      let moving = false, want = st.heading;
      if (st.target) {
        const dx = st.target[0] - st.x, dz = st.target[1] - st.z, d = Math.hypot(dx, dz);
        const step = st.speed * Math.min(dt, 0.1);
        if (d <= step || d < 0.02) { st.x = st.target[0]; st.z = st.target[1]; finish(); }
        else { st.x += (dx / d) * step; st.z += (dz / d) * step; moving = true; want = Math.atan2(-dx, -dz); }
      }
      if (!moving) {
        if (!viewer) scene.traverse((o) => { if (!viewer && o.isPerspectiveCamera) viewer = o; });
        const t = st.look || (viewer && viewer.getWorldPosition(tmp));
        if (t) want = Math.atan2(-(t.x - st.x), -(t.z - st.z));
      }
      const amp = moving ? Math.min(0.45, st.speed / 3) : 0;
      st.phase += dt * (moving ? (st.speed / 1.4) * Math.PI * 2 : 1.2);
      fig.torchUp = moving;          // torch forward while walking, lowered when he talks to you
      fig.pose(st.phase, amp, 0);
      if (!moving) fig.body.position.y = Math.sin(st.t * 1.6) * 0.006;
      const dh = ((want - st.heading + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
      st.heading += dh * (1 - Math.exp(-(moving ? 10 : 4) * dt));
      fig.root.position.set(st.x, 0, st.z);
      fig.root.rotation.y = st.heading;
      beam.visible = moving;
    });
    const api = L.guard = {
      get visible() { return st.visible; },
      showAt(levelId, at, yaw) {
        if (levelId && levelId !== lvl) { console.warn(`[world] this guard is ${lvl}-only`); return; }
        const p = at || ng.start;
        st.x = p[0]; st.z = p[1];
        if (yaw != null) st.heading = yaw;
        st.visible = true;
        fig.root.visible = true;
        fig.root.position.set(st.x, 0, st.z);
        fig.root.rotation.y = st.heading;
      },
      /** Walk in a straight line to [x, z] (m/s); resolves on arrival (timer fallback). */
      walkTo(at, speed) {
        if (!at) return Promise.resolve();
        if (!st.visible) api.showAt(lvl, null, ng.yaw);
        if (st.target) finish();
        st.target = [at[0], at[1]];
        st.speed = Math.max(0.2, Number(speed) || ng.walkSpeed || 1.3);
        const ms = (Math.hypot(at[0] - st.x, at[1] - st.z) / st.speed) * 1000 + 2500;
        return new Promise((resolve) => {
          st.done.push(resolve);
          st.timer = setTimeout(() => { if (st.target) { st.x = st.target[0]; st.z = st.target[1]; } finish(); }, ms);
        });
      },
      stop() { finish(); },
      position() { return { x: st.x, y: 0, z: st.z }; },
      /** Face a point ([x, z] or {x, z}); null = face the player. */
      lookAt(p) { st.look = p ? V(p.x ?? p[0], 0, p.z ?? p[2] ?? p[1]) : null; },
      turnTo(yaw) { st.look = V(st.x - Math.sin(yaw), 0, st.z - Math.cos(yaw)); },
      hide() { finish(); st.visible = false; fig.root.visible = false; },
      reset() { api.hide(); st.x = ng.start[0]; st.z = ng.start[1]; st.heading = ng.yaw ?? 0; st.look = null; },
      debug() { return { visible: st.visible, x: +st.x.toFixed(2), z: +st.z.toFixed(2), walking: !!st.target }; },
    };
  }

  // ---- B1: the stairwell behind D-106 (render only: the block stays one solid collider) ----
  function buildStairwell(B, L, blk, sd) {
    const H = L.def.ceilingY, HS = 6.0;
    const x0 = blk.x[0] + 0.2, x1 = blk.x[1] - 0.2, z0 = blk.z[0] + 0.2, z1 = blk.z[1] - 0.2;   // inner faces
    const da = sd.at[0] - sd.width / 2, db = sd.at[0] + sd.width / 2;
    const S = dirOf('S'), Nn = dirOf('N'), E = dirOf('E'), W = dirOf('W');
    const RISE = 0.17, GO = 0.27, N1 = 8, N2 = 8;
    const fx0 = sd.at[0] - 1.0, fx1 = sd.at[0] + 0.3;                // flight 1 (a little left of the door line)
    const foot = z1 - 0.8;                                          // first riser
    const LZ = foot - (N1 - 1) * GO, LH = N1 * RISE;                // half landing front edge / height
    const f2z = z0 + 1.2, f2x = fx1 + 0.2;                          // flight 2 along the back wall, rising east
    const hole = { x: [fx1 + 0.1, x1], z: [z0, f2z + 0.1] };
    // walls (inward), door side with its opening; floor; the shaft above the hole
    B.add('room', vRect(Nn, z1, x0, da, 0, H, 2, 2));
    B.add('room', vRect(Nn, z1, db, x1, 0, H, 2, 2));
    B.add('room', vRect(Nn, z1, da, db, sd.height, H, 2, 2));
    B.add('room', vRect(S, z0, x0, x1, 0, H, 2, 2));
    B.add('room', vRect(E, x0, z0, z1, 0, H, 2, 2));
    B.add('room', vRect(W, x1, z0, z1, 0, H, 2, 2));
    B.add('roomFloor', hRect(x0, x1, z0, z1, 0.002, true, 2));
    B.add('room', vRect(S, z0, hole.x[0], hole.x[1], H, HS, 2, 2));
    B.add('room', vRect(W, x1, hole.z[0], hole.z[1], H, HS, 2, 2));
    B.add('room', vRect(E, hole.x[0], hole.z[0], hole.z[1], H, HS, 2, 2));
    B.add('room', vRect(Nn, hole.z[1], hole.x[0], hole.x[1], H, HS, 2, 2));
    B.add('roomDark', hRect(hole.x[0], hole.x[1], hole.z[0], hole.z[1], HS, false, 2));
    (L.ceilHoles ||= []).push(hole);
    // flight 1 (north), the half landing, flight 2 (east, up through the hole)
    const STEP = 0x8a8780, NOSE = 0xd8b42a, cx = (fx0 + fx1) / 2, w = fx1 - fx0;
    for (let i = 0; i < N1 - 1; i++) {
      const h = RISE * (i + 1), z = foot - i * GO;
      B.add('props', box(w, h, GO, cx, h / 2, z - GO / 2, STEP));
      B.add('props', box(w, 0.02, 0.05, cx, h + 0.006, z - 0.025, NOSE));
    }
    B.add('props', box(x1 - fx0, LH, LZ - z0, (fx0 + x1) / 2, LH / 2, (z0 + LZ) / 2, STEP));
    B.add('props', box(w, 0.02, 0.05, cx, LH + 0.006, LZ - 0.025, NOSE));
    for (let j = 0; j < N2; j++) {
      const h = LH + RISE * (j + 1), x = f2x + j * GO;
      if (x + GO > x1 + 1e-6) break;
      B.add('props', box(GO, h, f2z - z0, x + GO / 2, h / 2, (z0 + f2z) / 2, STEP));
      B.add('props', box(0.05, 0.02, f2z - z0, x + 0.025, h + 0.006, (z0 + f2z) / 2, NOSE));
    }
    // rails (green) 0.9 m over the pitch line, posts; the landing's open edges
    const RAIL = 0x2c7a3a, rail = (pts) => { for (let k = 1; k < pts.length; k++) B.add('props', beamBetween(V(...pts[k - 1]), V(...pts[k]), 0.045, RAIL)); };
    const pitch = (s) => RISE + 0.9 + (s * RISE) / GO;
    for (const x of [fx0 + 0.05, fx1 - 0.05]) {
      rail([[x, pitch(0), foot + 0.25], [x, pitch(0), foot], [x, pitch(foot - LZ), LZ]]);
      for (const z of [foot, (foot + LZ) / 2, LZ]) {
        const y = RISE * Math.max(1, Math.round((foot - z) / GO));
        B.add('props', box(0.04, pitch(foot - z) - y, 0.04, x, (pitch(foot - z) + y) / 2, z, RAIL));
      }
    }
    rail([[fx1 - 0.05, LH + 0.9, LZ], [x1 - 0.05, LH + 0.9, LZ]]);
    rail([[fx0 + 0.05, LH + 0.9, LZ], [fx0 + 0.05, LH + 0.9, z0 + 0.05]]);
    for (const [x, z] of [[(fx1 + x1) / 2, LZ], [x1 - 0.06, LZ], [fx0 + 0.05, (LZ + z0) / 2], [fx0 + 0.05, z0 + 0.06]]) B.add('props', box(0.04, 0.9, 0.04, x, LH + 0.45, z, RAIL));
    rail([[f2x, pitch(0) + LH, f2z + 0.05], [x1 - 0.05, pitch(x1 - f2x) + LH, f2z + 0.05]]);
    // signs: the green EXIT over the landing, a "B1 / UP TO STREET" marker, the level at the foot
    const tex = (c) => DV.toTexture(c, { wrap: false });
    const flat = (map, e) => surf({ map, roughness: 0.8, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: e });
    const card = (p, n, cw, ch) => { const R = rightOf(n); return quad(p.clone().addScaledVector(R, -cw / 2).add(V(0, -ch / 2, 0)).addScaledVector(n, 0.006), R.clone().multiplyScalar(cw), V(0, ch, 0)); };
    L.group.add(new THREE.Mesh(card(V(cx, LH + 1.15, z0), S, 0.6, 0.225), new THREE.MeshBasicMaterial({ map: tex(DV.exitSignCanvas()), toneMapped: false, fog: false })));
    const eg = sprite(glowTex, 0x22ff66, 0.9, 0.3);
    eg.position.set(cx, LH + 1.15, z0 + 0.12);
    L.group.add(eg);
    L.group.add(new THREE.Mesh(card(V(cx, LH + 0.6, z0), S, 0.9, 0.42),
      flat(tex(DV.signCanvas(['STAIR B1', 'UP TO STREET'], { bg: '#0b9a45', fg: '#fff', border: '#e8fff0', w: 512, h: 240 })), 0.4)));
    L.group.add(new THREE.Mesh(card(V(x0, 1.6, foot - 0.6), E, 0.42, 0.3),
      flat(tex(DV.signCanvas(['B1', 'EXIT AT G'], { bg: '#f2f0ea', fg: '#111', border: '#222', w: 360, h: 256 })), 0.25)));
    // bulkheads (lit once D-106 is opened): over the landing, high up the shaft, on the west wall
    const lampMat = new THREE.MeshBasicMaterial({ color: 0x2a2824, toneMapped: false });
    const glows = [];
    for (const [x, y, z, n] of [[cx + 0.1, H - 0.28, z0 + 0.05, S], [(hole.x[0] + x1) / 2, 4.7, z0 + 0.05, S], [x0 + 0.05, 2.3, (z1 + LZ) / 2, E]]) {
      const lm = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(n.x) ? 0.08 : 0.34, 0.14, Math.abs(n.x) ? 0.34 : 0.08), lampMat);
      lm.position.set(x, y, z);
      L.group.add(lm);
      const g = sprite(glowTex, 0xfff0d0, 1.3, 0);
      g.position.set(x + n.x * 0.18, y, z + n.z * 0.18);
      g.visible = false;
      L.group.add(g);
      glows.push(g);
    }
    let lamp = null;
    if (!Number.isFinite(QB.maxPointLights)) {        // Medium / High: one dim light (Low: the lamps glow only)
      lamp = new THREE.PointLight(0xfff0dc, 0, 8, 1.4);
      lamp.position.set(cx + 0.3, H - 0.5, (z0 + LZ) / 2 + 0.4);   // always visible (intensity 0 while shut):
      // toggling .visible would change B1's light count and recompile every lit shader as D-106 opens
      L.group.add(lamp);
    }
    let on = null;
    L.tick.push(() => {
      const want = (gates['D-106']?.value || 0) > 0.2;
      if (want === on) return;
      on = want;
      lampMat.color.setHex(on ? 0xfff6e0 : 0x2a2824);
      for (const g of glows) { g.visible = on; g.material.opacity = on ? 0.5 : 0; }
      if (lamp) lamp.intensity = on ? 9 : 0;
    });
  }

  return { buildB2, buildB1, buildExit };
}
