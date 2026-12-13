// The floor view zones (fov_shape.js) against the gameplay rule (layout.cameraSees).
// node game/js/story/tests/test_fov_shape.mjs
import { LEVELS, LEVEL_ORDER, cameraSees, collidersFor } from '../../layout.js';
import { zonePolygon, insideZone } from '../../fov_shape.js';

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-12;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - ax - t * dx, pz - az - t * dz);
}
function edgeDist(poly, x, z) {
  const pts = [[poly.cx, poly.cz], ...poly.rays.map((p) => [p.x, p.z])];
  let d = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) d = Math.min(d, segDist(x, z, pts[j][0], pts[j][1], pts[i][0], pts[i][1]));
  return d;
}
const inBox = (b, x, z) => x > b.x[0] + 1e-6 && x < b.x[1] - 1e-6 && z > b.z[0] + 1e-6 && z < b.z[1] - 1e-6;

for (const lid of LEVEL_ORDER) {
  const L = LEVELS[lid];
  const allOpen = new Set([...L.doors, ...L.shutters, ...(L.lifts || [])].map((d) => d.id));
  for (const open of [new Set(), allOpen]) {
    const tag = open.size ? 'all doors open' : 'doors shut';
    const tall = collidersFor(lid, open).filter((b) => b.tall);
    for (const c of L.cameras) {
      if (!c.live || !c.linkable || !c.zone) continue;
      for (const rays of [64, 96, 128]) {
        const poly = zonePolygon(c.id, open, { rays });
        let n = 0, agree = 0;
        const [cx, , cz] = c.position, R = c.zone.reach + 0.5;
        for (let i = 0; i < 2000; i++) {
          const x = cx + (rnd() * 2 - 1) * R, z = cz + (rnd() * 2 - 1) * R;
          if (edgeDist(poly, x, z) < 0.15) continue;
          n++;
          if (insideZone(poly, x, z) === cameraSees(c.id, x, z, open)) agree++;
        }
        const pct = (100 * agree) / Math.max(1, n);
        ok(pct >= 99, `${lid} ${c.id} ${tag} rays ${rays}: ${pct.toFixed(2)}% of ${n} points agree with cameraSees (${poly.rays.length} rays)`);
        const bad = poly.rays.filter((p) => tall.some((b) => inBox(b, p.x, p.z)));
        ok(!bad.length, `${lid} ${c.id} ${tag} rays ${rays}: no vertex inside a tall collider${bad.length ? ' ' + JSON.stringify(bad.slice(0, 3)) : ''}`);
      }
    }
  }
}
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
