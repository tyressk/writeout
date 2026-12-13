// The note / gesture intake. One showing of a note can be read several times (the latch drops on sway); each read
// must not become its own turn, so the director judges camera events on arrival, not when the queued job runs
// (by then Dave has answered the previous one). Covered here:
//   A. director: events that pile up in the queue (same note, same showing) -> one turn; the same note in a
//      new showing after Dave answered -> a new turn; a changed text in the same showing -> a new turn;
//      the same sign held in one showing -> one handled gesture.
//   B. detector: a paper held up (latch dropped by sway, HELD_REREAD re-reads) -> one note event, one
//      showing id; lowered >= 1 s and raised again -> a new showing id (also with a stale or no baseline,
//      while paused); changed text -> a new event once a confirming read agrees; a reader flickering
//      between readings of one paper -> nothing new.
//   sameNote table: slips (KEMI/KEMT, CLEANERS/CLEANER) match; corrections (H7K 4MP/4MR, STOP/SHOP) do not.
//   C. replay 120121 (CALL MY WIFE: too_small reads far away, then 3 ok reads while Dave talks): the real
//      detector's events fed to the real director -> one turn.
// Fake world / audio / api (trimmed copy of sim.mjs's createSim) and a fake webcam on a virtual clock.
//   node game/js/story/tests/test_note_intake.mjs [match|director|detector]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as LY from '../../layout.js';
import * as L from '../logic.js';

const lines = JSON.parse(readFileSync(new URL('../../../data/lines.json', import.meta.url)));

