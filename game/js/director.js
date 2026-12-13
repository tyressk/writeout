// director.js: the story kernel. ARCHITECTURE.md "Director". No rails: nothing here moves the
// story on without the player; timers only repeat a question, beep, or show/say a hint.
//
//   director.js       kernel: serial job queue + run token, game-time timers/sleeps, speak() (lines and
//                     templates), the turn runner (/api/turn or story/offline.js), effects, pendings,
//                     note / gesture / reject handling, health, debug keys, desk log.
//   story/stages.js   the flow (FIND, THUMBS, INTRO, WARMUP, GOAL, FREE, B1 arrival, ENDING) and the
//                     per-frame triggers (close-ups, key, fire door, slip, exits, link/idle events).
//   story/logic.js    pure helpers (node-tested). story/offline.js: rules-only turns.
//
// Dave is remote and speaks from whichever live camera sees you (nearest); in-person speakers
// (GUARD = the night guard at the end, KEMI) are positional with no PA beep. The note reading is never
// shown on screen (console + end card only). ctx.seen_by = every live camera that sees you.
//
// Concurrency (why it can't softlock): every guard action is a job on one serial queue; every external
// await is bounded (within); a watchdog resets a job stuck for 120 s; jump() bumps the run token.

import { TIMING, DOORS, CAMERAS, roomAt, seenBy as layoutSeenBy, drawSpotAt, SYMBOL_SPOTS } from './layout.js';
import * as L from './story/logic.js';
import { turnUse, pendingActs } from './model_stats.js';
import { offlineTurn } from './story/offline.js';
import { createStages, START_ALIASES } from './story/stages.js';
import { sameNote, noteKey, drawKeyOf } from './detector.js';
import { typingOn, typingStart, mountTypingBar } from './typing_mode.js';

export const ABORT = Symbol('director-abort');
const TIMEOUT = Symbol('timeout');
// Lines that do not enter the exchange history (fillers / navigation).
const FILLER = new Set(['READ-WAIT', 'LINK-LAG', 'O-01', 'O-01b', 'LOST-YOU', 'GEST-UNCLEAR', 'GEST-SIDEWAYS', 'SFX-HM',
  'READ-CLOSER', 'READ-STILL', 'READ-BIGGER', 'READ-PEN', 'READ-LIGHT', 'READ-FRAME', 'READ-AGAIN', 'READ-STREAK']);
const LOST_YOU_COOLDOWN = 30, GESTURE_NOQ_COOLDOWN = 12, READ_WAIT_AFTER = 1.0;
const IN_PERSON = new Set(['GUARD', 'KEMI']);   // speak from their position, no PA beep, no history

function urlParams() {
  try { return new URLSearchParams(typeof location !== 'undefined' ? location.search : ''); } catch { return new URLSearchParams(''); }
}

