// world_fov.js: each live camera's field of view as a soft red light on the floor. The outline comes
// from fov_shape.js, which follows layout.cameraSees() exactly (test_fov_shape.mjs), so the floor light
// is the gameplay zone: lens angle, reach, and walls / pillars / closed doors cutting it (straight-edged
// pillar shadows). Rebuilt when a door opens or closes.
// Look: normal blending (additive turns the floor salmon), even intensity with a 0.3 m
// feathered edge, a thin rim strip that pulses slowly; brighter while that camera sees you; a stronger
// fill on a dark level (normal blending over a near-black floor needs more alpha to read as light); fogged like the rest of the level. One draw call per camera (fill + rim in one
// mesh; a small shader patch weights the rim separately).
import * as THREE from 'three';
import { LEVELS } from './layout.js';
import { zonePolygon } from './fov_shape.js';

const FLOOR_Y = 0.02, FEATHER = 0.3, RIM_W = 0.05;
const COLOR = new THREE.Color(0xe8301c);
const DIM = 0.11, SEEN = 0.22, RIM_DIM = 0.5, RIM_SEEN = 0.85, PULSE_S = 1.5;
const DARK_FILL = 1.8, DARK_RIM = 0.9;   // level lights off (B1 before the circuit-4 reset)

function zoneGeometry(poly) {
  const { cx, cz, rays } = poly;
  const pos = [], col = [], rim = [], idx = [];
  const v = (x, z, a, r = 0) => { pos.push(x, FLOOR_Y, z); col.push(1, 1, 1, a); rim.push(r); return pos.length / 3 - 1; };
  // fill: apex + an inner ring (alpha 1) + the outline (alpha 0); the two side rays fade fully
  const apex = v(cx, cz, 1);
  const inner = [], outer = [];
  rays.forEach((p, i) => {
    const side = i === 0 || i === rays.length - 1;
    const k = Math.max(0, p.r - FEATHER) / p.r;
    inner.push(v(cx + (p.x - cx) * k, cz + (p.z - cz) * k, side ? 0 : 1));
    outer.push(v(p.x, p.z, 0));
  });
  for (let i = 0; i < rays.length - 1; i++) {
    idx.push(apex, inner[i], inner[i + 1]);
    idx.push(inner[i], outer[i], outer[i + 1], inner[i], outer[i + 1], inner[i + 1]);
  }
  // rim: a mitred strip along the outline (apex -> ray ends -> apex), RIM_W wide
  const path = [[cx, cz], ...rays.map((p) => [p.x, p.z]), [cx, cz]];
  const nrm = (a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1; return [-dz / l, dx / l]; };
  const left = [], right = [];
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    const n0 = i > 0 ? nrm(path[i - 1], p) : null, n1 = i < path.length - 1 ? nrm(p, path[i + 1]) : null;
    let nx = (n0 ? n0[0] : 0) + (n1 ? n1[0] : 0), nz = (n0 ? n0[1] : 0) + (n1 ? n1[1] : 0);
    const l = Math.hypot(nx, nz) || 1;
    nx /= l; nz /= l;
    const ref = n1 || n0, cos = Math.max(0.5, nx * ref[0] + nz * ref[1]);   // miter, limited at sharp corners
    const h = RIM_W / 2 / cos;
    left.push(v(p[0] + nx * h, p[1] + nz * h, 1, 1));
    right.push(v(p[0] - nx * h, p[1] - nz * h, 1, 1));
  }
  for (let i = 0; i < path.length - 1; i++) idx.push(left[i], right[i], right[i + 1], left[i], right[i + 1], left[i + 1]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  g.setAttribute('rim', new THREE.Float32BufferAttribute(rim, 1));
  g.setIndex(idx);
  return g;
}

function zoneMaterial() {
  const m = new THREE.MeshBasicMaterial({
    color: COLOR, vertexColors: true, transparent: true, depthWrite: false, fog: true, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const u = { uFill: { value: DIM }, uRim: { value: RIM_DIM } };
  m.userData.u = u;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uFill = u.uFill;
    sh.uniforms.uRim = u.uRim;
    sh.vertexShader = 'attribute float rim;\nvarying float vRim;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvRim = rim;');
    sh.fragmentShader = 'uniform float uFill;\nuniform float uRim;\nvarying float vRim;\n'
      + sh.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.a *= mix(uFill, uRim, vRim);');
  };
  m.customProgramCacheKey = () => 'fov-zone-v2';
  return m;
}

// levels: id -> { group }, cams: camId -> { level, live, seeing, linked }
export function createFov(levels, cams, { rays = 96 } = {}) {
  const built = {};   // levelId -> { key, cones: { camId: mesh } }
  let enabled = true, nRays = rays;

  function clear(levelId) {
    const prev = built[levelId], L = levels[levelId];
    if (!prev) return;
    for (const m of Object.values(prev.cones)) { L.group.remove(m); m.geometry.dispose(); m.material.dispose(); }
    delete built[levelId];
  }

  function build(levelId, openIds) {
    const L = levels[levelId], def = LEVELS[levelId];
    if (!L || !def) return;
    const key = [...openIds].sort().join(',') + '|' + nRays;
    if (built[levelId]?.key === key) return;
    clear(levelId);
    const cones = {};
    for (const c of def.cameras || []) {
      if (!c.live || !c.linkable || !c.zone) continue;
      try {
        const poly = zonePolygon(c.id, openIds, { rays: nRays });
        if (!poly) continue;
        const mesh = new THREE.Mesh(zoneGeometry(poly), zoneMaterial());
        mesh.name = 'fov-' + c.id;
        mesh.renderOrder = 2;
        mesh.matrixAutoUpdate = false;
        mesh.visible = enabled;
        L.group.add(mesh);
        cones[c.id] = mesh;
      } catch (e) { console.warn('[fov] zone failed', c.id, e); }
    }
    built[levelId] = { key, cones };
  }

  // per frame: a camera that sees you gets a brighter zone; the rim breathes slowly
  function update(levelId, t) {
    const b = built[levelId];
    if (!b) return;
    const dark = levels[levelId] && levels[levelId].lightsOn === false;
    const kf = dark ? DARK_FILL : 1, kr = dark ? DARK_RIM : 1;
    const pulse = 0.5 + 0.5 * Math.sin((t * 2 * Math.PI) / PULSE_S);
    for (const [id, mesh] of Object.entries(b.cones)) {
      const c = cams[id];
      const hot = !!(c && (c.seeing || c.linked));
      const u = mesh.material.userData.u;
      u.uFill.value = (hot ? SEEN : DIM) * kf;
      u.uRim.value = (hot ? RIM_SEEN : RIM_DIM) * (0.7 + 0.3 * pulse) * kr;
    }
  }

  function setEnabled(v) {
    enabled = !!v;
    for (const b of Object.values(built)) for (const m of Object.values(b.cones)) m.visible = enabled;
  }
  function setRays(n) {
    if (!(n > 0) || n === nRays) return;
    nRays = n;
    for (const id of Object.keys(built)) built[id].key = null;   // rebuilt on the next check
  }

  return { build, update, setEnabled, setRays, get enabled() { return enabled; }, get rays() { return nRays; } };
}