/* =============================================================== A. director harness */
async function createSim(createDirector, { query = 'start=FREE' } = {}) {
  const sim = { t: 0, sleepers: [], says: [], rows: [], errors: [] };
  const simSleep = (sec) => new Promise((r) => sim.sleepers.push({ at: sim.t + sec, r }));
  const open = new Set();
  const path = LY.LEVELS.EXIT.dave.path;
  const world = {
    level: 'B2', setLevel(id) { this.level = id; }, isOpen: (id) => open.has(id), openSet: () => new Set(open),
    openDoor(id) { return simSleep(0.5).then(() => { open.add(id); }); }, closeDoor(id) { open.delete(id); return simSleep(0.3); },
    openShutter(id) { return simSleep(2.5).then(() => open.add(id)); },
    cameraPosition: (c) => { const p = LY.CAMERAS[c].position; return { x: p[0], y: p[1], z: p[2] }; },
    setCameraState() {}, setLevelLights() {}, setLiftPower() {}, showDaveSlip() {}, hideKeyRing() {}, alarmStrobe() {},
    objectPosition(name) {
      if (name.startsWith('door:')) { const d = LY.DOORS[name.slice(5)]; return d ? { x: d.at[0], y: 1.2, z: d.at[1] } : null; }
      return { x: 0, y: 1, z: 0 };
    },
    closeUpCanvas: (id) => ({ id }),
    guard: { at: null, showAt(l, at) { this.at = at; }, walkTo() { return simSleep(3); }, position() { return null; } },
    dave: {
      visible: false, s: 0, length: LY.pathLength(path), exitS: LY.arcLengthAtZ(path, LY.LEVELS.EXIT.dave.exitLineZ),
      show() { this.visible = true; }, hide() { this.visible = false; }, showAt() {},
      setProgress(s) { this.s = s; }, position() { const p = LY.pointAlong(path, this.s); return { x: p.x, y: 0, z: p.z }; },
    },
  };
  const player = {
    position: { x: 0, y: 0, z: 0 }, yaw: 0, enabled: false, locked: false,
    teleport(p, yaw) { this.position = { x: p[0], y: p[1] || 0, z: p[2] }; this.yaw = yaw ?? this.yaw; },
    lock() { this.locked = true; }, isLocked() { return this.locked; }, onExit() { return () => {}; },
  };
  const links = {
    enabled: false, linked: null, lastSeen: null, unseenFor: 0, cand: null, candFor: 0, lostFor: 0, seenBy: [],
    update(dt) {
      if (!this.enabled) { if (this.linked) this.linked = null; this.seenBy = []; this.unseenFor += dt; return; }
      const p = player.position;
      this.seenBy = LY.seenBy(world.level, p.x, p.z, world.openSet());
      const c = LY.linkCandidate(world.level, p.x, p.z, player.yaw, world.openSet());
      if (c && c === this.cand) this.candFor += dt; else { this.cand = c; this.candFor = 0; }
      if (c && this.candFor >= LY.TIMING.LINK_DWELL && this.linked !== c) { this.linked = c; this.lastSeen = c; }
      if (!c && this.linked) { this.lostFor += dt; if (this.lostFor >= LY.TIMING.UNLINK_GRACE) this.linked = null; } else this.lostFor = 0;
      if (this.linked) { this.unseenFor = 0; this.lastSeen = this.linked; } else this.unseenFor += dt;
    },
  };
  const subs = { note: [], gesture: [], activity: [] };
  const detector = {
    paused: 0, busy: false,
    onNote: (cb) => { subs.note.push(cb); return () => {}; },
    onGesture: (cb) => { subs.gesture.push(cb); return () => {}; },
    onActivity: (cb) => { subs.activity.push(cb); return () => {}; },
    pause() { this.paused += 1; }, resume() { this.paused -= 1; }, forceRejectNext() {},
    emitNote(e) { for (const cb of subs.note) cb({ ok: true, score: 0.9, threshold: 0.1, reason: 'ok', repeat: false, typed: false, camera: links.linked, trace: [], ...e }); },
    emitGesture(g, e = {}) { for (const cb of subs.gesture) cb({ gesture: g, meaning: null, votes: [g, g, g], typed: false, camera: links.linked, trace: [], ...e }); },
  };
  let chain = Promise.resolve(), current = null, stopGen = 0;
  const audio = {
    get busy() { return !!current; },
    init: () => simSleep(0.1),
    say(id, o = {}) {
      const text = o.text || lines.lines[id]?.text || id;
      const g2 = stopGen;
      const p = chain.then(async () => {
        if (g2 !== stopGen) return;
        current = id;
        sim.says.push({ id, text, t: +sim.t.toFixed(2) });
        let left = L.readingTime(text) + LY.TIMING.SUB_GAP;
        while (left > 0 && g2 === stopGen) { await simSleep(0.1); left -= 0.1; }
        if (current === id) current = null;
      });
      chain = p;
      return p;
    },
    stopVoice() { stopGen += 1; current = null; },
    beep() {}, caption() {}, sfx() {}, loop() { return { stop() {}, setVolume() {}, setPosition() {} }; }, knocking() {}, footstep() {}, setAmbience() {},
  };
  const ui = {
    startScreen: () => simSleep(0.2), subtitle() {}, clearSubtitle() {}, tag() {}, hint() {}, hintOnce() {}, logLine() {},
    inset: { pulseBox() {}, showCrop() {} }, processing() {}, closeUp() {},
    console: { open: false, toggle() {}, detail() {}, row: (r) => { sim.rows.push(r); }, status() {} },
    fade: (b, ms) => simSleep((ms || 0) / 1000), endCard() { return simSleep(0.5); }, prompt: () => Promise.resolve(null),
  };
  const api = { async health() { return { ok: true, ocr: true, jev: true, v47: true, version: 'v5' }; } };   // no agent turns: offline rules
  const director = createDirector({ world, player, audio, webcam: { start: () => simSleep(0.3).then(() => true), stop() {} }, links, detector, ui, api, lines, records: {},
    options: { params: new URLSearchParams(query), fast: 1, keyTarget: null } });
  Object.assign(sim, { director, detector, audio, links, player });
  sim.step = async (dt = 0.1) => {
    sim.t += dt;
    const due = sim.sleepers.filter((s) => s.at <= sim.t + 1e-9);
    sim.sleepers = sim.sleepers.filter((s) => s.at > sim.t + 1e-9);
    for (const s of due) s.r();
    links.update(dt);
    director.update(dt);
    await new Promise((r) => setImmediate(r));
  };
  sim.run = async (sec) => { const end = sim.t + sec; while (sim.t < end - 1e-9) await sim.step(); };
  sim.waitFor = async (pred, sec, label) => {
    const end = sim.t + sec;
    while (!pred()) { if (sim.t >= end) throw new Error(`timeout waiting for ${label} (t ${sim.t.toFixed(1)})`); await sim.step(); }
  };
  sim.idle = (sec = 60) => sim.waitFor(() => !director.debug.busy && !audio.busy, sec, 'idle');
  // the director's own record of an accepted note: one 'note' row (meta.kind 'note') per turn
  sim.turns = (text) => sim.rows.filter((r) => r.meta && r.meta.kind === 'note' && r.meta.text === text).length;
  sim.gestures = () => sim.rows.filter((r) => r.src === 'V4.7' && r.step === 'gesture').length;
  director.start();
  await sim.waitFor(() => director.state === 'FREE', 20, 'FREE');
  const p = LY.CAMERAS.CAM2 && [-1, 10.4];
  player.position = { x: p[0], y: 0, z: p[1] };
  const c = LY.CAMERAS.CAM2.position; player.yaw = LY.yawTowards(p[0], p[1], c[0], c[2]);
  await sim.waitFor(() => links.linked, 5, 'link');
  await sim.idle();
  return sim;
}

