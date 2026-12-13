// player.js: first-person movement, collision and level exits.
//
// createPlayer({ camera, domElement, world }) -> Player (see ARCHITECTURE.md).
//
// The camera is the player's head: this module owns camera.position every frame
// (feet + eye height + head bob). Mouse look is three's PointerLockControls; it
// owns camera rotation (Euler YXZ), whose .y is exactly the layout.js yaw
// convention (0 = facing -Z, +PI/2 = facing -X).
//
// Collision is circle-vs-AABB on the XZ plane against world.colliders() (= layout
// collidersFor(level, world.openSet())), plus safety jambs beyond open openings that lead
// out of the level. Exits use layout exitAt(). The pure helpers are exported so they can be
// unit-tested in node without a DOM or a renderer.

import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { PLAYER, LEVELS, DOORS, collidersFor, exitInfoAt } from './layout.js';

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

// Distance travelled per footstep callback (= one footfall = one head-bob dip).
// Chosen by cadence, not by real stride length: the game's walk (2.6 m/s) is a
// brisk pace, and one callback per ~0.5 s matches sfx.js's own footstep loop gap
// (0.45-0.6 s); running gives ~0.35 s, matching runFootsteps (0.33-0.39 s).
// audio.footstep() plays exactly one step per call, so these must be per-step.
export const STEP_LENGTH = { walk: 1.3, run: 1.5 };

const ACCEL = 9.0;          // 1/s: exponential approach to target velocity (speeding up)
const DECEL = 12.0;         // 1/s: stopping is a bit snappier than starting
const MAX_DT = 0.1;         // clamp long frames (tab switch) so nobody tunnels
const MAX_SUBSTEP = PLAYER.radius * 0.5;   // never move more than this per collision pass
const COLLIDER_REFRESH = 0.5;              // s: re-query world.colliders() at least this often

// Head bob: one dip per footfall (stride = STEP_LENGTH). Kept small; this is a
// tense walk, not a run-and-gun.
const BOB = {
  walk: { amp: 0.026, sway: 0.010 },
  run:  { amp: 0.042, sway: 0.016 },
};

// Beyond an open perimeter shutter/door with no room behind it (the B1 gate, the street door),
// jamb walls continue outward this far and a cap closes them: you can step through and trip the
// exit, but never wander off the map if the exit is not handled.
const JAMB_LEN = 8.0;

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

/** Forward unit vector on XZ for a layout yaw. */
export function yawToForward(yaw) {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}

/** Layout yaw that faces from (fx,fz) toward (tx,tz). */
export function yawTowards(fx, fz, tx, tz) {
  return Math.atan2(-(tx - fx), -(tz - fz));
}

function xzOf(v) {
  if (Array.isArray(v)) return v.length >= 3 ? { x: v[0], z: v[2] } : { x: v[0], z: v[1] };
  return { x: v.x, z: v.z };
}

/** Horizontal distance between two points ({x,z}, THREE.Vector3 or [x,y,z] / [x,z]). */
export function horizontalDistance(a, b) {
  const p = xzOf(a), q = xzOf(b);
  return Math.hypot(q.x - p.x, q.z - p.z);
}

/**
 * Is `target` within `coneDeg` (half-angle) of the view direction given by `yaw`,
 * measured on the horizontal plane? Pitch is ignored on purpose: the cameras sit
 * at 2.7 m, and "facing the camera" should not require staring at the ceiling.
 */
export function isFacingMath(pos, yaw, target, coneDeg = 45) {
  const p = xzOf(pos), t = xzOf(target);
  const dx = t.x - p.x, dz = t.z - p.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return true;
  const f = yawToForward(yaw);
  const cos = (dx * f.x + dz * f.z) / len;
  return cos >= Math.cos((coneDeg * Math.PI) / 180) - 1e-9;
}

/**
 * Push a circle (px,pz,r) out of one box {x:[a,b], z:[a,b]}.
 * Returns null if not overlapping, else { x, z, nx, nz } (new centre + push normal).
 */
