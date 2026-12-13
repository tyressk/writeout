// speaker.js: helps the player find a camera to stand in front of.
// Each frame: cam = the camera the director is calling the player to (setCalling).
//   on screen and in front -> a pulsing ring around the camera (ui.pointer mode 'ring')
//   else                    -> an arrow chevron on the screen edge pointing toward it (no label),
//                              opacity by distance.
// Hidden whenever the player is linked to any camera (the inset shows instead), when the camera is on
// another level, or when `enabled` is false. setCalling(cam|null): the director sets it while the
// guard waits for the player to come (FIND, B1 guidance, a pending question while unlinked).
// Contract: ARCHITECTURE.md "Speaker". Never throws into the frame loop.

import * as THREE from 'three';
import { TIMING, CAMERAS } from './layout.js';

const EDGE_PAD = 56;          // px from the screen edge to the arrow centre
const NEAR_M = 4, FAR_M = 40; // opacity: 1 at NEAR_M, 0.55 at FAR_M and beyond

// Pure: where the marker goes. ndc = projected camera point {x, y, z} (three NDC), behind = the
// point is behind the viewer. Returns {mode, x, y, angle} in CSS px for a w x h viewport.
export function placeMarker(ndc, behind, w, h, pad = EDGE_PAD) {
  let nx = ndc.x, ny = ndc.y;
  const onScreen = !behind && Math.abs(nx) <= 0.92 && Math.abs(ny) <= 0.9 && ndc.z < 1;
  if (onScreen) return { mode: 'ring', x: (nx + 1) / 2 * w, y: (1 - ny) / 2 * h, angle: 0 };
  // Behind the viewer: the projection mirrors, so flip it (a camera behind-left reads as left).
  if (behind) { nx = -nx; ny = -ny; if (Math.abs(nx) < 1e-3 && Math.abs(ny) < 1e-3) ny = -1; }
  // Direction in screen space (y down). Behind and roughly centred: push it to the bottom edge.
  let dx = nx * w / 2, dy = -ny * h / 2;
  if (behind && Math.abs(dx) < w * 0.1) dy = Math.max(dy, h * 0.2);
  const len = Math.hypot(dx, dy) || 1;
  dx /= len; dy /= len;
  const hx = w / 2 - pad, hy = h / 2 - pad;
  const s = Math.min(Math.abs(dx) > 1e-6 ? hx / Math.abs(dx) : Infinity, Math.abs(dy) > 1e-6 ? hy / Math.abs(dy) : Infinity);
  return { mode: 'edge', x: w / 2 + dx * s, y: h / 2 + dy * s, angle: Math.atan2(dy, dx) };
}

export const camLabel = (id) => String(id || '').replace(/^CAM(\d+)$/, 'CAM $1');

export function createSpeaker({ camera, world, audio, ui, links } = {}) {
  let calling = null;
  let enabled = true;
  let held = null, heldUntil = 0;     // the last talking camera, kept POINTER_HOLD s after its line
  let last = 'off';
  const v = new THREE.Vector3(), camPos = new THREE.Vector3(), fwd = new THREE.Vector3();
  const now = () => performance.now() / 1000;
  const safe = (fn) => { try { return fn(); } catch (e) { return undefined; } };

  function off() {
    if (last !== 'off') { last = 'off'; safe(() => ui && ui.pointer && ui.pointer({ mode: 'off' })); }
  }

  function target() {
    const talking = safe(() => audio && audio.speakingCam) || null;
    const t = now();
    // Any camera works, so no camera is singled out after the opening: the arrow only shows while
    // the director calls the player (setCalling), pointing to the camera it names.
    void talking; void t;
    return calling || null;
  }

  function update() {
    try {
      if (!enabled || !camera || !world || !ui || !ui.pointer) return off();
      const cam = target();
      if (!cam) return off();
      // hidden whenever any camera sees the player (the conversation follows them); the
      // arrow is only for FIND / blind spots / dark B1.
      if (links && links.linked) return off();
      const lvl = CAMERAS[cam] && CAMERAS[cam].level;
      if (lvl && world.level && lvl !== world.level) return off();
      const p = world.cameraPosition && world.cameraPosition(cam);
      if (!p) return off();
      camera.getWorldPosition(camPos);
      camera.getWorldDirection(fwd);
      v.copy(p).sub(camPos);
      const dist = v.length();
      const behind = v.dot(fwd) < 0;
      v.copy(p).project(camera);
      const w = window.innerWidth, h = window.innerHeight;
      const m = placeMarker(v, behind, w, h);
      const k = Math.min(1, Math.max(0, (dist - NEAR_M) / (FAR_M - NEAR_M)));
      const alpha = 1 - 0.45 * k;
      last = m.mode;
      ui.pointer({ ...m, label: '', alpha });   // no camera name: any camera works
    } catch (e) { off(); }
  }

  return {
    update,
    setCalling(cam) { calling = cam && CAMERAS[cam] ? cam : null; },
    get calling() { return calling; },
    get target() { return target(); },
    get mode() { return last; },
    get enabled() { return enabled; },
    set enabled(b) { enabled = !!b; if (!enabled) off(); },
  };
}