async function directorTests(createDirector) {
  const out = [];
  const t = async (name, fn) => {
    try { await fn(); out.push(`PASS ${name}`); } catch (e) { out.push(`FAIL ${name}: ${(e && e.message) || e}`); }
  };

  // 4 reads of one KEMI showing while Dave is still talking. The real detector flags reads 2-4
  // `repeat: true, held: false` when the latch drops on sway.
  await t('one showing, 4 reads while Dave speaks -> one turn', async () => {
    const sim = await createSim(createDirector);
    sim.detector.emitNote({ text: 'what time is it', showing: 1 });   // Dave is answering this one...
    await sim.run(0.5);
    assert.ok(sim.audio.busy || sim.director.debug.busy, 'Dave busy');
    const at = [0, 3, 7, 9];
    for (let i = 0; i < at.length; i++) {
      if (i) await sim.run(at[i] - at[i - 1]);
      sim.detector.emitNote({ text: i === 2 ? 'KEMl' : 'KEMI', showing: 2, repeat: i > 0, held: false });   // read 3: an OCR slip
    }
    await sim.run(1); await sim.idle(120);
    assert.equal(sim.turns('KEMI') + sim.turns('KEMl'), 1, `KEMI turns: ${sim.turns('KEMI')}+${sim.turns('KEMl')}`);
    assert.equal(sim.detector.paused, 0, 'detector pause balance');
  });

  await t('lowered, the same note again after Dave answered -> second turn', async () => {
    const sim = await createSim(createDirector);
    sim.detector.emitNote({ text: 'KEMI', showing: 5 });
    await sim.run(1); await sim.idle(120);
    sim.detector.emitNote({ text: 'KEMI', showing: 5, repeat: true, held: true });   // still up: nothing new
    await sim.run(1); await sim.idle(120);
    assert.equal(sim.turns('KEMI'), 1, 'held -> still one turn');
    sim.detector.emitNote({ text: 'KEMI', showing: 6, repeat: true, held: false });  // lowered and raised again
    await sim.run(1); await sim.idle(120);
    assert.equal(sim.turns('KEMI'), 2, `shown again -> new message (${sim.turns('KEMI')})`);
  });

  await t('changed text in the same showing -> new turn', async () => {
    const sim = await createSim(createDirector);
    sim.detector.emitNote({ text: 'what time is it', showing: 1 });
    await sim.run(0.5);
    sim.detector.emitNote({ text: 'KEMI', showing: 7 });
    await sim.run(2);
    sim.detector.emitNote({ text: 'KEMI ADEYEMI', showing: 7, held: true });   // wrote more on the same paper (queued)
    await sim.run(1); await sim.idle(120);
    assert.equal(sim.turns('KEMI'), 1, 'KEMI once');
    assert.equal(sim.turns('KEMI ADEYEMI'), 1, 'the longer text is a new message');
  });

  await t('a typed note twice is still two messages', async () => {
    const sim = await createSim(createDirector);
    sim.director.debug.note('KEMI', { direct: true });
    await sim.run(1); await sim.idle(120);
    sim.director.debug.note('KEMI', { direct: true });
    await sim.run(1); await sim.idle(120);
    assert.equal(sim.turns('KEMI'), 2);
  });

  await t('same sign held in one showing while Dave speaks -> one gesture', async () => {
    const sim = await createSim(createDirector);
    sim.detector.emitNote({ text: 'what time is it', showing: 1 });
    await sim.run(0.5);
    // the 4 sightings come 0.6 s apart to stay inside his line
    for (let i = 0; i < 4; i++) { sim.detector.emitGesture('thumbs_up', { meaning: 'yes', showing: 3, repeat: i > 0 }); await sim.run(0.6); }
    await sim.run(1); await sim.idle(120);
    assert.equal(sim.gestures(), 1, `handled gestures: ${sim.gestures()}`);
    sim.detector.emitGesture('thumbs_up', { meaning: 'yes', showing: 4 });   // a new showing: handled again
    await sim.run(1); await sim.idle(120);
    assert.equal(sim.gestures(), 2, 'new showing -> handled');
  });

  await t('unreadable reads of one showing do not pile up', async () => {
    const sim = await createSim(createDirector);
    sim.detector.emitNote({ text: 'what time is it', showing: 1 });
    await sim.run(0.5);
    for (let i = 0; i < 3; i++) { sim.detector.emitNote({ ok: false, text: '', reason: 'too_small', advice: 'closer', showing: 8 }); await sim.run(1); }
    await sim.run(1); await sim.idle(120);
    const rej = sim.rows.filter((r) => r.src === 'JEV' && r.step === 'reject').length;
    assert.equal(rej, 1, `rejects handled: ${rej}`);
  });

  // OCR slips of one held paper merge; one-character corrections do not.
  for (const [a, b] of [['KEMI', 'KEMT'], ['OPEN\nCLEAN-\nERS', 'OPEN\nCLEAN-\nER'], ['BRIDGET', 'BRIDGE']]) {
    await t(`slip ${JSON.stringify(a)} / ${JSON.stringify(b)} in one showing -> one turn (queued, and after Dave answered)`, async () => {
      const sim = await createSim(createDirector);
      sim.detector.emitNote({ text: 'what time is it', showing: 1 });
      await sim.run(0.5);
      sim.detector.emitNote({ text: a, showing: 9 });
      await sim.run(2);
      sim.detector.emitNote({ text: b, showing: 9, held: true });   // queued while Dave speaks
      await sim.run(1); await sim.idle(120);
      sim.detector.emitNote({ text: b, showing: 9, held: true });   // after he answered
      sim.detector.emitNote({ text: a, showing: 9, held: true });
      await sim.run(1); await sim.idle(120);
      assert.equal(sim.turns(a) + sim.turns(b), 1, `turns ${sim.turns(a)}+${sim.turns(b)}`);
    });
  }
  for (const [a, b] of [['H7K 4MP', 'H7K 4MR'], ['H7K-4MX', 'H7K-4MR'], ['WHO ARE YOU', 'HOW ARE YOU']]) {
    await t(`correction ${a} -> ${b}, new showing while Dave answers -> two turns`, async () => {
      const sim = await createSim(createDirector);
      sim.detector.emitNote({ text: a, showing: 11 });
      await sim.run(2);
      sim.detector.emitNote({ text: b, showing: 12 });
      await sim.run(1); await sim.idle(120);
      assert.equal(sim.turns(a), 1, `${a}: ${sim.turns(a)}`);
      assert.equal(sim.turns(b), 1, `${b}: ${sim.turns(b)}`);
    });
  }
  await t('correction H7K 4MP -> H7K 4MR on a tablet still up, after Dave answered -> two turns', async () => {
    const sim = await createSim(createDirector);
    sim.detector.emitNote({ text: 'H7K 4MP', showing: 13 });
    await sim.run(1); await sim.idle(120);
    sim.detector.emitNote({ text: 'H7K 4MR', showing: 13, held: true });
    await sim.run(1); await sim.idle(120);
    assert.equal(sim.turns('H7K 4MR'), 1, `H7K 4MR: ${sim.turns('H7K 4MR')}`);
  });
  // Replay 120121 ("CALL MY WIFE" shown once): a wave (GEST-HELLO), two unreadable (too_small)
  // events of the paper held far away (READ-CLOSER), then 3 ok reads a few seconds apart while Dave is still talking.
  // Whatever showing ids the detector put on the reads (one held showing, or a new one per read when the paper
  // detector lost the swaying paper), one turn.
  for (const [label, shows] of [['one showing', [21, 21, 21]], ['a new showing per read', [22, 23, 24]], ['reject showing, then new', [21, 22, 22]]]) {
    await t(`replay 120121: 2 too_small events, then CALL MY WIFE read 3x while Dave speaks (${label}) -> one turn`, async () => {
      const sim = await createSim(createDirector);
      const text = 'CALL MY\nWIFE';
      sim.detector.emitNote({ text: 'what time is it', showing: 19 });   // keeps Dave talking through the 3 reads
      sim.detector.emitGesture('none', { meaning: 'hello', sign: 'wave', showing: 20 });
      await sim.run(2);
      sim.detector.emitNote({ ok: false, text: '', reason: 'too_small', advice: 'closer', plausible: false, showing: 21 });
      await sim.run(2);
      sim.detector.emitNote({ ok: false, text: '', reason: 'too_small', advice: 'closer', plausible: false, showing: 21, held: true });
      const at = [5, 7, 9];   // subtitles run at 24 cps, so the 3 reads come close together to land while he talks
      await sim.run(at[0] - 4);
      for (let i = 0; i < at.length; i++) {
        if (i) await sim.run(at[i] - at[i - 1]);
        assert.ok(i === 0 || sim.audio.busy || sim.director.debug.busy, `Dave still busy at read ${i + 1}`);
        sim.detector.emitNote({ text, showing: shows[i], held: i > 0 && shows[i] === shows[i - 1], repeat: i > 0 });
      }
      await sim.run(1); await sim.idle(120);
      assert.equal(sim.turns(text), 1, `turns: ${sim.turns(text)}`);
    });
  }
  await t('the exact note again in a new showing before Dave answered -> ignored', async () => {
    const sim = await createSim(createDirector);
    sim.detector.emitNote({ text: 'KEMI', showing: 14 });
    await sim.run(2);
    sim.detector.emitNote({ text: 'KEMI', showing: 15, repeat: true });
    await sim.run(1); await sim.idle(120);
    assert.equal(sim.turns('KEMI'), 1, `KEMI: ${sim.turns('KEMI')}`);
  });
  return out;
}

