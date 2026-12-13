// links.js: "can any of Dave's cameras see me?" (ARCHITECTURE.md "Links").
//
// Any live linkable camera that sees the player links them (no camera has to be walked to), as
// long as the player faces it (SEEN_NEEDS_FACING + LINK_FACING_DEG, so seenBy gets
// player.yaw). Every ~0.1 s: seen = layout.seenBy(level, pos, openSet, yaw) (nearest
// first). Seen by someone for LINK_DWELL -> link to the nearest: LED solid, relay click, webcam on
// (behind the inset's static burst), inset in, detector on. Seen by nobody for UNLINK_GRACE ->
// unlink: inset out, detector off, webcam off WEBCAM_STOP later (B1: WEBCAM_GRACE_B1).
// No flapping: while the linked camera still sees you it keeps the link; another camera takes over
// only when it is clearly nearer (SWITCH_MARGIN m) for SWITCH_SEC, or at once-ish (LINK_DWELL) when
// the linked one lost you. A switch keeps the webcam running (no LED flicker).
// `seenBy` (array) feeds ctx.seen_by for every turn.

import { TIMING, CAMERAS, LEVELS, seenBy as layoutSeenBy, zoneAt, collidersFor, segmentHitsBox } from './layout.js';

const NOLINK_HINT_SEC = 4;   // was linked, now seen by no camera this long -> HINT-NOLINK (once)
const RETRY_SEC = 5;         // linked, webcam in 'error' (busy, unplugged, no picture): retry this often
const SEEN_EVERY = 0.1;      // s between seenBy() evaluations
export const SWITCH_MARGIN = 2.5;   // m: another camera must be this much nearer than the linked one
export const SWITCH_SEC = 1.2;      // ...for this long, before Dave's voice moves to it

// Pure: one link-state step (node-testable). st = {linked, cand, candFor, lostFor, swCand, swFor};
// seen = camera ids nearest first; dist(cam) -> metres. Returns {st, action: null|'link'|'switch'|'unlink', cam}.
export function stepLink(st, seen, dist, d, T = TIMING) {
  const s = { ...st };
  const best = seen[0] || null;
  if (!s.linked) {
    s.lostFor = 0; s.swCand = null; s.swFor = 0;
    if (best) { s.candFor = s.cand ? s.candFor + d : 0; s.cand = best; } else { s.cand = null; s.candFor = 0; }
    if (best && s.candFor >= T.LINK_DWELL) { s.linked = best; s.cand = null; s.candFor = 0; return { st: s, action: 'link', cam: best }; }
    return { st: s, action: null, cam: null };
  }
  if (!best) {
    s.swCand = null; s.swFor = 0;
    s.lostFor += d;
    if (s.lostFor >= T.UNLINK_GRACE) { s.linked = null; s.lostFor = 0; return { st: s, action: 'unlink', cam: null }; }
    return { st: s, action: null, cam: null };
  }
  s.lostFor = 0;
  if (!seen.includes(s.linked)) {
    // The linked camera lost you but another sees you: hand over after a short dwell.
    if (s.swCand === best) s.swFor += d; else { s.swCand = best; s.swFor = 0; }
    if (s.swFor >= T.LINK_DWELL) { s.linked = best; s.swCand = null; s.swFor = 0; return { st: s, action: 'switch', cam: best }; }
    return { st: s, action: null, cam: null };
  }
  if (best !== s.linked && dist(s.linked) - dist(best) >= SWITCH_MARGIN) {
    if (s.swCand === best) s.swFor += d; else { s.swCand = best; s.swFor = 0; }
    if (s.swFor >= SWITCH_SEC) { s.linked = best; s.swCand = null; s.swFor = 0; return { st: s, action: 'switch', cam: best }; }
  } else { s.swCand = null; s.swFor = 0; }
  return { st: s, action: null, cam: null };
}

const NEAR_LIGHT_M = 40;   // every live camera you have a clear line of sight to glows, including the ones
                           // across the garage (17-25 m away)
