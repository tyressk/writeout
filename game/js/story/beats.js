// story/beats.js: SOMEONE ON CAMERA - three short tension beats. Never on rails: no beat blocks the player,
// opens or shuts anything, or moves the story on; each fires at most once a game, and only in a quiet moment (FREE,
// nothing queued or speaking, no question waiting, no note for a few seconds). The hidden truth they lean on: the
// night guard is on his rounds with his radio off and never knows anyone is inside (he meets you at the street door).
//
//   behind  B2, BEHIND_AFTER s into FREE on B2: standing still STILL s in a dim spot where a camera sees you. The tube
//           overhead stutters, footsteps behind you, "Someone's behind you." ... "No. Just a shadow on the feed."
//           Lights out (lights-out route): no tube to stutter; he blames the emergency light instead.
//   guard   B2, GUARD_AFTER s into FREE on B2: Dave spots the night guard on a B1 camera (LEVELS.B1.patrol, CAM9),
//           tries his radio (off) and watches him walk out of shot. The desk's main feed cuts to that camera (a
//           'beat' row with look); the figure walks on B1 (world.patrol) and is hidden at the end, so nobody is
//           there when the player gets up to B1. "And he's gone" is a second small job when his walk ends (only if
//           it is quiet then): the beat never holds the job queue while he walks.
// A note / gesture that arrives mid-beat cuts it short (K.noteWaiting): only the reassurance line is kept.
//   bang    B2 or B1, BANG_AFTER s after the guard beat: a shutter slams far off. "That wasn't me." ...
//
// Dave's lines here never say where anything is, a code, a colour or a sign (lines.json BEAT-*).
// ?beats=0 turns them off; ?beats=fast runs them at a fifth of the waits (sims, screenshots).

import { LEVELS, CAMERAS, yawToDir } from '../layout.js';

export const BEATS = {
  BEHIND_AFTER: 70, GUARD_AFTER: 150, BANG_AFTER: 80,   // s of FREE on B2 (bang: after the guard beat)
  GAP: 40,            // s between two beats
  QUIET: 12,          // s since the last note before a beat may start
  STILL: 8,           // s standing still for "behind you"
  STILL_MOVE: 0.3,    // m: moving more than this restarts the stillness clock
  DIM_R: 3.5,         // m: a spot is dim with no steady tube within this (a flickering one counts as dim)
  STEPS_BACK: 3.2,    // m: the footsteps play this far behind the player
};
export const BEAT_LINES = {
  behind: ['BEAT-BEHIND-01', 'BEAT-BEHIND-02', 'BEAT-BEHIND-02-DARK'],
  guard: ['BEAT-CAM-01', 'BEAT-CAM-02', 'BEAT-CAM-03', 'BEAT-CAM-04'],
  bang: ['BEAT-BANG-01', 'BEAT-BANG-02'],
};

// The B2 tube nearest (x, z) and whether the spot is dim: no steady tube within DIM_R (flickering ones don't count).
// Lights out: everywhere is dim and there is no tube to stutter.
export function dimSpot(level, x, z, dark = false) {
  if (level !== 'B2') return null;
  if (dark) return { strip: null };
  let best = null, bd = Infinity;
  for (const s of LEVELS.B2.lights?.strips || []) {
    const d = Math.hypot(x - s.at[0], z - s.at[1]);
    if (d < bd) { bd = d; best = s; }
  }
  if (!best) return { strip: null };
  if (bd < BEATS.DIM_R && !best.flicker) return null;
  return { strip: bd <= BEATS.DIM_R + 3 ? best.at : null };
}

// Which beat (if any) may start now. Pure: the director's state in, a beat id out.
//   s: { stage, level, quiet, done:Set, freeB2, sinceBeat, guardAt (time or null), now, still, linked, dim, k }
export function beatDue(s) {
  const k = s.k ?? 1;
  if (s.stage !== 'FREE' || !s.quiet || s.sinceBeat < BEATS.GAP * k) return null;
  if (s.level === 'B2') {
    if (!s.done.has('behind') && s.freeB2 >= BEATS.BEHIND_AFTER * k && s.linked && s.dim && s.still >= BEATS.STILL * k) return 'behind';
    if (!s.done.has('guard') && s.freeB2 >= BEATS.GUARD_AFTER * k) return 'guard';
  }
  if ((s.level === 'B2' || s.level === 'B1') && !s.done.has('bang') && s.guardAt !== null && s.now - s.guardAt >= BEATS.BANG_AFTER * k) return 'bang';
  return null;
}

