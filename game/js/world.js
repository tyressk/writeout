// world.js [world]: the 3D levels B2 (lit), B1 (dark) and EXIT, built from layout.js.
// Boxes and planes with canvas textures (textures.js, decals.js); static geometry is merged per
// material per level, signs share one atlas, pillars and tubes are instanced: ~40-70 draw calls.
// Only the active level's group is visible.
//
// Lights are never added/removed inside a level. Light budget: lights that stay off for long
// stretches (B1 circuit-4 lights, alarm strobes, the stairwell glimpse torch, Kemi's torch) are
// hidden while off so they leave the per-fragment light loop; they only switch at story moments
// (the first switch compiles one shader variant). Fast blinkers (talking camera) keep a constant
// count and just change intensity. People have no lights of their own except Kemi on B1.
// Per level, steady state: B2 9 point + talk light; B1 4 emergency + talk (+7 when circuit 4 is
// reset); EXIT 3 point + talk + 3 spots (street wash, 2 streetlights).
//
// Colliders come from layout.collidersFor(level, openSet()): a door/shutter is only "open" (no
// collider) once its opening animation has finished; closing restores the collider at once.

import * as THREE from 'three';
import {
  LEVELS, LEVEL_ORDER, DOORS, CLOSEUPS, DAVE_NOTE_TEXT, PLATE, PLATE_SIGN_TEXT,
  collidersFor, pointAlong, seenBy,
} from './layout.js';
import * as TX from './textures.js';
import * as DX from './decals.js';
import { installExtras } from './world_extras.js';
import { installV6 } from './world_v6.js';
import { installDark } from './world_dark.js';
import { createFov } from './world_fov.js';
import { quality as defaultQuality } from './quality.js';
import {
  Y, V, dirOf, toV3, quad, rightOf, vRect, hRect, box, cyl, beamBetween, makeBuckets, sprite,
  carGeometry, carShadowTexture, propGeometry, mergeColored,
} from './world_parts.js';

const STYLE = {
  B2: { band: '#2d5c86', seed: 100 },
  B1: { band: '#9c4f1a', seed: 200 },
  EXIT: { band: '#4f5357', seed: 300 },
};
const WALL_T = 0.3;                          // perimeter wall thickness (layout WALL_T)
const CAGE_H = 2.6;                          // the bike-store cage front height
const DOOR_IN = Math.PI / 2 * 0.97, DOOR_OUT = 1.75, DOOR_CRACK = 0.1;   // rad; 0.1 rad x 1 m = 10 cm
const DOOR_SEC = 0.8, CRACK_SEC = 0.5, CLOSE_SEC = 0.9, SLAM_SEC = 0.16;
const SHUTTER_SEC = { 'S-001': 1.6 }, SHUTTER_DEFAULT_SEC = 2.5, SHUTTER_CLOSE_SEC = 2.2;
const STREET_GAP = 0.035;                    // the closed street door leaves an orange slit
const LIT_FOG_FAR = 32;                      // B1 with circuit 4 back on: the far end stays visible
const LIT_FOG_COLOR = 0x16181b;              // ...fading to a dim concrete grey, not to black
const CASTERS = new Set(['car', 'props']);   // High: what throws the level's one shadow (+ pillars, figures)
const RECEIVERS = new Set(['floor', 'marks', 'ramp', 'roomFloor', 'wall']);
const SWING_OUT = new Set(['D-006', 'D-208', 'D-009']);   // stair doors open outwards (Kemi walks out of D-006)
const HINGE_RIGHT = new Set(['D-006', 'D-204']); // leaves swing clear of Kemi's walk / the walk to the workbench
const DOOR_INSET = { 'D-202': 0.24 };            // the plant room sits in a shallow recess
const ROOM_PROPS = { 'D-201': 'pump', 'D-202': 'plant' };   // D-203/D-205/D-207 are furnished by world_v6.js
// The room behind D-208 is not a box but the foot of a tall stair shaft that turns up out of sight,
// so the fire exit reads as a way out; world_v6.js builds its walls itself.
const CUSTOM_ROOMS = new Set(['D-208']);

// Door number plates. Dave's door system only knows each door's 3-digit code (layout door
// `code`); his cameras can't read them, the player has to get close and write the number down.
// A small brushed plate beside the frame at about chest height: digits ~3.7 cm, so ~14 px tall at
// 2 m in a 1080p window (readable), ~3 px from across the floor (10 m) and < 6 px in any live
// camera (a 720p feed at the 100-degree CCTV lens; world_v7_check.js checks this).
// Side: the latch side by default (where a hand goes); 'hinge' where the latch side is taken
// (D-208: the FIRE DOOR / ALARMED card; D-203: it would sit between the yellow door and the lift
// lobby glass; D-207: the latch side faces CAM3). D-106 stays on the latch side: its hinge
// side has the B1 roundel (the glimpse hand is inside the crack, clear of the plate).
export const DOOR_PLATE = { w: 0.12, h: 0.08, y: 1.5, gap: 0.03, digitH: 0.037 };
const PLATE_SIDE = { 'D-203': 'hinge', 'D-207': 'hinge', 'D-208': 'hinge' };
// CAM3 (wide dome on pillar A4) would read 418 and 734 at ~6 px on the sides facing it, so both plates
// sit on the far side of their doors (out of CAM3's frame), 10 cm lower to stay clear of the painted
// B2 roundel above them.
const PLATE_Y = { 'D-201': 1.4, 'D-207': 1.4 };
const PLATE_DIRS = { N: [0, 0, -1], S: [0, 0, 1], E: [1, 0, 0], W: [-1, 0, 0] };

/**
 * Pure (plain arrays, no three objects): where door `d`'s number plate goes on level `levelId`.
 * Returns { at: [x, y, z] plate centre on the mounting surface, n: facing (out onto the floor the
 * player stands on), R: the player's right when facing the door, side: +1/-1 along R, mount:
 * 'wall' | 'cage', w, h } or null when the door has no code.
 */
export function platePose(levelId, d) {
  if (!d || !d.code) return null;
  const def = LEVELS[levelId];
  let n, c;
  if (d.wall) {
    const [x0, x1] = def.bounds.x, [z0, z1] = def.bounds.z;
    [n, c] = {
      N: [[0, 0, 1], [d.at[0], 0, z0]], S: [[0, 0, -1], [d.at[0], 0, z1]],
      W: [[1, 0, 0], [x0, 0, d.at[1]]], E: [[-1, 0, 0], [x1, 0, d.at[1]]],
    }[d.wall];
  } else {
    n = PLATE_DIRS[d.face];
    c = [d.at[0], 0, d.at[1]];
  }
  const R = [n[2], 0, -n[0]];                                   // = world_parts rightOf(n)
  const cage = d.kind === 'cage';
  const latch = d.width >= 1.8 ? 1 : HINGE_RIGHT.has(d.id) ? -1 : 1;   // leaf hinge on -R unless HINGE_RIGHT
  const side = PLATE_SIDE[d.id] === 'hinge' ? -latch : latch;
  const { w, h, y, gap } = DOOR_PLATE;
  // the cage: on the mesh just past the door post (posts 0.07, plane 0.12 into the wall line);
  // everything else: on the wall face just past the frame post (0.08, outer edge width/2 + 0.08)
  const off = cage ? d.width / 2 + 0.035 + 0.02 + w / 2 : d.width / 2 + 0.08 + gap + w / 2;
  const back = cage ? -0.12 : 0;
  const at = [c[0] + n[0] * back + R[0] * side * off, PLATE_Y[d.id] ?? y, c[2] + n[2] * back + R[2] * side * off];
  return { at, n, R, side, mount: cage ? 'cage' : 'wall', w, h, door: d.id, code: String(d.code) };
}

// Point lights per level: [x, y, z, colour, intensity, distance, decay].
const POINTS = {
  B2: [
    [-11, 2.7, -10.4, 0xfff4dc, 22, 10, 1.4],     // the bright strip over the yellow car
    [-14, 2.6, -2, 0xeef3ff, 9, 18, 1.6], [-13, 2.6, 8.5, 0xeef3ff, 9, 18, 1.6], [-4, 2.6, -6.5, 0xeef3ff, 9, 18, 1.6],
    [2.5, 2.6, 11, 0xeef3ff, 10, 16, 1.6], [8, 2.6, -5.5, 0xeef3ff, 9, 18, 1.6], [16, 2.6, 1.5, 0xeef3ff, 9, 16, 1.6],
    [15.5, 2.6, 9.5, 0xeef3ff, 9, 16, 1.6],
    [21.8, 2.3, 0.7, 0xffe2b0, 4, 4.5, 1.6],     // bulb inside the bike store
  ],
  B1: [],   // emergency lights come from layout
  EXIT: [[0, 2.9, 4, 0xe8eef8, 6, 12, 1.6], [0, 2.9, 11, 0xe8eef8, 6, 12, 1.6]],
};
const HEMI = {
  B2: [0xe4ebf2, 0x4c4a44, 1.5],
  B1: [0x3a4458, 0x0c0c0c, 0.32],
  EXIT: [0x3a4252, 0x100e0c, 0.9],
};

const ease = {
  out: (p) => 1 - (1 - p) ** 3,
  inOut: (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2),
  in: (p) => p * p * p,
  // Motor roll-up: slow start, steady pull, a little hitch a third of the way up.
  shutter: (p) => { const s = p * p * (3 - 2 * p); return Math.min(1, s + 0.025 * Math.sin(p * Math.PI * 3) * (1 - p)); },
  fall: (p) => p * p,
};