export function resolveCircleAABB(px, pz, r, box) {
  const [x0, x1] = box.x, [z0, z1] = box.z;
  const cx = Math.min(Math.max(px, x0), x1);
  const cz = Math.min(Math.max(pz, z0), z1);
  const dx = px - cx, dz = pz - cz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return null;
  if (d2 > 1e-12) {
    // Centre outside the box: push radially from the closest point. On a flat
    // face that is the face normal; on a corner it rounds you around it.
    const d = Math.sqrt(d2);
    const nx = dx / d, nz = dz / d;
    return { x: cx + nx * r, z: cz + nz * r, nx, nz };
  }
  // Centre inside the box (fast move or spawned inside): leave via the nearest face.
  const exits = [
    { d: px - x0, nx: -1, nz: 0 }, { d: x1 - px, nx: 1, nz: 0 },
    { d: pz - z0, nx: 0, nz: -1 }, { d: z1 - pz, nx: 0, nz: 1 },
  ];
  exits.sort((a, b) => a.d - b.d);
  const e = exits[0];
  return {
    x: e.nx < 0 ? x0 - r : e.nx > 0 ? x1 + r : px,
    z: e.nz < 0 ? z0 - r : e.nz > 0 ? z1 + r : pz,
    nx: e.nx, nz: e.nz,
  };
}

/**
 * Resolve a circle against many boxes. Iterates because fixing one overlap can
 * push you into another (inside corners, a car next to a pillar).
 * Returns { x, z, hit, normals: [{nx,nz}] }.
 */
export function resolveCollision(pos, radius, colliders, iterations = 4) {
  let x = pos.x, z = pos.z;
  let hit = false;
  const normals = [];
  for (let it = 0; it < iterations; it++) {
    let moved = false;
    for (const box of colliders) {
      // Cheap reject before the real test.
      if (x < box.x[0] - radius || x > box.x[1] + radius ||
          z < box.z[0] - radius || z > box.z[1] + radius) continue;
      const r = resolveCircleAABB(x, z, radius, box);
      if (!r) continue;
      x = r.x; z = r.z; hit = moved = true;
      normals.push({ nx: r.nx, nz: r.nz });
    }
    if (!moved) break;
  }
  return { x, z, hit, normals };
}

/**
 * Move from `pos` by (dx,dz) with collision, in sub-steps short enough that a
 * thin shutter collider can't be skipped over. Sliding falls out naturally: only
 * the penetrating component is removed each sub-step.
 */
export function moveWithCollision(pos, dx, dz, radius, colliders, maxStep = MAX_SUBSTEP) {
  const dist = Math.hypot(dx, dz);
  const n = Math.max(1, Math.ceil(dist / maxStep));
  let x = pos.x, z = pos.z, hit = false;
  const normals = [];
  for (let i = 0; i < n; i++) {
    const r = resolveCollision({ x: x + dx / n, z: z + dz / n }, radius, colliders);
    x = r.x; z = r.z;
    if (r.hit) { hit = true; normals.push(...r.normals); }
  }
  return { x, z, hit, normals };
}

/**
 * Safety-net colliders for level `levelId` given the set of OPEN door/shutter ids: for each open
 * perimeter opening without a room behind it, two jamb walls continuing outward and an end cap.
 */
