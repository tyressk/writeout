// Pure collision/exit checks for the world layout (no three rendering). node game/js/story/tests/test_world_v6_collision.mjs
import { moveWithCollision, safetyColliders, exitInfo } from '../../player.js';
import { collidersFor, exitInfoAt, selfCheck, LEVELS, PLAYER } from '../../layout.js';

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
const R = PLAYER.radius;
function walk(level, pts, open = new Set(), steps = 400) {
  const cols = [...collidersFor(level, open), ...safetyColliders(level, open)];
  const pos = { x: pts[0][0], z: pts[0][1] };
  for (const [tx, tz] of pts.slice(1)) {
    for (let i = 0; i < steps; i++) {
      const dx = tx - pos.x, dz = tz - pos.z, d = Math.hypot(dx, dz);
      if (d < 0.02) break;
      const s = Math.min(0.05, d);
      const r = moveWithCollision({ x: pos.x, y: 0, z: pos.z }, (dx / d) * s, (dz / d) * s, R, cols);
      pos.x = r.x; pos.z = r.z;
    }
  }
  return pos;
}
const near = (p, t, e = 0.15) => Math.hypot(p.x - t[0], p.z - t[1]) < e;

const sc = selfCheck();
ok(sc === true || sc?.ok || (Array.isArray(sc) && !sc.length) || (sc && Array.isArray(sc.errors) && !sc.errors.length), 'layout selfCheck ' + JSON.stringify(sc).slice(0, 200));

// lift: closed door blocks, open door lets you into the car and the exit fires
const liftPath = [[0, -12.5], [0, -16.5], [0, -18.6]];
let p = walk('B2', liftPath, new Set(['D-206']));
ok(!near(p, [0, -18.6]), 'B2 lift: shut LIFT-B2 blocks the car');
p = walk('B2', liftPath, new Set(['D-206', 'LIFT-B2']));
ok(near(p, [0, -18.6]), 'B2 lift: open LIFT-B2 lets you into the car');
let e = exitInfoAt('B2', p.x, p.z, new Set(['D-206', 'LIFT-B2']));
ok(e && e.to === 'EXIT' && e.arrive === 'lift', 'B2 lift exit entry ' + JSON.stringify(e));
p = walk('B2', [[0, -18.6], [0, -21]], new Set(['D-206', 'LIFT-B2']));
ok(p.z > -19.4 + R - 0.05, 'B2 lift car back wall holds');

// fire door
const firePath = [[18.5, 12.5], [18.5, 16.3]];
p = walk('B2', firePath);
ok(!near(p, [18.5, 16.3]), 'B2 fire: shut D-208 blocks');
p = walk('B2', firePath, new Set(['D-208']));
ok(near(p, [18.5, 16.3]), 'B2 fire: open D-208 reaches the stair foot');
e = exitInfoAt('B2', p.x, p.z, new Set(['D-208']));
ok(e && e.arrive === 'fire', 'B2 fire exit entry');

// rooms with props
for (const [name, pts, open, tgt] of [
  ['electrical', [[-3.5, -12.5], [-3.5, -15.4]], ['D-203'], [-3.5, -15.4]],
  ['cleaner', [[-18.4, 5.6], [-21.4, 6]], ['D-207'], [-21.4, 6]],
  ['bin room', [[18.5, -13], [21.0, -13]], ['D-205'], [21.0, -13]],
]) {
  ok(near(walk('B2', pts, new Set(open)), tgt), `B2 ${name}: reachable when open`);
  ok(!near(walk('B2', pts), tgt), `B2 ${name}: blocked when shut`);
}

// B1 stairs exit: only with D-106 open
const sp = walk('B1', [[-16, -4], [-16, -6.6]]);
ok(near(sp, [-16, -6.6]), 'B1: can stand in front of D-106');
ok(!exitInfoAt('B1', sp.x, sp.z, new Set()), 'B1 stairs: no exit while shut');
e = exitInfoAt('B1', sp.x, sp.z, new Set(['D-106']));
ok(e && e.arrive === 'stairs', 'B1 stairs exit when open');
p = walk('B1', [[-16, -6.6], [-16, -9]], new Set(['D-106']));
ok(p.z > -7.05, 'B1 stairwell block stays solid behind the door');

// EXIT arrivals clear of colliders, lift/fire rooms walkable out to the hall
for (const [k, a] of Object.entries(LEVELS.EXIT.arrivals)) {
  const cols = collidersFor('EXIT', new Set(a.open));
  const hit = cols.some((b) => { const cx = Math.max(b.x[0], Math.min(a.position[0], b.x[1])), cz = Math.max(b.z[0], Math.min(a.position[2], b.z[1])); return (cx - a.position[0]) ** 2 + (cz - a.position[2]) ** 2 < R * R; });
  ok(!hit, `EXIT arrival ${k} is clear`);
}
p = walk('EXIT', [[4.9, 12], [1, 17], [0, 17.6]], new Set(['D-009']));
ok(near(p, [0, 17.6]), 'EXIT fire arrival -> street door ' + JSON.stringify(p));

// onExit info stringifies to `to`
const info = exitInfo({ to: 'EXIT', arrive: 'lift', route: 'lift' });
ok(`${info}` === 'EXIT' && info.to === 'EXIT' && info.arrive === 'lift', 'exitInfo stringifies to to');

console.log(fails ? `${fails} FAILED` : 'ALL OK');
process.exit(fails ? 1 : 0);