/** Four-corner quad (any shape): a, b, c, d counter-clockwise seen from the front. */
function poly4(a, b, c, d, uv = [0, 1, 0, 1]) {
  const g = new THREE.BufferGeometry();
  const [u0, u1, v0, v1] = uv;
  g.setAttribute('position', new THREE.Float32BufferAttribute([a, b, c, d].flatMap((v) => v.toArray()), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([u0, v0, u1, v0, u1, v1, u0, v1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.computeVertexNormals();
  return g;
}

export function createWorld({ scene, renderer, quality = defaultQuality } = {}) {
  // Quality tier the world is BUILT with (quality.js): Lambert vs Standard surfaces, texture sizes,
  // tyre segments. The light budget and shadows follow quality.p at runtime (applyQuality).
  const QB = quality.p, lambert = !!QB.lambert, ts = QB.texScale || 1;
  const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() || 4;
  TX.setAnisotropy(Math.min(QB.aniso || 8, maxAniso));
  /** Wall / floor / ceiling / props surfaces: Lambert on Low (map, emissive and fog kept), else Standard. */
  const surf = (o) => {
    if (!lambert) return new THREE.MeshStandardMaterial(o);
    const { roughness, metalness, roughnessMap, metalnessMap, ...rest } = o;
    return new THREE.MeshLambertMaterial(rest);
  };

  const glowTex = TX.glowTexture();
  const shutterTex = TX.shutterTexture({});
  const grilleTex = DX.grilleTexture();
  const floorTex = TX.concreteTexture({ size: Math.round(1024 * Math.min(ts, 2)), seed: 1, jointEvery: 1 });   // High: 2048
  const ceilTex = TX.concreteTexture({ size: Math.round(512 * Math.min(ts, 1)), seed: 4, joints: false, cracks: 2, base: '#77766f' });
  const rampTex = TX.concreteTexture({ size: Math.round(512 * Math.min(ts, 1)), seed: 6, joints: false, base: '#5c5b55' });
  const roomTex = DX.roomWallTexture({});
  const atlas = DX.signAtlas();
  // the plate (new code H7K-4MR, old one ground off, NEW CODE tape) and the printed notice where it was
  const plateTex = TX.plateTexture({ code: PLATE.code || PLATE.handwritten, small: PLATE.small, tape: PLATE.tape, groundOff: PLATE.groundOff !== false });
  const noteTex = DX.plateSignTexture(PLATE_SIGN_TEXT || DAVE_NOTE_TEXT);
  const doorPlates = DX.doorPlateAtlas(Object.values(DOORS).filter((d) => d.code).map((d) => d.code));
  const rep = (t, rx, ry) => { const c = t.clone(); c.repeat.set(rx, ry); c.needsUpdate = true; return c; };

  const M = {
    props: surf({ vertexColors: true, roughness: 0.72, metalness: 0.05 }),
    // cars: painted bodies stay Standard on every tier (a little sheen); glass is dark and glossy
    car: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.22 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x141a20, roughness: 0.1, metalness: 0.45 }),
    // soft contact shadow under each car (one quad per car, shared radial-gradient texture)
    carShadow: new THREE.MeshBasicMaterial({ map: carShadowTexture(), color: 0x000000, transparent: true, opacity: 0.82, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    glow: new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, toneMapped: false }),
    sodium: new THREE.MeshBasicMaterial({ map: rampTex, vertexColors: true, fog: false }),   // the lit stubs round the ramp turns
    dark: new THREE.MeshBasicMaterial({ color: 0x020203, side: THREE.DoubleSide }),
    ramp: surf({ map: rampTex, roughness: 0.95, vertexColors: true }),
    room: surf({ map: roomTex, roughness: 0.95 }),
    roomDark: surf({ map: roomTex, roughness: 0.95, color: 0x4a4a48 }),
    roomFloor: surf({ map: rep(floorTex, 0.5, 0.5), roughness: 0.85, color: 0xb0aea8 }),
    signs: surf({ map: atlas.texture, roughness: 0.6, alphaTest: 0.5, emissive: 0xffffff, emissiveMap: atlas.texture, emissiveIntensity: 0.06 }),
    signsGlow: new THREE.MeshBasicMaterial({ map: atlas.texture, toneMapped: false, fog: false }),
    cage: surf({ map: DX.cageTexture({}), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.35, metalness: 0.2 }),
    puddle: new THREE.MeshStandardMaterial({ color: 0x07080a, roughness: 0.04, metalness: 0.4, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
    tube: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
  };
  M.carShadow.toneMapped = false;

  const root = new THREE.Group();
  root.name = 'world';
  scene.add(root);

  const levels = {};
  const gates = {};          // door/shutter id -> state
  let fov = null, fovCheckAt = -1e9, fovFailed = false;   // world_fov.js: camera view cones on the floor
  const cams = {};           // camId -> { level, live, led, linked, talking, position, phase }
  let current = null;
  const levelFog = {};          // withLevel(): one Fog per level shown off-level (desk feed)
  let building = null;       // level under construction
  let colliderCache = null;

  // =========================================================================
  // Level builder
  // =========================================================================
  function buildLevel(id) {
    const def = LEVELS[id], st = STYLE[id];
    const [bx0, bx1] = def.bounds.x, [bz0, bz1] = def.bounds.z;
    const W = bx1 - bx0, D = bz1 - bz0, H = def.ceilingY;
    const group = new THREE.Group();
    group.name = 'level-' + id;
    group.visible = false;
    const B = makeBuckets();
    const L = { id, def, group, B, tick: [], lightsOn: !!def.lit, points: [], tubeIdx: [], shadowOn: !!QB.shadows };
    building = L;

    // the ramp channels: their tube lights are baked into vertex colours, so a little self-light (scaled by
    // those colours) shows it even where no scene light reaches (otherwise the EXIT and B1 channels are black slots)
    const rampMat = M.ramp.clone();
    const rampU = { value: 0 };
    rampMat.onBeforeCompile = (sh) => {
      sh.uniforms.uSelfLit = rampU;
      sh.fragmentShader = 'uniform float uSelfLit;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += diffuseColor.rgb * uSelfLit;');
    };
    rampMat.customProgramCacheKey = () => 'ramp-selflit';
    L.rampGlow = rampU;
    const mats = {
      ...M,
      ramp: rampMat,
      wall: surf({ map: TX.wallTexture({ seed: st.seed + 1, band: st.band, sign: def.sign, tileM: 10, height: H, ppm: Math.round(160 * Math.min(Math.max(ts, 0.75), 1)) }), roughness: 0.93 }),   // Low: 120 ppm (80 makes the scuffs blocky)
      floor: surf({ map: rep(floorTex, W / 4, D / 4), roughness: 0.82 }),
      ceiling: surf({ map: rep(ceilTex, W / 4, D / 4), roughness: 1 }),
      // door number plates: a touch of emissive so they read at arm's length; more on dark B1
      // (fog stays on, so beyond ~5 m in the dark they fade out like everything else)
      plates: surf({ map: doorPlates.texture, roughness: 0.45, emissive: 0xffffff,
        emissiveMap: doorPlates.texture, emissiveIntensity: def.lit ? 0.07 : 0.3 }),
      marks: surf({
        map: TX.markingsTexture({ bounds: def.bounds, items: TX.markingItems(id, def, st.seed + 7), seed: st.seed + 3 }),
        transparent: true, depthWrite: false, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }),
    };

    B.add('floor', quad(V(bx0, 0, bz1), V(W, 0, 0), V(0, 0, -D)));
    B.add('marks', quad(V(bx0, 0.004, bz1), V(W, 0, 0), V(0, 0, -D)));

    buildPerimeter(B, L);
    buildPillars(B, L);
    buildBlocks(B, L);
    for (const d of def.doors) buildDoor(B, L, d);
    for (const sh of def.shutters) buildShutter(B, L, sh);
    for (const c of def.cars || []) addCar(B, c);
    for (const c of def.cameras || []) buildCamera(B, L, c);
    buildTubes(B, L);
    buildLights(L);
    for (const s of def.signs || []) sign(B, s.text === 'EAST' ? 'EAST' : `LEVEL-${s.text}`, toV3(s.position), dirOf(s.facing), s.text === 'EAST' ? 0.9 : 0.5);

    if (id === 'B2') { extras.buildB2(B, L); v6.buildB2(B, L); dark.buildB2(B, L); }
    if (id === 'B1') { extras.buildB1(B, L); v6.buildB1(B, L); }
    if (id === 'EXIT') { extras.buildExit(B, L); v6.buildExit(B, L); }
    v6.buildTalkFx(L);
    buildCeiling(B, L);

    B.build(group, mats);
    for (const m of group.children) {
      if (!m.isMesh) continue;
      if (CASTERS.has(m.name)) m.castShadow = true;
      if (RECEIVERS.has(m.name)) m.receiveShadow = true;
    }
    L.setLights(L.lightsOn);
    return L;
  }

  /** The level ceiling, with holes where a ramp or a stair rises through it (L.ceilHoles: x/z rects). */
  function buildCeiling(B, L) {
    const def = L.def, H = def.ceilingY, [x0, x1] = def.bounds.x, [z0, z1] = def.bounds.z, W = x1 - x0, D = z1 - z0;
    const holes = (L.ceilHoles || []).map((h) => ({ x: [Math.max(x0, h.x[0]), Math.min(x1, h.x[1])], z: [Math.max(z0, h.z[0]), Math.min(z1, h.z[1])] }))
      .filter((h) => h.x[1] - h.x[0] > 0.01 && h.z[1] - h.z[0] > 0.01);
    const xs = [...new Set([x0, x1, ...holes.flatMap((h) => h.x)])].sort((a, b) => a - b);
    const zs = [...new Set([z0, z1, ...holes.flatMap((h) => h.z)])].sort((a, b) => a - b);
    for (let i = 0; i < xs.length - 1; i++) {
      // merge the cells of one column between holes into runs
      let run = null;
      const flush = () => { if (run) { const [za, zb] = run; B.add('ceiling', quad(V(xs[i], H, za), V(xs[i + 1] - xs[i], 0, 0), V(0, 0, zb - za), [(xs[i] - x0) / W, (xs[i + 1] - x0) / W, (za - z0) / D, (zb - z0) / D])); run = null; } };
      for (let j = 0; j < zs.length - 1; j++) {
        const cx = (xs[i] + xs[i + 1]) / 2, cz = (zs[j] + zs[j + 1]) / 2;
        const inHole = holes.some((h) => cx > h.x[0] && cx < h.x[1] && cz > h.z[0] && cz < h.z[1]);
        if (inHole) flush(); else run = run ? [run[0], zs[j + 1]] : [zs[j], zs[j + 1]];
      }
      flush();
    }
  }

  /** A parked car: painted body (Standard), tyres/trim in props, glass, and its contact shadow. */
  function addCar(B, c, y0 = 0) {
    const g = carGeometry(c, y0, { seg: QB.tyreSeg || 18 });
    g.car.forEach((x) => B.add('car', x));
    g.props.forEach((x) => B.add('props', x));
    g.glass.forEach((x) => B.add('glass', x));
    if (g.shadow) B.add('carShadow', g.shadow);
  }

  /** Atlas sign quad centred at p, facing n, `w` metres wide (height from the atlas aspect). */
  function sign(B, key, p, n, w, glow = false) {
    const R = rightOf(n), h = w / atlas.aspect(key);
    const o = p.clone().addScaledVector(R, -w / 2).add(V(0, -h / 2, 0)).addScaledVector(n, 0.012);
    B.add(glow ? 'signsGlow' : 'signs', quad(o, R.clone().multiplyScalar(w), V(0, h, 0), atlas.uv(key)));
  }

  // ---- perimeter walls, with openings for doors, shutters and wall features ----
  function wallSpec(def) {
    const [x0, x1] = def.bounds.x, [z0, z1] = def.bounds.z;
    return {
      N: { n: dirOf('S'), c: z0, span: [x0, x1], axis: 'x' }, S: { n: dirOf('N'), c: z1, span: [x0, x1], axis: 'x' },
      W: { n: dirOf('E'), c: x0, span: [z0, z1], axis: 'z' }, E: { n: dirOf('W'), c: x1, span: [z0, z1], axis: 'z' },
    };
  }
  const onWall = (w, along, y = 0) => (w.axis === 'x' ? V(along, y, w.c) : V(w.c, y, along));

  function buildPerimeter(B, L) {
    const def = L.def, H = def.ceilingY;
    for (const [k, w] of Object.entries(wallSpec(def))) {
      const ops = [];
      for (const f of def.wallFeatures || []) if (f.wall === k) ops.push({ a: f.from, b: f.to, h: f.look === 'mesh' ? CAGE_H : 2.6, feature: f });
      const inFeature = (a, b) => ops.some((o) => o.feature && a >= o.a - 1e-6 && b <= o.b + 1e-6);
      for (const d of [...def.doors, ...def.shutters]) {
        if (d.wall !== k) continue;
        const al = w.axis === 'x' ? d.at[0] : d.at[1];
        if (!inFeature(al - d.width / 2, al + d.width / 2)) ops.push({ a: al - d.width / 2, b: al + d.width / 2, h: d.height });
      }
      ops.sort((p, q) => p.a - q.a);
      let cur = w.span[0];
      for (const o of ops) {
        if (o.a > cur) B.add('wall', vRect(w.n, w.c, cur, o.a, 0, H, 10, H));
        B.add('wall', vRect(w.n, w.c, o.a, o.b, o.h, H, 10, H));
        cur = Math.max(cur, o.b);
        if (o.feature?.look === 'mesh') buildCage(B, L, w, o);
        if (o.feature?.look === 'rampDown') {
          const mid = (o.a + o.b) / 2, out = w.n.clone().negate();
          buildChannel(B, L, { from: onWall(w, mid), out, width: o.b - o.a, len: 6.5, rise: -1.5, openH: o.h, H, apron: 0.8, landing: 2.0,
            turn: 1, label: L.id === 'EXIT' ? 'B1' : 'B2', glow: 0xdfe8ff });
          buildBarrier(B, onWall(w, mid), rightOf(w.n), o.b - o.a, w.n);
        }
      }
      if (cur < w.span[1]) B.add('wall', vRect(w.n, w.c, cur, w.span[1], 0, H, 10, H));
    }
  }

  // ---- the green bike-store cage (wall feature 'mesh' on B2's east wall) ----
  function buildCage(B, L, w, o) {
    // (E/W walls only: the one cage is on B2's east wall)
    const door = L.def.doors.find((d) => d.kind === 'cage');
    const plane = w.c - 0.12 * w.n.x;            // a little into the wall thickness
    const da = door ? door.at[1] - door.width / 2 : null, db = door ? door.at[1] + door.width / 2 : null;
    const spans = door ? [[o.a, da], [db, o.b]] : [[o.a, o.b]];
    const green = 0x2e9440;
    for (const [a, b] of spans) {
      const n = Math.max(1, Math.round((b - a) / 1.0));
      for (let i = 0; i < n; i++) {
        const p0 = a + ((b - a) * i) / n, p1 = a + ((b - a) * (i + 1)) / n;
        const g = w.n.x < 0 ? quad(V(plane, 0, p0), V(0, 0, p1 - p0), V(0, CAGE_H, 0)) : quad(V(plane, 0, p1), V(0, 0, p0 - p1), V(0, CAGE_H, 0));
        B.add('cage', g);
        B.add('props', box(0.07, CAGE_H, 0.07, plane, CAGE_H / 2, p0, green));
      }
      B.add('props', box(0.07, CAGE_H, 0.07, plane, CAGE_H / 2, b, green));
    }
    B.add('props', box(0.09, 0.09, o.b - o.a, plane, CAGE_H - 0.04, (o.a + o.b) / 2, green));
  }

  // ---- pillars (instanced) + labels + ceiling beams ----
  function buildPillars(B, L) {
    const def = L.def, H = def.ceilingY, s = def.pillarSize, st = STYLE[L.id];
    if (!def.pillars.length) return;
    const pm = surf({ map: TX.pillarTexture({ seed: st.seed + 2, band: st.band, sign: def.sign }), roughness: 0.9 });
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(s, H, s), pm, def.pillars.length);
    const m4 = new THREE.Matrix4();
    def.pillars.forEach((p, i) => {
      const [x, z] = p.at;
      inst.setMatrixAt(i, m4.makeTranslation(x, H / 2, z));
      const label = p.label || p.sign;
      if (label) {
        for (const k of ['N', 'S', 'E', 'W']) {
          const n = dirOf(k);
          sign(B, label, V(x, 2.45, z).addScaledVector(n, s / 2), n, label === 'EAST' ? 0.6 : 0.36);   // above the level band
        }
      }
    });
    inst.name = 'pillars';
    inst.castShadow = true;
    L.group.add(inst);
    const xs = [...new Set(def.pillars.map((p) => p.at[0]))];
    const [z0, z1] = def.bounds.z, [x0, x1] = def.bounds.x;
    for (const x of xs) B.add('props', box(0.5, 0.38, z1 - z0, x, H - 0.19, (z0 + z1) / 2, 0x7d7c76));
    B.add('props', cyl(0.07, x1 - x0, (x0 + x1) / 2, H - 0.3, z0 + (z1 - z0) * 0.31, 0x5a6a5a, { axis: 'x' }));
    B.add('props', cyl(0.045, x1 - x0, (x0 + x1) / 2, H - 0.27, z0 + (z1 - z0) * 0.325, 0x8a5a3a, { axis: 'x' }));
  }

  // ---- solid blocks (ramp housing, stairwell): outer faces, door gaps ----
  function buildBlocks(B, L) {
    const def = L.def, H = def.ceilingY;
    // The space inside the ramp housing (behind SH-B2) gets the ramp channel instead of faces.
    const inner = def.ramp ? [{ x: def.ramp.x, z: [Math.min(...def.ramp.z), Math.max(...def.ramp.z)] }] : [];
    for (const blk of def.blocks || []) {
      const [x0, x1] = blk.x, [z0, z1] = blk.z;
      const faces = {
        N: { n: dirOf('N'), c: z0, span: [x0, x1] }, S: { n: dirOf('S'), c: z1, span: [x0, x1] },
        W: { n: dirOf('W'), c: x0, span: [z0, z1] }, E: { n: dirOf('E'), c: x1, span: [z0, z1] },
      };
      for (const [k, f] of Object.entries(faces)) {
        const mid = k === 'N' || k === 'S' ? V((f.span[0] + f.span[1]) / 2, 0, f.c) : V(f.c, 0, (f.span[0] + f.span[1]) / 2);
        const probe = mid.clone().addScaledVector(f.n, 0.1);
        if (inner.some((r) => probe.x > r.x[0] && probe.x < r.x[1] && probe.z > r.z[0] && probe.z < r.z[1])) continue;
        const door = def.doors.find((d) => d.block === blk.id && d.face === k);
        if (!door) { B.add('wall', vRect(f.n, f.c, f.span[0], f.span[1], 0, H, 10, H)); continue; }
        const along = k === 'N' || k === 'S' ? door.at[0] : door.at[1];
        const a = along - door.width / 2, b = along + door.width / 2;
        B.add('wall', vRect(f.n, f.c, f.span[0], a, 0, H, 10, H));
        B.add('wall', vRect(f.n, f.c, b, f.span[1], 0, H, 10, H));
        B.add('wall', vRect(f.n, f.c, a, b, door.height, H, 10, H));
      }
    }
  }

  // ---- inward-facing room box: floor, ceiling, walls; door side has the opening ----
  function buildRoom(B, rect, doorSide, door, { ceil = 2.7, skipDoorSide = false, mat = 'room', hole = null } = {}) {
    const [x0, x1] = rect.x, [z0, z1] = rect.z;
    B.add('roomFloor', hRect(x0, x1, z0, z1, 0.002, true, 2));
    B.add(mat, hRect(x0, x1, z0, z1, ceil, false, 2));
    const sides = {
      N: { n: dirOf('S'), c: z0, span: [x0, x1] }, S: { n: dirOf('N'), c: z1, span: [x0, x1] },
      W: { n: dirOf('E'), c: x0, span: [z0, z1] }, E: { n: dirOf('W'), c: x1, span: [z0, z1] },
    };
    for (const [k, s] of Object.entries(sides)) {
      if (k !== doorSide && hole?.side === k) {   // a second opening (the lift in the lobby's back wall)
        B.add(mat, vRect(s.n, s.c, s.span[0], hole.a, 0, ceil, 2, 2));
        B.add(mat, vRect(s.n, s.c, hole.b, s.span[1], 0, ceil, 2, 2));
        if (hole.h < ceil) B.add(mat, vRect(s.n, s.c, hole.a, hole.b, hole.h, ceil, 2, 2));
        continue;
      }
      if (k !== doorSide) { B.add(mat, vRect(s.n, s.c, s.span[0], s.span[1], 0, ceil, 2, 2)); continue; }
      if (skipDoorSide) continue;
      const al = k === 'N' || k === 'S' ? door.at[0] : door.at[1];
      const a = al - door.width / 2, b = al + door.width / 2;
      B.add(mat, vRect(s.n, s.c, s.span[0], a, 0, ceil, 2, 2));
      B.add(mat, vRect(s.n, s.c, b, s.span[1], 0, ceil, 2, 2));
      if (door.height < ceil) B.add(mat, vRect(s.n, s.c, a, b, door.height, ceil, 2, 2));
    }
  }

  /** The sides of a doorway through a wall `depth` thick (c on the level face, n into the level). */
  function reveal(B, c, n, w, h, depth, mat = 'room') {
    const R = rightOf(n), pl = c.clone().addScaledVector(R, -w / 2), pr = c.clone().addScaledVector(R, w / 2);
    const inward = n.clone().multiplyScalar(-depth);
    B.add(mat, quad(pl, inward, V(0, h, 0)));
    B.add(mat, quad(pr.clone().add(inward), n.clone().multiplyScalar(depth), V(0, h, 0)));
    B.add(mat, quad(pl.clone().setY(h), inward, R.clone().multiplyScalar(w)));
  }

  // ---- doors: frame, reveal, room behind, leaf (or two) on hinge pivots ----
  function buildDoor(B, L, d) {
    const def = L.def;
    let n, c, depth;
    if (d.wall) {
      const w = wallSpec(def)[d.wall];
      n = w.n.clone();
      c = onWall(w, w.axis === 'x' ? d.at[0] : d.at[1]);
      depth = WALL_T;
    } else {
      n = dirOf(d.face);
      c = V(d.at[0], 0, d.at[1]);
      depth = 0.2;
    }
    const R = rightOf(n);
    const cage = d.kind === 'cage';
    // frame proud of the face (the cage has its own posts)
    if (!cage) {
      const fc = c.clone().addScaledVector(n, 0.03), fcol = d.color === 'glass' ? 0x6a6e72 : 0x34383c;
      for (const s of [-1, 1]) { const p = fc.clone().addScaledVector(R, s * (d.width / 2 + 0.04)); B.add('props', box(0.08, d.height + 0.08, 0.08, p.x, (d.height + 0.08) / 2, p.z, fcol)); }
      const hd = fc.clone().setY(d.height + 0.04);
      B.add('props', beamBetween(hd.clone().addScaledVector(R, -d.width / 2 - 0.08), hd.clone().addScaledVector(R, d.width / 2 + 0.08), 0.08, fcol));
      reveal(B, c, n, d.width, d.height, depth, d.id === 'D-202' ? 'roomDark' : 'room');
    }
    // what is behind the opening
    if (d.room) {
      const doorSide = { E: 'W', W: 'E', N: 'S', S: 'N' }[d.wall];
      const r = { x: [...d.room.x], z: [...d.room.z] };
      const lift = (def.lifts || []).find((f) => f.room === d.id);
      const hole = lift ? { side: { E: 'E', W: 'W', N: 'N', S: 'S' }[d.wall], a: lift.at[0] - lift.width / 2, b: lift.at[0] + lift.width / 2, h: lift.height } : null;
      if (!CUSTOM_ROOMS.has(d.id)) buildRoom(B, r, doorSide, d, { skipDoorSide: cage, ceil: cage ? CAGE_H : Math.min(2.7, def.ceilingY - 0.1), hole });
      if (cage) {   // floor/ceiling continue under the cage to the wall line
        const rr = d.wall === 'E' ? [c.x, r.x[0]] : [r.x[1], c.x];
        B.add('roomFloor', hRect(rr[0], rr[1], r.z[0], r.z[1], 0.002, true, 2));
        B.add('room', hRect(rr[0], rr[1], r.z[0], r.z[1], 2.6, false, 2));
        for (const zz of [[r.z[0], dirOf('S')], [r.z[1], dirOf('N')]]) B.add('room', vRect(zz[1], zz[0], rr[0], rr[1], 0, 2.6, 2, 2));
      }
      const prop = ROOM_PROPS[d.id];
      if (prop) {
        const mx = (r.x[0] + r.x[1]) / 2, mz = (r.z[0] + r.z[1]) / 2;
        const depthR = d.wall === 'E' || d.wall === 'W' ? r.x[1] - r.x[0] : r.z[1] - r.z[0];
        const p = V(mx, 0, mz).addScaledVector(n, -(depthR / 2 - 0.5));
        const along = R.clone().multiplyScalar(prop === 'bins' || prop === 'cabinets' ? -0.6 : 0);
        propGeometry(prop, [p.x + along.x, p.z + along.z]).forEach((g) => B.add('props', g));
      }
      // the lobby's back wall holds the working lift (world_v6.js buildB2)
    } else if (!d.block) {
      const back = c.clone().addScaledVector(n, -(depth + 0.6)), half = R.clone().multiplyScalar(d.width / 2);
      B.add('dark', quad(back.clone().sub(half), R.clone().multiplyScalar(d.width), V(0, d.height, 0)));
    }
    if (d.exitSignAbove) {
      sign(B, 'EXIT', c.clone().setY(d.height + 0.3).addScaledVector(n, 0.04), n, 0.5, true);
      const g = sprite(glowTex, 0x22ff66, 1.1, 0.35);
      g.position.copy(c).setY(d.height + 0.3).addScaledVector(n, 0.1);
      L.group.add(g);
    }
    if (d.id === 'D-206') sign(B, 'LIFTS', c.clone().setY(d.height + 0.3), n, 0.8);
    if (d.code) buildPlate(B, L, d);

    // lift doors slide (world_v6.js)
    if (d.kind === 'lift') { v6.slidingDoor(L, { id: d.id, c, n, width: d.width, height: d.height, depth }); return; }

    // leaves
    const inset = DOOR_INSET[d.id] ?? (cage ? 0.12 : 0.06);
    const out = SWING_OUT.has(d.id);
    const desired = out ? n.clone() : n.clone().negate();
    const leafMat = cage
      ? new THREE.MeshStandardMaterial({ map: DX.cageTexture({ door: true }), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.35, metalness: 0.2 })
      : d.kind === 'glass'
        ? new THREE.MeshStandardMaterial({ map: DX.glassDoorTexture(), transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: 0.1, metalness: 0.3 })
        : new THREE.MeshStandardMaterial({ map: DX.doorTexture(d, d.id.charCodeAt(4) * 7 + d.id.charCodeAt(2)), roughness: d.kind === 'wood' ? 0.8 : 0.5, metalness: d.kind === 'wood' ? 0 : 0.25 });
    const edgeMat = cage || d.kind === 'glass' ? leafMat : new THREE.MeshStandardMaterial({ color: 0x4a4e52, roughness: 0.6 });
    // cage leaf: two one-sided planes back to back, so each side shows its own texture (the WET PAINT sheet
    // reads the right way round from inside the store too)
    const cageLeaf = (lw, lh) => {
      const g = new THREE.Group();
      const front = new THREE.Mesh(new THREE.PlaneGeometry(lw, lh), new THREE.MeshStandardMaterial({ map: DX.cageTexture({ door: true }), alphaTest: 0.5, side: THREE.FrontSide, roughness: 0.35, metalness: 0.2 }));
      const backM = new THREE.Mesh(new THREE.PlaneGeometry(lw, lh), new THREE.MeshStandardMaterial({ map: DX.cageTexture({ door: true, back: true }), alphaTest: 0.5, side: THREE.FrontSide, roughness: 0.35, metalness: 0.2 }));
      backM.rotation.y = Math.PI;
      g.add(front, backM);
      return g;
    };
    const double = d.width >= 1.8;
    const leaves = double ? [{ right: false, w: d.width / 2 }, { right: true, w: d.width / 2 }] : [{ right: HINGE_RIGHT.has(d.id), w: d.width }];
    const pivots = [];
    for (const lf of leaves) {
      const e = lf.right ? R.clone().negate() : R.clone();            // hinge -> free edge
      const hinge = c.clone().addScaledVector(R, (lf.right ? 1 : -1) * (d.width / 2 - 0.03)).addScaledVector(n, -inset);
      const pivot = new THREE.Group();
      pivot.position.copy(hinge);
      const psi = Math.atan2(-e.z, e.x);
      pivot.rotation.y = psi;
      const lw = lf.w - 0.06, thin = cage || d.kind === 'glass';
      // see-through leaves are one double-sided plane: a box would show its far face through the mesh
      const leaf = cage
        ? cageLeaf(lw, d.height - 0.03)
        : thin
        ? new THREE.Mesh(new THREE.PlaneGeometry(lw, d.height - 0.03), leafMat)
        : new THREE.Mesh(new THREE.BoxGeometry(lw, d.height - 0.03, 0.05), [edgeMat, edgeMat, edgeMat, edgeMat, leafMat, leafMat]);
      leaf.position.set(lw / 2, (d.height - 0.03) / 2, 0);
      pivot.add(leaf);
      if (!cage && d.kind !== 'glass') {
        pivot.add(new THREE.Mesh(mergeColored([
          box(0.14, 0.03, 0.03, lw - 0.14, 1.02, 0.05, 0x9a9c9e), box(0.14, 0.03, 0.03, lw - 0.14, 1.02, -0.05, 0x9a9c9e),
          box(0.05, 0.16, 0.012, lw - 0.1, 1.0, 0.03, 0x7a7c7e), box(0.05, 0.16, 0.012, lw - 0.1, 1.0, -0.03, 0x7a7c7e),
        ]), M.props));
      }
      L.group.add(pivot);
      const sgn = Math.sign(e.z * desired.x - e.x * desired.z) || 1;   // rotation sign that moves the free edge toward `desired`
      pivots.push({ pivot, psi, sgn, leafW: lw });
    }
    const g = gates[d.id] = {
      id: d.id, kind: 'door', level: L.id, value: 0, state: 'closed', anim: null, pivots,
      full: out ? DOOR_OUT : DOOR_IN,
      apply: (a) => { for (const p of pivots) p.pivot.rotation.y = p.psi + p.sgn * a; },
    };
    g.apply(0);
  }

  // ---- the door's number plate (static: on the wall / cage mesh, never on the leaf) ----
  function buildPlate(B, L, d) {
    const ps = platePose(L.id, d);
    if (!ps || !doorPlates.has(ps.code)) return;
    const p = toV3(ps.at), n = toV3(ps.n), R = toV3(ps.R), { w, h } = ps;
    const rot = new THREE.Matrix4().makeRotationY(Math.atan2(n.x, n.z));
    const base = p.clone().addScaledVector(n, 0.004);
    // backing: a 6 mm darker rim around the face, 8 mm thick (solid even on the see-through cage)
    B.add('props', box(w + 0.006, h + 0.006, 0.008, 0, 0, 0, 0x3a3d41).applyMatrix4(rot).translate(base.x, base.y, base.z));
    const o = p.clone().addScaledVector(R, -w / 2).add(V(0, -h / 2, 0)).addScaledVector(n, 0.009);
    B.add('plates', quad(o, R.clone().multiplyScalar(w), V(0, h, 0), doorPlates.uv(ps.code)));
  }

  // ---- shutters and the gate ----
  function buildShutter(B, L, sh) {
    const def = L.def, H = def.ceilingY;
    let n, c;
    if (sh.box) {
      n = dirOf(sh.facing);
      c = V(sh.at[0], 0, n.z > 0 ? sh.box.z[1] : n.z < 0 ? sh.box.z[0] : sh.at[1]);
      B.add('wall', vRect(n, c.z, sh.at[0] - sh.width / 2, sh.at[0] + sh.width / 2, sh.height, H, 10, H));
    } else {
      const w = wallSpec(def)[sh.wall];
      n = w.n.clone();
      c = onWall(w, w.axis === 'x' ? sh.at[0] : sh.at[1]);
    }
    const R = rightOf(n), yaw = Math.atan2(n.x, n.z);
    const front = c.clone().addScaledVector(n, 0.06);
    const rot = new THREE.Matrix4().makeRotationY(yaw);
    const place = (g, p) => g.applyMatrix4(rot).translate(p.x, p.y, p.z);
    B.add('props', place(box(sh.width + 0.5, 0.42, 0.42, 0, 0, 0, 0x5f6468), front.clone().addScaledVector(n, 0.2).setY(Math.min(sh.height + 0.21, H - 0.21))));
    for (const s of [-1, 1]) B.add('props', place(box(0.1, sh.height, 0.14, 0, 0, 0, 0x50555a), front.clone().addScaledVector(R, s * (sh.width / 2 + 0.05)).setY(sh.height / 2)));
    const isGate = sh.kind === 'gate';
    const map = (isGate ? grilleTex : shutterTex).clone();
    const baseRep = isGate ? [sh.width / 1.6, sh.height / 1.6] : [1, 1];
    map.repeat.set(baseRep[0], baseRep[1]);
    map.needsUpdate = true;
    const geo = new THREE.PlaneGeometry(sh.width, sh.height);
    geo.translate(0, -sh.height / 2, 0);
    const mat = new THREE.MeshStandardMaterial({ map, roughness: 0.55, metalness: 0.35, side: THREE.DoubleSide, alphaTest: isGate ? 0.5 : 0 });
    const curtain = new THREE.Mesh(geo, mat);
    curtain.position.copy(front).setY(sh.height);
    curtain.rotation.y = yaw;
    L.group.add(curtain);
    const gap = sh.id === 'S-001' ? STREET_GAP : 0;
    const g = gates[sh.id] = {
      id: sh.id, kind: 'shutter', level: L.id, value: 0, state: 'closed', anim: null, curtain,
      apply: (f) => {
        const vis = Math.max(0.12, (sh.height - gap) * (1 - f));
        curtain.scale.y = vis / sh.height;
        map.repeat.y = baseRep[1] * vis / sh.height;
      },
    };
    g.apply(0);
    if (sh.id === 'SH-B2') {
      const top = def.ramp ? def.ramp.rise : 1.6;
      // inside the ramp housing (under the level ceiling): the ceiling gets a hole, the channel brings its own
      buildChannel(B, L, { from: c.clone(), out: n.clone().negate(), width: sh.width, len: Math.abs(def.ramp ? def.ramp.z[0] - def.ramp.z[1] : 9.2),
        rise: top, openH: sh.height, H, turn: 1, label: 'B1', ceilHole: true });
    } else if (sh.id === 'G-B1' && def.rampUp) {
      const ru = def.rampUp;   // visual only past the exit line: 3 m longer than the layout's run, so the slope stays gentle
      buildChannel(B, L, { from: c.clone(), out: n.clone().negate(), width: ru.width, len: Math.hypot(ru.to[0] - ru.from[0], ru.to[1] - ru.from[1]) + 3,
        rise: ru.rise, openH: sh.height, H, turn: 1, label: 'EXIT' });
    }
  }

  /**
   * Ramp channel beyond an opening, so it never ends in a black dead end. A short flat apron, the ramp, and a
   * flat landing at the top (or bottom) where the way turns to one side: the end wall faces you with a
   * painted arrow, the side wall over the landing opens into a short lit stub (sodium glow for the ways
   * out, cool tube light for the ramps down). The ceiling follows the floor; tube lights run down the
   * middle (instanced with the level's strips, so they switch with the level lights / circuit 4).
   * Lighting along the channel is baked into vertex colours. `turn` = +1 right, -1 left (facing out).
   */
  function buildChannel(B, L, { from, out, width, len, rise, openH, H, apron = 1.2, landing = 2.0, turn = 1,
    label = null, glow = 0xffa548, ceilHole = false }) {
    const side = V().crossVectors(out, Y).normalize();
    const ramp = Math.max(0.5, len - apron - landing), dL = apron + ramp;
    const k01 = (d) => Math.min(1, Math.max(0, (d - apron) / ramp));
    const fy = (d) => 0.012 + rise * k01(d);
    const cH = Math.max(openH, H - 0.2);
    const cy = (d) => cH + rise * k01(d);
    const P = (d, s, y) => from.clone().addScaledVector(out, d).addScaledVector(side, (s * width) / 2).setY(y);
    const fixtures = [];
    for (let d = apron + 0.9; d < len - 0.7; d += 2.3) fixtures.push(d);
    const gc = new THREE.Color(glow);
    const lightAt = (d) => Math.min(1.12, 0.42 + fixtures.reduce((a, f) => a + 0.62 * Math.exp(-((d - f) ** 2) / 1.8), 0));
    const shade = (g, warmK = 0) => {
      const Pp = g.attributes.position, col = new Float32Array(Pp.count * 3), v = V();
      for (let i = 0; i < Pp.count; i++) {
        v.fromBufferAttribute(Pp, i).sub(from);
        const d = v.dot(out), sAl = Math.min(1, Math.max(-1, (v.dot(side) / (width / 2)) * turn));
        const k = lightAt(d), w = Math.max(warmK, Math.exp(-(len - d) / 1.2) * 0.75 * (0.15 + 0.85 * (sAl + 1) / 2));
        col[i * 3] = k + w * gc.r * 0.9; col[i * 3 + 1] = k + w * gc.g * 0.9; col[i * 3 + 2] = k + w * gc.b * 0.9;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      return g;
    };
    /** Quad a-b-c-d facing `want` (either winding), UV in metres / 4. */
    const face = (a, b, c, d, want, uv, warmK = 0) => {
      let g = poly4(a, b, c, d, uv);
      if (V().fromBufferAttribute(g.attributes.normal, 0).dot(want) < 0) g = poly4(b, a, d, c, [uv[1], uv[0], uv[2], uv[3]]);
      B.add('ramp', shade(g, warmK));
    };
    const up = V(0, 1, 0), down = V(0, -1, 0), toEnd = out.clone().negate();
    const ds = new Set([0, apron, dL, len]);
    for (let d = apron + 1.2; d < dL - 0.3; d += 1.2) ds.add(+d.toFixed(3));
    const brk = [...ds].sort((a, b) => a - b);
    const W4 = width / 4, open = rise + 2.3;
    for (let i = 0; i < brk.length - 1; i++) {
      const d0 = brk[i], d1 = brk[i + 1], uv = [0, W4, d0 / 4, d1 / 4];
      face(P(d0, -1, fy(d0)), P(d0, 1, fy(d0)), P(d1, 1, fy(d1)), P(d1, -1, fy(d1)), up, uv);
      face(P(d0, -1, cy(d0)), P(d0, 1, cy(d0)), P(d1, 1, cy(d1)), P(d1, -1, cy(d1)), down, uv);
      for (const sd of [-1, 1]) {
        const inward = side.clone().multiplyScalar(-sd), wuv = [d0 / 4, d1 / 4, 0, cH / 4];
        if (sd === turn && d0 >= dL - 1e-6) {   // the opening into the turn: only a lintel over it
          if (cy(d0) > open + 0.05) face(P(d0, sd, open), P(d1, sd, open), P(d1, sd, cy(d1)), P(d0, sd, cy(d0)), inward, wuv);
          continue;
        }
        face(P(d0, sd, fy(d0)), P(d1, sd, fy(d1)), P(d1, sd, cy(d1)), P(d0, sd, cy(d0)), inward, wuv);
      }
      for (const sd of [-1, 1]) {   // kerbs
        if (sd === turn && d0 >= dL - 1e-6) continue;
        const a = P(d0, sd * (1 - 0.3 / width), fy(d0) + 0.08), b = P(d1, sd * (1 - 0.3 / width), fy(d1) + 0.08);
        B.add('props', beamBetween(a, b, 0.22, 0xb59a2a));
      }
    }
    // the turn wall facing you at the end, with its painted arrow: lit by the stub's lamp round the corner
    // (unlit, baked: brightest by the opening), so the arrow reads even when the channel's tubes are dead
    {
      let g = poly4(P(len, -1, fy(len)), P(len, 1, fy(len)), P(len, 1, cy(len)), P(len, -1, cy(len)), [0, W4, 0, cH / 4]);
      if (V().fromBufferAttribute(g.attributes.normal, 0).dot(toEnd) < 0) g = poly4(P(len, 1, fy(len)), P(len, -1, fy(len)), P(len, -1, cy(len)), P(len, 1, cy(len)), [W4, 0, 0, cH / 4]);
      const Pp = g.attributes.position, col = new Float32Array(Pp.count * 3), v = V();
      const wt = new THREE.Color(1, 1, 1).lerp(gc, 0.45).multiplyScalar(1.9);
      for (let i = 0; i < Pp.count; i++) {
        const t = Math.min(1, Math.max(0, (v.fromBufferAttribute(Pp, i).sub(from).dot(side) * turn + width / 2) / width));   // 1 = opening side
        const k = 0.07 + 0.27 * t * t;
        col[i * 3] = wt.r * k; col[i * 3 + 1] = wt.g * k; col[i * 3 + 2] = wt.b * k;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      B.add('sodium', g);
    }
    if (label) {
      const tex = DX.rampArrowTexture(label, turn > 0);
      const lw = Math.min(width - 0.6, 3.0), lh = lw / 2;
      const c = P(len - 0.012, 0, rise + 1.45).addScaledVector(side, -turn * 0.35);
      const R = side.clone();                       // viewer's right on a wall facing back down the ramp
      const m = new THREE.Mesh(quad(c.clone().addScaledVector(R, -lw / 2).add(V(0, -lh / 2, 0)), R.clone().multiplyScalar(lw), V(0, lh, 0)),
        surf({ map: tex, transparent: true, alphaTest: 0.05, depthWrite: false, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
          emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.32 }));   // reflective paint catching the stub's light
      m.renderOrder = 1;
      L.group.add(m);
    }
    // the stub round the corner: floor, ceiling, two side walls and a lit end wall
    const SD = 1.5, sdir = side.clone().multiplyScalar(turn), sh = open;
    // the stub is lit by a lamp round the corner: unlit surfaces with the light baked in (they read in the
    // dark on B1 too, like a lit way out), brightest on the far wall
    const S0 = (d, k, y) => P(d, turn, y).addScaledVector(sdir, k);
    const tint = new THREE.Color(1, 1, 1).lerp(gc, 0.55).multiplyScalar(1.9);   // concrete map is dark: lift it
    const lit = (g, k0, k1) => {
      const Pp = g.attributes.position, col = new Float32Array(Pp.count * 3), v = V();
      for (let i = 0; i < Pp.count; i++) {
        const t = (v.fromBufferAttribute(Pp, i).sub(from).dot(sdir) - width / 2) / SD;   // 0 at the opening, 1 at the far wall
        const k = k0 + (k1 - k0) * Math.min(1, Math.max(0, t));
        col[i * 3] = tint.r * k; col[i * 3 + 1] = tint.g * k; col[i * 3 + 2] = tint.b * k;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      return g;
    };
    const sface = (a, b, c, d, want, k0, k1) => {
      let g = poly4(a, b, c, d, [0, 1, 0, 1]);
      if (V().fromBufferAttribute(g.attributes.normal, 0).dot(want) < 0) g = poly4(b, a, d, c, [1, 0, 0, 1]);
      B.add('sodium', lit(g, k0, k1));
    };
    sface(S0(dL, 0, rise + 0.012), S0(dL, SD, rise + 0.012), S0(len, SD, rise + 0.012), S0(len, 0, rise + 0.012), up, 0.18, 0.4);
    sface(S0(dL, 0, sh), S0(dL, SD, sh), S0(len, SD, sh), S0(len, 0, sh), down, 0.1, 0.28);
    sface(S0(dL, 0, rise), S0(dL, SD, rise), S0(dL, SD, sh), S0(dL, 0, sh), out, 0.14, 0.38);
    sface(S0(len, 0, rise), S0(len, SD, rise), S0(len, SD, sh), S0(len, 0, sh), toEnd, 0.14, 0.38);
    sface(S0(dL, SD, rise), S0(len, SD, rise), S0(len, SD, sh), S0(dL, SD, sh), sdir.clone().negate(), 0.42, 0.42);
    const lampAt = S0((dL + len) / 2, SD - 0.12, sh - 0.25);
    B.add('glow', box(0.08, 0.12, 0.55, 0, 0, 0, gc.getHex(), new THREE.Matrix4().makeRotationY(Math.atan2(out.x, out.z)).setPosition(lampAt)));
    const gs = sprite(glowTex, gc.getHex(), 3.2, 0.55);      // peeks out of the opening: seen from the bottom
    gs.position.copy(S0((dL + len) / 2, 0.15, sh - 0.35));
    L.group.add(gs);
    // tube lights down the middle, under the sloping ceiling
    for (const d of fixtures) {                    // across the channel, like the garage strips
      const c = P(d, 0, cy(d) - 0.1);
      B.add('props', beamBetween(c.clone().addScaledVector(side, -0.78).add(V(0, 0.045, 0)), c.clone().addScaledVector(side, 0.78).add(V(0, 0.045, 0)), 0.22, 0xb9b8b0, 0.07));
      (L.extraStrips ||= []).push({ at: [c.x, c.z], y: c.y - 0.015, dir: [side.x, 0, side.z], dead: !L.def.lit });
    }
    if (ceilHole) {
      const rect = (a, b) => ({ x: [Math.min(a.x, b.x), Math.max(a.x, b.x)], z: [Math.min(a.z, b.z), Math.max(a.z, b.z)] });
      (L.ceilHoles ||= []).push(rect(P(0, -1, 0), P(len, 1, 0)), rect(S0(dL, 0, 0), S0(len, SD, 0)));
    }
  }

  /** Striped barrier rail across a blocked opening (why you can't go back down). */
  function buildBarrier(B, from, R, width, n) {
    const c = from.clone().addScaledVector(n, -0.35);
    for (const s of [-1, 1]) { const p = c.clone().addScaledVector(R, s * (width / 2 - 0.2)); B.add('props', box(0.12, 1.1, 0.12, p.x, 0.55, p.z, 0x2a2a2a)); }
    const seg = 10, len = width - 0.4;
    for (let i = 0; i < seg; i++) {
      const t0 = -len / 2 + (i / seg) * len, t1 = t0 + len / seg;
      B.add('props', beamBetween(c.clone().addScaledVector(R, t0).setY(1.0), c.clone().addScaledVector(R, t1).setY(1.0), 0.1, i % 2 ? 0x161616 : 0xd8b018));
    }
    sign(B, 'NOENTRY', c.clone().setY(1.35).addScaledVector(n, 0.07), n, 0.6);
  }

  // ---- cameras: housing, pole, LED (live only) ----
  function buildCamera(B, L, c) {
    const H = L.def.ceilingY;
    const p = toV3(c.position), target = toV3(c.lookAt);
    const dead = !c.live && !c.frozen;
    if (dead) target.y -= 1.6;                  // dead cams droop
    const o = new THREE.Object3D();
    o.position.copy(p);
    o.lookAt(target);
    if (dead) o.rotateZ(0.25);
    o.scale.setScalar(1.5);                     // a bit larger than life: they have to be found
    o.updateMatrix();
    const m = o.matrix;
    B.add('props', box(0.15, 0.14, 0.34, 0, 0, 0, 0xc9c7bf, m));
    B.add('props', box(0.19, 0.02, 0.42, 0, 0.085, 0.03, 0xb5b3ab, m));
    B.add('props', cyl(0.05, 0.04, 0, 0, 0.18, 0x0b0b0c, { axis: 'z', m }));
    B.add('props', cyl(0.032, 0.02, 0, 0, 0.2, c.live ? 0x1c2a3a : 0x202020, { axis: 'z', m }));
    if (H - p.y > 0.02) B.add('props', cyl(0.03, H - p.y, p.x, (H + p.y) / 2, p.z, 0x6a6a6a));
    B.add('props', box(0.12, 0.02, 0.12, p.x, H - 0.01, p.z, 0x6a6a6a));
    let led = null, halo = null;
    if (c.live) {
      led = sprite(glowTex, 0xff1a10, L.def.lit ? 0.24 : 0.42, 0.6);
      led.position.copy(V(0.05, 0.05, 0.172).applyMatrix4(m));
      L.group.add(led);
      // Every live camera gets its own big halo, so cameras that see you (solid) and nearby ones (pulsing) are as easy to spot as the talking one.
      halo = sprite(glowTex, 0xff3a22, 1.3, 0);
      halo.position.copy(led.position);
      L.group.add(halo);
    }
    cams[c.id] = { id: c.id, level: L.id, live: !!c.live, led, halo, linked: false, talking: false, seeing: false, near: false, position: p.clone(), base: led ? led.scale.x : 0, phase: (c.id.charCodeAt(3) || 0) * 0.37 };
  }

  // ---- strip lights: fixtures merged, tubes instanced (colour per instance = on/off/flicker) ----
  function buildTubes(B, L) {
    const def = L.def, H = def.ceilingY;
    let strips = (def.lights?.strips || []).map((s) => ({ ...s }));
    if (!strips.length && !def.lit) {   // B1: dead tubes (they only flash when the breaker is tried)
      for (const z of [-9, -3, 3, 9]) for (const x of [-10.5, -3.5, 3.5, 10.5, 17.5]) {
        if ((def.blocks || []).some((b) => x > b.x[0] - 1 && x < b.x[1] + 1 && z > b.z[0] - 0.3 && z < b.z[1] + 0.3)) continue;
        strips.push({ at: [x, z], axis: 'x', dead: true });
      }
    }
    for (const s of strips) {
      const [x, z] = s.at, ax = s.axis === 'z';
      B.add('props', box(ax ? 0.22 : 1.55, 0.07, ax ? 1.55 : 0.22, x, H - 0.06, z, 0xb9b8b0));
    }
    strips = strips.concat((L.extraStrips || []).map((s) => ({ ...s })));   // ramp tubes (own height and slope)
    const tubes = new THREE.InstancedMesh(new THREE.BoxGeometry(1.42, 0.045, 0.1), M.tube.clone(), Math.max(1, strips.length));
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
    const X = V(1, 0, 0);
    strips.forEach((s, i) => {
      if (s.dir) q.setFromUnitVectors(X, V(...s.dir).normalize());
      else q.setFromAxisAngle(Y, s.axis === 'z' ? Math.PI / 2 : 0);
      tubes.setMatrixAt(i, m4.compose(V(s.at[0], s.y ?? H - 0.115, s.at[1]), q, V(1, 1, 1)));
      tubes.setColorAt(i, new THREE.Color(1, 1, 1));
      if (s.bright) {
        const g = sprite(glowTex, 0xfff2d8, 2.2, 0.55);
        g.position.set(s.at[0], H - 0.2, s.at[1]);
        L.group.add(g);
        L.brightGlow = g;
      }
    });
    tubes.count = strips.length;
    tubes.name = 'tubes';
    L.group.add(tubes);
    L.tubes = tubes;
    L.strips = strips;
  }

  /**
   * High tier: a downward SpotLight at point light `p` (same colour, intensity, reach) that casts the
   * level's one shadow. Its cone is nearly a hemisphere; shadow.focus narrows only the depth map, so
   * the light looks like the point light below the lamp and casts within ~60 degrees of straight down.
   * The point light stays on as a dim fill (`fill` of its power, the spot takes `key`): the spot alone
   * leaves the ceiling round the B2 lamp black and the D-106 wall outside the B1 junction cone dark.
   */
  function shadowSpot(L, p, entry, { fill = 0.35, key = 0.8 } = {}) {
    const s = new THREE.SpotLight(p.color, p.intensity, p.distance, 1.42, 0.35, p.decay);
    s.position.copy(p.position);
    s.target.position.set(p.position.x, 0, p.position.z);
    s.shadow.focus = 0.8;
    s.shadow.bias = -0.0006;
    s.shadow.normalBias = 0.025;
    s.shadow.camera.near = 0.2;
    s.shadow.camera.far = p.distance;
    s.userData.prio = 0;
    s.visible = false;
    L.group.add(s, s.target);
    L.points.push({ light: s, on: entry.on, dist: entry.dist, tag: entry.tag, spotFor: entry });
    (L.shadowRigs ||= []).push({ spot: s, point: entry, fill, key });
  }
  /** A spot that is always the level's shadow caster on High (the EXIT streetlight). */
  function registerShadowSpot(L, spot) { (L.shadowRigs ||= []).push({ spot, point: null }); }

  /** Which lights are in the shader now: tag state (main = level lights on), tier budget, shadow rig. */
  function applyLightBudget(L) {
    const P = quality.p;
    const low = Number.isFinite(P.maxPointLights);
    for (const e of L.points) {
      e.light.userData.qOff = false;
      if (e.dist == null) e.dist = e.light.distance;                       // lights added by world_v6 (circuit 4)
      if (e.light.userData.prio == null) e.light.userData.prio = e.on * e.dist;
    }
    for (const r of L.shadowRigs || []) {
      const hi = !!P.shadows;
      r.spot.castShadow = hi;
      if (hi && r.spot.shadow.mapSize.x !== P.shadowMapSize) { r.spot.shadow.mapSize.set(P.shadowMapSize, P.shadowMapSize); r.spot.shadow.map?.dispose(); r.spot.shadow.map = null; }
      if (r.point) {
        const sp = L.points.find((e) => e.spotFor === r.point).light;
        sp.userData.qOff = !hi;
        sp.userData.qScale = r.key;
        r.point.light.userData.qScale = hi ? r.fill : 1;
      }
    }
    // 'dark' = the emergency bulkheads that light only while the level's lighting is cut (world_dark.js)
    const tagOn = (e) => (e.tag === 'main' ? L.lightsOn : e.tag === 'dark' ? !L.lightsOn : true);
    if (low) {
      // greedy: highest priority first, discounted near lights already kept (spread over the floor)
      const cand = L.points.filter((e) => e.light.isPointLight && tagOn(e) && !e.light.userData.qOff);
      // B1 (lit after the circuit-4 reset): 7 ceiling lights in one big room, so spread the picks as far
      // as possible (a 9 m spread drops the gate and car rows on the south side).
      const R = L.id === 'B1' ? 24 : 9;
      const kept = [];
      while (cand.length && kept.length < P.maxPointLights) {
        let best = -1, bs = -Infinity;
        cand.forEach((e, i) => {
          const near = kept.reduce((m, k) => Math.min(m, k.light.position.distanceTo(e.light.position)), Infinity);
          const sc = e.light.userData.prio * Math.min(1, near / R);
          if (sc > bs) { bs = sc; best = i; }
        });
        kept.push(cand.splice(best, 1)[0]);
      }
      for (const e of cand) e.light.userData.qOff = true;
    }
    for (const e of L.points) {
      const vis = tagOn(e) && !e.light.userData.qOff;
      e.light.visible = vis;
      e.light.intensity = vis ? e.on * (e.light.userData.qScale ?? 1) : 0;
      if (e.light.isPointLight) e.light.distance = e.dist * (low && vis ? 1.25 : 1);   // Low: the kept lights reach a little further
    }
    L.hemi.mul = low ? 1.3 : 1;
  }

  // ---- lights ----
  // Every point light has userData.prio (intensity x distance). quality.p.maxPointLights (Low) keeps
  // the best of the lights that are on, spread over the floor; the rest get userData.qOff and drop out
  // of the shader's light loop (setLights and the circuit toggles respect it). High: one shadow-casting
  // spot per level (a single depth pass) stands in for that level's key point light.
  function buildLights(L) {
    const id = L.id, def = L.def;
    const [sky, ground, hi] = HEMI[id];
    const hemi = new THREE.HemisphereLight(sky, ground, hi);
    L.group.add(hemi);
    L.hemi = { light: hemi, on: hi, off: id === 'B1' ? hi : hi * 0.15 };
    const add = ([x, y, z, col, i, d, dec], tag = 'main', prio = null) => {
      const p = new THREE.PointLight(col, i, d, dec);
      p.position.set(x, y, z);
      p.userData.prio = prio ?? i * d;
      L.group.add(p);
      L.points.push({ light: p, on: i, dist: d, tag });
      return p;
    };
    (POINTS[id] || []).forEach((pt, k) => {
      const p = add(pt, 'main', k === 0 && id === 'B2' ? 1e6 : null);   // the strip over the yellow car always stays
      if (k === 0 && id === 'B2') shadowSpot(L, p, L.points[L.points.length - 1]);
    });
    for (const [x, z] of def.lights?.emergency || []) {
      const p = add([x, def.ceilingY - 0.35, z, 0xffcf98, 8, 9, 1.6], 'emergency');
      if (id === 'B1' && x === -12 && z === -3) shadowSpot(L, p, L.points[L.points.length - 1], { fill: 0.6, key: 0.55 });   // the junction by D-106
    }
    const col = new THREE.Color();
    L.setLights = (on) => {
      L.lightsOn = on;
      applyLightBudget(L);
      if (L.rampGlow) L.rampGlow.value = on && (L.def.lit || L.powered) ? 0.45 : 0;   // channel tubes on
      hemi.intensity = (on ? (L.powered && L.hemi.onV6 ? L.hemi.onV6 : L.hemi.on) : L.hemi.off) * (L.hemi.mul || 1);
      L.strips.forEach((s, i) => L.tubes.setColorAt(i, col.setScalar(s.dead && !L.powered ? 0.05 : on ? 1 : 0.05)));
      if (L.tubes.instanceColor) L.tubes.instanceColor.needsUpdate = true;
      if (L.brightGlow) L.brightGlow.visible = on;
    };
    // Flickering tubes (B2): mostly on, with bursts of stutter.
    const flick = L.strips.map((s, i) => (s.flicker ? i : -1)).filter((i) => i >= 0);
    if (flick.length) {
      L.tick.push((dt, t) => {
        if (!L.lightsOn) return;
        flick.forEach((k, i) => {
          const slot = Math.floor(t * 14 + i * 37);
          const burst = Math.sin(t * 0.7 + i * 2.1) > 0.55;
          const h = Math.abs(Math.sin(slot * 12.9898 + i * 78.233) * 43758.5453) % 1;
          L.tubes.setColorAt(k, col.setScalar(burst ? (h < 0.5 ? 0.08 : 1) : (h < 0.03 ? 0.25 : 1)));
        });
        L.tubes.instanceColor.needsUpdate = true;
      });
    }
    // The "behind you" beat (World.flickerStrip): one tube stutters for a few seconds, then steady again.
    L.stutter = null;
    L.tick.push((dt, t) => {
      const s = L.stutter;
      if (!s) return;
      s.left -= dt;
      const done = s.left <= 0 || !L.lightsOn;
      const h = Math.abs(Math.sin(Math.floor(t * 18) * 12.9898) * 43758.5453) % 1;
      L.tubes.setColorAt(s.k, col.setScalar(done ? (L.lightsOn ? 1 : 0.05) : h < 0.45 ? 0.06 : h < 0.6 ? 0.4 : 1));
      L.tubes.instanceColor.needsUpdate = true;
      if (done) L.stutter = null;
    });
    // A failed switch-on (B1, breaker tripped): tubes stutter and the room flashes, then dark.
    L.strike = null;
    L.tick.push((dt) => {
      const s = L.strike;
      if (!s) return;
      s.t += dt;
      const seq = [[0.0, 0.9], [0.07, 0], [0.22, 0.55], [0.28, 0], [0.5, 1], [0.78, 0.25], [0.86, 0.8], [1.0, 0]];
      let v = 0;
      for (const [t0, val] of seq) if (s.t >= t0) v = val;
      L.strips.forEach((_, i) => L.tubes.setColorAt(i, col.setScalar(0.05 + 0.95 * v)));
      L.tubes.instanceColor.needsUpdate = true;
      hemi.intensity = L.hemi.off + v * 2.2;
      if (s.t >= 1.05) { L.strike = null; L.setLights(false); s.done(); }
    });
  }

  const extras = installExtras({
    M, glowTex, gates, scene, floorTex, rep, atlas, plateTex, noteTex, sign, buildRoom, addCar, registerShadowSpot, surf, quality: QB,
  });
  const v6 = installV6({ M, glowTex, gates, buildRoom, reveal, surf, quality: QB });
  const dark = installDark({ M, glowTex, gates });   // lights-out route

  // =========================================================================
  // Build all levels
  // =========================================================================
  for (const id of LEVEL_ORDER) {
    levels[id] = buildLevel(id);
    root.add(levels[id].group);
  }
  building = null;

  // =========================================================================
  // Gate animation (time-based; a timer fallback so awaits never hang)
  // =========================================================================
  function setState(g, s) { if (g.state !== s) { g.state = s; colliderCache = null; } }
  function animate(g, to, sec, curve, onDone) {
    if (g.anim && g.anim.to === to) return new Promise((r) => g.anim.resolvers.push(r));
    const prev = g.anim;
    if (prev) { g.anim = null; clearTimeout(prev.timer); prev.resolvers.forEach((r) => r()); }
    return new Promise((resolve) => {
      const instant = !levels[g.level].group.visible || sec <= 0.01 || Math.abs(g.value - to) < 1e-4;
      if (instant) { g.value = to; g.apply(to); onDone?.(); resolve(); return; }
      const a = g.anim = { from: g.value, to, t0: performance.now(), ms: sec * 1000, curve, onDone, resolvers: [resolve] };
      a.timer = setTimeout(() => stepGate(g, Infinity), a.ms + 400);
    });
  }
  function stepGate(g, now) {
    const a = g.anim;
    if (!a) return;
    const p = Math.min(1, Math.max(0, (now - a.t0) / a.ms));
    g.value = a.from + (a.to - a.from) * a.curve(p);
    g.apply(g.value);
    if (p >= 1) {
      g.anim = null;
      clearTimeout(a.timer);
      g.value = a.to;
      g.apply(a.to);
      a.onDone?.();
      a.resolvers.forEach((r) => r());
    }
  }

  function openDoorImpl(g, crack) {
    const to = crack ? DOOR_CRACK : g.full;
    if (!crack && g.state === 'open' && !g.anim) return Promise.resolve();
    setState(g, crack ? 'cracking' : 'opening');
    const sec = crack ? CRACK_SEC : (g.sec || DOOR_SEC) * Math.max(0.3, 1 - g.value / g.full);
    return animate(g, to, sec, ease.out, () => setState(g, crack ? 'cracked' : 'open'));
  }
  function openShutterImpl(g) {
    if (g.state === 'open' && !g.anim) return Promise.resolve();
    setState(g, 'opening');
    const sec = (SHUTTER_SEC[g.id] || SHUTTER_DEFAULT_SEC) * (1 - g.value);
    return animate(g, 1, sec, ease.shutter, () => setState(g, 'open'));
  }

  // =========================================================================
  // Public API (ARCHITECTURE.md "World")
  // =========================================================================
  const doorPos = (id, y = 1.2) => { const d = DOORS[id]; return d ? V(d.at[0], d.isShutter ? 1.3 : y, d.at[1]) : null; };
  const objectPositions = {
    plateSpot: () => toV3(LEVELS.B2.plateSpot.position),
    plateBox: () => toV3(LEVELS.B2.plateBox.position),
    knock: () => toV3(LEVELS.B1.points.knock),
    gateMotor: () => toV3(LEVELS.B1.points.gateMotor),
    junction: () => V(LEVELS.B1.points.junction[0], 1.2, LEVELS.B1.points.junction[1]),
    playerCar: () => { const c = LEVELS.B2.cars.find((k) => k.player) || LEVELS.B2.cars[0]; return V(c.at[0], 0.8, c.at[1]); },
    stairGap: () => { const d = DOORS['D-106']; return V(d.at[0] + d.width / 2 - 0.05, 1.2, d.at[1] - 0.05); },
    exitDoor: () => doorPos('S-001'),
    daveDoor: () => doorPos('D-006'),
    streetLight: () => { const s = LEVELS.EXIT.street.streetlight; return V(s[0], 5.5, s[2]); },
    dave: () => { const p = World.dave.position(); return V(p.x, 1.6, p.z); },
    kemi: () => { const p = World.dave.position(); return V(p.x, 1.6, p.z); },
    guard: () => { const p = World.guard.position(); return p ? V(p.x, 1.65, p.z) : null; },
    nightGuard: () => { const p = World.guard.position(); return p ? V(p.x, 1.65, p.z) : null; },
  };

  const World = {
    root,
    get level() { return current; },
    /** Shared materials (props = vertex-coloured surfaces, glass, car, ...): figures and the desk reuse them. */
    get materials() { return M; },
    /** Re-apply the runtime parts of quality.p (light budget, shadows, FOV ray count). main.js compiles after. */
    applyQuality() {
      const sh = !!quality.p.shadows;
      for (const L of Object.values(levels)) {
        L.setLights(L.lightsOn);
        if (L.shadowOn !== sh) {
          L.shadowOn = sh;
          L.group.traverse((o) => { if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
        }
      }
      fov?.setRays?.(quality.p.fovRays);
      fovCheckAt = -1e9;
    },

    setLevel(id) {
      if (!levels[id]) { console.warn('[world] unknown level', id); return; }
      current = id;
      colliderCache = null;
      fovCheckAt = -1e9;
      for (const [k, L] of Object.entries(levels)) L.group.visible = k === id;
      const f = LEVELS[id].fog, lit = levels[id].powered;
      const fc = f ? (lit ? LIT_FOG_COLOR : f.color) : 0x000000;
      scene.fog = f ? new THREE.Fog(fc, f.near, lit ? LIT_FOG_FAR : f.far) : null;
      scene.background = new THREE.Color(fc);
    },

    update(dt = 0, t = performance.now() / 1000) {
      const now = performance.now();
      for (const g of Object.values(gates)) if (g.anim) stepGate(g, now);
      const L = levels[current];
      if (!L) return;
      for (const fn of L.tick) { try { fn(dt, t); } catch (e) { if (!fn.failed) { fn.failed = true; console.error('[world] tick', e); } } }
      // ticks that run whatever level is shown (the B1 patrol guard, seen on Dave's desk feed from B2)
      for (const LL of Object.values(levels)) for (const fn of LL.anyTick || []) { try { fn(dt, t); } catch (e) { if (!fn.failed) { fn.failed = true; console.error('[world] anyTick', e); } } }
      v6.update(L, Object.values(cams).filter((c) => c.level === current), t);
      // camera FOV light on the floor: rebuilt when doors change (checked twice a second)
      try {
        if (!fov) fov = createFov(levels, cams, { rays: quality.p.fovRays });
        if (now - fovCheckAt > 500) { fovCheckAt = now; fov.build(current, World.openSet()); }
        fov.update(current, t);
      } catch (e) { if (!fovFailed) { fovFailed = true; console.error('[world] fov', e); } }
    },
    setFovVisible(v) { if (fov) fov.setEnabled(v); },
    // run fn() with level `id` shown instead of the current one (its group, fog and background), then put the
    // current level back. Dave's desk renders a camera on another floor this way (the guard-on-CCTV beat).
    withLevel(id, fn) {
      if (!levels[id] || id === current || !levels[current]) return fn();
      const fog0 = scene.fog, bg0 = scene.background;
      const f = LEVELS[id].fog, lit = levels[id].powered;
      const fc = f ? (lit ? LIT_FOG_COLOR : f.color) : 0x000000;
      const C = (levelFog[id] ||= {});
      if (f && (!C.fog || C.key !== `${fc}:${lit}`)) { C.fog = new THREE.Fog(fc, f.near, lit ? LIT_FOG_FAR : f.far); C.key = `${fc}:${lit}`; }
      levels[current].group.visible = false; levels[id].group.visible = true;
      scene.fog = f ? C.fog : null;
      scene.background = (C.bg ||= new THREE.Color()).set(fc);
      try { return fn(); } finally {
        levels[id].group.visible = false; levels[current].group.visible = true;
        scene.fog = fog0; scene.background = bg0;
      }
    },
    // "behind you" beat: the tube nearest (x, z) stutters for `sec` seconds (lights on only). False = no tube.
    flickerStrip(x, z, sec = 2.5) {
      const L = levels[current];
      if (!L || !L.strips || !L.lightsOn) return false;
      let k = -1, bd = Infinity;
      L.strips.forEach((s, i) => { const d = Math.hypot(s.at[0] - x, s.at[1] - z); if (d < bd) { bd = d; k = i; } });
      if (k < 0 || bd > 8) return false;
      L.stutter = { k, left: sec };
      return true;
    },

    colliders() {
      if (!current) return [];
      if (!colliderCache) colliderCache = collidersFor(current, World.openSet());
      return colliderCache;
    },
    openSet() {
      const s = new Set();
      for (const g of Object.values(gates)) if (g.state === 'open' && !g.anim) s.add(g.id);
      return s;
    },
    isOpen(id) { const g = gates[id]; return !!g && g.state === 'open' && !g.anim; },

    openDoor(id, { crack = false } = {}) {
      const g = gates[id];
      if (!g) { console.warn('[world] openDoor: unknown', id); return Promise.resolve(); }
      return g.kind === 'door' ? openDoorImpl(g, crack) : openShutterImpl(g);
    },
    closeDoor(id, { slam = false } = {}) {
      const g = gates[id];
      if (!g) return Promise.resolve();
      if (g.kind !== 'door') return World.closeShutter(id);
      setState(g, 'closed');
      return animate(g, 0, slam ? SLAM_SEC : (g.sec || CLOSE_SEC) * Math.max(0.3, g.value / g.full), slam ? ease.in : ease.inOut);
    },
    openShutter(id) {
      const g = gates[id];
      if (!g) { console.warn('[world] openShutter: unknown', id); return Promise.resolve(); }
      return g.kind === 'shutter' ? openShutterImpl(g) : openDoorImpl(g, false);
    },
    // Extra (not in the contract): roll a shutter back down (debug jumps / resets).
    closeShutter(id) {
      const g = gates[id];
      if (!g) return Promise.resolve();
      if (g.kind !== 'shutter') return World.closeDoor(id);
      setState(g, 'closed');
      return animate(g, 0, SHUTTER_CLOSE_SEC * g.value, ease.fall);
    },

    cameraPosition(camId) {
      const c = cams[camId];
      return c ? c.position.clone() : null;
    },
    setCameraState(camId, flags = {}) {
      const c = cams[camId];
      if (!c) return;
      if ('linked' in flags) c.linked = !!flags.linked;
      if ('talking' in flags) c.talking = !!flags.talking;
      if ('seeing' in flags) c.seeing = !!flags.seeing;   // every camera that sees you lights up
      if ('near' in flags) c.near = !!flags.near;         // ...and nearby live cameras glow
    },
    // debug (tests): every camera's light state and what its LED/halo actually show this frame
    camStates() {
      return Object.values(cams).map((c) => ({ id: c.id, level: c.level, live: c.live, linked: c.linked, talking: c.talking, seeing: !!c.seeing, near: !!c.near,
        led: c.led ? +c.led.material.opacity.toFixed(2) : null, ledScale: c.led ? +c.led.scale.x.toFixed(2) : null,
        halo: c.halo ? +(c.halo.visible ? c.halo.material.opacity : 0).toFixed(2) : null, pos: [c.position.x, c.position.y, c.position.z].map((v) => +v.toFixed(1)) }));
    },
    setCameraTalking(camId, on) { World.setCameraState(camId, { talking: on }); },   // shorthand for setCameraState

    // ---- set pieces built by world_v6.js ----
    setLiftPower(on) { v6.api.setLiftPower(on); },
    setLiftFault(on) { v6.api.setLiftFault(on); },   // the lift's service light (landing door fault)
    showDaveSlip(on) { v6.api.showDaveSlip(on); },
    hideKeyRing() { v6.api.hideKeyRing(); },
    unchainFireDoor() { v6.api.unchainFireDoor(); },
    alarmStrobe(on) { v6.api.alarmStrobe(on); },
    // ---- lights-out route (world_dark.js) ----
    /** B2 lighting cut (on = true: dark, emergency bulkheads, the photoluminescent strip glows) or restored. */
    setDark(levelId, on) { return levelId === 'B2' ? dark.api.setDark(on) : Promise.resolve(); },
    /** Is this level's lighting cut (CCTV goes to night vision)? */
    levelDark(levelId) { return dark.api.isDark(levelId); },
    /** The EX-B2 maglock status LED: red locked, green released. */
    setMaglock(locked) { dark.api.setMaglock(locked); },

    // setLevelLights('B1', true) = circuit 4 reset: B1 lit for real (tubes on, fog out to LIT_FOG_FAR).
    // The failed switch-on (stutter, flash, dark) is setLevelLights(id, true, { fail: true }).
    setLevelLights(levelId, on, { fail = false } = {}) {
      const L = levels[levelId];
      if (!L) return Promise.resolve();
      if (!L.def.lit) {
        L.powered = !!on && !fail;
        if (current === levelId && scene.fog && L.def.fog) {
          scene.fog.far = L.powered ? LIT_FOG_FAR : L.def.fog.far;
          scene.fog.color.setHex(L.powered ? LIT_FOG_COLOR : L.def.fog.color);
          scene.background?.setHex?.(L.powered ? LIT_FOG_COLOR : L.def.fog.color);
        }
      }
      if (!L.def.lit && on && fail) {   // the breaker is tripped: the tubes stutter, flash, die
        return new Promise((resolve) => {
          L.strike = { t: 0, done: resolve };
          if (!L.group.visible) { L.strike = null; L.setLights(false); resolve(); }
          setTimeout(() => { if (L.strike) { L.strike = null; L.setLights(false); resolve(); } }, 2500);
        });
      }
      L.strike = null;
      L.setLights(!!on);
      return Promise.resolve();
    },

    objectPosition(name) {
      if (typeof name === 'string' && name.startsWith('door:')) return doorPos(name.slice(5));
      if (typeof name === 'string' && name.startsWith('camera:')) return World.cameraPosition(name.slice(7));
      const f = objectPositions[name] || v6.api.objectPositions[name];
      return f ? f() : null;
    },

    showGlimpse(on) {
      const G = levels.B1?.glimpse;
      if (!G) return;
      G.on = !!on;
      G.t = 0;
      G.cone.visible = G.on;
      G.hand.visible = G.on;
      G.spot.visible = G.on;     // lights not in use are out of the light count
      if (!G.on) { G.spot.intensity = 0; G.leakMat.opacity = 0; G.spillMat.opacity = 0; }
    },

    closeUpCanvas(id) {
      if (id === 'plate') return plateTex.image;
      if (id === 'daveNote') return noteTex.image;
      return v6.api.closeUpCanvas(id);
    },

    get dave() { return daveApi; },
    get kemi() { return daveApi; },        // the `dave` figure is Kemi (CCTV engineer)
    // the night guard (EXIT only): showAt / walkTo(->Promise) / position / hide / lookAt / turnTo
    get guard() { return levels.EXIT.guard; },
    // the night guard on B1 for the guard-on-CCTV beat (same API; B1-only, walks whatever level is shown)
    get patrol() { return levels.B1.guard; },

    // live linkable cameras that see (x, z) on the current level, nearest first (ctx.seen_by)
    seenBy(x, z, levelId = current) { return levelId ? seenBy(levelId, x, z, World.openSet()) : []; },

    // Extra: everything back to its start state (debug jumps). Instant, no sounds.
    reset() {
      for (const g of Object.values(gates)) { if (g.anim) { clearTimeout(g.anim.timer); g.anim.resolvers.forEach((r) => r()); g.anim = null; } g.value = 0; g.apply(0); g.state = 'closed'; }
      colliderCache = null;
      World.showGlimpse(false);
      levels.EXIT.dave.reset();
      levels.EXIT.guard?.reset();
      levels.B1.guard?.reset();
      for (const c of Object.values(cams)) { c.linked = false; c.talking = false; }
      for (const L of Object.values(levels)) { L.strike = null; L.powered = false; L.setLights(!!L.def.lit); }
      v6.api.reset();
      dark.api.reset();
      if (current) World.setLevel(current);
    },

    debugState() {
      const doors = {};
      for (const g of Object.values(gates)) doors[g.id] = { state: g.state, value: +g.value.toFixed(3), animating: !!g.anim };
      const camsOut = {};
      for (const c of Object.values(cams)) camsOut[c.id] = { level: c.level, live: c.live, linked: c.linked, talking: c.talking };
      const d = levels.EXIT.dave;
      return {
        level: current, open: [...World.openSet()], doors, cams: camsOut,
        dave: { visible: d.visible, s: +d.progress.toFixed(2), speed: +d.speed.toFixed(2), length: +d.length.toFixed(2), exitS: +d.exitS.toFixed(2) },
        guard: levels.EXIT.guard?.debug(),
        glimpse: !!levels.B1?.glimpse?.on, lights: Object.fromEntries(Object.entries(levels).map(([k, L]) => [k, L.lightsOn])),
        closeups: Object.keys(CLOSEUPS),
        v6: { ...v6.api.debug(), b1Powered: !!levels.B1?.powered }, dark: dark.api.debug(),
      };
    },
  };

  // world.dave: the EXIT-run API (show/hide/setProgress/...) plus showAt(levelId, [x, z], yaw).
  // B1: a standing Dave beside D-106 (separate figure). EXIT: the run figure, put at the nearest
  // point of its path (the director then drives setProgress).
  const exitDave = levels.EXIT.dave;
  const daveApi = new Proxy(exitDave, {
    get(target, prop) {
      if (prop === 'showAt') {
        return (levelId, at, yaw) => {
          if (levelId === 'B1') { v6.api.showB1Dave(at, yaw); return; }
          if (levelId === 'EXIT') {
            const path = LEVELS.EXIT.dave.path;
            let best = 0, bestD = Infinity;
            for (let s = 0; s <= target.length; s += 0.1) {
              const p = pointAlong(path, s), d = Math.hypot(p.x - at[0], p.z - at[1]);
              if (d < bestD) { bestD = d; best = s; }
            }
            target.setProgress(best);
            target.show();
            if (yaw != null) target.lookAt(null);
          }
        };
      }
      if (prop === 'hideAt') return (levelId) => { if (levelId === 'B1') v6.api.hideB1Dave(); else target.hide(); };
      if (prop === 'reset') return () => { v6.api.hideB1Dave(); target.reset(); };
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
    set(target, prop, value) { return Reflect.set(target, prop, value, target); },
  });

  World.setLevel('B2');
  return World;
}