export function safetyColliders(levelId, openIds = new Set()) {
  const L = LEVELS[levelId];
  if (!L) return [];
  const [bx0, bx1] = L.bounds.x, [bz0, bz1] = L.bounds.z;
  const out = [];
  for (const d of [...L.doors, ...L.shutters]) {
    if (!d.wall || d.room || !openIds.has(d.id)) continue;
    const c = d.wall === 'N' || d.wall === 'S' ? d.at[0] : d.at[1];
    const a = c - d.width / 2, b = c + d.width / 2;
    const T = 0.3;
    if (d.wall === 'N' || d.wall === 'S') {
      const z = d.wall === 'N' ? [bz0 - JAMB_LEN, bz0] : [bz1, bz1 + JAMB_LEN];
      out.push({ x: [a - T, a], z, id: `jamb-${d.id}` }, { x: [b, b + T], z, id: `jamb-${d.id}` });
      out.push({ x: [a - T, b + T], z: d.wall === 'N' ? [z[0] - T, z[0]] : [z[1], z[1] + T], id: `cap-${d.id}` });
    } else {
      const x = d.wall === 'W' ? [bx0 - JAMB_LEN, bx0] : [bx1, bx1 + JAMB_LEN];
      out.push({ x, z: [a - T, a], id: `jamb-${d.id}` }, { x, z: [b, b + T], id: `jamb-${d.id}` });
      out.push({ x: d.wall === 'W' ? [x[0] - T, x[0]] : [x[1], x[1] + T], z: [a - T, b + T], id: `cap-${d.id}` });
    }
  }
  return out;
}

/**
 * Defensive copy of world colliders: drop malformed entries and make sure each
 * range is [min, max] (a reversed range would silently disable a wall).
 */
