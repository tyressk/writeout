// fov_shape.js: the floor outline of a CCTV camera's view zone, as a polygon (pure: layout.js only,
// so node can test it against layout.cameraSees). world_fov.js draws it.
//
// cameraSees(cam, x, z): inside the horizontal cone, within reach (and >= 0.3 m), and the segment
// from the camera's step-off point (0.45 m out along the ray) to the point crosses no tall collider.
// Along one ray that is a single interval [0.3, r*], so each ray's edge is found exactly: r* = the
// nearest tall-collider entry beyond the step-off point, capped at the reach. Rays are spread evenly
// over the cone, plus two rays (+-0.002 rad) through every tall-collider corner within reach, so the
// shadows of pillars and room corners get straight edges (a visibility polygon).

import { CAMERAS, TIMING, collidersFor } from './layout.js';

export const MIN_R = 0.3;        // cameraSees: dist < 0.3 is not seen
const STEP_OFF = 0.45;           // cameraSees: the sight line starts 0.45 m out from the mount
export const WALL_PULL = 0.1;    // the drawn zone stops 10 cm short of walls (no bleed under them)

export function halfAngle(c) {
  return (Math.min(c.zone.halfAngle, c.zone.wideHalf || TIMING.CAM_HALF_FOV || 90) * Math.PI) / 180;
}

/** Entry distance of the ray (ox, oz) + t (dx, dz) into box b, or null; t measured from the origin. */
function rayBox(ox, oz, dx, dz, b) {
  let t0 = -Infinity, t1 = Infinity;
  for (const [o, d, lo, hi] of [[ox, dx, b.x[0], b.x[1]], [oz, dz, b.z[0], b.z[1]]]) {
    if (Math.abs(d) < 1e-12) { if (o < lo || o > hi) return null; continue; }
    let a = (lo - o) / d, c = (hi - o) / d;
    if (a > c) [a, c] = [c, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, c);
    if (t0 > t1) return null;
  }
  return [t0, t1];
}

/** Seen interval end along angle a (radians, atan2(dx, dz) convention) for camera c. */
export function edgeAt(c, a, tall) {
  const [cx, , cz] = c.position;
  const dx = Math.sin(a), dz = Math.cos(a);
  let r = c.zone.reach, wall = false;
  for (const b of tall) {
    const hit = rayBox(cx, cz, dx, dz, b);
    if (!hit) continue;
    const [tin, tout] = hit;
    if (tout < STEP_OFF) continue;                    // behind the step-off point: the sight line never crosses it
    const e = Math.max(tin, STEP_OFF);
    if (e < r) { r = e; wall = true; }
  }
  return { r, wall };
}

/**
 * The zone polygon of camera `camId` (or a camera object) with the given open doors.
 * Returns { cx, cz, rays: [{ a, r, wall, x, z }] } in angle order (one fan from the camera), or null.
 */
export function zonePolygon(camOrId, openIds = new Set(), { rays = 96, pull = WALL_PULL } = {}) {
  const c = typeof camOrId === 'string' ? CAMERAS[camOrId] : camOrId;
  if (!c || !c.live || !c.zone) return null;
  const [cx, , cz] = c.position, [lx, , lz] = c.lookAt;
  const half = halfAngle(c), base = Math.atan2(lx - cx, lz - cz);
  const reach = c.zone.reach;
  const tall = collidersFor(c.level, openIds).filter((b) => b.tall);
  const rel = (a) => { let d = a - base; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
  const angles = [];
  for (let i = 0; i <= rays; i++) angles.push(-half + (2 * half * i) / rays);
  // corner rays: every tall-collider corner within reach and inside the cone
  for (const b of tall) {
    for (const x of b.x) for (const z of b.z) {
      const d = Math.hypot(x - cx, z - cz);
      if (d > reach + 0.5 || d < 0.05) continue;
      const r = rel(Math.atan2(x - cx, z - cz));
      for (const e of [-0.002, 0.002]) if (r + e > -half && r + e < half) angles.push(r + e);
    }
  }
  angles.sort((p, q) => p - q);
  const out = [];
  let prev = -Infinity;
  for (const ra of angles) {
    if (ra - prev < 1e-5) continue;
    prev = ra;
    const a = base + ra;
    const { r, wall } = edgeAt(c, a, tall);
    const rr = Math.max(MIN_R, wall ? r - pull : r);
    out.push({ a, r: rr, wall, x: cx + Math.sin(a) * rr, z: cz + Math.cos(a) * rr });
  }
  return { cx, cz, rays: out, reach };
}

/** Point-in-polygon for the fan (camera apex + ray ends), even-odd rule. */
export function insideZone(poly, x, z) {
  const pts = [[poly.cx, poly.cz], ...poly.rays.map((p) => [p.x, p.z])];
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i], [xj, zj] = pts[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
