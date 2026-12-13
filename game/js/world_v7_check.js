// world_v7_check.js [world]: pure checks for the story props in the world (no DOM; world.js is imported only
// for its pure platePose(), three loads from game/node_modules under node).
// node game/js/world_v7_check.js
import { moveWithCollision, safetyColliders } from './player.js';
import { collidersFor, closeUpAt, seenBy, yawTowards, LEVELS, DOORS, PLAYER, PLATE, PLATE_SIGN_TEXT, TIMING, circleHitsBox } from './layout.js';
import { platePose, DOOR_PLATE } from './world.js';

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
function walk(level, pts, open = new Set(), steps = 600) {
  const cols = [...collidersFor(level, open), ...safetyColliders(level, open)];
  const pos = { x: pts[0][0], z: pts[0][1] };
  for (const [tx, tz] of pts.slice(1)) {
    for (let i = 0; i < steps; i++) {
      const dx = tx - pos.x, dz = tz - pos.z, d = Math.hypot(dx, dz);
      if (d < 0.02) break;
      const s = Math.min(0.05, d);
      const r = moveWithCollision({ x: pos.x, y: 0, z: pos.z }, (dx / d) * s, (dz / d) * s, PLAYER.radius, cols);
      pos.x = r.x; pos.z = r.z;
    }
  }
  return pos;
}
const near = (p, t, e = 0.15) => Math.hypot(p.x - t[0], p.z - t[1]) < e;

// The workbench (plateBox footprint): the player can stand ~1 m west of the plate and read it.
const pb = LEVELS.B2.plateBox.position;
const read = [pb[0] - 1.0, pb[2]];
let p = walk('B2', [[17, 0.7], [20.8, 0.7], read], new Set(['D-204']));
ok(near(p, read), `B2: stand 1 m in front of the plate on the bench ${JSON.stringify(p)}`);
ok(closeUpAt('B2', read[0], read[1], yawTowards(read[0], read[1], pb[0], pb[2])) === 'plate', 'B2: plate close-up fires from 1 m');
// the plate faces into the store (east): you can get behind the bench to see its face
const behind = [pb[0] + 0.75, pb[2]];
let q = walk('B2', [[17, 0.7], [20.8, 0.7], [21.2, 0.9], [22.45, 0.9], behind], new Set(['D-204']));
ok(near(q, behind, 0.3), `B2: stand behind the bench, facing the plate ${JSON.stringify(q)}`);
ok(closeUpAt('B2', behind[0], behind[1], yawTowards(behind[0], behind[1], pb[0], pb[2])) === 'plate', 'B2: plate close-up from behind the bench');
p = walk('B2', [read, [pb[0], pb[2]]], new Set(['D-204']));
ok(!near(p, [pb[0], pb[2]], 0.3), 'B2: the bench is solid');
p = walk('B2', [[17, 0.7], [21.0, 0.7]]);
ok(!near(p, [21.0, 0.7], 0.3), 'B2: shut cage door blocks the bench');

// The fire exit zone sits inside the D-208 stair room, past the doorway (the player is through the door,
// at the first riser, when it fires), and walking in through the open door reaches it.
{
  const fdr = DOORS['D-208'], room = fdr.room, ex = LEVELS.B2.exits.find((e) => e.requires === 'D-208');
  const inRoom = ex.zone.x[0] >= room.x[0] && ex.zone.x[1] <= room.x[1] && ex.zone.z[0] >= room.z[0] && ex.zone.z[1] <= room.z[1];
  ok(inRoom && ex.zone.z[0] >= fdr.at[1] + 1.0, `B2 fire exit zone inside the stair room, ${(ex.zone.z[0] - fdr.at[1]).toFixed(2)} m past the door line`);
  const fp = walk('B2', [[18.5, 12.5], [18.5, ex.zone.z[0] + 0.2]], new Set(['D-208']));
  ok(fp.z >= ex.zone.z[0], `B2: walk through open D-208 into the fire exit zone (z ${fp.z.toFixed(2)})`);
}

// The plate / sign content the world draws
ok(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(PLATE.code) && !/[O0I1S5]/.test(PLATE.code), `plate code ${PLATE.code}: 6 chars, no O/0 I/1 S/5`);
ok(/WORKSHOP/.test(PLATE_SIGN_TEXT) && /WRONG/.test(PLATE_SIGN_TEXT), 'plate sign says why and where');
ok(!PLATE.stencilCrossedOut && !PLATE.stencil, 'no crossed-out code');

