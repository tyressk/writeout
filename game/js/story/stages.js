// story/stages.js (v7): the flow and the per-frame triggers. ARCHITECTURE.md "Director".
//   TITLE -> FIND -> THUMBS -> INTRO -> WARMUP -> GOAL -> FREE (B2) -> [ramp] FREE (B1) -> ENDING -> END
// No rails: every row waits for the player. Timers only beep, repeat a question, or show a hint.
// Dave is remote (talks from whichever camera sees you; never "go to camera X"); the warm-up asks
// the player's name; the stairwell person is Kemi; the ending is the oblivious night guard at the street door.
// createStages(K) gets the director kernel K and returns the hooks the kernel calls.

import {
  LEVELS, CAMERAS, CLOSEUPS, DOORS, PLAYER, yawTowards, pathLength, arcLengthAtZ, isFacing, roomAt,
  closeUpAt, exitInfoAt, facingDoorAt, doorsNear, drawSpotAt,
} from '../layout.js';
import * as L from './logic.js';
import { createBeats } from './beats.js';

export const START_ALIASES = { START: 'FIND', OPEN: 'FIND', OPEN_FIND: 'FIND', P1: 'FREE', P1_DOOR: 'FREE', B2: 'FREE',
  P2: 'B1', P2_ARRIVE: 'B1', END: 'END_ramp', EXIT: 'END_ramp', CODE: 'RAMP', KEMI: 'STAIRS', GUARD: 'END_ramp' };
const ENTERABLE = new Set(['FIND', 'THUMBS', 'INTRO', 'WARMUP', 'GOAL', 'FREE', 'B1', 'RAMP', 'STAIRS', 'LIFT', 'FIRE', 'DARK',
  'END_ramp', 'END_stairs', 'END_lift', 'END_fire', 'END_dark']);
const NOTE_STAGES = new Set(['THUMBS', 'WARMUP', 'FREE']);
export const STORY = { FIND_SAY_EVERY: 4, FIND_NOLINK_HINT: 60, FACING_MEMORY: 5, END_DRAIN_MAX: 4, IDLE_HINT_MAX: 2, GUARD_IN: 2.6 };

const dist2 = (p, at) => Math.hypot(p.x - at[0], p.z - at[1]);