/* =============================================================== sameNote table */
async function matchTests() {
  const { sameNote } = await import('../../detector.js');
  const same = [['KEMI', 'kemi'], ['KEMI', 'KEMl'], ['KEMI', 'KEMT'], ['KEMI', 'KEM'], ['OPEN\nCLEAN-\nERS', 'OPEN\nCLEAN-\nER'],
    ['BRIDGET', 'BRIDGE'], ['STAIRS', 'STAIR'], ['H7K-4MR', 'h7k 4mr'], ['H7K 4MR', 'H 7 K 4 M R'], ['KEMI 2231', 'KEMl 2231'], ['Where are you?', 'where are you']];
  const diff = [['H7K 4MP', 'H7K 4MR'], ['H7K-4MX', 'H7K-4MR'], ['H7K\n4MX', 'H7K\n4MB'], ['WHO ARE YOU', 'HOW ARE YOU'], ['STOP', 'SHOP'],
    ['WHERE', 'THERE'], ['OPEN 734', 'OPEN 743'], ['Open\n15', 'Open'], ['KEMI', 'KEMI ADEYEMI'], ['NO', 'NOT'], ['YES', 'NO']];
  const bad = [...same.filter(([a, b]) => !sameNote(a, b)).map((p) => `${JSON.stringify(p)} should match`),
    ...diff.filter(([a, b]) => sameNote(a, b)).map((p) => `${JSON.stringify(p)} should differ`)];
  return [bad.length ? `FAIL sameNote table: ${bad.join('; ')}` : `PASS sameNote table (${same.length} same, ${diff.length} different)`];
}