export function createDirector(deps = {}) {
  const { world, player, audio, webcam, links, detector, ui, api } = deps;
  let speaker = deps.speaker || null;
  const lines = deps.lines || { lines: {}, templates: {}, captions: {}, tags: {}, hints: {}, cards: {} };
  const opts = deps.options || {};
  const params = opts.params || urlParams();
  const DEBUG = params.get('debug') === '1' || params.has('start') || params.get('judge') === '1';
  const FAST = opts.fast ?? (params.get('fast') === '1' ? 0.1 : 1);
  const onKeysTarget = opts.keyTarget ?? (typeof window !== 'undefined' ? window : null);

  /* ------------------------------------------------------------ safe calls */
  const warned = new Set();
  function warnOnce(key, ...a) { if (!warned.has(key)) { warned.add(key); console.warn('[director]', ...a); } }
  function call(obj, name, ...args) {
    try {
      const f = obj && obj[name];
      if (typeof f !== 'function') { if (obj) warnOnce(`missing:${name}`, `module has no ${name}()`); return undefined; }
      return f.apply(obj, args);
    } catch (e) { warnOnce(`err:${name}`, `${name}() threw`, e); return undefined; }
  }

  /* ------------------------------------------------------------ game time, sleeps, timers */
  let time = 0, startedAt = null;
  const sleepers = [];
  function sleepRaw(sec) { return new Promise((resolve) => sleepers.push({ at: time + Math.max(0, sec || 0), resolve })); }
  function within(p, sec) {
    if (!p || typeof p.then !== 'function') return Promise.resolve(p);
    return Promise.race([Promise.resolve(p).catch((e) => { warnOnce(`rej:${String(e)}`, 'awaited call rejected', e); }), sleepRaw(sec).then(() => TIMEOUT)]);
  }
  let token = 0;
  const check = (tok) => { if (tok !== undefined && tok !== token) throw ABORT; };
  async function sleep(sec, tok) { await sleepRaw(sec); check(tok); }

  const timers = new Map();     // name -> {at, fn, stage, postpone}
  function after(name, sec, fn, { story = true, scoped = true, postpone = true } = {}) {
    const at = time + Math.max(0, sec) * (story ? FAST : 1);
    timers.set(name, { at, due: at, fn, stage: scoped ? stage : null, postpone });
  }
  const cancel = (name) => timers.delete(name);

  /* ------------------------------------------------------------ state */
  let stage = 'BOOT';
  let gs = L.newState();        // world truth + seen + guard memory + history + reads
  let pending = null;
  let started = false, finished = false, resolveFinished;
  const finishedPromise = new Promise((r) => { resolveFinished = r; });
  const logRows = [];
  let lastRejectAt = -99, quietRejects = 0, lastCoachAt = -99;
  let lastLine = null, lastNoQ = -99, lastLostYou = -999, lostYouEver = false;
  let offline = false, agentV6 = false, turnFailures = 0;
  let turnDepth = 0, turnCam = null, transitioning = false, consoleDetail = false;
  let lastNoteAt = 0;
  const closes = new Map();

  const clock = () => L.clockAt(startedAt === null ? 0 : time - startedAt);
  const level = () => (world && world.level) || 'B2';
  function pos() {
    const p = player && player.position;
    return p ? { x: p.x ?? p[0] ?? 0, y: p.y ?? p[1] ?? 0, z: p.z ?? p[2] ?? 0 } : { x: 0, y: 0, z: 0 };
  }
  const yaw = () => (player && Number.isFinite(player.yaw) ? player.yaw : 0);
  const inRoom = () => { const p = pos(); return roomAt(level(), p.x, p.z); };
  const isOpen = (id) => !!call(world, 'isOpen', id) || gs.world.open.includes(id);
  function openSet() {
    const s = call(world, 'openSet');
    return new Set([...(s instanceof Set ? s : []), ...gs.world.open]);
  }
  function objPos(name) {
    const p = call(world, 'objectPosition', name);
    if (p) return p;
    if (name.startsWith('door:')) { const d = DOORS[name.slice(5)]; if (d) return { x: d.at[0], y: 1.2, z: d.at[1] }; }
    return undefined;
  }
  const linked = () => (links && links.linked) || null;
  // every live camera that sees the player now (links.seenBy when the links module has it).
  function seenByNow() {
    const lvl = level();
    if (lvl === 'EXIT' || transitioning) return [];
    if (links && Array.isArray(links.seenBy)) return links.seenBy.filter((c) => CAMERAS[c] && CAMERAS[c].level === lvl);
    if (links && links.enabled === false) return [];
    const p = pos();
    try { return layoutSeenBy(lvl, p.x, p.z, openSet()); } catch { return linked() ? [linked()] : []; }
  }
  let saysOut = 0;
  const audioBusy = () => !!(audio && audio.busy);
  const detectorBusy = () => !!(detector && detector.busy);

  /* ------------------------------------------------------------ console / session log */
  function row(r) {
    const c = clock();
    const stamped = { ...r, clock: c, time: c };
    logRows.push(stamped);
    if (logRows.length > 6000) logRows.splice(0, 1000);
    if (ui && ui.console) call(ui.console, 'row', stamped);
    return stamped;
  }
  // The trace of one note / gesture / turn shares a group id (model_stats.js counts one note per group).
  let grpSeq = 0;
  function rowsOf(list) { const grp = ++grpSeq; for (const t of list || []) row({ ...t, grp }); }

  /* ------------------------------------------------------------ job queue */
  let chain = Promise.resolve();
  let jobsQueued = 0, jobName = null, jobStarted = 0;
  function enqueue(name, fn, { only = null } = {}) {
    const tok = token;
    jobsQueued += 1;
    const run = async () => {
      let ran = false;
      try {
        if (tok !== token) return;
        if (only && !only.includes(stage)) return;
        ran = true; jobName = name; jobStarted = time;
        await fn(tok);
      } catch (e) {
        if (e !== ABORT) { console.error(`[director] job ${name} failed`, e); row({ src: 'GAME', step: 'error', text: `${name}: ${(e && e.message) || e}`, ok: false }); }
      } finally {
        if (tok === token) { jobsQueued = Math.max(0, jobsQueued - 1); if (ran) jobName = null; }
      }
    };
    const p = chain.then(run, run);
    chain = p;
    return p;
  }
  const isBusy = () => jobsQueued > 0 || turnDepth > 0 || detectorBusy();

  const pauses = new Set();
  function pauseDetector() {
    let done = false;
    const release = () => { if (done) return; done = true; pauses.delete(release); call(detector, 'resume'); };
    pauses.add(release);
    call(detector, 'pause');
    return release;
  }

  function setStage(name) {
    const prev = stage;
    stage = name;
    for (const [k, t] of [...timers]) if (t.stage) timers.delete(k);
    if (prev !== name) row({ src: 'GAME', step: 'stage', text: `${prev} -> ${name}` });
  }

  /* ------------------------------------------------------------ speaking */
  function speakerCam() {
    const lvl = level();
    const ok = (c) => c && CAMERAS[c] && CAMERAS[c].level === lvl && CAMERAS[c].live !== false;
    if (ok(linked())) return linked();          // the conversation follows the player
    if (ok(turnCam)) return turnCam;
    if (ok(links && links.lastSeen)) return links.lastSeen;
    const p = pos();
    return L.nearestLinkable(lvl, p.x, p.z) || (lvl === 'EXIT' ? 'CAM10' : null);
  }
  // Text of a line or template (templates rendered with slots; null if a slot is missing).
  function textOf(id, slots, text) {
    if (text) return { text, speaker: lines.templates?.[id]?.speaker || lines.lines?.[id]?.speaker || 'DAVE', tpl: !!lines.templates?.[id] };
    const ln = lines.lines?.[id];
    if (ln) return { text: ln.text, speaker: ln.speaker, tpl: false, def: ln };
    if (lines.templates?.[id]) {
      const t = L.renderTemplate(lines, id, slots || {}, gs.memory.uses);
      return t ? { text: t, speaker: lines.templates[id].speaker || 'DAVE', tpl: true } : null;
    }
    return null;
  }

  async function speak(id, o = {}, tokArg) {
    const tok = tokArg ?? token;
    const t = textOf(id, o.slots, o.text);
    if (!t) { row({ src: 'GAME', step: 'line?', text: `unknown line / missing slot ${id}`, ok: false }); return null; }
    check(tok);
    const who = o.speaker || t.speaker || 'DAVE';
    const inPerson = IN_PERSON.has(who);
    const so = { interrupt: !!o.interrupt, text: t.text, speaker: who };
    if (o.tag) so.tag = o.tag;
    if (o.position) so.position = o.position;
    else if (!inPerson) {
      // Dave talks from the camera that sees you now (nearest); else the given / line / nearest camera.
      const okc = (c) => c && CAMERAS[c] && CAMERAS[c].level === level() && CAMERAS[c].live !== false;
      so.cam = okc(linked()) ? linked() : okc(o.cam) ? o.cam : okc(t.def?.camera) ? t.def.camera : speakerCam();
    }
    if (o.beep !== undefined) so.beep = o.beep;
    else if (inPerson) so.beep = false;
    if (t.tpl) gs = L.bumpUse(gs, id);
    row({ src: 'SAY', step: id, text: t.text, meta: { kind: 'say', id, text: t.text, speaker: who } });
    if (!inPerson && !FILLER.has(id)) gs = { ...gs, history: L.pushHistory(gs.history, { speaker: 'guard', line: id }) };
    if (!FILLER.has(id)) lastLine = { id, slots: o.slots, text: t.text };
    if (audio && typeof audio.say === 'function') {
      saysOut += 1;
      try { await within(call(audio, 'say', id, so), L.readingTime(t.text) + 30); } finally { saysOut -= 1; }
    } else {
      call(ui, 'subtitle', { speaker: so.speaker, text: t.text, tag: o.tag });
      await sleepRaw(L.readingTime(t.text) + TIMING.SUB_GAP);
      call(ui, 'clearSubtitle');
    }
    check(tok);
    return t.text;
  }
  function speakFree(id, o = {}) { speak(id, o).catch((e) => { if (e !== ABORT) console.warn('[director] speak', id, e); }); }
  const caption = (id) => call(audio, 'caption', id);
  const hint = (id, ms) => call(ui, 'hint', lines.hints?.[id] || id, ms || 5000);
  const hintOnce = (id, ms) => call(ui, 'hintOnce', id, undefined, ms);
  // Repeat guard (L.repeatOk): unprompted lines (idle turns) and idle hints are not repeated on a loop.
  const given = new Map();
  function guardRepeats(steps) {
    return steps.filter((s) => {
      const id = s.line || s.tpl;
      if (!id || s.effect) return true;
      if (!L.repeatOk(given, id, time)) { row({ src: 'GAME', step: 'repeat', text: `${id}: said lately, not again yet` }); return false; }
      L.repeatMark(given, id, time);
      return true;
    });
  }
  function hintUnprompted(id, ms) {
    if (!L.repeatOk(given, `hint:${id}`, time)) { row({ src: 'GAME', step: 'repeat', text: `hint ${id}: shown lately, not again yet`, detail: true }); return false; }
    L.repeatMark(given, `hint:${id}`, time);
    hint(id, ms);
    return true;
  }

  /* ------------------------------------------------------------ world truth */
  function setWorld(patch) { gs = L.setWorld(gs, patch); }
  function addSeen(id) { if (!gs.seen.includes(id)) { gs = L.addSeen(gs, id); row({ src: 'GAME', step: 'seen', text: id }); } }

  /* ------------------------------------------------------------ effects */
  function queueClose(target, delay = 0) { closes.set(target, { at: time + delay }); }
  async function runEffect(eff, tok, cam) {
    const type = eff && eff.type;
    const target = eff && eff.target;
    const d = DOORS[target];
    const here = !d || d.level === level();
    const meta = { kind: 'effect', type, target, circuit: eff && eff.circuit };
    switch (type) {
      case 'open_door': {
        if (!d) { row({ src: 'CODE', step: 'skip', text: `open ${target}: unknown`, ok: false }); return; }
        if (isOpen(target)) { row({ src: 'CODE', step: 'skip', text: `open ${target}: already open` }); return; }
        // The per-door rules hold here too, whatever a turn says: same level only; the padlocked fire door
        // (the key), the stairwell (release_stairs) and the game-only doors never open from the desk.
        if (!here || d.keyOnly || d.crackOnly || d.openable === false || d.isShutter) {
          row({ src: 'CODE', step: 'skip', text: `open ${target}: ${!here ? `on ${d.level}, player on ${level()}` : 'not openable from the desk'}`, ok: false });
          return;
        }
        call(audio, 'sfx', 'maglock', { position: objPos(`door:${target}`) });
        const pp = pos();
        caption(L.isBehind(yaw(), pp.x, pp.z, d.at[0], d.at[1]) ? 'LOCK-OPEN-BEHIND' : 'LOCK-OPEN');
        await within(call(world, 'openDoor', target, {}), 3);
        setWorld({ open_add: [target] });
        row({ src: 'CODE', step: 'open', text: `${target} -> released`, meta });
        if (eff.relock_after) queueClose(target, eff.relock_after);
        return;
      }
      case 'close_door': if (d) queueClose(target, 0); return;
      case 'open_shutter': {
        if (!d || !here) { row({ src: 'CODE', step: 'skip', text: `shutter ${target}: not on this level`, ok: false }); return; }
        if (isOpen(target)) return;
        call(audio, 'sfx', 'shutterRoll', { position: objPos(`door:${target}`) });
        caption('SHUTTER-UP');
        const p = call(world, 'openShutter', target);
        setWorld({ open_add: [target] });
        row({ src: 'CODE', step: 'open', text: `${target} -> rolling up`, meta });
        await within(p, 0.7);
        return;
      }
      case 'open_gate': {
        const id = target || 'G-B1';
        if (level() !== 'B1' || isOpen(id)) { row({ src: 'CODE', step: 'skip', text: `gate ${id}: not here / open`, ok: false }); return; }
        call(audio, 'sfx', 'gateMotor', { position: objPos('gateMotor') });
        caption('GATE-MOTOR');
        const p = call(world, 'openShutter', id);
        setWorld({ open_add: [id] });
        row({ src: 'CODE', step: 'open', text: `${id} -> gate motor running`, meta: { ...meta, target: id } });
        await within(p, 0.7);
        return;
      }
      case 'release_stairs': {
        if (level() !== 'B1' || isOpen('D-106')) return;
        call(audio, 'sfx', 'maglock', { position: objPos('door:D-106') });
        caption('STAIRS-OPEN');
        await within(call(world, 'openDoor', 'D-106', { full: true }), 3);
        call(audio, 'knocking', 'off');
        setWorld({ open_add: ['D-106'], knocking: false });
        row({ src: 'CODE', step: 'release', text: 'D-106 -> released', meta: { ...meta, target: 'D-106' } });
        stages.onStairsReleased();
        return;
      }
      case 'reset_circuit': {
        const n = Number(eff.circuit);
        if (!Number.isFinite(n) || gs.world.circuits_reset.includes(n)) return;
        call(audio, 'sfx', 'breakerClunk', { position: objPos('breakers') });
        caption('BREAKER-CLUNK');
        setWorld({ circuit_add: n });
        row({ src: 'CODE', step: 'reset', text: `circuit ${n} -> reset`, meta });
        if (n === 4) {
          setWorld({ lit_B1: true });
          if (level() === 'B1') { call(world, 'setLevelLights', 'B1', true); caption('LIGHTS-ON-B1'); }
        }
        if (n === 7) {
          setWorld({ lift: { power: true } });
          call(world, 'setLiftPower', true);
          stages.liftHum();
          caption('LIFT-HUM');
        }
        return;
      }
      case 'call_lift': {
        if (gs.world.lift.called || !gs.world.lift.power) return;
        if (!isOpen('D-206')) await runEffect({ type: 'open_door', target: 'D-206' }, tok, cam);
        setWorld({ lift: { called: true } });
        row({ src: 'CODE', step: 'lift', text: 'lift called', meta });
        stages.liftCalled();
        return;
      }
      case 'isolate_alarm':
        if (gs.world.alarm_isolated || gs.world.alarm_ringing) { row({ src: 'CODE', step: 'alarm', text: `isolate ignored: ${gs.world.alarm_ringing ? 'already ringing' : 'already isolated'}`, meta }); return; }
        call(audio, 'sfx', 'relayClick', {});
        setWorld({ alarm_isolated: true });
        row({ src: 'CODE', step: 'alarm', text: 'FD-B2 alarm isolated', meta });
        return;
      case 'sound_alarm': {   // the fire alarm call point (SYM-HAND-OFFER thumbs up): the whole building
        if (gs.world.alarm_ringing) { row({ src: 'CODE', step: 'alarm', text: 'building alarm: already ringing', meta }); return; }
        stages.soundAlarm();
        row({ src: 'CODE', step: 'alarm', text: 'building alarm set off (call point)', meta: { ...meta, target: 'building' } });
        return;
      }
      case 'lights_off': case 'lights_on': {   // lights-out route: Dave switches way 1 (B2 lighting) off / on
        const off = type === 'lights_off';
        if (!!gs.world.b2_dark === off) { row({ src: 'CODE', step: 'skip', text: `B2 lights already ${off ? 'off' : 'on'}`, meta }); return; }
        call(audio, 'sfx', 'breakerClunk', { position: objPos('breakers') });
        call(audio, 'sfx', 'relayClick', {});
        if (level() === 'B2') caption(off ? 'B2-LIGHTS-OFF' : 'B2-LIGHTS-ON');
        setWorld({ b2_dark: off });
        row({ src: 'CODE', step: 'lights', text: `B2 lights -> ${off ? 'off, emergency lighting only' : 'on'}`, meta: { ...meta, target: 'B2' } });
        await within(call(world, 'setDark', 'B2', off), 3);
        call(links, 'refreshLook');   // every B2 camera goes to night vision (and back)
        stages.onDark(off);
        return;
      }
      case 'camera_look': {
        const c = target && CAMERAS[target] && CAMERAS[target].level === level() ? target : null;
        if (c) call(audio, 'sfx', 'servo', { position: call(world, 'cameraPosition', c) });
        row({ src: 'CAM', step: 'look', text: `${target || cam}`, meta });
        await sleep(0.4, tok);
        return;
      }
      default:
        row({ src: 'GAME', step: 'effect?', text: `unknown effect ${type}`, ok: false });
    }
  }
  function tickCloses() {
    for (const [target, c] of [...closes]) {
      if (time < c.at) continue;
      const d = DOORS[target];
      if (!d) { closes.delete(target); continue; }
      if (d.level === level() && inRoom() === target) continue;   // never lock the player in
      closes.delete(target);
      if (!isOpen(target)) continue;
      call(world, 'closeDoor', target, {});
      setWorld({ open_remove: [target] });
      if (d.level === level()) { call(audio, 'sfx', 'maglock', { position: objPos(`door:${target}`) }); caption('LOCK-SHUT'); }
      row({ src: 'CODE', step: 'close', text: `${target} -> locked`, meta: { kind: 'effect', type: 'close_door', target } });
    }
  }

  /* ------------------------------------------------------------ steps / turns */
  // tags.console_only: ["read"]: a step tag that shows the note reading never reaches the screen.
  function screenTag(tag) {
    if (!tag) return undefined;
    if (/^\s*\[read:/i.test(String(tag))) { row({ src: 'GAME', step: 'tag', text: `console only: ${tag}`, detail: true }); return undefined; }
    return tag;
  }
  async function playSteps(steps, tok, cam) {
    let last = null;
    for (const st of steps || []) {
      check(tok);
      if (st.effect) await runEffect(st.effect, tok, cam);
      if (st.caption) caption(st.caption);
      const id = st.line || st.tpl;
      const tag = screenTag(st.tag);
      if (id) { await speak(id, { tag, cam, slots: st.slots, text: st.text, speaker: st.speaker }, tok); last = id; }
      else if (tag) call(ui, 'tag', tag);
      if (st.wait) await sleep(st.wait, tok);
    }
    return last;
  }
  async function runResult(res, tok, cam) {
    const last = await playSteps(res.steps, tok, cam);
    gs = L.applyPatch(gs, res.ctx_patch, clock());
    if (res.ctx_patch && Array.isArray(res.ctx_patch.known_add) && res.ctx_patch.known_add.length) row({ src: 'CODE', step: 'known', text: res.ctx_patch.known_add.join(', '), detail: true });
    if (res.pending) await storePending(res.pending, { last, cam }, tok);
    return last;
  }

  function buildCtx(camera) {
    const p = pos(), lvl = level();
    return L.buildCtx({
      state: gs, stage: stage === 'WARMUP' ? 'WARMUP' : 'FREE', level: lvl === 'EXIT' ? 'B1' : lvl, clock: clock(),
      agent: agentV6 && !offline, camera: camera || linked(), last_seen: (links && links.lastSeen) || null,
      // truth from the cameras; the link camera only stands in during the unlink grace (seen by none yet)
      seen_by: (() => { const sb = seenByNow(); const c = camera || linked(); return !sb.length && c ? [c] : sb; })(),
      in_room: roomAt(lvl, p.x, p.z), facing_door: stages.facingDoor(), near: stages.near(), pending, openIds: openSet(),
    });
  }

  async function runTurn({ kind = 'note', note = null, event = null, camera = null, unprompted = false, note_alt = null, symbol = null } = {}, tok = token) {
    const release = pauseDetector();
    turnDepth += 1;
    const prevCam = turnCam;
    turnCam = camera || linked() || turnCam;
    call(ui, 'processing', true, kind === 'note' ? 'thinking' : 'checking');
    try {
      const ctx = buildCtx(camera);
      let res = null;
      if (offline || !agentV6) {
        res = offlineTurn({ kind, note, event, ctx, symbol });
      } else {
        let r = null, err = null, done = false;
        // A note turn that takes > 1 s gets a quick "Hang on." so the player knows it was seen.
        if (kind === 'note') {
          sleepRaw(READ_WAIT_AFTER).then(() => {
            if (!done && tok === token && !audioBusy()) speakFree('READ-WAIT', { cam: turnCam });
          });
        }
        try {
          r = await within(call(api, 'turn', { kind, note: note ?? undefined, event: event ?? undefined, camera: ctx.camera ?? undefined, ctx, note_alt: note_alt ?? undefined, symbol: symbol ?? undefined }), 20);
          done = true;
          if (r === TIMEOUT || !r) throw new Error(r === TIMEOUT ? 'turn timeout' : 'no result');
        } catch (e) { err = e; }
        done = true;
        check(tok);
        if (err) {
          turnFailures += 1;
          row({ src: 'GAME', step: 'api', text: `turn failed (${turnFailures}): ${(err && err.message) || err}`, ok: false });
          if (turnFailures >= 2) goOffline('turn failed twice');
          res = offlineTurn({ kind, note, event, ctx, symbol });
        } else { turnFailures = 0; res = r; }
      }
      res = L.sanitizeTurn(res);
      if (unprompted) res = { ...res, steps: guardRepeats(res.steps) };
      call(ui, 'processing', false);
      rowsOf(res.trace);
      const use = turnUse(res);   // 1B or rule, for the console tag and the end card
      if (res.why) row({ src: 'V4.7', step: 'why', text: res.why, detail: true });
      if (res.error) row({ src: 'GAME', step: 'backend', text: String(res.error), ok: false, detail: true });
      row({ src: 'CODE', step: 'turn', text: `${res.turn} by ${res.by}${res.menu.length ? ` [${res.menu.join('|')}]` : ''}${res.actions.length ? ` -> ${res.actions.join(', ')}` : ''}`,
        badge: use.by, meta: { kind: 'turn', by: res.by, menu: res.menu, actions: res.actions, turn: res.turn, use } });
      if (kind === 'note' && note) gs = { ...gs, history: L.pushHistory(gs.history, { speaker: 'player', note }) };
      // A worded answer to the open thumbs question ("yes that is the one"): the 1B's reply, grounded on
      // the server; it plays that question's own (already validated) yes / no branch
      if (kind === 'note' && res.answer && pending && L.isThumbs(pending)) { await answer(res.answer, tok, { via: 'note' }); return res; }
      // A new question replaces the old one. The server closes the question it answered (close_pending), so it is
      // not asked again, sent with every turn or left blocking the idle hints, and a question that waits for a
      // written answer lasts one note. Only an open thumbs question outlives an unrelated note.
      if (res.pending || res.close_pending || (kind === 'note' && pending && !L.isThumbs(pending))) { pending = null; cancel('answer'); }
      await runResult(res, tok, turnCam);
      return res;
    } finally {
      turnDepth -= 1;
      turnCam = prevCam;
      call(ui, 'processing', false);
      release();
    }
  }

  /* ------------------------------------------------------------ pending thumbs questions */
  // No answer is never an answer: a pending waits until answered or replaced; ANSWER_REPEAT asks once more.
  function setPending(p) {
    pending = p ? { asked: 0, repeated: false, ...p, since: time } : null;
    cancel('answer');
    call(speaker, 'setCalling', null);
    return pending;
  }
  function armRepeat(P) {
    if (!P || P.noRepeat) return;
    after('answer', P.repeatEvery || TIMING.ANSWER_REPEAT, () => enqueue('answer-repeat', async (tok) => {
      if (pending !== P) return;
      // No beeping or pointing at a camera while the player is out of view exploring;
      // wait and ask again once any camera sees them.
      if (!linked()) { armRepeat(P); return; }
      if (P.repeated && !P.repeatForever) return;
      P.repeated = true;
      await speak(P.repeatLine || P.line || P.tpl, { cam: P.cam, slots: P.slots, text: P.text }, tok);
      if (P.onRepeat) P.onRepeat(P);
      if (P.repeatForever) armRepeat(P);
    }), { scoped: false });
  }
  async function storePending(p, { last = null, cam = null } = {}, tok) {
    const P = setPending({ ...p, cam: cam || p.cam || null });
    const id = P.line || P.tpl;
    if (id && id !== last) await speak(id, { cam: P.cam, slots: P.slots, text: P.text }, tok);
    P.asked = 1;
    if (P.type === 'draw') hintOnce('HINT-DRAW', 8000);   // Dave asked for a drawing
    row({ src: 'CODE', step: 'ask', text: `${P.type}${P.door ? ` ${P.door}` : ''} -> waiting for the player`, meta: { kind: 'asked', type: P.type, acts: pendingActs(P) } });
    armRepeat(P);
  }
  // The director re-checks a yes-branch before running it (ARCHITECTURE "Pending").
  function guardYes(steps) {
    const out = [];
    let needSee = false;
    for (const s of steps || []) {
      const e = s.effect;
      if (e && e.type === 'open_door' && isOpen(e.target)) { const { effect, ...rest } = s; if (Object.keys(rest).length) out.push(rest); continue; }
      // An alarm offer answered after the alarm was isolated by a note (or after it went off): no second
      // isolate, no "it'll stay quiet" over a ringing alarm
      if (e && e.type === 'isolate_alarm' && gs.world.alarm_ringing) { out.push({ line: 'ALARM-TRIPPED' }); continue; }
      if (e && e.type === 'isolate_alarm' && gs.world.alarm_isolated) continue;
      // The call point offer answered after the alarm went off some other way: no second alarm
      if (e && e.type === 'sound_alarm' && gs.world.alarm_ringing) { out.push({ line: 'SYM-HAND-RINGING' }); continue; }
      if (e && e.type === 'open_gate' && !seenByNow().includes('CAM9')) { needSee = 'GATE-NEEDSEE'; continue; }
      // A lights offer answered after the lights changed some other way (or after leaving B2)
      if (e && e.type === 'lights_off' && (gs.world.b2_dark || level() !== 'B2')) { out.push({ line: gs.world.b2_dark ? 'LIGHTS-ALREADY-OFF' : 'NOTED' }); continue; }
      if (e && e.type === 'lights_on' && !gs.world.b2_dark) { out.push({ line: 'LIGHTS-B2-ON' }); continue; }
      if (e && e.type === 'release_stairs' && !seenByNow().includes('CAM7') && !stages.near().slice(0, 2).includes('D-106')) { needSee = 'STAIRS-NEED-YOU'; continue; }
      out.push(s);
    }
    if (needSee) return [{ line: needSee }];
    return out;
  }
  async function answer(a, tok, { via = 'gesture' } = {}) {
    const p = pending;
    if (!p) return false;
    if (a === 'sideways' || a === 'none') { await speak(a === 'sideways' ? 'GEST-SIDEWAYS' : 'GEST-UNCLEAR', { cam: p.cam }, tok); return true; }
    pending = null; cancel('answer');
    if (via === 'gesture') gs = { ...gs, history: L.pushHistory(gs.history, { speaker: 'player', gesture: L.answerToGesture[a] }) };
    row({ src: 'CODE', step: 'answer', text: `${p.line || p.tpl}: ${a} (${via})`, meta: { kind: 'answer', a, via, line: p.line || p.tpl } });
    if (p.local) { const fn = p.local[a]; if (fn) await fn(tok); return true; }
    const steps = a === 'yes' ? guardYes(p.on_yes) : p.on_no;
    const patch = (a === 'yes' ? p.patch_yes : p.patch_no) || {};
    await runResult({ steps: steps || [], ctx_patch: patch }, tok, p.cam || linked());
    return true;
  }

  /* ------------------------------------------------------------ notes and gestures */
  let noteAnswered = true;   // false while Dave is still answering the last accepted note
  // Camera events (ev.showing from the detector) are judged on arrival, not when their job runs: otherwise several
  // reads of one showing, queued while Dave speaks, would each become a turn. A note is dropped if the same note is
  // queued or being answered, or was taken in the same showing; a sign already queued in the same showing, or an
  // unreadable read of a showing whose reject is queued, too. Typed notes and events without a showing use the
  // repeat rule in handleNote.
  const intake = [];          // camera events queued or being handled: { kind: 'note'|'reject'|'gesture', text, key, showing, at }
  let tookNote = null;        // { showing, texts } the readable notes taken in the last showing (accepted, or "Did that say ...?")
  let tookSign = null;        // { key, showing } the last sign handled
  const fromCamera = (ev) => !ev.typed && ev.showing !== undefined && ev.showing !== null;
  const queued = (pred) => intake.some((j) => time - j.at < 120 && pred(j));   // 120 s: the watchdog resets a stuck queue
  let intakeWaiting = 0;       // for story/beats.js: notes / gestures (camera or typed) queued and not started yet
  function intakeJob(name, job, fn) {
    if (job) intake.push(job);
    intakeWaiting += 1;
    let started = false;
    const begin = () => { if (!started) { started = true; intakeWaiting = Math.max(0, intakeWaiting - 1); } };
    const done = () => { begin(); const i = intake.indexOf(job); if (i >= 0) intake.splice(i, 1); };
    enqueue(name, (tok) => { begin(); return fn(tok); }).then(done, done);
  }
  function onNoteEvent(ev) {
    if (!ev || finished) return;
    call(ui, 'processing', false);
    let job = null;
    if (fromCamera(ev)) {
      const text = drawKeyOf(ev) || String(ev.text || '').trim();   // a drawing compares by its symbol
      const drop = (why) => { row({ src: 'GAME', step: 'repeat', text: `${text ? `"${text}" ` : ''}${why} -> ignored (showing ${ev.showing})` }); };
      if (ev.ok || (ev.plausible && text) || ev.drawing) {
        // the same showing: one slip apart is the same note; another showing (lowered and raised): only the exact note
        // is a repeat, a one-character change is a correction (H7K 4MP -> H7K 4MR, WHO -> HOW ARE YOU)
        const same = (j) => (j.showing === ev.showing ? sameNote(j.text, text) : noteKey(j.text) === noteKey(text));
        if (queued((j) => j.kind === 'note' && same(j))) { drop('again while Dave is still on it'); return; }
        if (tookNote && tookNote.showing === ev.showing && tookNote.texts.some((t) => sameNote(t, text))) { drop('same note still held up'); return; }
        job = { kind: 'note', text, showing: ev.showing, at: time };
      } else if (ev.reason !== 'error') {
        if (queued((j) => j.kind === 'reject' && j.showing === ev.showing)) { drop('unreadable again, same paper'); return; }
        job = { kind: 'reject', showing: ev.showing, at: time };
      }
    }
    intakeJob('note', job, (tok) => handleNote(ev, tok, job));
  }
  async function handleNote(ev, tok, job = null) {
    const text = String(ev.text || '').trim();
    rowsOf(ev.trace);
    if (ev.typed) row({ src: 'GAME', step: 'typed', text: `TYPED "${text}"` });
    // A repeat is ignored only if the paper never went away, or Dave has not answered it yet. Shown again after
    // his reply ("write it again?") it is a new message.
    // Camera events with a showing were already judged on arrival (onNoteEvent).
    const ignoreRepeat = !fromCamera(ev) && ev.repeat && (ev.held || !noteAnswered);
    if (job && job.kind === 'note' && stages.acceptsNotes()) {
      tookNote = { showing: ev.showing, texts: [...(tookNote && tookNote.showing === ev.showing ? tookNote.texts : []), job.text] };
    }
    if (text && !ignoreRepeat && ev.ok && !ev.drawing) call(ui, 'logLine', 'YOU', `"${text}"`);
    if (!stages.acceptsNotes()) { row({ src: 'GAME', step: 'note', text: `ignored in ${stage}: "${ev.drawing ? '(drawing)' : text}"`, ok: false }); return; }
    // A drawing (symbols.py said what it is; its OCR text is junk) never goes the text way: never a yes / no,
    // a circuit number or a code, never "can't read that"
    if (ev.drawing) { noteAnswered = false; try { await handleDrawing(ev, tok); } finally { noteAnswered = true; } return; }
    if (ignoreRepeat) { row({ src: 'GAME', step: 'repeat', text: ev.held ? 'same note still held up -> ignored' : 'same note again, not answered yet -> ignored' }); return; }
    if (!ev.ok) { await handleReject(ev, tok); return; }
    noteAnswered = false;
    try { await acceptNote(text, ev, tok); } finally { noteAnswered = true; }
  }
  async function acceptNote(text, ev, tok) {
    gs = { ...gs, reads: { ...gs.reads, streak: 0 } };
    lastNoteAt = time;
    gs = L.addSaid(gs, clock(), text);
    // The reading goes to the console (and the end card) only: no on-screen tag/pop-up.
    const tm = ev.timing ? ` [paper->read ${ev.timing.read_done !== undefined && ev.timing.paper_up !== undefined ? (ev.timing.read_done - ev.timing.paper_up).toFixed(1) : '?'} s]` : '';
    row({ src: 'GAME', step: 'note', text: `"${text}"${ev.typed ? ' (TYPED)' : ''}${ev.score !== undefined && !ev.typed ? ` jev ${Number(ev.score).toFixed(2)}` : ''}${tm}`, meta: { kind: 'note', text } });
    const yn = L.parseYesNo(text);
    if (pending && yn && L.isThumbs(pending)) {   // a written-answer question (NEED-NUMBER, PLATE-WHERE) goes to Dave
      gs = { ...gs, history: L.pushHistory(gs.history, { speaker: 'player', note: text }) };
      await answer(yn, tok, { via: 'note' });
      return;
    }
    // "Did that say X?" is moot once a new note was read, so READ-CONFIRM does not stay open
    if (pending && pending.type === 'read_confirm') { pending = null; cancel('answer'); }
    await stages.handleNote(text, ev, tok);
  }
  async function handleDrawing(ev, tok) {
    const sym = ev.symbol || {};
    const final = ev.drawing === 'symbol' ? sym.final : 'none';
    gs = { ...gs, reads: { ...gs.reads, streak: 0 } };
    lastNoteAt = time;
    call(ui, 'logLine', 'YOU', '(drawing)');
    row({ src: 'GAME', step: 'note', text: `(drawing: ${final}${sym.seen ? `, "${sym.seen}"` : ''})${ev.typed ? ' (TYPED)' : ''}`,
      meta: { kind: 'note', text: '(drawing)', drawing: final } });
    // history: the drawing, never a note (EXTRACT reads notes only); no addSaid (no words were written)
    gs = { ...gs, history: L.pushHistory(gs.history, { speaker: 'player', drawing: final }) };
    if (pending && pending.type === 'read_confirm') { pending = null; cancel('answer'); }
    await stages.handleDrawing({ ...ev, symbol: { ...sym, final } }, tok);
  }
  // What /api/note gets with a frame: a drawn symbol could be expected (Dave asked for one, or the player stands
  // at a symbol spot: layout.js drawSpotAt). Only in FREE with the agent online (offline turns can't use drawings).
  function drawContext() {
    if (stage !== 'FREE' || offline || !agentV6 || transitioning) return null;
    if (pending && pending.type === 'draw' && SYMBOL_SPOTS[pending.set === 'stair' ? 'stair' : 'lobby']) {
      return { set: pending.set === 'stair' ? 'stair' : 'lobby', spot: null, why: 'asked' };
    }
    const p = pos();
    const spot = drawSpotAt(level(), p.x, p.z, { liftHere: !!gs.world.lift.here, d106Open: isOpen('D-106') });
    return spot ? { set: SYMBOL_SPOTS[spot].set, spot, why: 'near' } : null;
  }
  async function handleReject(ev, tok) {
    const plan = L.rejectPlan(ev, gs.reads.streak);
    if (plan.counted) gs = { ...gs, reads: { rejects: gs.reads.rejects + 1, streak: plan.streak } };
    row({ src: 'JEV', step: 'reject', text: `${ev.reason || '?'} advice ${plan.advice}${ev.score !== undefined ? ` ${Number(ev.score).toFixed(2)}` : ''} -> ${plan.tpl || plan.line}`,
      ok: false, meta: { kind: 'reject', reason: ev.reason, counted: plan.counted } });
    if (plan.pulse) call(ui && ui.inset, 'pulseBox');
    if (plan.hint) hintOnce(plan.hint);
    if (plan.typeHint) hintOnce('HINT-TYPE', 8000);
    if (plan.line) { await speak(plan.line, { cam: ev.camera }, tok); return; }
    // Nothing readable on it = thrown away quietly. Dave only coaches from the 2nd unreadable
    // note in a row (within 20 s), and at most once per 20 s.
    if (!plan.confirm) {
      const quietRow = time - lastRejectAt < 20 ? quietRejects + 1 : 1;
      lastRejectAt = time; quietRejects = quietRow;
      if (quietRow < 2 || time - lastCoachAt < 20) { row({ src: 'GAME', step: 'reject', text: 'unreadable -> dropped quietly' }); return; }
      lastCoachAt = time;
    }
    if (plan.confirm) {
      const read = plan.confirm;
      await storePending({ type: 'read_confirm', tpl: 'READ-CONFIRM', slots: { read }, noRepeat: false,
        local: {
          yes: async (k) => acceptNote(read, { ...ev, ok: true, text: read, confirmed: true }, k),
          no: async (k) => { await speak('READ-AGAIN', { cam: ev.camera }, k); },   // never "bigger" after a plausible reading
        } }, { cam: ev.camera }, tok);
      return;
    }
    await speak(plan.tpl, { cam: ev.camera }, tok);
    if (plan.streakLine) await speak('READ-STREAK', { cam: ev.camera }, tok);
  }

  function onGestureEvent(ev) {
    if (!ev || finished) return;
    // One sign held up in one showing = one event; re-reads of it are dropped while it is queued, and
    // marked `repeat` once it was handled (a repeat only answers a question still open).
    const key = ev.meaning || ({ thumbs_up: 'yes', thumbs_down: 'no', sideways: 'unsure' })[ev.gesture] || 'none';
    let job = null;
    if (fromCamera(ev) && key !== 'none') {
      if (queued((j) => j.kind === 'gesture' && j.key === key && j.showing === ev.showing)) {
        row({ src: 'GAME', step: 'repeat', text: `sign ${key} again, already queued -> ignored (showing ${ev.showing})` });
        return;
      }
      if (tookSign && tookSign.key === key && tookSign.showing === ev.showing && !ev.repeat) ev = { ...ev, repeat: true };
      job = { kind: 'gesture', key, showing: ev.showing, at: time };
    }
    intakeJob('gesture', job, (tok) => { if (job) tookSign = { key, showing: ev.showing }; return handleGesture(ev, tok); });
  }
  // The 1B names whatever the hand does (ev.sign) and code
  // gives it a meaning (ev.meaning): yes / no / unsure answer a question; hello, thanks, stop, insult,
  // pointing and other named signs get a short reply; anything unclear is dropped quietly.
  async function handleGesture(ev, tok) {
    rowsOf(ev.trace);
    const meaning = ev.meaning || ({ thumbs_up: 'yes', thumbs_down: 'no', sideways: 'unsure' })[ev.gesture] || 'none';
    let a = L.gestureAnswer(ev.gesture);
    if (stage === 'THUMBS' && meaning !== 'none' && meaning !== 'no') a = 'yes';   // "show me something": any sign is a yes
    row({ src: ev.typed ? 'GAME' : 'V4.7', step: 'gesture', text: `${(ev.votes || []).join(', ') || ev.gesture} -> ${meaning}${ev.sign ? ` (${ev.sign})` : ''}${ev.typed ? ' (TYPED)' : ''}`,
      meta: { kind: 'sign', meaning, typed: !!ev.typed } });
    if (meaning === 'none' && a === 'none') return;                       // not a sign: thrown away quietly
    if (ev.repeat && !pending) { row({ src: 'GAME', step: 'gesture', text: 'same sign still held -> ignored' }); return; }
    call(ui, 'logLine', 'YOU', `(${ev.sign || (a === 'yes' ? 'thumbs up' : a === 'no' ? 'thumbs down' : meaning)})`);
    if (a === 'yes' || a === 'no' || a === 'sideways') {
      if (pending) { await answer(a, tok, { via: 'gesture' }); return; }
      if (await stages.handleGesture(a, ev, tok)) return;
    } else {
      if (await signReply(meaning, ev, tok)) return;
      // Only a thumbs question asks "Was that a yes or a no?"; raised fingers (a hand holding up a phone) while
      // Dave waits for a written number get no reply.
      if (pending && L.isThumbs(pending) && time - lastNotAnswer > 15) { lastNotAnswer = time; await speak('GEST-NOT-ANSWER', { cam: ev.camera }, tok); }
      return;
    }
    if (a === 'yes' && stages.acceptsNotes() && time - lastNoQ > GESTURE_NOQ_COOLDOWN) { lastNoQ = time; await speak('GEST-WORDS', { cam: ev.camera }, tok); }
  }

  let lastSignReply = -99, lastNotAnswer = -99, gestInsults = 0;
  async function signReply(meaning, ev, tok) {
    if (time - lastSignReply < 12) return true;                          // never chatter
    const id = { hello: 'GEST-HELLO', thanks: 'GEST-THANKS', stop: 'GEST-STOP', pointing: 'GEST-POINT' }[meaning]
      || (meaning === 'insult' ? (gestInsults++ ? 'GEST-INSULT2' : 'GEST-INSULT') : null);
    if (id) { lastSignReply = time; await speak(id, { cam: ev.camera }, tok); return true; }
    if (meaning === 'other' && ev.sign) { lastSignReply = time; await speak('GEST-OTHER', { cam: ev.camera, slots: { sign: ev.sign } }, tok); return true; }
    return false;
  }

  function onActivity(a) {
    if (!a || finished) return;
    if (a.phase === 'reading') call(ui, 'processing', true, 'reading');
    else if (a.phase === 'gesture') call(ui, 'processing', true, 'watching');
    else if (a.phase === 'idle') { if (turnDepth === 0) call(ui, 'processing', false); }
    else if (a.phase === 'offline') { row({ src: 'GAME', step: 'detect', text: 'presence model not answering', ok: false }); checkHealth(); }
  }

  /* ------------------------------------------------------------ backend health / offline */
  function goOffline(why) {
    if (!offline) {
      offline = true;
      row({ src: 'CODE', step: 'agent', text: `AGENT OFFLINE: rules only (${why})`, ok: false });
      if (ui && ui.console) call(ui.console, 'status', { agent: 'offline' });
      hintOnce('HINT-OFFLINE');
    }
  }
  function goOnline() {
    if (offline) { offline = false; turnFailures = 0; row({ src: 'CODE', step: 'agent', text: 'agent back online' }); }
    if (ui && ui.console) call(ui.console, 'status', { agent: agentV6 ? 'online' : 'rules' });
  }
  let healthBusy = false, healthFails = 0;
  async function checkHealth() {
    if (healthBusy) return;
    healthBusy = true;
    let again = 20;
    try {
      const h = await within(call(api, 'health'), 5);
      const reached = !!(h && h !== TIMEOUT && (h.ok || h.version));
      if (reached && h.v47) {
        healthFails = 0;
        const v6 = ['v6', 'v7'].includes(String(h.version || ''));
        if (v6 !== agentV6) row({ src: 'CODE', step: 'agent', text: v6 ? `agent ${h.version} online` : `backend ${h.version || 'v5'}: v6/v7 turns not served -> rules only` });
        agentV6 = v6;
        goOnline();
      } else {
        healthFails += 1;
        if (healthFails >= 2) goOffline(reached ? 'V4.7 not answering' : 'backend not reachable');
        else again = 5;
      }
    } finally {
      healthBusy = false;
      after('health', again, () => { checkHealth(); }, { story: false, scoped: false, postpone: false });
    }
  }

  /* ------------------------------------------------------------ per-frame */
  function tickLostYou() {
    const P = pending;
    // LOST-YOU is said once per game only: repeated call-outs while exploring are disruptive.
    if (!P || !P.asked || transitioning || P.lostSaid || lostYouEver) return;
    if (links && links.unseenFor >= TIMING.LOST_YOU && time - lastLostYou > LOST_YOU_COOLDOWN && !inRoom()) {
      P.lostSaid = true; lastLostYou = time; lostYouEver = true;
      enqueue('lost-you', (tok) => speak('LOST-YOU', { cam: P.cam }, tok));
    }
  }
  function tickTimers() {
    for (const [name, t] of [...timers]) {
      if (time < t.at || timers.get(name) !== t) continue;
      if (t.stage && t.stage !== stage) { timers.delete(name); continue; }
      if (t.postpone && isBusy() && time - t.due < 60) { t.at = time + 0.5; continue; }
      timers.delete(name);
      try { t.fn(); } catch (e) { console.error(`[director] timer ${name}`, e); }
    }
  }
  function watchdog() {
    if (jobName && time - jobStarted > 120) {
      row({ src: 'GAME', step: 'watchdog', text: `job ${jobName} stuck for 120 s -> queue reset`, ok: false });
      chain = Promise.resolve(); jobsQueued = 0; jobName = null; turnDepth = 0;
      for (const r of [...pauses]) r();
    }
  }

  /* ------------------------------------------------------------ debug keys */
  async function typedNote() {
    if (!ui || typeof ui.prompt !== 'function') return;
    const t = await ui.prompt('Type a note (/up /down /side /none = thumbs, /draw triangle|wrench|door|hand|wheelchair|none)');
    if (t === null || t === undefined) return;
    typedText(t);
  }
  function typedText(t) {
    const s = String(t).trim();
    if (!s) return;
    const dm = s.match(/^\/draw\s*(\w*)\s*(.*)$/i);
    if (dm) debugApi.draw(dm[1] || 'none', dm[2] ? { seen: dm[2] } : {});
    else if (s.startsWith('/')) debugApi.gesture(s.slice(1));
    else debugApi.note(s);
  }
  function onKey(e) {
    if (ui && ui.promptOpen) return;
    const k = e.code || e.key;
    const handled = () => { if (e.preventDefault) e.preventDefault(); };
    const jumpKey = (plain, shifted) => { if (DEBUG) { handled(); director.jump(e.shiftKey ? shifted : plain); } };
    switch (k) {
      case 'Tab': handled(); if (ui && ui.console) call(ui.console, 'toggle'); break;
      case 'KeyL': case 'l': case 'L': if (!e.repeat) { handled(); call(ui, 'toggleLog'); } break;
      case 'KeyE': case 'e': case 'E': if (!e.repeat && stages.inspect()) handled(); break;
      case 'F2':
        handled();
        if (e.shiftKey) { consoleDetail = !consoleDetail; if (ui && ui.console) call(ui.console, 'detail', consoleDetail); }
        else if (ui && ui.console) call(ui.console, 'toggle');
        break;
      // Story jumps only with ?debug=1. Shift = an exit's setup (ramp, stairs, lift, fire).
      case 'F6': jumpKey('FREE', 'RAMP'); break;
      case 'F7': jumpKey('B1', 'STAIRS'); break;
      case 'F8': jumpKey('END_ramp', 'LIFT'); break;
      case 'F9':
        if (DEBUG && e.shiftKey) { handled(); director.jump('FIRE'); break; }
        if (DEBUG) { handled(); call(detector, 'forceRejectNext'); hint('DEBUG: the next reading will be rejected', 2000); }
        break;
      case 'F10':
        if (DEBUG || params.get('nowebcam') === '1' || !webcam || ['missing', 'denied', 'error'].includes(webcam.status)) { handled(); typedNote(); }
        break;
      default:
    }
  }

  /* ------------------------------------------------------------ debug / test hooks */
  const debugApi = {
    note(text, o = {}) {
      if (!o.direct && detector && detector.inject && typeof detector.inject.note === 'function') { call(detector.inject, 'note', text); return; }
      onNoteEvent({ ok: true, text, typed: true, score: 1, threshold: 0, reason: 'ok', repeat: false, camera: linked() || speakerCam(), ...o });
    },
    reject(o = {}) { onNoteEvent({ ok: false, text: '', reason: 'low_score', score: 0.05, camera: linked(), ...o }); },
    // a drawing as /api/note would report it (no webcam / sims): final triangle|wrench|door|hand|wheelchair|none
    draw(final = 'none', o = {}) {
      const f = String(final || 'none').toLowerCase();
      const ctx = drawContext();
      const set = o.set || (ctx && ctx.set) || (['door', 'hand', 'wheelchair'].includes(f) ? 'stair' : 'lobby');
      const symbol = { set, final: f, pick: f, verify: f === 'none' ? null : 'yes', seen: o.seen ?? null };
      onNoteEvent({ ok: false, text: o.text ?? '', reason: 'low_score', score: 0, plausible: false, repeat: false,
        drawing: f === 'none' ? 'unknown' : 'symbol', symbol, camera: linked() || speakerCam(), trace: [], ...o, symbol, typed: true });
    },
    gesture(g) {
      const map = { up: 'thumbs_up', down: 'thumbs_down', side: 'sideways', sideways: 'sideways', none: 'none' };
      const gg = map[g] || g;
      if (detector && detector.inject && typeof detector.inject.gesture === 'function') { call(detector.inject, 'gesture', gg); return; }
      onGestureEvent({ gesture: gg, votes: [gg], typed: true, camera: linked() });
    },
    event(name) { enqueue(`event:${name}`, (tok) => runTurn({ kind: 'event', event: name, camera: linked() }, tok)); },
    give(name) { stages.give(name); },
    effect(e) { enqueue('debug-effect', (tok) => runEffect(e, tok, linked())); },   // tests: an effect as a turn would send it
    state() { return { stage, level: level(), world: gs.world, seen: gs.seen, known: gs.memory.known, seen_by: seenByNow(), pending: pending && (pending.line || pending.tpl), offline, agentV6 }; },
    fire(name) { const t = timers.get(name); if (t) t.at = time; },
    timers() { return [...timers].map(([k, t]) => ({ name: k, in: +(t.at - time).toFixed(2), stage: t.stage })); },
    setAgent(v6) { agentV6 = !!v6; },
    get pending() { return pending; },
    get offline() { return offline; },
    get busy() { return isBusy(); },
    get time() { return time; },
    get gs() { return gs; },
    get beats() { return stages.beats.debug(); },   // SOMEONE ON CAMERA (story/beats.js)
  };

  /* ------------------------------------------------------------ kernel for the stage scripts */
  const K = {
    lines, TIMING, FAST, world, player, audio, webcam, links, detector, ui, params,
    call, within, sleep, after, cancel, hasTimer: (n) => timers.has(n), enqueue, check, row, speak, speakFree, setStage,
    playSteps, runResult, runTurn, storePending, setPending, answer, caption, hint, hintOnce, hintUnprompted, runEffect,
    pos, yaw, level, inRoom, isOpen, openSet, objPos, audioBusy, isBusy, speakerCam, linked, seenBy: seenByNow, linesOut: () => saysOut,
    setWorld, addSeen,
    noteWaiting: () => intakeWaiting > 0,   // story/beats.js: a note / gesture waits behind the running job
    get speaker() { return speaker; },
    get stage() { return stage; },
    get gs() { return gs; },
    set gs(v) { gs = v; },
    patch(p) { gs = L.applyPatch(gs, p, clock()); },
    get pending() { return pending; },
    get time() { return time; },
    get log() { return logRows; },
    get lastNoteAt() { return lastNoteAt; },
    set lastNoteAt(v) { lastNoteAt = v; },
    set transitioning(v) { transitioning = !!v; },
    get transitioning() { return transitioning; },
    linksOn(on) { if (links) links.enabled = !!on; },
    agentOn: () => agentV6 && !offline,   // the lift door fault needs the agent (drawings)
    playerOn(on) { if (player) player.enabled = !!on; },
    async fade(toBlack, ms) { await within(call(ui, 'fade', toBlack, ms), ms / 1000 + 2); },
    finish() { finished = true; resolveFinished(); },
  };
  const stages = createStages(K);

  function subscribe() {
    call(detector, 'onNote', onNoteEvent);
    call(detector, 'onGesture', onGestureEvent);
    call(detector, 'onActivity', onActivity);
    if (detector && typeof detector.setDrawContext === 'function') detector.setDrawContext(drawContext);
    if (onKeysTarget && typeof onKeysTarget.addEventListener === 'function') onKeysTarget.addEventListener('keydown', onKey);
  }
  subscribe();

  let startPromise = null;
  const director = {
    get state() { return stage; },
    get ctx() { return buildCtx(null); },
    get log() { return logRows; },
    clock,
    debug: debugApi,
    onKey,
    setSpeaker(s) { speaker = s; },

    start() {
      if (startPromise) return startPromise;
      startPromise = (async () => {
        stage = 'TITLE';
        try { await call(ui, 'startScreen'); } catch (e) { console.warn('[director] startScreen', e); }
        call(player, 'lock');
        await within(call(audio, 'init'), 6);
        // One permission probe so the browser's webcam prompt appears on the title card (only if it would prompt).
        if (params.get('nowebcam') !== '1' && !typingOn() && webcam && typeof webcam.start === 'function') {
          const probe = () => Promise.resolve(call(webcam, 'start')).then(() => { if (!linked()) call(webcam, 'stop'); }, () => {});
          let st = null;
          try {
            const q = typeof navigator !== 'undefined' && navigator.permissions && navigator.permissions.query
              ? navigator.permissions.query({ name: 'camera' }) : null;
            st = q ? await within(q.catch(() => null), 1) : null;
          } catch { st = null; }
          if (!st || st === TIMEOUT || st.state === 'prompt') probe();
        }
        started = true;
        startedAt = time;
        if (params.get('judge') === '1' && ui && ui.console && !ui.console.open) call(ui.console, 'toggle');
        checkHealth();
        for (const g of (params.get('give') || '').split(',').filter(Boolean)) stages.give(g);
        if (typingOn()) {   // typing mode: type notes instead of the webcam (typing_mode.js)
          mountTypingBar({ send: (t) => typedText(t), thumbs: (g) => debugApi.gesture(g) });
          row({ src: 'GAME', step: 'typing', text: 'typing mode: notes are typed (no webcam)' });
        }
        const s = params.get('start') || typingStart();
        if (s) director.jump(s);
        else enqueue('find', (tok) => stages.enter('FIND', tok));
        await finishedPromise;
      })();
      return startPromise;
    },

    update(dt) {
      const d = Math.min(Math.max(Number(dt) || 0, 0), 0.25);
      time += d;
      if (sleepers.length) {
        const due = [];
        for (let i = sleepers.length - 1; i >= 0; i--) if (sleepers[i].at <= time) due.push(sleepers.splice(i, 1)[0]);
        for (const s of due) s.resolve();
      }
      if (!started) return;
      for (const [name, fn] of [['timers', tickTimers], ['closes', tickCloses], ['lost', tickLostYou], ['watchdog', watchdog]]) {
        try { fn(); } catch (e) { warnOnce(`tick:${name}`, `tick ${name} failed`, e); }
      }
      try { stages.tick(d); } catch (e) { warnOnce('tick:stages', 'stage tick failed', e); }
    },

    jump(name) {
      const target = START_ALIASES[name] || name;
      if (!stages.canEnter(target)) { row({ src: 'GAME', step: 'jump', text: `unknown stage ${name}`, ok: false }); return; }
      token += 1;
      chain = Promise.resolve(); jobsQueued = 0; jobName = null;
      for (const s of sleepers.splice(0)) s.resolve();
      for (const r of [...pauses]) r();
      call(audio, 'stopVoice');
      for (const k of [...timers.keys()]) if (k !== 'health') timers.delete(k);
      closes.clear();
      pending = null; turnDepth = 0; turnCam = null; transitioning = false;
      call(ui, 'processing', false);
      row({ src: 'GAME', step: 'jump', text: `-> ${target}` });
      enqueue(`jump:${target}`, (tok) => stages.enter(target, tok, { jumped: true }));
    },

    stats() { return L.buildEndCard(logRows, lines).stats; },
    endCard() { return L.buildEndCard(logRows, lines, null, { kemiOut: stages.kemiOut }); },
    saveLog() {
      const data = JSON.stringify({ version: 'v7', saved: clock(), ctx: buildCtx(null), log: logRows }, null, 1);
      try {
        if (typeof document !== 'undefined' && typeof Blob !== 'undefined') {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
          a.download = `hold-it-up-log-${clock().replace(/:/g, '')}.json`;
          document.body.appendChild(a); a.click(); a.remove();
        }
      } catch (e) { console.warn('[director] saveLog', e); }
      return data;
    },
    get finished() { return finished; },
  };
  return director;
}