// The night guard: straight walk start -> stop clear of the hall's colliders once S-001 is up
const g = LEVELS.EXIT.nightGuard;
const cols = collidersFor('EXIT', new Set(['S-001']));
const hits = [];
for (let i = 0; i <= 40; i++) {
  const x = g.start[0] + (g.stop[0] - g.start[0]) * (i / 40), z = g.start[1] + (g.stop[1] - g.start[1]) * (i / 40);
  for (const b of cols) if (x > b.x[0] - 0.3 && x < b.x[1] + 0.3 && z > b.z[0] - 0.3 && z < b.z[1] + 0.3) hits.push(b.id || 'box');
}
ok(!hits.length, `EXIT: night guard walk-in is clear ${[...new Set(hits)]}`);
ok(Math.abs(g.start[0]) < 3 - 0.3 || g.start[1] > 18.5, 'EXIT: guard starts outside under the street door line');

// Any camera: B2 open floor is mostly seen by someone (sanity for the any-camera rule)
let seen = 0, tot = 0;
const [x0, x1] = LEVELS.B2.bounds.x, [z0, z1] = LEVELS.B2.bounds.z;
const solid = collidersFor('B2', new Set());
for (let x = x0 + 0.5; x < x1; x += 1) for (let z = z0 + 0.5; z < z1; z += 1) {
  if (solid.some((b) => x > b.x[0] && x < b.x[1] && z > b.z[0] && z < b.z[1])) continue;
  tot++; if (seenBy('B2', x, z).length) seen++;
}
console.log(`info B2 floor seen by >= 1 live camera: ${Math.round((100 * seen) / tot)}%`);

// ---------------------------------------------------------------------------
// door number plates (Dave only knows door codes; the player reads them off the plates)
// ---------------------------------------------------------------------------
// `hidden` doors (the lights-out emergency exit) are not in Dave's records: no number plate on purpose
const hinged = Object.values(DOORS).filter((d) => !d.isShutter && !d.isLift && d.kind !== 'lift' && !d.hidden);
ok(Object.values(DOORS).filter((d) => d.hidden).every((d) => d.code == null && d.openable === false), 'hidden doors: no code, never desk-openable');
const coded = hinged.filter((d) => d.code != null);
ok(hinged.every((d) => d.code != null), `every hinged door has a code (missing: ${hinged.filter((d) => d.code == null).map((d) => d.id)})`);
ok(Object.values(DOORS).filter((d) => d.isShutter || d.isLift || d.kind === 'lift').every((d) => d.code == null),
  'shutters, the gate and the lifts have no door code');
const codes = coded.map((d) => d.code);
ok(codes.every((c) => typeof c === 'string' && /^\d{3}$/.test(c)), `codes are 3-digit strings ${codes}`);
ok(new Set(codes).size === codes.length, 'codes are unique');
const oneOff = (a, b) => [...a].filter((ch, i) => ch !== b[i]).length === 1;
const perm = (a, b) => [...a].sort().join('') === [...b].sort().join('');
const clash = [];
for (let i = 0; i < codes.length; i++) for (let j = i + 1; j < codes.length; j++) if (oneOff(codes[i], codes[j]) || perm(codes[i], codes[j])) clash.push(`${codes[i]}/${codes[j]}`);
ok(!clash.length, `no two codes one digit apart or permutations ${clash}`);
ok(codes.every((c) => !['0917', '2231'].some((b) => b.includes(c)) && !['999', '911', '112'].includes(c) && Number(c) > 20),
  'no code inside a badge, a police number, a circuit or a bay number');