export function createStages(K) {
  const { TIMING: T, call } = K;
  const B2 = LEVELS.B2, B1 = LEVELS.B1, EX = LEVELS.EXIT;
  let S = fresh();
  const beats = createBeats(K, { closeUpOpen: () => !!S.curClose });   // SOMEONE ON CAMERA tension beats (story/beats.js)
  function fresh() {
    return { find: null, facing: null, visited: new Set(), lastLinked: null, lastSeenBy: [], linkAt: {}, idleAt: -1, idleN: 0,
      slipT: 0, exitLatch: null, curClose: null, exit: null, liftHum: null, alarm: null, guideLast: -99, kemiOut: false, latchT: 0,
      maglockFree: false, barLatch: false, darkSaid: false };
  }
  const t = () => K.time;
  const linked = () => K.linked();
  const camYaw = (at, cam) => yawTowards(at[0], at[1], CAMERAS[cam].position[0], CAMERAS[cam].position[2]);

  /* ------------------------------------------------------------ helpers */
  async function placeOn(levelId, at, yaw, tok, { fade = true } = {}) {
    K.transitioning = true; K.linksOn(false); K.playerOn(false);
    call(K.speaker, 'setCalling', null);
    if (fade) await K.fade(true, 900);
    call(K.ui, 'closeUp', null); S.curClose = null;
    if (K.level() !== levelId) call(K.world, 'setLevel', levelId);
    call(K.player, 'teleport', [at[0], 0, at[1]], yaw);
    call(K.audio, 'setAmbience', levelId);
    K.setPending(null);
    await K.sleep(0.3, tok);
    if (fade) await K.fade(false, 900);
    K.transitioning = false; K.playerOn(true); K.linksOn(levelId !== 'EXIT');
  }
  function beepFrom(cam) {
    if (!cam) return;
    call(K.audio, 'beep', cam, { count: T.BEEP_COUNT || 2 });
    const c = CAMERAS[cam], p = K.pos();
    if (c) K.caption(L.beepCaption(K.yaw(), p.x, p.z, c.position[0], c.position[2]));
  }

  /* ============================================================ OPENING */
  async function find(tok) {
    S = fresh();
    beats.reset();
    K.setStage('FIND');
    K.linksOn(false); K.playerOn(false); K.transitioning = true;
    await K.fade(true, 0);
    const sp = B2.spawn;
    call(K.world, 'setLevel', 'B2');
    call(K.player, 'teleport', [sp.position[0], 0, sp.position[2]], sp.yaw);
    call(K.audio, 'setAmbience', 'B2');
    await K.sleep(0.5, tok);
    call(K.audio, 'sfx', 'drip', { position: { x: sp.position[0] + 2, y: 2.6, z: sp.position[2] + 1 } });
    await K.sleep(1.0, tok);
    call(K.audio, 'sfx', 'shutterSlam', { position: K.objPos('door:SH-B2') });
    K.caption('SHUTTER-SLAM-FAR');
    await K.sleep(1.5, tok);
    await K.fade(false, 1500);
    K.transitioning = false; K.playerOn(true); K.linksOn(true);
    K.hintOnce('HINT-MOVE');
    const cam = callCam();
    S.find = { cam, n: 0, last: t(), since: t(), going: false };
    call(K.speaker, 'setCalling', cam);
    await K.sleep(1.2, tok);
    if (!linked()) { await K.speak('O-01', { cam }, tok); K.hintOnce('HINT-FOLLOW', 7000); }
    S.find.last = t();
  }
  function callCam() { const p = K.pos(); return L.nearestLinkable(K.level(), p.x, p.z); }
  function tickFind() {
    const F = S.find;
    if (!F || F.going) return;
    if (linked()) { F.going = true; K.enqueue('thumbs', (k) => thumbs(k), { only: ['FIND'] }); return; }
    if (t() - F.since > STORY.FIND_NOLINK_HINT) K.hintOnce('HINT-NOLINK', 6000);
    if (t() - F.last < T.CALL_REPEAT || K.isBusy() || K.audioBusy()) return;
    F.n += 1; F.last = t();
    F.cam = callCam() || F.cam;
    call(K.speaker, 'setCalling', F.cam);
    if (F.n % STORY.FIND_SAY_EVERY === 0) K.enqueue('call', (k) => K.speak('O-01b', { cam: F.cam }, k), { only: ['FIND'] });
    else beepFrom(F.cam);
  }

  async function thumbs(tok) {
    K.setStage('THUMBS');
    call(K.speaker, 'setCalling', null);
    const cam = linked() || K.speakerCam();
    await K.speak('O-02', { cam }, tok);
    let n = 0;
    const yes = async (k) => { await K.speak('O-04', { cam: linked() || cam }, k); await intro(k); };
    await K.storePending({ type: 'question', line: 'O-03', repeatLine: 'O-03b', repeatEvery: T.THUMBS_REPEAT, repeatForever: true,
      onRepeat: () => { n += 1; if (n >= 3) K.hintOnce('HINT-LIGHT'); },
      local: { yes, no: async (k) => { await K.speak('O-THUMBDOWN', { cam: linked() || cam }, k); await yes(k); } } }, { cam }, tok);
  }
  async function intro(tok) {
    K.setStage('INTRO');
    const cam = () => linked() || K.speakerCam();
    await K.speak('O-05', { cam: cam() }, tok);
    await K.speak('O-05b', { cam: cam() }, tok);
    K.patch({ known_add: ['remote_told'] });
    await K.speak('O-06', { cam: cam() }, tok);
    K.hintOnce('HINT-WRITE', 9000);
    await warmup(tok);
  }
  async function warmup(tok) {
    K.setStage('WARMUP');
    K.gs = { ...K.gs, history: [] };
    K.lastNoteAt = t();
    S.idleAt = t(); S.idleN = 0;
    await K.speak('O-08', { cam: linked() || K.speakerCam() }, tok);
  }
  async function goal(tok) {
    K.setStage('GOAL');
    const cam = linked() || K.speakerCam();
    await K.speak('G-01', { cam }, tok);
    await K.speak('G-02', { cam }, tok);
    K.patch({ known_add: ['goal_told'] });
    enterFree();
  }
  function enterFree() {
    K.setStage('FREE');
    K.lastNoteAt = t(); S.idleAt = t(); S.idleN = 0;
  }

  /* ============================================================ B1 */
  async function b1Arrive(tok, { at = null, yaw = null, talk = true } = {}) {
    const sp = B1.spawn;
    await placeOn('B1', at || [sp.position[0], sp.position[2]], yaw ?? sp.yaw, tok);
    const W = K.gs.world;
    call(K.world, 'setLevelLights', 'B1', !!W.lit_B1);
    if (!W.open.includes('D-106')) { call(K.audio, 'knocking', 'slow'); K.setWorld({ knocking: true }); K.caption('KNOCK-SLOW'); }
    S.visited = new Set(); S.guideLast = t();
    enterFree();
    if (!talk) return;
    // From whichever camera sees you (the conversation follows the player), else the nearest live one.
    await K.speak(W.lit_B1 ? 'B1-01-LIT' : 'B1-01', { cam: K.speakerCam() }, tok);
    await K.speak('B1-02', { cam: K.speakerCam() }, tok);
    if (!W.lit_B1) { await K.speak('B1-03', { cam: K.speakerCam() }, tok); K.hintOnce('HINT-FOLLOW-B1', 6000); }
    K.lastNoteAt = t();
  }
  // Dark B1: a beep from the nearest live camera you have not linked yet (no line, no rail).
  function tickB1Guide() {
    if (K.level() !== 'B1' || K.stage !== 'FREE' || K.gs.world.lit_B1) return;
    if (linked()) { S.visited.add(linked()); call(K.speaker, 'setCalling', null); return; }
    if (t() - S.guideLast < T.CALL_REPEAT || K.isBusy() || K.audioBusy() || K.pending) return;
    S.guideLast = t();
    const p = K.pos();
    const cam = L.nearestLinkable('B1', p.x, p.z, [...S.visited]);
    if (!cam) return;
    call(K.speaker, 'setCalling', cam);
    beepFrom(cam);
  }

  /* ============================================================ props and triggers */
  function activeCloseUps() {
    const W = K.gs.world;
    const a = new Set(['daveNote', 'plate', 'breakers', 'keyBoard', 'liftTag', 'dbPlate', 'jobSheet']);   // liftTag, dbPlate, jobSheet: the lift-power clues
    if (!W.has_key) a.add('keyRing');
    if (W.slip_shown) a.add('daveSlip');
    return a;
  }
  // Close-ups never pop up by themselves (the world text is legible). Walking up to a
  // readable thing counts as seeing it and shows a small "E: look closer" hint; E opens/closes the zoom.
  function tickCloseUps() {
    const lvl = K.level();
    if (K.transitioning || lvl === 'EXIT' || !NOTE_STAGES.has(K.stage) && K.stage !== 'INTRO' && K.stage !== 'GOAL') {
      if (S.curClose) { call(K.ui, 'closeUp', null); S.curClose = null; }
      S.nearClose = null;
      return;
    }
    const p = K.pos(), y = K.yaw();
    if (S.curClose) {
      const c = CLOSEUPS[S.curClose];
      const keep = c.level === lvl && dist2(p, c.at) <= T.CLOSEUP_EXIT && (!c.room || roomAt(lvl, p.x, p.z) === c.room)
        && (!c.facingDeg || isFacing(y, p.x, p.z, c.at[0], c.at[1], c.facingDeg + 30));
      if (!keep) { call(K.ui, 'closeUp', null); S.curClose = null; }
      return;
    }
    const id = closeUpAt(lvl, p.x, p.z, y, activeCloseUps());
    if (id === S.nearClose) return;
    S.nearClose = id || null;
    if (!id) return;
    S.seenClose = S.seenClose || new Set();
    if (!S.seenClose.has(id)) {
      S.seenClose.add(id);
      K.row({ src: 'GAME', step: 'seen', text: id });
      K.addSeen(id);
      // First look at the key board -> Dave asks whether the FIRE B2 key is on it (server event 'keyboard')
      if (id === 'keyBoard' && !K.gs.world.has_key) {
        K.enqueue('keyboard', (k) => K.runTurn({ kind: 'event', event: 'keyboard', camera: linked() }, k), { only: ['FREE'] });
      }
      // 'My sheet says five': first look at the breaker board -> Dave offers the lifts' breaker on his old sheet
      if (id === 'breakers' && !K.gs.world.lift.power) {
        K.enqueue('breakers', (k) => K.runTurn({ kind: 'event', event: 'breakers', camera: linked() }, k), { only: ['FREE'] });
      }
    }
    call(K.ui, 'hint', id === 'keyRing' ? 'E: take the key' : 'E: look closer', 2500);
  }
  // E key: toggle the zoom on whatever readable thing the player is standing at (keyRing: take it).
  function inspect() {
    if (S.curClose) { call(K.ui, 'closeUp', null); S.curClose = null; return true; }
    const id = S.nearClose;
    if (!id) return false;
    if (id === 'keyRing') { takeKey(); S.nearClose = null; return true; }
    S.curClose = id;
    call(K.ui, 'closeUp', id, call(K.world, 'closeUpCanvas', id));
    K.row({ src: 'GAME', step: 'closeup', text: id });
    return true;
  }
  function takeKey() {
    if (K.gs.world.has_key) return;
    call(K.world, 'hideKeyRing');
    call(K.audio, 'sfx', 'keyJingle', { position: K.objPos('keyRing') });
    K.caption('KEY-TAKEN');
    K.setWorld({ has_key: true });
    K.hintOnce('HINT-KEY', 6000);
    K.row({ src: 'GAME', step: 'key', text: 'fire key picked up', meta: { kind: 'effect', type: 'key_taken' } });
  }
  function tickFireDoor() {
    const W = K.gs.world;
    if (K.level() !== 'B2' || !W.has_key || W.key_used || K.transitioning) return;
    const u = B2.fireKeyUse, d = DOORS[u.door], p = K.pos();
    if (dist2(p, u.at) > T.KEY_USE_RADIUS || !isFacing(K.yaw(), p.x, p.z, d.at[0], d.at[1], 70)) return;
    K.caption('KEY-TURN');
    call(K.audio, 'sfx', 'keyTurn', { position: K.objPos('door:D-208') });
    call(K.world, 'unchainFireDoor');
    call(K.world, 'openDoor', 'D-208', {});
    K.setWorld({ key_used: true, open_add: ['D-208'] });
    K.row({ src: 'GAME', step: 'key', text: 'fire door unlocked with the key', meta: { kind: 'effect', type: 'open_door', target: 'D-208' } });
    if (!W.alarm_isolated && !W.alarm_ringing) {   // not a second loop over the building alarm
      S.alarm = call(K.audio, 'loop', 'fireAlarm', { position: K.objPos('alarmBell'), volume: 1 });
      K.caption('FIRE-ALARM');
      call(K.world, 'alarmStrobe', true);
      K.setWorld({ alarm_ringing: true });
    }
  }
  function tickSlip(dt) {
    const W = K.gs.world, s = B1.daveSlip;
    if (K.level() !== 'B1' || !W.knocking || W.slip_shown || K.transitioning) { S.slipT = 0; return; }
    if (dist2(K.pos(), s.dwellAt) > s.dwellRadius) { S.slipT = 0; return; }
    S.slipT += dt;
    if (S.slipT < T.SLIP_DWELL) return;
    call(K.audio, 'knocking', 'off');
    K.caption('KNOCK-STOP');
    call(K.audio, 'sfx', 'paperSlide', { position: { x: s.position[0], y: 0.05, z: s.position[2] } });
    K.caption('PAPER-SLIDE');
    call(K.world, 'showDaveSlip', true);
    K.setWorld({ slip_shown: true, knocking: false });
    K.row({ src: 'GAME', step: 'slip', text: 'a paper slides out under the stairwell door' });
  }
  // Kemi (CCTV engineer) steps out of the stairwell. The world's `dave` figure is drawn as Kemi.
  function onStairsReleased() {
    K.after('kemiOut', T.STAIRS_DAVE_OUT, () => {
      S.kemiOut = true;
      if (K.level() !== 'B1') return;
      const d = B1.stairCompanion || B1.stairDave;
      K.caption('KEMI-OUT');
      call(K.world && K.world.dave, 'showAt', 'B1', d.at, d.yaw);
      K.row({ src: 'GAME', step: 'kemi', text: 'Kemi steps out of the stairwell' });
      K.enqueue('kemi-01', (k) => K.speak('KEMI-01', { speaker: 'KEMI', position: { x: d.at[0], y: 1.6, z: d.at[1] }, beep: false }, k));
    }, { scoped: false, postpone: false });
  }
  function liftHum() {
    if (S.liftHum) return;
    const cp = B2.lifts && B2.lifts[0] && B2.lifts[0].callPanel;
    S.liftHum = call(K.audio, 'loop', 'liftHum', { position: cp ? { x: cp[0], y: cp[1], z: cp[2] } : undefined, volume: 0.6 });
  }
  function arrive() {
    call(K.audio, 'sfx', 'liftDing', { position: K.objPos('liftDoor') });
    K.caption('LIFT-DING');
    call(K.world, 'openDoor', 'LIFT-B2', {});
    K.setWorld({ open_add: ['LIFT-B2'], lift: { here: true } });
    K.row({ src: 'CODE', step: 'lift', text: 'lift arrived, doors open', meta: { kind: 'effect', type: 'open_door', target: 'LIFT-B2' } });
    if (K.level() === 'B2') K.enqueue('lift-here', (k) => K.speak('LIFT-ARRIVED', { cam: 'CAM1' }, k));
  }
  // Drawings, beat A: with the agent online the called car stops on a landing door lock (someone used a
  // triangle key on the B2 doors). Dave asks what is at the top of the doors (event lift_fault); once he has said
  // what the drawn triangle is (lift_release_told), pushing the doors together latches them (tickLiftLatch) and the
  // car comes. Offline / rules-only: no fault, the car just arrives.
  const liftFaultOn = () => K.agentOn() && !K.gs.world.lift.latched && !K.gs.world.lift.fault;
  function liftCalled() {
    if (!liftFaultOn()) { K.after('liftArrive', T.LIFT_ARRIVE, arrive, { scoped: false, postpone: false }); return; }
    K.after('liftFault', T.LIFT_FAULT_AFTER ?? 3, () => {
      if (K.gs.world.lift.here) return;
      K.setWorld({ lift: { fault: true } });
      if (S.liftHum) { call(S.liftHum, 'stop', 0.4); S.liftHum = null; }
      call(K.audio, 'sfx', 'relayClick', { position: K.objPos('liftDoor') });
      K.caption('LIFT-STOPPED');
      call(K.world, 'setLiftFault', true);
      K.row({ src: 'CODE', step: 'lift', text: 'lift stopped: landing door lock open on B2', meta: { kind: 'effect', type: 'lift_fault' } });
      K.enqueue('lift-fault', (k) => K.runTurn({ kind: 'event', event: 'lift_fault', camera: K.linked() || 'CAM1' }, k), { only: ['FREE'] });
    }, { scoped: false, postpone: false });
  }
  // Standing right at the lift doors, facing them, LATCH_DWELL s, once Dave has said to push: the latch catches.
  function tickLiftLatch(dt) {
    const W = K.gs.world, la = B2.liftLatch;
    if (K.level() !== 'B2' || !W.lift.fault || !la || K.transitioning || !K.gs.memory.known.includes('lift_release_told')) { S.latchT = 0; return; }
    const p = K.pos(), d = DOORS[la.door];
    if (dist2(p, la.at) > (T.LATCH_RADIUS ?? 0.9) || !isFacing(K.yaw(), p.x, p.z, d.at[0], d.at[1], 70)) { S.latchT = 0; return; }
    S.latchT += dt;
    if (S.latchT < (T.LATCH_DWELL ?? 1)) return;
    S.latchT = 0;
    call(K.audio, 'sfx', 'liftDoors', { position: K.objPos('liftDoor') });
    K.caption('LIFT-LATCH');
    K.setWorld({ lift: { fault: false, latched: true } });
    call(K.world, 'setLiftFault', false);
    liftHum();
    K.row({ src: 'CODE', step: 'lift', text: 'landing doors latched -> fault cleared', meta: { kind: 'effect', type: 'lift_latched' } });
    if (K.pending && K.pending.type === 'draw') K.setPending(null);
    K.enqueue('lift-latched', (k) => K.speak('LIFT-LATCHED', { cam: 'CAM1' }, k));
    K.after('liftArrive', (T.LIFT_ARRIVE ?? 6) / 2, arrive, { scoped: false, postpone: false });
  }
  // Drawings, beat B: the red call point's thumbs-up (SYM-HAND-GO effect sound_alarm): the whole building.
  function soundAlarm() {
    if (K.gs.world.alarm_ringing) return;
    if (S.alarm) call(S.alarm, 'stop', 0.2);
    S.alarm = call(K.audio, 'loop', 'fireAlarm', { volume: 0.9 });
    K.caption('CALLPOINT-ALARM');
    call(K.world, 'alarmStrobe', true);
    K.setWorld({ alarm_ringing: true });
  }

  /* ------------------------------------------------------------ lights-out route */
  // The B2 emergency exit (layout darkExit, door EX-B2) is on no list of Dave's. Its fail-safe maglock is fed from the
  // B2 lighting (way 1, Frank's 2023 rewire): when Dave cuts the lights (lights_off) it drops with a clunk and its LED
  // goes green; lights back on with the door still shut: it locks again. Pushing the bar while it is locked: it won't
  // give. Released: the door opens, Dave hears of a door he has no record of (DARK-DOOR-OPEN), and a step inside is
  // the way up (exit 'dark' -> EXIT arrival 'dark').
  function onDark(off) {
    const dx = B2.darkExit;
    if (!dx || K.gs.world.open.includes(dx.door)) return;   // an open door stays open
    if (!off) S.maglockFree = false;
    K.after('maglock', off ? 1.3 : 0.5, () => {
      if (!!K.gs.world.b2_dark !== off || K.gs.world.open.includes(dx.door)) return;
      S.maglockFree = off;
      call(K.world, 'setMaglock', !off);
      if (K.level() === 'B2') {
        call(K.audio, 'sfx', 'maglock', { position: K.objPos(`door:${dx.door}`), volume: 1 });
        K.caption(off ? 'MAGLOCK-RELEASE' : 'MAGLOCK-ENGAGE');
      }
      K.row({ src: 'GAME', step: 'maglock', text: `${dx.door} maglock ${off ? 'released (it is on the B2 lighting)' : 'locked'}`,
        meta: { kind: 'effect', type: off ? 'maglock_release' : 'maglock_lock', target: dx.door } });
    }, { story: false, scoped: false, postpone: false });
  }
  // The drawings at the boxes are easy to miss. After 3 s at a red / green box pair (B1 by D-106 while it is
  // shut, B2 by D-208) with the agent online, one hint that a picture can be drawn (after the plate's "E: look closer").
  function tickBoxes(dt) {
    if (S.boxHint || K.transitioning || !K.agentOn()) return;
    const p = K.pos();
    const spot = drawSpotAt(K.level(), p.x, p.z, { liftHere: !!K.gs.world.lift.here, d106Open: K.isOpen('D-106') });
    S.boxT = spot === 'stair' || spot === 'fire' ? (S.boxT || 0) + dt : 0;
    if (S.boxT < 3) return;
    S.boxHint = true;
    K.hintOnce('HINT-BOXES', 9000);
    K.row({ src: 'GAME', step: 'hint', text: `HINT-BOXES at the ${spot} boxes` });
  }
  function tickDarkDoor() {
    const W = K.gs.world, dx = B2.darkExit;
    if (!dx || K.level() !== 'B2' || K.transitioning || W.open.includes(dx.door)) return;
    const d = DOORS[dx.door], p = K.pos();
    const at = dist2(p, dx.pushAt) <= dx.pushRadius && isFacing(K.yaw(), p.x, p.z, d.at[0], d.at[1], 70);
    if (!at) { S.barLatch = false; return; }
    if (!(W.b2_dark && S.maglockFree)) {
      if (!S.barLatch) { S.barLatch = true; K.caption('BAR-LOCKED'); call(K.audio, 'sfx', 'doorBang', { position: K.objPos(`door:${dx.door}`), volume: 0.25 }); }
      return;
    }
    K.caption('PUSH-BAR');
    call(K.audio, 'sfx', 'doorBang', { position: K.objPos(`door:${dx.door}`), volume: 0.5 });
    call(K.world, 'openDoor', dx.door, {});
    K.setWorld({ open_add: [dx.door] });
    K.row({ src: 'GAME', step: 'door', text: 'pushed the bar: the emergency exit opens', meta: { kind: 'effect', type: 'open_door', target: dx.door } });
    if (!S.darkSaid) {
      S.darkSaid = true;
      K.enqueue('dark-door', (k) => K.speak('DARK-DOOR-OPEN', { cam: K.speakerCam() }, k), { only: ['FREE'] });
    }
  }

  /* ------------------------------------------------------------ exits */
  function tickExits() {
    if (K.transitioning || !K.player) return;
    const p = K.pos();
    const e = exitInfoAt(K.level(), p.x, p.z, K.openSet());
    if (!e) { S.exitLatch = null; return; }
    if (e.route === 'stairs' && !S.kemiOut) return;   // let Kemi step out (KEMI-01) before the stairs exit
    const key = `${K.level()}>${e.to}:${e.arrive || ''}`;
    if (S.exitLatch === key) return;
    S.exitLatch = key;
    K.row({ src: 'GAME', step: 'exit', text: `${K.level()} -> ${e.to}${e.arrive ? ` (${e.arrive})` : ''}` });
    if (e.to === 'B1') K.enqueue('to-b1', (k) => b1Arrive(k));
    else if (e.to === 'EXIT') K.enqueue('ending', (k) => ending(e.arrive || 'ramp', k));
    else if (e.to === 'END') reachLine();
  }

  /* ------------------------------------------------------------ link and idle events */
  // No per-camera remarks; the only link event is CAM9 newly seeing you on B1 (GATE-OFFER).
  function tickLinks() {
    const cur = linked();
    if (cur !== S.lastLinked) { S.lastLinked = cur; if (cur) S.visited.add(cur); }
    const sb = K.seenBy();
    const fresh = sb.filter((c) => !S.lastSeenBy.includes(c));
    S.lastSeenBy = sb;
    for (const c of sb) S.visited.add(c);
    if (!fresh.includes('CAM9') || K.level() !== 'B1' || K.stage !== 'FREE' || K.pending) return;
    if (K.gs.world.open.includes('G-B1') || K.gs.memory.known.includes('gate_offered')) return;
    if (t() - (S.linkAt.CAM9 ?? -1e9) < T.LINK_EVENT_COOLDOWN) return;
    S.linkAt.CAM9 = t();
    K.enqueue('link', (k) => K.runTurn({ kind: 'event', event: 'link', camera: 'CAM9' }, k), { only: ['FREE'] });
  }
  function tickIdle() {
    const st = K.stage;
    if (st !== 'FREE' && st !== 'WARMUP') return;
    const since = t() - Math.max(K.lastNoteAt, S.idleAt);
    const wait = S.idleN === 0 ? T.HINT_IDLE : T.HINT_REPEAT;
    if (since < wait || K.isBusy() || K.audioBusy()) return;
    S.idleAt = t(); S.idleN += 1;
    if (st === 'WARMUP') {
      K.hintUnprompted(K.gs.reads.rejects > 0 ? 'HINT-READ' : 'HINT-WRITE', 7000);
      if (S.idleN === 1 && linked()) K.enqueue('warm-repeat', (k) => K.speak('O-08', { cam: linked() }, k), { only: ['WARMUP'] });
      return;
    }
    if (K.pending) {
      // A question that waits for a WRITTEN answer (e.g. ASK-REWRITE after "what now") holds idle help only until it
      // was asked again; then it is stale and dropped, so it never keeps idle help off until the next note. A thumbs
      // question still waits (it repeats by itself).
      const P = K.pending;
      if (L.isThumbs(P) || (!P.repeated && t() - (P.since ?? t()) < T.HINT_REPEAT)) return;
      K.row({ src: 'GAME', step: 'pending', text: `${P.line || P.tpl || P.type}: no written answer -> dropped, idle help resumes` });
      K.setPending(null);
    }
    // Idle lines and hints go through the repeat guard (director guardRepeats / hintUnprompted)
    K.enqueue('idle', async (k) => {
      const res = await K.runTurn({ kind: 'event', event: 'idle', camera: linked(), unprompted: true }, k);
      if (!res || (!res.steps.length && !res.pending)) {
        const h = L.onScreenHint({ level: K.level(), state: K.gs });
        if (h) K.hintUnprompted(h, 8000);
      }
    }, { only: ['FREE'] });
  }
  function tickFacing() {
    const lvl = K.level();
    if (lvl === 'EXIT') return;
    const p = K.pos();
    const d = facingDoorAt(lvl, p.x, p.z, K.yaw());
    if (d) S.facing = { id: d, at: t() };
    // The first time the player stands at a door with a number plate, say how doors work (once a game).
    const dd = d && DOORS[d];
    if (dd && dd.code && K.stage === 'FREE' && !S.plateHinted && Math.hypot(p.x - dd.at[0], p.z - dd.at[1]) <= 2.5) {
      S.plateHinted = true;
      K.hintOnce('HINT-PLATE', 8000);
    }
  }
  const facingDoor = () => (S.facing && t() - S.facing.at <= STORY.FACING_MEMORY && DOORS[S.facing.id]?.level === K.level() ? S.facing.id : null);
  const near = () => { const p = K.pos(); return K.level() === 'EXIT' ? [] : doorsNear(K.level(), p.x, p.z); };

  /* ============================================================ ENDING (all arrivals) */
  // Arrival -> Dave (remote, CAM10) opens the street door at once. Nobody runs out of D-006. Stairs:
  // Kemi came up with you and walks on ahead. Once the door is up, the NIGHT GUARD (on site, unaware all
  // game) walks in from the street. Near him (or at the line): END-GUARD-01/02/03, GUARD-RADIO,
  // END-DAVE-BYE, fade, DESK LOG. Walking out past leaveZ after his first line skips to END-DAVE-BYE.
  async function ending(arrive, tok) {
    if (K.stage === 'ENDING' || K.stage === 'END') return;
    const A = EX.arrivals[arrive] || EX.arrivals.ramp;
    if (arrive === 'lift') {
      K.playerOn(false);
      call(K.audio, 'sfx', 'liftDoors', { position: K.objPos('liftDoor') });
      await K.sleep(T.LIFT_RIDE, tok);
    }
    K.setStage('ENDING');
    K.setPending(null);
    if (S.liftHum) { call(S.liftHum, 'stop', 0.5); S.liftHum = null; }
    call(K.audio, 'knocking', 'off');
    await placeOn('EXIT', [A.position[0], A.position[2]], A.yaw, tok);
    K.linksOn(false);
    for (const id of A.open || []) call(K.world, 'openDoor', id, { silent: true });
    const ringing = !!K.gs.world.alarm_ringing;
    if (ringing) { if (S.alarm) call(S.alarm, 'stop', 0.2); S.alarm = call(K.audio, 'loop', 'fireAlarm', { volume: 0.8 }); call(K.world, 'alarmStrobe', true); }
    const path = EX.dave.path, kemi = K.world && K.world.dave, p = K.pos();
    const companion = A.companion !== undefined ? A.companion : A.dave;
    S.exit = { arrive, route: arrive === 'fire' && ringing ? 'fire_alarm' : arrive, s: 0, kemiOn: false, crossed: false, finale: false,
      loop: null, lastZ: p.z, vel: 0, exitS: (kemi && kemi.exitS) || arcLengthAtZ(path, EX.dave.exitLineZ),
      length: (kemi && kemi.length) || pathLength(path), openedAt: null, ringing, companion, kemiOut: !!S.kemiOut || arrive === 'stairs',
      guard: null, greet: null, said1: false };
    const opt = { postpone: false };
    K.after('exitOpen', T.EXIT_OPEN_DELAY, openStreet, opt);
    if (companion === 'ahead') K.after('exitKemi', 0.2, () => kemiAhead(A.daveS || 0), opt);
    armEndNudge();
  }
  function armEndNudge() {
    K.after('exitNudge', T.EXIT_NUDGE, () => {
      const E = S.exit;
      if (E && !E.crossed && !E.greet) { K.speakFree('END-GO', { cam: 'CAM10' }); armEndNudge(); }
    }, { postpone: false });
  }
  function openStreet() {
    const E = S.exit;
    if (!E || E.openedAt !== null) return;
    E.openedAt = t();
    call(K.world, 'openShutter', 'S-001');
    call(K.audio, 'sfx', 'shutterRoll', { position: K.objPos('exitDoor') || K.objPos('door:S-001') });
    K.caption('STREET-DOOR');
    const at = K.objPos('streetLight');
    E.rain = call(K.audio, 'loop', 'rain', { position: at, volume: 0.8 });
    E.traffic = call(K.audio, 'loop', 'traffic', { position: at, volume: 0.6 });
    K.setWorld({ open_add: ['S-001'] });
    K.row({ src: 'CODE', step: 'open', text: 'S-001 -> released, lockdown lifted', meta: { kind: 'effect', type: 'open_shutter', target: 'S-001' } });
    K.speakFree(E.ringing ? 'END-ALARM' : E.arrive === 'lift' ? 'END-LIFT' : E.arrive === 'dark' ? 'END-DARK' : 'END-OPEN', { cam: 'CAM10' });
    K.after('guardIn', STORY.GUARD_IN, guardIn, { postpone: false });
  }
  // The night guard: world.guard draws/walks him; the director keeps its own copy of where he is.
  function guardIn() {
    const E = S.exit, G = EX.nightGuard;
    if (!E || E.guard || !G) return;
    E.guard = { x: G.start[0], z: G.start[1], to: G.stop, speed: G.walkSpeed || 1.3 };
    const gw = K.world && K.world.guard;
    call(gw, 'showAt', 'EXIT', G.start, G.yaw);
    call(gw, 'walkTo', G.stop, G.walkSpeed);
    E.guardSteps = call(K.audio, 'loop', 'runFootsteps', { position: { x: G.start[0], y: 0, z: G.start[1] }, volume: 0.5, pant: false });
    K.caption('GUARD-STEPS');
    K.row({ src: 'GAME', step: 'guard', text: 'the night guard walks in from the street' });
  }
  function guardPos() {
    const E = S.exit;
    if (!E || !E.guard) return null;
    const gp = call(K.world && K.world.guard, 'position');
    if (gp && Number.isFinite(gp.x)) return { x: gp.x, y: 0, z: gp.z };
    return { x: E.guard.x, y: 0, z: E.guard.z };
  }
  function reachLine() {
    const E = S.exit;
    if (!E) return;
    if (!E.greet) { if (!E.guard) guardIn(); startGreet('reached the street line'); return; }
    if (E.said1 && !E.finale) K.enqueue('finale', (k) => finale(k, 'walked out past him'), { only: ['ENDING'] });
  }
  function startGreet(why) {
    const E = S.exit;
    if (!E || E.greet) return;
    E.greet = why;
    K.cancel('exitNudge');
    K.row({ src: 'GAME', step: 'guard', text: `greeting (${why})` });
    K.enqueue('guard-greet', (k) => greet(k), { only: ['ENDING'] });
  }
  async function greet(tok) {
    const E = S.exit;
    const until = t() + STORY.END_DRAIN_MAX;
    while ((K.audioBusy() || K.linesOut() > 0) && t() < until) await K.sleep(0.2, tok);
    const say = (id) => { const g = guardPos(); return K.speak(id, { speaker: 'GUARD', position: g ? { x: g.x, y: 1.7, z: g.z } : undefined, beep: false }, tok); };
    const first = E.arrive === 'stairs' ? (E.ringing ? 'END-GUARD-ALARM-TWO' : 'END-GUARD-01-TWO') : E.ringing ? 'END-GUARD-ALARM' : 'END-GUARD-01';
    await say(first);
    E.said1 = true;
    if (!E.skip) await say('END-GUARD-02');
    if (!E.skip) await say('END-GUARD-03');
    if (!E.skip) K.caption('GUARD-RADIO');
    await finale(tok, E.skip ? 'walked out past him' : 'the night guard');
  }
  function kemiPos() { const d = K.world && K.world.dave; return d && typeof d.position === 'function' ? call(d, 'position') : K.objPos('daveDoor'); }
  function kemiAhead(startS) {
    const E = S.exit;
    if (!E || E.kemiOn) return;
    E.kemiOn = true;
    E.s = startS;
    call(K.world && K.world.dave, 'show');
    call(K.world && K.world.dave, 'setProgress', startS);
    E.loop = call(K.audio, 'loop', 'runFootsteps', { position: kemiPos(), volume: 0.5, pant: false });
  }
  function tickExit(dt) {
    const E = S.exit;
    if (!E) return;
    const p = K.pos();
    if (dt > 0) { const v = (p.z - E.lastZ) / dt; E.vel = E.vel * 0.85 + v * 0.15; }
    E.lastZ = p.z;
    // night guard walk (director copy) + greeting trigger
    if (E.guard) {
      const g = E.guard, dx = g.to[0] - g.x, dz = g.to[1] - g.z, d = Math.hypot(dx, dz);
      if (d > 0.01) { const k = Math.min(1, (g.speed * dt) / d); g.x += dx * k; g.z += dz * k; }
      else if (E.guardSteps) { call(E.guardSteps, 'stop', 0.4); E.guardSteps = null; }
      if (E.guardSteps) call(E.guardSteps, 'setPosition', { x: g.x, y: 0, z: g.z });
      const gp = guardPos();
      if (!E.greet && gp && Math.hypot(p.x - gp.x, p.z - gp.z) <= (EX.nightGuard.greetRadius || 4.5)) startGreet('player near the guard');
      if (E.said1 && !E.skip && p.z >= (EX.nightGuard.leaveZ || 21)) { E.skip = true; K.row({ src: 'GAME', step: 'guard', text: 'walked out past him' }); }
    }
    if (!E.kemiOn) return;
    const r = L.daveStep({ s: E.s, exitS: E.exitS, length: E.length, playerZ: p.z, exitLineZ: EX.dave.exitLineZ,
      closing: E.vel > 0.3, crossed: E.crossed, dt, walkSpeed: PLAYER.walkSpeed, T: { ...T, DAVE_MAX_SPEED: Math.min(T.DAVE_MAX_SPEED, 2.6) } });
    E.s = r.s;
    call(K.world && K.world.dave, 'setProgress', E.s);
    if (E.loop) { call(E.loop, 'setPosition', kemiPos()); call(E.loop, 'setVolume', r.speed > 0 ? 0.6 : 0); }
    if (E.crossed && E.s >= E.length - 0.01 && E.loop) { call(E.loop, 'stop', 0.6); E.loop = null; }
  }
  async function finale(tok, why) {
    const E = S.exit;
    if (!E || E.finale) return;
    E.finale = true; E.crossed = true;
    K.row({ src: 'GAME', step: 'end', text: why });
    if (E.openedAt === null) openStreet();
    const until = t() + STORY.END_DRAIN_MAX;
    while ((K.audioBusy() || K.linesOut() > 0) && t() < until) await K.sleep(0.2, tok);
    await K.speak('END-DAVE-BYE', { cam: 'CAM10' }, tok);
    K.playerOn(false);
    await K.sleep(T.END_HOLD, tok);
    await K.fade(true, 1600);
    for (const l of [E.loop, E.rain, E.traffic, E.guardSteps, S.alarm]) if (l) call(l, 'stop', 1);
    call(K.world, 'alarmStrobe', false);
    K.setStage('END');
    const card = L.buildEndCard(K.log, K.lines, E.route, { kemiOut: E.kemiOut });
    K.row({ src: 'GAME', step: 'stats', text: `${E.route}: ${L.statsLine(card.stats)}` });
    try {
      await call(K.ui, 'endCard', { route: E.route, stats: card.stats, statsText: L.statsLine(card.stats), entries: card.entries,
        cast: card.cast, epilogue: card.epilogue });
    } catch (e) { console.warn('[director] endCard', e); }
    K.finish();
  }

  /* ============================================================ test presets (?give=, debug.give) */
  function give(name) {
    const [k, v] = String(name).split(':');
    switch (k) {
      case 'plate': K.addSeen('daveNote'); K.addSeen('plate'); break;
      case 'breakers': case 'keyBoard': case 'daveNote': K.addSeen(k); break;
      case 'key': K.addSeen('keyBoard'); K.addSeen('keyRing'); call(K.world, 'hideKeyRing'); K.setWorld({ has_key: true }); break;
      case 'slip': K.setWorld({ slip_shown: true, knocking: false }); call(K.world, 'showDaveSlip', true); call(K.audio, 'knocking', 'off'); break;
      case 'circuit7': K.setWorld({ circuit_add: 7, lift: { power: true } }); call(K.world, 'setLiftPower', true); liftHum(); break;
      case 'circuit4': K.setWorld({ circuit_add: 4, lit_B1: true }); break;
      case 'known': if (v) K.patch({ known_add: [v] }); break;
      case 'liftok': K.setWorld({ lift: { latched: true } }); break;   // no landing door fault this run (sims)
      case 'dark':   // B2 lights already cut (the lights-out route's test preset)
        K.setWorld({ b2_dark: true }); call(K.world, 'setDark', 'B2', true); call(K.links, 'refreshLook'); onDark(true); break;
      default: K.row({ src: 'GAME', step: 'give', text: `unknown preset ${name}`, ok: false }); return;
    }
    K.row({ src: 'GAME', step: 'give', text: name });
  }

  /* ============================================================ hooks for the kernel */
  async function enterFreeAt(levelId, at, cam, tok) {
    await placeOn(levelId, at, camYaw(at, cam), tok);
    K.patch({ known_add: ['goal_told'] });
    enterFree();
  }
  async function enter(name, tok, { jumped = false } = {}) {
    if (!jumped) return name === 'FIND' ? find(tok) : undefined;
    const atCam2 = [-1, 10.4];
    S.exit = null; S.exitLatch = null;
    switch (name) {
      case 'FIND': return find(tok);
      case 'THUMBS': await placeOn('B2', atCam2, camYaw(atCam2, 'CAM2'), tok); return thumbs(tok);
      case 'INTRO': await placeOn('B2', atCam2, camYaw(atCam2, 'CAM2'), tok); return intro(tok);
      case 'WARMUP': await placeOn('B2', atCam2, camYaw(atCam2, 'CAM2'), tok); return warmup(tok);
      case 'GOAL': await placeOn('B2', atCam2, camYaw(atCam2, 'CAM2'), tok); return goal(tok);
      case 'FREE': return enterFreeAt('B2', atCam2, 'CAM2', tok);
      case 'RAMP': give('plate'); return enterFreeAt('B2', [4.2, 9.6], 'CAM2', tok);
      case 'LIFT': give('breakers'); return enterFreeAt('B2', [0, -12.0], 'CAM1', tok);
      case 'FIRE': give('keyBoard'); return enterFreeAt('B2', [-18.4, 5.4], 'CAM3', tok);
      case 'DARK': return enterFreeAt('B2', atCam2, 'CAM2', tok);   // the lights-out route from the opening spot
      case 'B1': K.setWorld({ open_add: ['SH-B2'] }); return b1Arrive(tok);
      case 'STAIRS': {
        K.setWorld({ open_add: ['SH-B2'] });
        K.patch({ known_add: ['goal_told'] });
        const at = [-16, -3.5];
        return b1Arrive(tok, { at, yaw: camYaw(at, 'CAM7'), talk: false });
      }
      default:
        if (name.startsWith('END_')) return ending(name.slice(4), tok);
        return undefined;
    }
  }

  async function handleNote(text, ev, tok) {
    // The read's own Jev alt (never on a typed note; the server re-checks it against this text)
    const note_alt = !ev.typed && ev.note_alt && typeof ev.note_alt === 'object' ? ev.note_alt : undefined;
    switch (K.stage) {
      case 'THUMBS': return K.answer('yes', tok, { via: 'note' });   // any accepted note answers the thumbs test
      case 'WARMUP': {
        await K.runTurn({ kind: 'note', note: text, camera: ev.camera || linked(), note_alt }, tok);
        if (K.stage === 'WARMUP') await goal(tok);
        return undefined;
      }
      case 'FREE': return K.runTurn({ kind: 'note', note: text, camera: ev.camera || linked(), note_alt }, tok);
      default: return undefined;
    }
  }
  // A drawing (director handleDrawing): in FREE a turn with the symbol and no note text
  async function handleDrawing(ev, tok) {
    if (K.stage !== 'FREE') return undefined;
    return K.runTurn({ kind: 'note', note: '', symbol: ev.symbol, camera: ev.camera || linked() }, tok);
  }
  async function handleGesture(a, ev, tok) {
    if (K.stage === 'THUMBS' && (a === 'yes' || a === 'no')) { await K.answer(a, tok); return true; }
    return false;
  }

  function tick(dt) {
    switch (K.stage) {
      case 'FIND': tickFind(); break;
      case 'ENDING': case 'END': tickExit(dt); break;
      default:
    }
    if (K.stage === 'ENDING') { tickExits(); return; }
    if (K.stage === 'TITLE' || K.stage === 'BOOT' || K.stage === 'END') return;
    tickFacing();
    tickCloseUps();
    tickLinks();
    if (K.stage === 'FREE') { tickFireDoor(); tickSlip(dt); tickLiftLatch(dt); tickDarkDoor(); tickExits(); tickB1Guide(); tickBoxes(dt); }
    beats.tick(dt);
    tickIdle();
  }

  return {
    enter, tick, handleNote, handleDrawing, handleGesture, give, facingDoor, near, onStairsReleased, liftHum, liftCalled, soundAlarm, inspect, onDark,
    get kemiOut() { return !!S.kemiOut; },
    beats,
    acceptsNotes: () => NOTE_STAGES.has(K.stage),
    canEnter: (n) => ENTERABLE.has(n),
    get S() { return S; },
  };
}