// Line of sight from the player to a camera mount: no tall collider (wall, closed door, pillar) in between.
function canSeeCam(lvl, px, pz, c, os) {
  const [cx, , cz] = c.position;
  const d = Math.hypot(cx - px, cz - pz) || 1;
  const sx = cx + ((px - cx) / d) * 0.45, sz = cz + ((pz - cz) / d) * 0.45;   // step off the mount (wall/pillar)
  for (const b of collidersFor(lvl, os)) {
    if (!b.tall) continue;
    if (segmentHitsBox(px, pz, sx, sz, b)) return false;
  }
  return true;
}

export function createLinks({ player, world, webcam, detector, ui, audio } = {}) {
  let enabled = false;
  let linked = null, lastSeen = null, unseenFor = 0, wasLinked = false;
  let st = { linked: null, cand: null, candFor: 0, lostFor: 0, swCand: null, swFor: 0 };
  let seen = [], seenAcc = SEEN_EVERY, inZone = null;
  let stopIn = null;            // seconds until webcam.stop() (null = nothing scheduled)
  let camGen = 0;               // bumps on every link/unlink: a late webcam.start() result is ignored
  let retryIn = 0;              // linked but the webcam failed ('error'): try again every RETRY_SEC
  const subs = { link: new Set(), unlink: new Set() };

  const safe = (fn) => { try { return fn(); } catch (e) { console.warn('[links]', e); return undefined; } };
  const emit = (k, v) => { for (const cb of [...subs[k]]) safe(() => cb(v)); };
  // A camera's own look wins (CAM3 is night mode on the lit B2), else its level's.
  // A level whose lighting is cut (world.levelDark: B2 on the lights-out route) is night vision on every camera.
  const lookOf = (cam) => ((CAMERAS[cam]?.look || LEVELS[CAMERAS[cam]?.level]?.look) === 'night'
    || safe(() => world.levelDark && world.levelDark(CAMERAS[cam]?.level)) ? 'night' : 'color');
  const openSet = () => { const s = safe(() => world.openSet()); return s instanceof Set ? s : new Set(); };

  function link(cam, { switching = false } = {}) {
    const prev = linked;
    const my = ++camGen;
    if (prev && prev !== cam) safe(() => world.setCameraState(prev, { linked: false }));
    linked = cam; lastSeen = cam; stopIn = null; wasLinked = true;
    safe(() => world.setCameraState(cam, { linked: true }));
    safe(() => audio && audio.sfx('relayClick', { position: world.cameraPosition(cam), volume: switching ? 0.4 : 0.8 }));
    const look = lookOf(cam);
    safe(() => ui.inset.show(cam, { look, video: webcam.video }));
    if (!switching) safe(() => ui.inset.noSignal(false));
    // The webcam light comes on only now; the inset's static covers the start.
    // A switch between cameras: start() resolves at once (already on), nothing flickers.
    retryIn = RETRY_SEC;
    startCam(cam, my, false);
    safe(() => detector && detector.enable(cam, look));
    emit('link', cam);
  }

  function startCam(cam, my, retry) {
    Promise.resolve(safe(() => webcam.start(retry ? { retry: true } : undefined))).then((ok) => {
      if (my !== camGen || linked !== cam) return;
      safe(() => ui.inset.noSignal(!ok));
      if (!ok && !retry) safe(() => ui.hintOnce('HINT-NOCAM'));
    }, () => {});
  }

  function unlink({ now = false } = {}) {
    const cam = linked;
    st = { linked: null, cand: null, candFor: 0, lostFor: 0, swCand: null, swFor: 0 };
    if (!cam) return;
    camGen += 1;
    linked = null;
    safe(() => world.setCameraState(cam, { linked: false }));
    safe(() => detector && detector.disable());
    safe(() => ui.inset.hide());
    const lvl = CAMERAS[cam]?.level;
    stopIn = now ? 0 : (lvl === 'B1' ? TIMING.WEBCAM_GRACE_B1 : TIMING.WEBCAM_STOP);
    emit('unlink', cam);
  }

  function tickStop(dt) {
    if (stopIn === null || linked) return;
    stopIn -= dt;
    if (stopIn <= 0) { stopIn = null; safe(() => webcam.stop()); }
  }

  let shownOnCam = true;
  function update(dt) {
    const d = Math.min(Math.max(Number(dt) || 0, 0), 0.25);
    if (!enabled) {
      if (linked) unlink({ now: true });
      tickStop(d);
      unseenFor += d; seen = []; inZone = null;
      return;
    }
    const p = player.position, lvl = world.level;
    seenAcc += d;
    if (seenAcc >= SEEN_EVERY) {
      seenAcc = 0;
      const os = openSet();
      seen = LEVELS[lvl] ? (safe(() => layoutSeenBy(lvl, p.x, p.z, os, Number.isFinite(player.yaw) ? player.yaw : null)) || []) : [];
      inZone = LEVELS[lvl] ? safe(() => zoneAt(lvl, p.x, p.z, os)) || null : null;
      // Light up every camera that sees you, and make nearby live ones glow.
      for (const [id, c] of Object.entries(CAMERAS)) {
        if (!c.live) continue;
        const here = c.level === lvl;
        const near = here && Math.hypot(p.x - c.position[0], p.z - c.position[2]) <= NEAR_LIGHT_M && !!safe(() => canSeeCam(lvl, p.x, p.z, c, os));
        safe(() => world.setCameraState(id, { seeing: here && seen.includes(id), near }));
      }
    }
    const dist = (cam) => { const c = CAMERAS[cam]; return c ? Math.hypot(p.x - c.position[0], p.z - c.position[2]) : Infinity; };
    const r = stepLink(st, seen, dist, d);
    st = r.st;
    if (r.action === 'link') link(r.cam);
    else if (r.action === 'switch') link(r.cam, { switching: true });
    else if (r.action === 'unlink') unlink();
    tickStop(d);
    if (linked && !webcam.active && webcam.status === 'error') {
      retryIn -= d;
      if (retryIn <= 0) { retryIn = RETRY_SEC; startCam(linked, camGen, true); }
    }
    if (linked) unseenFor = 0; else unseenFor += d;
    if (!!linked !== shownOnCam) { shownOnCam = !!linked; safe(() => ui.onCamera && ui.onCamera(shownOnCam)); }
    // Walked into a blind spot (once per game): no camera sees you, so Dave can't either.
    if (!linked && wasLinked && unseenFor >= NOLINK_HINT_SEC) { wasLinked = false; safe(() => ui.hintOnce('HINT-NOLINK')); }
  }

  return {
    update,
    get enabled() { return enabled; },
    set enabled(v) {
      enabled = !!v;
      // Disabled = a level change / cutscene: no neighbouring camera to hop to, so the webcam goes
      // off at once (no WEBCAM_STOP / B1 grace).
      if (!enabled && linked) unlink({ now: true });
      if (!enabled) { st = { linked: null, cand: null, candFor: 0, lostFor: 0, swCand: null, swFor: 0 }; seen = []; if (stopIn !== null) stopIn = 0; }
    },
    get linked() { return linked; },
    get lastSeen() { return lastSeen; },
    get unseenFor() { return unseenFor; },
    get inZone() { return inZone; },
    get candidate() { return seen[0] || null; },
    // every live camera that sees the player now, nearest first (-> ctx.seen_by). A fresh copy.
    get seenBy() { return [...seen]; },
    onLink(cb) { subs.link.add(cb); return () => subs.link.delete(cb); },
    onUnlink(cb) { subs.unlink.add(cb); return () => subs.unlink.delete(cb); },
    // tests / debug: drop the link now and stop the webcam at once
    reset() { unlink({ now: true }); },
    // the lights went off / on: the linked camera's inset (and the reader) switch look in place, no static
    refreshLook() {
      if (!linked) return;
      const look = lookOf(linked);
      safe(() => ui.inset.show(linked, { look, video: webcam.video }));
      safe(() => detector && detector.enable(linked, look));
    },
  };
}