// CCTV legibility model: a 1280x720 feed through the CAM_HALF_FOV lens (100 deg wide). The digits' top and
// bottom are projected through each camera's real pose (position -> lookAt, rectilinear lens) rather than
// scaled by cos(view angle): turning a plate away narrows its width, not its height, and a wide lens stretches
// things near the frame edge (CAM3 sees 734 and 418 at its edges at ~5.6 px).
const CCTV = { w: 1280, h: 720, maxPx: 6 };
const fCctv = (CCTV.w / 2) / Math.tan((TIMING.CAM_HALF_FOV * Math.PI) / 180);
const fEye = 540 / Math.tan((35 * Math.PI) / 180);   // the player: 70 deg vertical FOV, 1080 px tall window
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
// projected digit height (px) of a plate at p facing n, seen from `from` looking at `look`, focal f (px), frame w x h.
// 0 when the plate faces away, is behind the camera or outside the frame.
const digitPx = (f, p, n, from, look, w = Infinity, h = Infinity) => {
  if (dot(sub(from, p), n) <= 0) return 0;
  const fw = unit(sub(look, from)), rt = unit(cross(fw, [0, 1, 0])), up = cross(rt, fw);
  const proj = (q) => { const d = sub(q, from), z = dot(d, fw); return z > 0.05 ? [(f * dot(d, rt)) / z, (f * dot(d, up)) / z] : null; };
  const c = proj(p);
  if (!c || Math.abs(c[0]) > w / 2 || Math.abs(c[1]) > h / 2) return 0;
  const a = proj([p[0], p[1] + DOOR_PLATE.digitH / 2, p[2]]), b = proj([p[0], p[1] - DOOR_PLATE.digitH / 2, p[2]]);
  return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0;
};
const segDist = (px, pz, ax, az, bx, bz) => {
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
};
const doorSpan = (d) => {   // the doorway as a segment on its wall line
  const ps = platePose(d.level, { ...d, code: d.code || 'x' }) || null;
  const c = ps ? [ps.at[0] - ps.R[0] * ps.side * (ps.w / 2 + d.width / 2 + 0.11), ps.at[2] - ps.R[2] * ps.side * (ps.w / 2 + d.width / 2 + 0.11)] : [d.at[0], d.at[1]];
  const R = ps ? ps.R : [1, 0, 0];
  return [c[0] - (R[0] * d.width) / 2, c[1] - (R[2] * d.width) / 2, c[0] + (R[0] * d.width) / 2, c[1] + (R[2] * d.width) / 2];
};
// existing things a plate must not cover (on their wall plane): the fire door's ALARMED card
// (world_v6.js: x = at - 0.85, 0.4 x 0.28 at y 1.55) and the chain's wall eyes / sag
const fd = DOORS['D-208'];
const KEEP_CLEAR = [
  { level: 'B2', what: 'FIRE DOOR ALARMED card', x: [fd.at[0] - 1.05, fd.at[0] - 0.65], z: [fd.at[1] - 0.05, fd.at[1] + 0.05], y: [1.41, 1.69] },
  { level: 'B2', what: 'fire door chain', x: [fd.at[0] - 0.68, fd.at[0] + 0.68], z: [fd.at[1] - 0.1, fd.at[1] + 0.05], y: [0.8, 1.2] },
  { level: 'B2', what: 'ramp plate spot / notice', x: [4.25 - 0.3, 4.25 + 0.3], z: [7.9, 8.1], y: [1.0, 1.8] },
  { level: 'B1', what: 'stairwell glimpse hand', x: [-15.65, -15.45], z: [-7.15, -6.95], y: [1.22, 1.42] },
];
// the painted level roundel in the wall texture (textures.js wallTexture: a disc r 0.42 m at y 1.85,
// 3 m into every 10 m tile; tile u = along * sign(R) on perimeter walls and block faces)
const ROUNDEL = { u: 3.0, y: 1.85, r: 0.42, tile: 10 };
const roundelGap = (ps, L) => {
  if (!L.sign || ps.mount !== 'wall') return Infinity;
  const alongX = Math.abs(ps.R[0]) > 0.5, a = alongX ? ps.at[0] : ps.at[2], sg = Math.sign(alongX ? ps.R[0] : ps.R[2]);
  const u = (((a * sg) % ROUNDEL.tile) + ROUNDEL.tile) % ROUNDEL.tile;
  const du = Math.max(0, Math.min(Math.abs(u - ROUNDEL.u), ROUNDEL.tile - Math.abs(u - ROUNDEL.u)) - ps.w / 2);
  const dy = Math.max(0, Math.abs(ps.at[1] - ROUNDEL.y) - ps.h / 2);
  return Math.hypot(du, dy) - ROUNDEL.r;
};
const rects = [];
for (const d of coded) {
  const ps = platePose(d.level, d), L = LEVELS[d.level];
  if (!ps) { ok(false, `${d.id}: no plate pose`); continue; }
  const [px, py, pz] = ps.at, [nx, , nz] = ps.n;
  ok(ps.w >= 0.1 && ps.w <= 0.14 && ps.h >= 0.06 && ps.h <= 0.09 && py >= 1.35 && py <= 1.6, `${d.id}: plate ${ps.w}x${ps.h} m at y ${py}`);
  // faces the approach side: in front (0.6 m out) is open floor, just behind is wall / room / outside
  const cols = collidersFor(d.level, new Set());
  const inBounds = (x, z) => x > L.bounds.x[0] && x < L.bounds.x[1] && z > L.bounds.z[0] && z < L.bounds.z[1];
  const free = (x, z, r = 0.05) => inBounds(x, z) && !cols.some((b) => circleHitsBox(x, z, r, b));
  const fx = px + nx * 0.6, fz = pz + nz * 0.6, bx = px - nx * 0.3, bz = pz - nz * 0.3;
  ok(free(fx, fz) && !free(bx, bz), `${d.id} ${ps.code}: plate faces the floor side (n ${ps.n})`);
  // readable stand point ~1.1 m in front, clear for the player, and you can walk up to it
  const st = [px + nx * 1.1, pz + nz * 1.1];
  ok(free(st[0], st[1], PLAYER.radius), `${d.id}: stand point 1.1 m in front is clear ${st.map((v) => v.toFixed(2))}`);
  const w = walk(d.level, [st, [px, pz]]);
  ok(Math.hypot(w.x - px, w.z - pz) < 0.6, `${d.id}: you can walk up to the plate (${Math.hypot(w.x - px, w.z - pz).toFixed(2)} m)`);
  // the plate belongs to its own door: next to its frame, well away from every other doorway
  const [ax, az, bx2, bz2] = doorSpan(d);
  const own = segDist(px, pz, ax, az, bx2, bz2);
  const others = Object.values(DOORS).filter((o) => o.level === d.level && o.id !== d.id && o.at && !o.isLift)
    .map((o) => { const s2 = o.isShutter ? [o.at[0] - 1, o.at[1], o.at[0] + 1, o.at[1]] : doorSpan(o); return [o.id, segDist(px, pz, ...s2)]; });
  const nearest = others.reduce((m, x) => (x[1] < m[1] ? x : m), ['-', 1e9]);
  ok(own < 0.3 && nearest[1] > 1.0, `${d.id}: plate ${own.toFixed(2)} m from its door, nearest other ${nearest[0]} ${nearest[1].toFixed(2)} m`);
  // keep clear of the frame / doorway itself
  ok(own > 0.12, `${d.id}: plate clear of the frame (${own.toFixed(2)} m from the doorway edge)`);
  // footprint (axis-aligned, along R) for overlap checks
  const ex = Math.abs(ps.R[0]) * ps.w / 2 + 0.01, ez = Math.abs(ps.R[2]) * ps.w / 2 + 0.01;
  const rect = { id: d.id, level: d.level, x: [px - ex, px + ex], z: [pz - ez, pz + ez], y: [py - ps.h / 2, py + ps.h / 2] };
  const hit = (a, b) => a.level === b.level && a.x[0] < b.x[1] && a.x[1] > b.x[0] && a.z[0] < b.z[1] && a.z[1] > b.z[0] && a.y[0] < b.y[1] && a.y[1] > b.y[0];
  const covered = KEEP_CLEAR.filter((k) => hit(rect, k)).map((k) => k.what);
  ok(!covered.length, `${d.id}: plate covers nothing (${covered})`);
  const rg = roundelGap(ps, L);
  ok(rg > 0.05, `${d.id}: plate clear of the level roundel (${Number.isFinite(rg) ? rg.toFixed(2) + ' m' : 'none on this wall'})`);
  const overlap = rects.filter((r) => hit(rect, r)).map((r) => r.id);
  ok(!overlap.length, `${d.id}: plate overlaps no other plate (${overlap})`);
  rects.push(rect);
  // legibility: readable at 2 m, not from across the floor, not in any live camera
  const eye = (dist) => digitPx(fEye, ps.at, ps.n, [px + nx * dist, PLAYER.eyeHeight, pz + nz * dist], ps.at);
  ok(eye(2) >= 12 && eye(10) < 4, `${d.id}: digits ${eye(2).toFixed(1)} px at 2 m, ${eye(5).toFixed(1)} px at 5 m, ${eye(10).toFixed(1)} px at 10 m (1080p)`);
  const camPx = L.cameras.filter((c) => c.live !== false).map((c) => [c.id, digitPx(fCctv, ps.at, ps.n, c.position, c.lookAt, CCTV.w, CCTV.h)]);
  const worst = camPx.reduce((m, x) => (x[1] > m[1] ? x : m), ['-', 0]);
  ok(worst[1] < CCTV.maxPx, `${d.id}: unreadable on CCTV (worst ${worst[0]} ${worst[1].toFixed(1)} px digits, limit ${CCTV.maxPx})`);
}

console.log(fails ? `${fails} FAIL` : 'ALL OK');
process.exit(fails ? 1 : 0);