/* =============================================================== B. detector on a virtual clock */
// Virtual time: performance.now, setTimeout and setInterval run on `vt`; the fake webcam / presence / reader
// follow a script of what is in front of the camera.
const replays = [];   // detector event lists of the 120121 replay (fed to the director in replayTests)
async function detectorTests() {
  const out = [];
  const real = { now: performance.now.bind(performance), setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  let vt = 1000;
  const timers = new Map(); let tid = 0;
  const install = () => {
    performance.now = () => vt * 1000;
    globalThis.setTimeout = (fn, ms) => { const id = ++tid; timers.set(id, { at: vt + (ms || 0) / 1000, fn }); return id; };
    globalThis.clearTimeout = (id) => { timers.delete(id); };
    globalThis.setInterval = (fn, ms) => { const id = ++tid; timers.set(id, { at: vt + ms / 1000, fn, every: ms / 1000 }); return id; };
    globalThis.clearInterval = (id) => { timers.delete(id); };
  };
  const restore = () => { performance.now = real.now; Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, setInterval: real.setInterval, clearInterval: real.clearInterval }); };
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
  const advance = async (sec) => {
    const end = vt + sec;
    while (vt < end - 1e-9) {
      vt = +(vt + 0.05).toFixed(3);
      for (const [id, tm] of [...timers]) {
        if (tm.at > vt + 1e-9 || !timers.has(id)) continue;
        if (tm.every) tm.at += tm.every; else timers.delete(id);
        tm.fn();
      }
      await flush();
    }
  };

  install();
  try {
    const { createDetector } = await import(`../../detector.js?v=${Date.now()}`);
    const t = async (name, fn) => {
      try { await fn(); out.push(`PASS ${name}`); } catch (e) { out.push(`FAIL ${name}: ${(e && e.stack) || e}`); }
    };
    // scene: what is up. `paper` = text on it (null = nothing), `sway`: the picture keeps changing by 6% per
    // second (a hand-held paper; the latch can drop on that), `gesture`.
    const mk = () => {
      // reads: the reader's answers per call (cycled: an OCR flicker); stuck: after the paper was lowered the
      // picture still differs from the (stale) baseline (raised stays on); noBaseline: no empty frame at all.
      // far: the paper is held far away (a small block; the paper detector misses it; the reader says too_small).
      // drift: a hand-held paper wanders across the picture (the block moves 6 px every 0.5 s) and the paper
      // detector loses it for 0.6 s of every 2 s.
      const scene = { paper: null, gesture: null, sway: false, reads: null, stuck: false, noBaseline: false, far: false, drift: false };
      let away = 0, big = false, steady = 0, raisedSince = 0, wasUp = false, nRead = 0, nAlt = 0, nSeq = 0;
      const crops = [];   // WHAT I SEE crops shown (coaching)
      const noteBodies = [];
      const up = () => !!(scene.paper || scene.gesture);
      const webcam = {
        status: 'on', active: true,
        motion() {
          const r = up();
          if (r) wasUp = true;
          if (scene.sway && r) away = Math.min(1, away + 0.06 * 0.1);
          const ready = r && vt - raisedSince >= 0.3;
          const raised = !scene.noBaseline && (r || (scene.stuck && wasUp));
          const seesPaper = !!scene.paper && !scene.far && !(scene.drift && vt % 2 < 0.6);
          const o = { level: raised ? 0.3 : 0, still: ready ? 1 : 0, steady: ready ? 1 : 0, raised, raisedFor: 0, diff: 0, big, ready, fallback: false, baseline: !scene.noBaseline, away, paper: seesPaper, paperFrac: seesPaper ? 0.4 : 0 };
          big = false;
          return o;
        },
        rearmMotion() { big = false; },
        markRef() { away = 0; },
        frame: () => {   // a 64x36 grey thumbnail: the paper is a bright block (36% of the picture), a hand a grey one
          const g = new Uint8Array(64 * 36).fill(60);
          const dx = scene.drift ? [0, 6, 12, 6][Math.floor(vt / 0.5) % 4] - 6 : 0;
          const [y0, y1, x0, x1] = scene.far ? [20, 24, 28, 36] : [8, 30, 13 + dx, 51 + dx];
          if (scene.paper || scene.gesture) for (let y = y0; y < y1; y++) for (let x = Math.max(0, x0); x < Math.min(64, x1); x++) g[y * 64 + x] = scene.paper ? 220 : 120;
          return g;
        },
        holdBox: () => ({ x: 0, y: 0, w: 10, h: 10 }),
        capture: async () => ({ dataUrl: 'data:,', w: 1280, h: 720 }),
      };
      const set = (s) => { const was = up(); if (s.seq) nSeq = 0; Object.assign(scene, s); if (up() && !was) raisedSince = vt; if (up() !== was) big = true; };
      const later = (sec, v) => new Promise((r) => setTimeout(() => r(v), sec * 1000));
      const api = {
        presence: () => later(0.3, { label: scene.paper ? 'note' : scene.gesture ? 'gesture' : 'nothing', ms: 300 }),
        note: (body) => {
          noteBodies.push(body);
          if (scene.drawRes) return later(1.2, { ok: false, text: scene.paper, reason: 'low_score', score: 0.01, threshold: 0.1, plausible: false, crop: { x: 70, y: 90, w: 1000, h: 600 }, ...scene.drawRes });
          // seq: the reader's answers in order, the last one repeats; null = an unreadable frame
          const text = scene.seq ? scene.seq[Math.min(nSeq++, scene.seq.length - 1)] : scene.reads ? scene.reads[nRead++ % scene.reads.length] : scene.paper;
          if (scene.paper && text === null) return later(1.2, { ok: false, text: '', reason: 'low_score', score: 0, threshold: 0.1, plausible: false, advice: 'closer', crop: { x: 70, y: 90, w: 1000, h: 600 }, crop_image: 'data:,' });
          if (scene.paper && scene.far) return later(0.3, { ok: false, text: '', reason: 'too_small', advice: 'closer', plausible: false, crop: { x: 522, y: 531, w: 290, h: 124 } });
          const alt = scene.alts ? scene.alts[nAlt++] : null;   // note_alt: the read-time Jev look, per read
          return later(1.2, scene.paper ?{ ok: true, text, score: 0.9, threshold: 0.1, reason: 'ok', crop: { x: 70, y: 90, w: 1000, h: 600 }, ...(alt ? { alt } : {}) } : { ok: false, text: '', reason: 'empty' });
        },
        gesture: () => later(1.4, { gesture: scene.gesture || 'none', meaning: scene.gesture === 'thumbs_up' ? 'yes' : null, votes: [] }),
      };
      const det = createDetector({ webcam, api, ui: { inset: { brackets() {}, tick() {}, freeze() {}, scan() {}, showCrop() { crops.push(vt); }, pulseBox() {} } } });
      const notes = [], gests = [];
      det.onNote((e) => notes.push({ ...e, at: vt }));
      det.onGesture((e) => gests.push({ ...e, at: vt }));
      det.enable('CAM7', 'night');
      return { det, set, notes, gests, scene, noteBodies, crops };
    };

    await t('detector: KEMI held 12 s with sway -> one note event', async () => {
      const d = mk();
      d.set({ paper: 'KEMI', sway: true });
      await advance(12);
      const ok = d.notes.filter((n) => n.ok);
      assert.equal(ok.length, 1, `note events: ${d.notes.map((n) => `${n.text}@${n.at.toFixed(1)} rep=${n.repeat} held=${n.held} showing=${n.showing}`).join(', ')}`);
      assert.ok(Number.isFinite(ok[0].showing), 'showing id on the event');
      d.det.disable();
    });

    await t('detector: tablet held still (HELD_REREAD) -> one event; changed text -> a new one, same showing', async () => {
      const d = mk();
      d.set({ paper: 'KEMI' });
      await advance(14);
      assert.equal(d.notes.length, 1, `events: ${d.notes.map((n) => n.text).join(', ')}`);
      d.set({ paper: 'KEMI 2231' });   // wrote more without lowering it (re-read, then one confirming read)
      await advance(10);
      assert.equal(d.notes.length, 2, `events: ${d.notes.map((n) => n.text).join(', ')}`);
      assert.equal(d.notes[1].text, 'KEMI 2231');
      assert.equal(d.notes[1].showing, d.notes[0].showing, 'same showing');
      assert.equal(d.notes[1].held, true, 'held');
      d.det.disable();
    });

    await t('detector: note_alt rides on its own read only (an old alt never reaches a later read of the same text)', async () => {
      const d = mk();
      const a = { code: 'H7K-4MR', score: 0.9, kind: 'panel', seen: 'H7K4MB' };
      d.set({ paper: 'H7K-4MB', alts: [a] });
      await advance(4);
      d.set({ paper: null });
      await advance(2);
      d.set({ paper: 'H7K-4MB' });
      await advance(4);
      assert.equal(d.notes.length, 2, `events: ${d.notes.map((n) => n.text).join(', ')}`);
      assert.deepEqual(d.notes[0].note_alt, a, 'first read carries its alt');
      assert.equal(d.notes[1].note_alt, null, 'second read had none: none sent');
      d.det.disable();
    });

    await t('detector: a drawing (junk OCR, rejected by Jev) -> one event with the symbol, draw context sent', async () => {
      const d = mk();
      d.det.setDrawContext(() => ({ set: 'lobby', spot: 'lobby', why: 'near' }));
      d.set({ paper: '▲', drawRes: { drawing: 'symbol', symbol: { set: 'lobby', final: 'triangle', pick: 'triangle', verify: 'yes', seen: 'a triangle' } } });
      await advance(12);
      assert.equal(d.notes.length, 1, `events: ${d.notes.map((n) => `${n.text} ok=${n.ok} drawing=${n.drawing}`).join(', ')}`);
      assert.equal(d.notes[0].drawing, 'symbol'); assert.equal(d.notes[0].symbol.final, 'triangle');
      assert.deepEqual(d.noteBodies[0].draw, { set: 'lobby', spot: 'lobby', why: 'near' });
      d.set({ paper: null, drawRes: null });
      await advance(2);
      d.set({ paper: '▲', drawRes: { drawing: 'symbol', symbol: { set: 'lobby', final: 'wrench', pick: 'wrench', verify: 'yes', seen: null } } });
      await advance(6);
      assert.equal(d.notes.length, 2, 'a new showing, a new drawing');
      assert.equal(d.notes[1].symbol.final, 'wrench');
      d.det.setDrawContext(null);
      d.set({ paper: null, drawRes: null });
      await advance(2);
      d.set({ paper: 'KEMI' });
      await advance(4);
      assert.equal(d.noteBodies.at(-1).draw, null, 'no context: no draw sent');
      assert.ok(d.notes.at(-1).ok && !d.notes.at(-1).drawing, 'a written note is still a note');
      d.det.disable();
    });

    await t('detector: lowered 2 s, same note again -> new event, new showing', async () => {
      const d = mk();
      d.set({ paper: 'KEMI' });
      await advance(4);
      d.set({ paper: null });
      await advance(2);
      d.set({ paper: 'KEMI' });
      await advance(4);
      assert.equal(d.notes.length, 2, `events: ${d.notes.map((n) => `${n.text} showing=${n.showing}`).join(', ')}`);
      assert.notEqual(d.notes[1].showing, d.notes[0].showing, 'new showing');
      assert.ok(!d.notes[1].held, 'not held');
      d.det.disable();
    });

    await t('detector: dipped for 0.5 s (< SHOWING_GAP) -> same showing, no new event', async () => {
      const d = mk();
      d.set({ paper: 'KEMI' });
      await advance(4);
      d.set({ paper: null });
      await advance(0.5);
      d.set({ paper: 'KEMI' });
      await advance(6);
      assert.equal(d.notes.length, 1, `events: ${d.notes.map((n) => `${n.text} showing=${n.showing}`).join(', ')}`);
      d.det.disable();
    });

    await t('detector: lowered while paused (Dave talking) -> new showing', async () => {
      const d = mk();
      d.set({ paper: 'KEMI' });
      await advance(3);
      d.det.pause();
      await advance(1);
      d.set({ paper: null });
      await advance(2);
      d.set({ paper: 'KEMI' });
      await advance(2);
      d.det.resume();
      await advance(4);
      assert.equal(d.notes.length, 2, `events: ${d.notes.map((n) => `${n.text} showing=${n.showing}`).join(', ')}`);
      assert.notEqual(d.notes[1].showing, d.notes[0].showing, 'new showing');
      d.det.disable();
    });

    const evs0 = (d) => d.notes.map((n) => `${JSON.stringify(n.text)}@${n.at.toFixed(1)} showing=${n.showing}`).join(', ');
    // "58" (a cut read of 158) is taken, then "158" is read right but its confirming frame is unreadable: the
    // candidate must not stay marked "read" for the rest of the showing, so "158" is still sent.
    await t('detector: changed text, unreadable confirming frame, then the same text -> a new event', async () => {
      const d = mk();
      d.set({ paper: 'x', sway: true, seq: ['58'] });
      await advance(4);
      assert.equal(d.notes.length, 1, evs0(d));
      d.set({ seq: ['158', null, '158'] });
      await advance(12);
      assert.deepEqual(d.notes.map((n) => n.text), ['58', '158'], evs0(d));
      assert.equal(d.notes[1].showing, d.notes[0].showing, 'same showing');
      d.det.disable();
    });
    // a clean "371" after an unconfirmed "December 11 ... 371" is not swallowed as "a part of" it
    await t('detector: a reading is only "part of" an earlier one that was sent', async () => {
      const d = mk();
      d.set({ paper: 'x', sway: true, seq: ['KEMI'] });
      await advance(4);
      d.set({ seq: ['December 11 at 11:51 371', '371', '371'] });
      await advance(12);
      assert.deepEqual(d.notes.map((n) => n.text), ['KEMI', '371'], evs0(d));
      d.det.disable();
    });
    await t('detector: a read paper still up that stops reading is coached once (not silent)', async () => {
      const d = mk();
      d.set({ paper: 'x', sway: true, seq: ['KEMI', null] });
      await advance(14);
      assert.equal(d.notes.length, 1, evs0(d));
      assert.equal(d.crops.length, 1, `crops shown at ${d.crops}`);
      d.det.disable();
    });

    await t('detector: thumbs held 12 s -> repeats carry one showing id', async () => {
      const d = mk();
      d.set({ gesture: 'thumbs_up', sway: true });
      await advance(12);
      assert.ok(d.gests.length >= 1, 'a gesture');
      assert.ok(d.gests.every((g) => g.showing === d.gests[0].showing), `showings: ${d.gests.map((g) => g.showing)}`);
      assert.ok(d.gests.slice(1).every((g) => g.repeat), `repeats: ${d.gests.map((g) => g.repeat)}`);
      d.det.disable();
    });

    const evs = (d) => d.notes.map((n) => `${JSON.stringify(n.text)}@${n.at.toFixed(1)} showing=${n.showing} held=${n.held}`).join(', ');
    for (const reads of [['KEMI', 'KEMT'], ['OPEN\nCLEAN-\nERS', 'OPEN\nCLEAN-\nER'], ['H7K\n4MX', 'H7K\n4MB'], ['Open\n15', 'Open'], ['KEMI', 'KEMI', 'KEMT', 'H7K 4MX', 'KEMI']]) {
      await t(`detector: reader flickers ${JSON.stringify(reads)} on one held paper (12 s, sway) -> one event`, async () => {
        const d = mk();
        d.set({ paper: 'x', reads, sway: true });
        await advance(12);
        assert.equal(d.notes.length, 1, evs(d));
        d.det.disable();
      });
    }
    for (const [a, b] of [['H7K 4MP', 'H7K 4MR'], ['WHO ARE YOU', 'HOW ARE YOU'], ['KEMI', 'KEMI 2231']]) {
      await t(`detector: ${a} swapped for ${b} without lowering it -> a second event, same showing`, async () => {
        const d = mk();
        d.set({ paper: a });
        await advance(5);
        d.set({ paper: b });
        await advance(9);
        assert.equal(d.notes.length, 2, evs(d));
        assert.equal(d.notes[1].text, b);
        assert.equal(d.notes[1].showing, d.notes[0].showing, 'same showing');
        assert.equal(d.notes[1].held, true, 'held');
        d.det.disable();
      });
    }
    // Replay 120121: paper held far away (too_small reads), then brought close and held ~10 s while Dave
    // talks (not paused). The events go to replays (fed to the real director below).
    for (const how of ['sway', 'drift']) {
      await t(`detector: replay 120121, far (too_small) then close and held 10 s (${how}) -> one readable event per showing`, async () => {
        const d = mk();
        const t0 = vt;
        d.set({ paper: 'CALL MY\nWIFE', far: true, sway: true });
        await advance(2.5);
        d.set({ far: false, [how]: true });
        await advance(10.5);
        const ok = d.notes.filter((n) => n.ok);
        replays.push({ how, events: d.notes.map((n) => ({ ...n, at: n.at - t0 })) });
        assert.ok(ok.length >= 1, evs(d));
        for (const n of ok.slice(1)) assert.notEqual(n.showing, ok[0].showing, `a second event in one showing: ${evs(d)}`);
        if (how === 'sway') assert.equal(ok.length, 1, evs(d));
        d.det.disable();
      });
    }
    for (const mode of ['stuck', 'noBaseline']) {
      await t(`detector: ${mode === 'stuck' ? 'stale baseline (raised stays on)' : 'no baseline'}, lowered 5 s during Dave's turn and raised again before he ends -> new showing, new event`, async () => {
        const d = mk();
        d.set({ [mode]: true, paper: 'KEMI' });
        await advance(3);
        assert.equal(d.notes.length, 1, evs(d));
        d.det.pause();
        await advance(1);
        d.set({ paper: null });
        await advance(5);
        d.set({ paper: 'KEMI' });
        await advance(2);
        d.det.resume();
        await advance(5);
        assert.equal(d.notes.length, 2, evs(d));
        assert.notEqual(d.notes[1].showing, d.notes[0].showing, 'new showing');
        d.det.disable();
      });
      await t(`detector: ${mode}, held 14 s (paused 8 s of it) -> one event`, async () => {
        const d = mk();
        d.set({ [mode]: true, paper: 'KEMI', sway: true });
        await advance(3);
        d.det.pause();
        await advance(8);
        d.det.resume();
        await advance(3);
        assert.equal(d.notes.length, 1, evs(d));
        d.det.disable();
      });
    }
  } finally { restore(); }
  return out;
}