export function normalizeColliders(list) {
  const out = [];
  for (const c of list || []) {
    if (!c || !Array.isArray(c.x) || !Array.isArray(c.z)) continue;
    const [a, b] = c.x, [p, q] = c.z;
    if (![a, b, p, q].every(Number.isFinite)) continue;
    out.push({ x: [Math.min(a, b), Math.max(a, b)], z: [Math.min(p, q), Math.max(p, q)], id: c.id });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Player
// ---------------------------------------------------------------------------

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

const KEYMAP = {
  KeyW: 'f', ArrowUp: 'f',
  KeyS: 'b', ArrowDown: 'b',
  KeyA: 'l', ArrowLeft: 'l',
  KeyD: 'r', ArrowRight: 'r',
  ShiftLeft: 'run', ShiftRight: 'run',
};

function isTypingTarget(t) {
  if (!t || !t.tagName) return false;
  const tag = t.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!t.isContentEditable;
}

/**
 * onExit passes the exit entry {to, arrive?, route} (layout exitInfoAt). It also stringifies
 * to `to`, so `${to}` / String(to) give the target level; compare with info.to.
 */
export function exitInfo(ex) {
  if (!ex) return null;
  const info = { to: ex.to, arrive: ex.arrive ?? null, route: ex.route ?? null, requires: ex.requires ?? null };
  Object.defineProperty(info, 'toString', { value: () => info.to, enumerable: false });
  return info;
}

export function createPlayer({ camera, domElement = null, world }) {
  const R = PLAYER.radius;
  const doc = domElement?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const win = doc?.defaultView ?? (typeof window !== 'undefined' ? window : null);

  camera.rotation.order = 'YXZ';
  const controls = domElement ? new PointerLockControls(camera, domElement) : null;
  if (controls) {
    // Keep a margin from straight up/down: looking exactly vertical makes yaw meaningless.
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI - 0.12;
  }

  // Feet position (horizontal x/z + floor y). The camera is derived from it.
  // Every level's floor is y=0 (layout floorY); director teleports to a spawn anyway.
  const feet = new THREE.Vector3(camera.position.x, 0, camera.position.z);
  const vel = { x: 0, z: 0 };
  const keys = { f: false, b: false, l: false, r: false, run: false };
  let enabled = true;
  let running = false;

  let bobPhase = 0.5;     // in steps; integer = a footfall (and a footsteps callback)
  let bobWeight = 0;      // 0..1, eases in with speed so standing still is perfectly steady
  let runBlend = 0;       // 0..1, eases between walk and run bob

  let exitLatched = false;     // fire onExit once per zone entry
  const exitCbs = [];
  const stepCbs = [];

  // Collider cache: rebuilt when the level changes, when any door/shutter on the
  // level changes open state, or every COLLIDER_REFRESH seconds as a catch-all.
  let colliders = [];
  let cacheKey = '';
  let cacheAge = Infinity;

  const isOpen = id => (world && typeof world.isOpen === 'function' ? !!world.isOpen(id) : false);
  const levelId = () => world?.level ?? 'B2';
  const doorIdsByLevel = {};
  for (const [id, d] of Object.entries(DOORS)) (doorIdsByLevel[d.level] ||= []).push(id);
  function openSet() {
    try { if (world && typeof world.openSet === 'function') return world.openSet(); } catch { /* fall through */ }
    return new Set((doorIdsByLevel[levelId()] || []).filter(isOpen));
  }

  function stateKey() {
    return levelId() + ':' + [...openSet()].sort().join(',');
  }

  // Smooth turn (lookAt): yaw tween driven by update(), with a timer fallback.
  let turn = null;

  function refreshColliders(force = false) {
    const key = stateKey();
    if (!force && key === cacheKey && cacheAge < COLLIDER_REFRESH) return colliders;
    const lv = levelId(), open = openSet();
    let fromWorld = null;
    try { fromWorld = world && typeof world.colliders === 'function' ? world.colliders() : null; }
    catch (err) { console.error('[player] world.colliders() failed', err); }
    if (!fromWorld || !fromWorld.length) fromWorld = LEVELS[lv] ? collidersFor(lv, open) : [];
    colliders = normalizeColliders(fromWorld).concat(safetyColliders(lv, open));
    cacheKey = key;
    cacheAge = 0;
    return colliders;
  }

  // ---- input ----------------------------------------------------------------
  function setKey(code, down) {
    const k = KEYMAP[code];
    if (!k) return false;
    keys[k] = down;
    return true;
  }
  function clearKeys() { for (const k in keys) keys[k] = false; }

  function onKeyDown(e) {
    if (isTypingTarget(e.target)) return;
    if (setKey(e.code, true) && e.code.startsWith('Arrow')) e.preventDefault();
    if (e.key === 'Shift') keys.run = true;
  }
  function onKeyUp(e) {
    setKey(e.code, false);
    if (e.key === 'Shift') keys.run = false;
  }
  if (doc) {
    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('keyup', onKeyUp);
  }
  // Losing focus or the pointer lock drops keyup events; don't keep walking.
  if (win) win.addEventListener('blur', clearKeys);
  if (controls) controls.addEventListener('unlock', clearKeys);

  // ---- camera ----------------------------------------------------------------
  function getYaw() {
    // Read from the quaternion via YXZ so roll/pitch never leak into yaw.
    return _euler.setFromQuaternion(camera.quaternion, 'YXZ').y;
  }

  function applyCamera() {
    // Blend walk/run bob so pressing Shift mid-stride doesn't pop the camera.
    const amp = BOB.walk.amp + (BOB.run.amp - BOB.walk.amp) * runBlend;
    const swayAmp = BOB.walk.sway + (BOB.run.sway - BOB.walk.sway) * runBlend;
    const s = Math.sin(bobPhase * Math.PI);           // 0 at each footfall
    const bobY = (0.5 - (1 - Math.abs(s))) * amp * bobWeight;   // -amp/2 at footfall, +amp/2 mid-stride
    const sway = swayAmp * s * bobWeight;             // sign alternates per step: left, right, ...
    const yaw = getYaw();
    // Right vector for yaw: (cos yaw, 0, -sin yaw)
    camera.position.set(
      feet.x + Math.cos(yaw) * sway,
      feet.y + PLAYER.eyeHeight + bobY,
      feet.z - Math.sin(yaw) * sway,
    );
  }

  // ---- main update -------------------------------------------------------------
  function update(dt) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, MAX_DT);
    cacheAge += dt;

    // Desired velocity in world space from input + current yaw.
    let ix = 0, iz = 0;   // local: ix = right, iz = forward
    if (enabled) {
      iz = (keys.f ? 1 : 0) - (keys.b ? 1 : 0);
      ix = (keys.r ? 1 : 0) - (keys.l ? 1 : 0);
    }
    const ilen = Math.hypot(ix, iz);
    running = enabled && keys.run && ilen > 0;
    const speed = running ? PLAYER.runSpeed : PLAYER.walkSpeed;
    let tx = 0, tz = 0;
    if (ilen > 0) {
      const yaw = getYaw();
      const f = yawToForward(yaw);
      const rx = Math.cos(yaw), rz = -Math.sin(yaw);
      tx = ((f.x * iz + rx * ix) / ilen) * speed;
      tz = ((f.z * iz + rz * ix) / ilen) * speed;
    }
    const k = ilen > 0 ? ACCEL : DECEL;
    const a = 1 - Math.exp(-k * dt);
    vel.x += (tx - vel.x) * a;
    vel.z += (tz - vel.z) * a;
    if (Math.hypot(vel.x, vel.z) < 0.01 && ilen === 0) { vel.x = 0; vel.z = 0; }

    let moved = 0;
    if (vel.x !== 0 || vel.z !== 0) {
      const cols = refreshColliders();
      const before = { x: feet.x, z: feet.z };
      const r = moveWithCollision(before, vel.x * dt, vel.z * dt, R, cols);
      feet.x = r.x; feet.z = r.z;
      moved = Math.hypot(r.x - before.x, r.z - before.z);
      // Drop the velocity component going into whatever was hit, so letting go of
      // the key next to a wall doesn't leave stored momentum pressing into it.
      for (const n of r.normals) {
        const into = vel.x * n.nx + vel.z * n.nz;
        if (into < 0) { vel.x -= into * n.nx; vel.z -= into * n.nz; }
      }
    }

    // Footsteps + bob from distance actually covered (walking into a wall is silent).
    const mode = running ? 'run' : 'walk';
    const curSpeed = moved / dt;
    const targetW = Math.min(1, curSpeed / PLAYER.walkSpeed);
    bobWeight += (targetW - bobWeight) * (1 - Math.exp(-8 * dt));
    runBlend += ((running ? 1 : 0) - runBlend) * (1 - Math.exp(-5 * dt));
    if (moved > 1e-5) {
      // Footfalls sit at integer phases (bottom of the bob). Firing the callback
      // on the same crossing keeps the sound locked to the dip you see.
      const prev = bobPhase;
      bobPhase += moved / STEP_LENGTH[mode];
      if (Math.floor(bobPhase) > Math.floor(prev)) {
        for (const cb of stepCbs) { try { cb(running); } catch (err) { console.error(err); } }
      }
    } else {
      // At rest, ease to mid-stride (x.5) so that the first footfall after
      // starting comes half a step later (~0.25 s), not a whole stride.
      const rest = Math.floor(bobPhase) + 0.5;
      bobPhase += (rest - bobPhase) * (1 - Math.exp(-6 * dt));
    }

    // Exits: only while enabled (the director disables the player during transitions).
    if (enabled && LEVELS[levelId()]) {
      const ex = exitInfoAt(levelId(), feet.x, feet.z, openSet());
      if (ex && !exitLatched) {
        exitLatched = true;
        const info = exitInfo(ex);
        for (const cb of exitCbs) { try { cb(info); } catch (err) { console.error(err); } }
      } else if (!ex) {
        exitLatched = false;
      }
    }

    if (turn) stepTurn(dt);

    applyCamera();
  }

  function stepTurn(dt) {
    turn.t += dt;
    const p = Math.min(1, turn.t / turn.sec), k = p * p * (3 - 2 * p);
    const pitch = _euler.setFromQuaternion(camera.quaternion, 'YXZ').x;
    camera.quaternion.setFromEuler(_euler.set(pitch * (1 - k * 0.5), turn.from + turn.d * k, 0, 'YXZ'));
    if (p >= 1) { const t = turn; turn = null; clearTimeout(t.timer); t.resolve(); }
  }

  /** Smoothly turn to face p ({x,z} or [x,y,z]); resolves when done (never rejects). */
  function lookAt(p, sec = 0.6) {
    if (turn) { clearTimeout(turn.timer); turn.resolve(); turn = null; }
    const t = Array.isArray(p) ? (p.length >= 3 ? { x: p[0], z: p[2] } : { x: p[0], z: p[1] }) : p;
    if (!t || !Number.isFinite(t.x) || !Number.isFinite(t.z)) return Promise.resolve();
    const from = getYaw(), to = yawTowards(feet.x, feet.z, t.x, t.z);
    const d = ((to - from + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    return new Promise((resolve) => {
      turn = { from, d, t: 0, sec: Math.max(0.05, sec), resolve };
      // If update() is not being called (paused loop), snap and resolve anyway.
      turn.timer = setTimeout(() => { if (turn) { turn.t = turn.sec; stepTurn(0); } }, sec * 1000 + 500);
    });
  }

  function teleport(pos, yaw) {
    const p = Array.isArray(pos) ? { x: pos[0], y: pos[1] ?? 0, z: pos[2] } : pos;
    feet.set(p.x, p.y ?? 0, p.z);
    vel.x = vel.z = 0;
    bobPhase = 0.5; bobWeight = 0; runBlend = 0;
    exitLatched = false;
    if (turn) { clearTimeout(turn.timer); turn.resolve(); turn = null; }
    if (typeof yaw === 'number') camera.quaternion.setFromEuler(_euler.set(0, yaw, 0, 'YXZ'));
    cacheAge = Infinity;   // the level may have changed
    applyCamera();
  }

  function dispose() {
    if (doc) {
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('keyup', onKeyUp);
    }
    if (win) win.removeEventListener('blur', clearKeys);
    if (controls) controls.dispose();
  }

  const subscribe = (list, cb) => {
    list.push(cb);
    return () => { const i = list.indexOf(cb); if (i >= 0) list.splice(i, 1); };
  };

  applyCamera();

  return {
    update,
    get enabled() { return enabled; },
    set enabled(v) {
      enabled = !!v;
      if (controls) controls.enabled = enabled;   // also freezes mouse look in cutscenes
      if (!enabled) clearKeys();
    },
    get position() { return feet.clone(); },
    get yaw() { return getYaw(); },
    set yaw(v) { camera.quaternion.setFromEuler(_euler.set(0, v, 0, 'YXZ')); applyCamera(); },
    get running() { return running; },
    get velocity() { return new THREE.Vector3(vel.x, 0, vel.z); },
    teleport,
    lock() {
      // Call the DOM directly (not controls.lock()) so the rejection Chrome
      // raises without a user gesture can be swallowed; the controls still see
      // the pointerlockchange event and update isLocked themselves.
      if (!controls || !domElement || doc?.pointerLockElement === domElement) return;
      // Without a recent user gesture the request can only fail (and three logs
      // a console error for it); skip it and let main.js lock on the next click.
      const ua = typeof navigator !== 'undefined' ? navigator.userActivation : null;
      if (ua && !ua.isActive) return;
      try {
        const p = domElement.requestPointerLock?.();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch { /* no gesture / unsupported: main.js re-locks on click */ }
    },
    unlock() { if (controls) controls.unlock(); },
    isLocked() { return !!controls?.isLocked; },
    distanceTo(v) { return horizontalDistance(feet, v); },
    isFacing(v, coneDeg = 45) { return isFacingMath(feet, getYaw(), v, coneDeg); },
    onExit(cb) { return subscribe(exitCbs, cb); },
    lookAt,
    footsteps(cb) { return subscribe(stepCbs, cb); },
    // Extras (not in the contract, harmless): main.js can listen for lock/unlock
    // to show a "click to resume" hint; tests/automation can drive keys.
    controls,
    colliders: () => refreshColliders(),
    refreshColliders: () => refreshColliders(true),
    setKey(code, down) { setKey(code, !!down); },
    dispose,
  };
}