// Length of a polyline [[x, z], ...].
const pathLen = (p) => p.slice(1).reduce((a, q, i) => a + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);

export function createBeats(K, { closeUpOpen = () => false } = {}) {
  const { call } = K;
  const mode = String(K.params?.get?.('beats') ?? '').toLowerCase();
  const on = mode !== '0' && mode !== 'off';
  const k = (mode === 'fast' ? 0.2 : 1) * (K.FAST || 1);
  let S = fresh();
  function fresh() { return { done: new Set(), freeB2: 0, lastAt: -1e9, still: 0, stillAt: null, guardAt: null, guardEnd: 0, patrol: false, gone: null }; }
  const t = () => K.time;
  const noteIn = () => !!(K.noteWaiting && K.noteWaiting());   // the player wrote something: Dave stops the beat

  function hidePatrol() {
    if (!S.patrol) return;
    S.patrol = false;
    call(K.world && K.world.patrol, 'hide');
  }
  function quietNow() {
    return !K.transitioning && !K.pending && !K.isBusy() && !K.audioBusy() && !closeUpOpen() && t() - (K.lastNoteAt || 0) >= BEATS.QUIET * k;
  }

  function tick(dt) {
    if (!on) return;
    const lvl = K.level();
    if (S.patrol && (lvl !== 'B2' || t() > S.guardEnd + 20)) hidePatrol();   // never there when you arrive on B1
    tickGone(lvl);
    if (K.stage !== 'FREE' || K.transitioning) { S.still = 0; S.stillAt = null; return; }
    if (lvl === 'B2') S.freeB2 += dt;
    const p = K.pos();
    if (!S.stillAt || Math.hypot(p.x - S.stillAt.x, p.z - S.stillAt.z) > BEATS.STILL_MOVE) { S.stillAt = { x: p.x, z: p.z }; S.still = 0; }
    else S.still += dt;
    if (S.done.size >= 3) return;
    const dark = !!K.gs.world.b2_dark;
    const dim = dimSpot(lvl, p.x, p.z, dark);
    const id = beatDue({ stage: K.stage, level: lvl, quiet: quietNow(), done: S.done, freeB2: S.freeB2, sinceBeat: t() - S.lastAt,
      guardAt: S.guardAt, now: t(), still: S.still, linked: !!K.linked(), dim: !!dim, k });
    if (!id) return;
    S.done.add(id); S.lastAt = t();
    K.row({ src: 'GAME', step: 'beat', text: id, meta: { kind: 'beat', id } });
    if (id === 'behind') K.enqueue('beat-behind', (tok) => behind(tok, dim, dark), { only: ['FREE'] });
    else if (id === 'guard') { S.guardAt = t(); K.enqueue('beat-guard', (tok) => guard(tok), { only: ['FREE'] }); }
    else if (id === 'bang') K.enqueue('beat-bang', (tok) => bang(tok), { only: ['FREE'] });
  }

  // "And he's gone": once, when the guard's walk ends, if it is quiet then (a few seconds of grace, then dropped)
  function tickGone(lvl) {
    if (S.gone !== 'wait' || t() < S.guardEnd) return;
    if (K.stage !== 'FREE' || lvl !== 'B2' || t() > S.guardEnd + 8) { S.gone = 'skipped'; hidePatrol(); return; }
    if (K.transitioning || K.pending || K.isBusy() || K.audioBusy()) return;
    S.gone = 'said';
    K.enqueue('beat-guard-gone', async (tok) => { hidePatrol(); await K.speak('BEAT-CAM-04', {}, tok); }, { only: ['FREE'] });
  }

  // ---- behind you: tube stutter, footsteps at your back, a false alarm
  async function behind(tok, dim, dark) {
    if (noteIn()) return;
    if (!dark && dim && dim.strip) {
      call(K.world, 'flickerStrip', dim.strip[0], dim.strip[1], 2.6);
      call(K.audio, 'sfx', 'relayClick', { position: { x: dim.strip[0], y: 2.9, z: dim.strip[1] }, volume: 0.5 });
      K.caption('TUBE-STUTTER');
      await K.sleep(1.0, tok);
    }
    const p = K.pos(), f = yawToDir(K.yaw());
    const at = { x: p.x - f.x * BEATS.STEPS_BACK, y: 0, z: p.z - f.z * BEATS.STEPS_BACK };
    const steps = call(K.audio, 'loop', 'footstep', { position: at, volume: 0.75 });
    K.caption('STEPS-BEHIND');
    try {
      await K.sleep(1.4, tok);
      await K.speak('BEAT-BEHIND-01', {}, tok);
    } finally { call(steps, 'stop', 0.3); }
    await K.sleep(noteIn() ? 0.6 : 2.4, tok);   // always takes it back: never leave "someone's behind you" hanging
    await K.speak(dark ? 'BEAT-BEHIND-02-DARK' : 'BEAT-BEHIND-02', {}, tok);
  }

  // ---- the night guard on another camera (B1), radio off, out of shot
  async function guard(tok) {
    const P = LEVELS.B1.patrol, g = K.world && K.world.patrol;
    const walk = pathLen(P.path) / (P.walkSpeed || 1.4);
    S.guardEnd = t() + walk; S.gone = 'wait';
    if (g) {
      S.patrol = true;
      call(g, 'showAt', 'B1', P.path[0], P.yaw);
      (async () => {
        for (const q of P.path.slice(1)) { if (!S.patrol) return; await K.within(call(g, 'walkTo', q, P.walkSpeed), walk + 5); }
        hidePatrol();
      })().catch(() => {});
    }
    // the desk's main feed cuts to his camera (desk_view: a 'beat' row with look), for as long as he is in shot
    K.row({ src: 'CAM', step: 'look', text: `${P.cam} (another floor)`, meta: { kind: 'beat', id: 'guard', look: P.cam, ms: (walk + 3) * 1000 } });
    await K.speak('BEAT-CAM-01', {}, tok);
    if (!(K.ui && K.ui.console && K.ui.console.open)) K.hintOnce('HINT-DESK-CAM', 7000);
    if (noteIn()) return;
    await K.speak('BEAT-CAM-02', {}, tok);
    if (noteIn()) return;
    const cam = K.speakerCam();
    const cp = cam && CAMERAS[cam] ? { x: CAMERAS[cam].position[0], y: CAMERAS[cam].position[1], z: CAMERAS[cam].position[2] } : undefined;
    call(K.audio, 'sfx', 'crackle', { position: cp, volume: 0.6 });
    K.caption('RADIO-NOANSWER');
    await K.sleep(1.6, tok);
    if (noteIn()) return;
    await K.speak('BEAT-CAM-03', {}, tok);
  }

  // ---- a shutter slams far off: not Dave
  async function bang(tok) {
    const lvl = K.level(), b = LEVELS[lvl]?.bounds, p = K.pos();
    let far;
    if (b) {
      const corners = [[b.x[0] + 1, b.z[0] + 1], [b.x[0] + 1, b.z[1] - 1], [b.x[1] - 1, b.z[0] + 1], [b.x[1] - 1, b.z[1] - 1]];
      const c = corners.reduce((a, q) => (Math.hypot(q[0] - p.x, q[1] - p.z) > Math.hypot(a[0] - p.x, a[1] - p.z) ? q : a));
      far = { x: c[0], y: 1.5, z: c[1] };
    }
    call(K.audio, 'sfx', 'shutterSlam', { position: far, volume: 0.7 });
    K.caption('SHUTTER-SLAM-FAR');
    await K.sleep(1.6, tok);
    if (noteIn()) return;
    await K.speak('BEAT-BANG-01', {}, tok);
    if (noteIn()) return;
    await K.speak('BEAT-BANG-02', {}, tok);
  }

  return {
    tick,
    reset() { hidePatrol(); S = fresh(); },
    get on() { return on; },
    get done() { return [...S.done]; },
    get patrolShown() { return S.patrol; },
    debug() { return { on, k, done: [...S.done], freeB2: +S.freeB2.toFixed(1), still: +S.still.toFixed(1), patrol: S.patrol, gone: S.gone }; },
  };
}