/* =============================================================== C. detector events -> real director */
// The 120121 replay end to end: the events the real detector emitted above, at their times, into the real director
// (Dave busy with GEST-HELLO first). One CALL MY WIFE turn.
async function replayTests(createDirector) {
  const out = [];
  for (const { how, events } of replays) {
    const name = `director: replay 120121 detector events (${how}) -> one turn`;
    try {
      const sim = await createSim(createDirector);
      sim.detector.emitNote({ text: 'what time is it', showing: 899 });   // Dave talking through the reads
      sim.detector.emitGesture('none', { meaning: 'hello', sign: 'wave', showing: 900 });
      await sim.run(2);
      let at = 0;
      for (const e of events) {
        await sim.run(Math.max(0, e.at - at)); at = e.at;
        sim.detector.emitNote({ ...e, showing: e.showing + 1000 });
      }
      await sim.run(1); await sim.idle(120);
      const n = sim.turns('CALL MY\nWIFE');
      assert.equal(n, 1, `turns ${n}; events ${events.map((e) => `${e.ok ? 'ok' : e.reason}@${e.at.toFixed(1)} s${e.showing}`).join(', ')}`);
      out.push(`PASS ${name} (${events.map((e) => `${e.ok ? 'ok' : e.reason}@${e.at.toFixed(1)}s/showing${e.showing}`).join(', ')})`);
    } catch (e) { out.push(`FAIL ${name}: ${(e && e.message) || e}`); }
  }
  return out;
}

/* =============================================================== runner */
const { createDirector } = await import('../../director.js');
const want = process.argv[2] || 'all';
const res = [];
if (want === 'all' || want === 'match') res.push(...await matchTests());
if (want === 'all' || want === 'director') res.push(...await directorTests(createDirector));
if (want === 'all' || want === 'detector') res.push(...await detectorTests());
if (want === 'all' || want === 'detector') res.push(...await replayTests(createDirector));
for (const r of res) console.log(r);
const failed = res.filter((r) => r.startsWith('FAIL')).length;
console.log(failed ? `${failed} of ${res.length} intake tests failed` : `all ${res.length} intake tests passed`);
process.exit(failed ? 1 : 0);
