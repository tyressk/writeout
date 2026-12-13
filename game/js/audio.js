// audio.js: subtitle-first. Every line is a subtitle; for a line from a camera a faint positional
// PA beep plays from the speaking camera, so you can follow the sound to it. A recorded
// game/audio/guard/<ID>.wav is played instead of the beep only if the id is listed
// in game/audio/guard/manifest.json (optional, absent = no voice; ?novoice=1 ignores it). Nothing
// probes for missing wavs, so no 404s / console errors when there is no voice.
//
//   sources ─┬─ spatial(air LP → HRTF panner) ─→ voiceBus / sfxBus / ambBus ─→ master ─→ limiter ─→ out
//            └─ reverb send (distance-scaled) ─→ level convolver (generated garage IR) ─→ master
//
// ARCHITECTURE.md "Audio": every camera line starts with TIMING.BEEP_COUNT intercom squelches (paBeep) at
// TIMING.BEEP_DB from the speaking camera, then the subtitle; `speakingCam` tells speaker.js which
// camera to point at; say() also takes template text ({text, speaker}); more sfx/loops in sfx_v6.js.
//
// The listener follows the camera through a THREE.AudioListener (updated every rendered frame).
// Game-flow calls (say, sfx, beep, caption, knocking) never reject; with no WebAudio at all the
// subtitles, captions and timings still work.

import * as THREE from 'three';
import { LEVELS, TIMING } from './layout.js';
import { playSfx, loopSfx, createReverb, softClipCurve, SFX_NAMES, hasSfx } from './sfx.js';

const VOICE_BASE = 'audio/guard/';
const MANIFEST_URL = VOICE_BASE + 'manifest.json';
const LINES_URL = 'data/lines.json';

// Distance behaviour per kind of source. Inverse: g = ref / (ref + roll * (d - ref)).
//   beep  @ 25 m: 4 / (4 + 0.25 * 21) = 0.43 (-7 dB): a gentle rolloff, so the beep stays easy to
//         locate across the level.
//   voice @ 25 m: 2 / (2 + 23) = 0.08 (-22 dB), for recorded lines.
//   knock (exponential, (d/ref)^-roll) plus a hard gate in knocking(): only audible near the
//         stairwell door (full within KNOCK_AUDIBLE, gone by 1.8x that).
export const PANNERS = {
  beep:  { distanceModel: 'inverse', refDistance: 4, rolloffFactor: 0.25, maxDistance: 200 },
  voice: { distanceModel: 'inverse', refDistance: 2, rolloffFactor: 1, maxDistance: 100 },
  sfx:   { distanceModel: 'inverse', refDistance: 2, rolloffFactor: 1.1, maxDistance: 100 },
  far:   { distanceModel: 'inverse', refDistance: 4, rolloffFactor: 0.7, maxDistance: 200 },
  knock: { distanceModel: 'exponential', refDistance: 2, rolloffFactor: 1.35, maxDistance: 100 },
  amb:   { distanceModel: 'inverse', refDistance: 3, rolloffFactor: 1, maxDistance: 100 },
};
export const SFX_PANNER = {
  paBeep: 'beep', knock3: 'knock', knockFast: 'knock',
  gateMotor: 'far', shutterSlam: 'far', shutterRoll: 'far', doorSlam: 'far', doorBang: 'far',
  traffic: 'far', rain: 'far', distantClank: 'far', runFootsteps: 'sfx', breath: 'sfx',
  drip: 'amb', plantHum: 'amb', plantRoomHum: 'amb',
  // sfx_v6.js
  breakerClunk: 'far', liftDing: 'far', liftDoors: 'sfx', keyJingle: 'sfx', keyTurn: 'sfx', paperSlide: 'sfx',
  fireAlarm: 'far', liftHum: 'amb',
};

// Base gain per effect so callers can use volume=1 (the player's own feet sit under everything).
const SFX_GAIN = { footstep: 0.26, breath: 0.8, relayClick: 0.7, staticBurst: 0.6, deskClick: 0.6, liftHum: 0.7 };

const AMB_DUCK = 0.6;           // ambience under a recorded voice line (a beep does not duck)
const PA_LEAD = 0.18;           // recorded line: PA click before the words
const PA_TAIL = 0.2;
const LOAD_WAIT = 1.5;          // s: a recorded clip slower than this plays as subtitle + beep
const CLIP_PEAK = 0.8;          // recorded clips are peak-normalised so every line sits at one level
const CALL_SPACING = 0.6;       // s of silence between the pip groups of beep(cam, {count})
const KNOCK_FADE = 1.8;         // knocking fades out between KNOCK_AUDIBLE and this x KNOCK_AUDIBLE
// Line beep level. TIMING.BEEP_DB is the peak level (dBFS) of one beep heard from ~3 m, HRTF and
// buses included. BEEP_REF_DB = what paBeep measures at volume 1 in that setup (offline
// render): the volume multiplier is 10^((BEEP_DB - BEEP_REF_DB) / 20).
// The beep panner (PANNERS.beep) loses only ~8 dB by 30 m, so it carries across a level.
const BEEP_REF_DB = -22;
export const beepVolume = (db = TIMING.BEEP_DB ?? -8) => Math.min(8, 10 ** ((db - BEEP_REF_DB) / 20));
// A run of lines from the same camera within BEEP_REPEAT_SEC: one softer squelch, not the full call.
const BEEP_REPEAT_SEC = 2.5, BEEP_REPEAT_VOLUME = 0.5;
const BEEP_GROUP_GAP = 0.62;    // s between the squelches of one line (one squelch lasts 0.4 s)
const BEEP_LEAD = 0.35;         // s: the subtitle comes in just after the first squelch starts
// Fillers that may play while a thumbs question is still open: they leave the thumbs chip up.
const CHIP_KEEP = new Set(['READ-WAIT', 'SFX-HM', 'LINK-LAG', 'GEST-NOQ']);

// Subtitle reading time (seconds). Pure, node-testable.
export function readingTime(text, T = TIMING) {
  const n = String(text ?? '').length;
  return Math.min(T.SUB_MAX, Math.max(T.SUB_MIN, T.SUB_BASE + n / T.SUB_CPS));
}

// Text and source for a line, resolved the contract's way (pure; world/defaultCam injected).
//   position || camera (cam || line.camera || defaultCam()) || the person (in person) || non-positional.
// Speakers: DAVE = the remote voice (PA beep from a camera, defaultCam = the linked / nearest
// camera); GUARD (night guard, ending) and KEMI (stairwell) are in person: no camera, no beep, the
// sound comes from their figure. `isDave` is an alias of `inPerson`.
// `id` may be a template id (text given by the caller, already rendered) or null with {text}.
// A template id without text plays its first variant if it has no slots.
export const IN_PERSON = new Set(['GUARD', 'KEMI']);
export function resolveLine(lines, id, opts = {}, defaultCam = null) {
  const line = id && lines && lines.lines ? lines.lines[id] || null : null;
  const tpl = !line && id && lines && lines.templates ? lines.templates[id] || null : null;
  let text = opts.text ?? (line ? line.text : null);
  if (text == null && tpl && Array.isArray(tpl.text) && !(tpl.slots && tpl.slots.length)) text = tpl.text[0];
  if (text == null) return null;
  const def = line || tpl || null;
  const speaker = String(opts.speaker || (def && def.speaker) || 'DAVE').toUpperCase();
  const inPerson = IN_PERSON.has(speaker);
  const isDave = inPerson;   // alias of inPerson
  // In person never comes from a camera (even if the caller passes one): no LED, no arrow.
  let cam = inPerson ? null : (opts.cam || (def && def.camera) || null);
  if (!cam && !opts.position && !inPerson && typeof defaultCam === 'function') {
    try { cam = defaultCam() || null; } catch (e) { cam = null; }
  }
  const beep = opts.beep ?? (def ? def.beep !== false && !isDave : !isDave);
  const waits = (def && def.waits) || null;
  return { id, line: def, speaker, text: String(text), cam, isDave, inPerson, beep, waits };
}

export function createAudio({ camera, world, ui, lines, defaultCam } = {}) {
  let ctx = null, listener = null;
  let master, limiter, voiceBus, sfxBus, ambBus, revIn, reverb = null, revGain = null;
  let initPromise = null;
  let ticker = null;
  let ambience = null, pendingLevel = null, levelId = null;
  let footLR = 1;
  let manifest = new Set();
  const params = urlParams();
  const novoice = params.has('novoice');
  const voiceCache = new Map();           // id -> Promise<AudioBuffer|null>
  const spatials = new Set();             // live positional chains, updated by the ticker
  const warned = new Set();
  const tmpV = new THREE.Vector3();

  // Voice queue: one line at a time.
  const queue = [];
  let current = null;
  const lastLine = { cam: null, end: -1e9 };   // for the softer repeat beep
  let beepCam = null, beepUntil = 0;            // a beep() call in progress (FIND calls, B1 guidance)

  // Knocking state.
  const knock = { mode: 'off', timer: null, captioned: { slow: false, fast: false } };

  const audio = {
    lines: lines || null,
    subScale: 1,                          // tests may shrink subtitle times (e.g. 0.2); 1 in play
    get context() { return ctx; },
    get level() { return levelId; },
    get busy() { return !!current || queue.length > 0; },
    // the camera talking now (a shown camera line, else a beep() call in progress). speaker.js
    // points at it. When speaker.js owns the talking LED it sets ledOwner = 'speaker' and audio
    // stops driving world.setCameraState(..., {talking}) itself.
    get speakingCam() {
      if (current && current.cam && !current.finished && !current.done) return current.cam;
      return beepCam && performance.now() < beepUntil ? beepCam : null;
    },
    ledOwner: null,
    get manifest() { return [...manifest]; },

    // Must run from a user gesture (start-screen click) so the context can start.
    init() {
      if (initPromise) return initPromise;
      initPromise = (async () => {
        try {
          listener = new THREE.AudioListener();
          ctx = listener.context;
          if (camera) camera.add(listener);
          buildGraph();
          // resume() stays pending without user activation: never let that block the game.
          if (ctx.state === 'suspended') {
            await Promise.race([Promise.resolve().then(() => ctx.resume()).catch(() => {}), wait(0.6)]);
            if (ctx.state === 'suspended' && typeof window !== 'undefined') {
              const kick = () => { if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {}); };
              for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, kick, { capture: true });
            }
          }
        } catch (e) {
          // No audio device / blocked: run silent, subtitles still work.
          console.warn('[audio] WebAudio unavailable, running silent:', e);
          ctx = null;
        }
        if (!audio.lines) {
          try { const r = await fetch(LINES_URL); if (r.ok) audio.lines = await r.json(); } catch (e) { /* director has them */ }
        }
        if (!novoice) manifest = await loadManifest();
        if (ctx) {
          ticker = setInterval(tick, 66);
          if (pendingLevel) audio.setAmbience(pendingLevel);
        }
      })();
      return initPromise;
    },

    readingTime: (text) => readingTime(text),

    // say(id | null, {text?, speaker?, cam, position, tag, interrupt=false, beep}) -> Promise<void>.
    // Queued; never rejects. text given = shown as is (rendered templates); id = line or template id.
    say(id, opts = {}) {
      return new Promise((resolve) => {
        if (opts.interrupt) audio.stopVoice();
        queue.push({ id, opts, resolve, done: false, timers: [], nodes: [] });
        pump();
      });
    },
    // alias of say()
    playLine(id, opts = {}) { return audio.say(id, opts); },

    // Cut the current line now; every queued say() resolves without playing.
    stopVoice() {
      const q = queue.splice(0);
      for (const it of q) { it.done = true; it.resolve(); }
      if (current) finishLine(current, true);
    },

    // A call with no subtitle ("find the voice"): `count` groups of three rising pips, at the same
    // level as line beeps (TIMING.BEEP_DB).
    beep(camIdOrPosition = null, { count = 1, pattern = 'call', volume = 1 } = {}) {
      return new Promise((resolve) => {
        let cam = null, pos = null;
        if (typeof camIdOrPosition === 'string') cam = camIdOrPosition;
        else if (camIdOrPosition) pos = camIdOrPosition;
        else cam = safe(() => defaultCam && defaultCam(), null);
        if (cam) pos = camPos(cam);
        const n = Math.max(1, count | 0);
        const groupLen = pattern === 'call' ? 0.5 : 0.4;   // = paBeep's duration for that pattern
        const step = groupLen + CALL_SPACING;
        const total = n * groupLen + (n - 1) * CALL_SPACING;
        if (cam) { setTalking(cam, true); beepCam = cam; beepUntil = performance.now() + (total + 0.05) * 1000; }
        const v = volume * beepVolume();
        for (let i = 0; i < n; i++) {
          setTimeout(() => audio.sfx('paBeep', { position: pos, volume: v, pattern }), i * step * 1000);
        }
        setTimeout(() => {
          if (cam && !(current && current.cam === cam && !current.finished)) setTalking(cam, false);
          if (beepCam === cam && performance.now() >= beepUntil - 20) beepCam = null;
          resolve();
        }, (total + 0.05) * 1000);
      });
    },

    // World-sound caption (italic, no speaker). Id from lines.captions; a literal "[...]" also works.
    caption(captionId, { ms = 3500 } = {}) {
      const caps = (audio.lines && audio.lines.captions) || {};
      let text = caps[captionId];
      if (text == null && typeof captionId === 'string' && captionId.startsWith('[')) text = captionId;
      if (text == null) { warnOnce('caption:' + captionId, `[audio] unknown caption ${captionId}`); return; }
      try { if (ui && ui.caption) ui.caption(text, ms); } catch (e) { warnOnce('uicap', '[audio] ui.caption failed', e); }
    },

    // sfx(name, {position, volume=1, caption?, ...sfx opts}) -> Promise (resolves when the sound ends).
    sfx(name, { position, volume = 1, caption, ...opts } = {}) {
      if (caption) audio.caption(caption);
      return new Promise((resolve) => {
        if (!ctx) return resolve();
        if (!hasSfx(name)) { warnOnce('sfx:' + name, `[audio] unknown sfx "${name}"`); return resolve(); }
        try {
          if (name === 'footstep' && !position) {
            footLR = -footLR;
            opts = { surface: surfaceFor(levelId), pan: 0.12 * footLR, ...opts };
          }
          if (name === 'runFootsteps' && !opts.surface) opts = { surface: surfaceFor(levelId), ...opts };
          const sp = makeSpatial(position, SFX_PANNER[name] || 'sfx', sfxBus, volume * (SFX_GAIN[name] ?? 1));
          const t0 = ctx.currentTime + 0.02;
          const h = playSfx(ctx, name, { out: sp.input, rev: revIn, when: t0, opts });
          setTimeout(resolve, h.duration * 1000);
          setTimeout(() => sp.dispose(), (h.duration + 1.5) * 1000);
        } catch (e) {
          warnOnce('sfxfail:' + name, '[audio] sfx failed', name, e);
          resolve();
        }
      });
    },

    // Player footstep: player.footsteps(run => audio.footstep(run)).
    footstep(isRunning) {
      return audio.sfx('footstep', { run: !!isRunning, volume: isRunning ? 1.2 : 1 });
    },

    // loop(name, {position, volume, ...opts}) -> { stop(fadeSec), setVolume(v), setPosition(p) }.
    // runFootsteps also pants (Dave running) unless opts.pant === false.
    loop(name, { position, volume = 1, ...opts } = {}) {
      const dummy = { stop() {}, setVolume() {}, setPosition() {} };
      if (!ctx) return dummy;
      if (!hasSfx(name)) { warnOnce('loop:' + name, `[audio] unknown loop "${name}"`); return dummy; }
      try {
        const base = SFX_GAIN[name] ?? 1;
        if (name === 'runFootsteps' && !opts.surface) opts = { surface: surfaceFor(levelId), ...opts };
        const sp = makeSpatial(position, SFX_PANNER[name] || 'sfx', opts.bus === 'amb' ? ambBus : sfxBus, volume * base);
        const hs = [loopSfx(ctx, name, { out: sp.input, rev: revIn, opts })];
        if (name === 'runFootsteps' && opts.pant !== false) {
          const pg = ctx.createGain(); pg.gain.value = SFX_GAIN.breath; pg.connect(sp.input);
          hs.push(loopSfx(ctx, 'breath', { out: pg, rev: revIn, opts: { cycles: 1 } }));
        }
        let stopped = false;
        return {
          stop(fadeSec = 0.5) {
            if (stopped) return; stopped = true;
            for (const h of hs) h.stop(fadeSec);
            setTimeout(() => sp.dispose(), (fadeSec + 2) * 1000);
          },
          setVolume(v) { if (!stopped) sp.vol.gain.setTargetAtTime(v * base, ctx.currentTime, 0.08); },
          setPosition(p) { if (!stopped && p) sp.setPosition(p); },
          _spatial: sp,
        };
      } catch (e) {
        warnOnce('loopfail:' + name, '[audio] loop failed', name, e);
        return dummy;
      }
    },

    // knocking('slow'|'fast'|'off'): behind the stairwell door (world.objectPosition('knock')), B1 only.
    knocking(mode) {
      if (mode !== 'slow' && mode !== 'fast') mode = 'off';
      if (mode === knock.mode) return;
      const was = knock.mode;
      knock.mode = mode;
      if (knock.timer) { clearTimeout(knock.timer); knock.timer = null; }
      if (mode === 'off') {
        // Only tell the player it stopped if they could have heard it.
        const d = knockDistance();
        if (was !== 'off' && d != null && d <= TIMING.KNOCK_AUDIBLE * KNOCK_FADE) audio.caption('KNOCK-STOP');
        return;
      }
      const period = mode === 'fast' ? TIMING.KNOCK_FAST_PERIOD : TIMING.KNOCK_PERIOD;
      const fire = () => {
        if (knock.mode !== mode) return;
        knock.timer = setTimeout(fire, period * 1000);
        const lvl = currentLevel();
        if (lvl && lvl !== 'B1') return;
        const d = knockDistance();
        if (d == null) return;
        const near = TIMING.KNOCK_AUDIBLE;
        const gate = d <= near ? 1 : Math.max(0, 1 - (d - near) / (near * (KNOCK_FADE - 1)));
        if (gate > 0) audio.sfx(mode === 'fast' ? 'knockFast' : 'knock3', { position: knockPos(), volume: gate });
        if (d <= near && !knock.captioned[mode]) {
          knock.captioned[mode] = true;
          audio.caption(mode === 'fast' ? 'KNOCK-FAST' : 'KNOCK-SLOW');
        }
      };
      knock.timer = setTimeout(fire, (mode === 'fast' ? 0.15 : 0.6) * 1000);
    },

    setAmbience(id) {
      pendingLevel = id;
      if (!ctx) return;
      if (ambience && levelId === id) return;
      levelId = id;
      swapReverb(id);
      const old = ambience;
      ambience = buildAmbience(id);
      if (old) old.stop(2.0);
    },

    setMasterVolume(v) { if (master) master.gain.setTargetAtTime(v, ctx.currentTime, 0.05); },
    // Read-only state for the console and tests.
    debugState() {
      return {
        running: ctx ? ctx.state : 'none', level: levelId,
        ambience: ambBus ? +ambBus.gain.value.toFixed(3) : null,
        voice: current ? { id: current.id, wav: !!current.wav, cam: current.cam } : null,
        queued: queue.map((q) => q.id), knocking: knock.mode, manifest: manifest.size,
        spatials: spatials.size,
      };
    },
    sfxNames: SFX_NAMES,
  };

  // -------------------------------------------------------------------------
  // Graph
  // -------------------------------------------------------------------------
  function buildGraph() {
    master = ctx.createGain(); master.gain.value = 0.9;
    // Safety limiter: a slam next to the player must not clip.
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6; limiter.knee.value = 4; limiter.ratio.value = 12;
    limiter.attack.value = 0.003; limiter.release.value = 0.25;
    master.connect(limiter);
    limiter.connect(listener.getInput());
    voiceBus = gainTo(0.85, master);
    sfxBus = gainTo(0.9, master);
    ambBus = gainTo(1.0, master);
    revIn = ctx.createGain();
  }

  function gainTo(v, dest) { const g = ctx.createGain(); g.gain.value = v; g.connect(dest); return g; }

  // Level reverb: build a fresh convolver per level and crossfade (levels change under a fade).
  function swapReverb(id) {
    const preset = id === 'B1' ? 'B1' : id === 'EXIT' || id === 'STREET' ? 'EXIT' : 'B2';
    const conv = createReverb(ctx, preset);
    const g = ctx.createGain(); g.gain.value = 0;
    revIn.connect(conv); conv.connect(g); g.connect(master);
    const now = ctx.currentTime;
    g.gain.setTargetAtTime(preset === 'EXIT' ? 0.6 : 0.85, now, 0.3);
    if (reverb) {
      const oc = reverb, og = revGain;
      og.gain.setTargetAtTime(0, now, 0.4);
      setTimeout(() => { try { revIn.disconnect(oc); oc.disconnect(); og.disconnect(); } catch (e) { /* gone */ } }, 3000);
    }
    reverb = conv; revGain = g;
  }

  // A positional chain: input → air lowpass → HRTF panner → vol → bus, plus a reverb
  // send whose level rises with distance (far sources sound more "in the room").
  function makeSpatial(position, kind, bus, volume = 1) {
    const input = ctx.createGain();
    const air = ctx.createBiquadFilter(); air.type = 'lowpass'; air.frequency.value = 20000; air.Q.value = 0.5;
    const vol = ctx.createGain(); vol.gain.value = volume;
    const wet = ctx.createGain(); wet.gain.value = 0.12 * volume;
    input.connect(air);
    let panner = null;
    const pos = position ? toVec(position) : null;
    if (pos) {
      panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      Object.assign(panner, PANNERS[kind] || PANNERS.sfx);
      setPannerPos(panner, pos, ctx.currentTime);
      air.connect(panner); panner.connect(vol);
    } else {
      air.connect(vol);
    }
    vol.connect(bus);
    air.connect(wet); wet.connect(revIn);
    const sp = {
      input, air, vol, wet, panner, pos, kind, volume, maxCut: 20000,
      setPosition(p) {
        if (!panner) return;
        sp.pos = toVec(p);
        setPannerPos(panner, sp.pos, ctx.currentTime, 0.05);
      },
      dispose() {
        spatials.delete(sp);
        for (const n of [input, air, panner, vol, wet]) { try { n && n.disconnect(); } catch (e) { /* gone */ } }
      },
    };
    if (pos) { spatials.add(sp); updateSpatial(sp); }
    return sp;
  }

  function setPannerPos(p, v, t, ramp = 0) {
    if (p.positionX) {
      if (ramp > 0) {
        p.positionX.setTargetAtTime(v.x, t, ramp); p.positionY.setTargetAtTime(v.y, t, ramp); p.positionZ.setTargetAtTime(v.z, t, ramp);
      } else {
        p.positionX.setValueAtTime(v.x, t); p.positionY.setValueAtTime(v.y, t); p.positionZ.setValueAtTime(v.z, t);
      }
    } else p.setPosition(v.x, v.y, v.z);
  }

  function toVec(p) {
    if (!p) return null;
    if (p.isVector3) return p.clone();
    if (Array.isArray(p)) return new THREE.Vector3(p[0], p[1] ?? 1.5, p[2]);
    return new THREE.Vector3(p.x, p.y ?? 1.5, p.z);
  }

  function listenerPos() {
    if (camera) { camera.getWorldPosition(tmpV); return tmpV; }
    return tmpV.set(0, 1.65, 0);
  }

  // Air/room absorption: far sources lose top end and gain relative reverb.
  function updateSpatial(sp) {
    if (!sp.pos) return;
    const d = listenerPos().distanceTo(sp.pos);
    const fc = Math.min(sp.maxCut, 20000 / (1 + d / 6));
    const wetAmt = sp.volume * (0.08 + 0.14 * Math.min(1, d / 25));
    const now = ctx.currentTime;
    sp.air.frequency.setTargetAtTime(fc, now, 0.08);
    sp.wet.gain.setTargetAtTime(wetAmt, now, 0.08);
  }

  function tick() {
    if (!ctx) return;
    for (const sp of spatials) updateSpatial(sp);
    if (ambience && ambience.tick) ambience.tick();
  }

  // -------------------------------------------------------------------------
  // Lines
  // -------------------------------------------------------------------------
  function pump() {
    if (current || !queue.length) return;
    const it = queue.shift();
    current = it;
    runLine(it).catch((e) => { console.warn('[audio] say failed', it.id, e); finishLine(it, false); });
  }

  async function runLine(it) {
    if (initPromise) await initPromise;   // lines + manifest must be in
    if (it.done) return;
    const r = resolveLine(audio.lines, it.id, it.opts, defaultCam);
    if (!r) {
      warnOnce('line:' + it.id, `[audio] unknown line ${it.id}`);
      return finishLine(it, false, 0);
    }
    it.cam = r.cam;
    // Source position: explicit > camera > Dave > none.
    let pos = it.opts.position || null;
    if (!pos && r.cam) pos = camPos(r.cam);
    if (!pos && r.isDave) pos = personPos(r.speaker);

    // Optional recorded line (only ids listed in the manifest are ever fetched).
    let buf = null;
    if (ctx && manifest.has(it.id)) {
      buf = await Promise.race([loadVoice(it.id), wait(LOAD_WAIT).then(() => null)]);
      if (it.done) return;
    }
    it.wav = !!buf;
    const scale = audio.subScale > 0 ? audio.subScale : 1;
    let hold = readingTime(r.text);
    let lead = 0;
    if (ctx) {
      if (buf) hold = Math.max(hold, buf.duration + PA_LEAD + PA_TAIL);
      lead = playSource(it, r, pos, buf) || 0;
    }
    // The squelch first, then the words (no lead when the beep is the soft repeat or absent).
    if (r.cam) setTalking(r.cam, true);
    if (lead > 0 && !(scale < 1)) {
      it.cam = r.cam;
      await wait(lead);
      if (it.done) return;
    }
    showLine(it, r);
    it.timers.push(setTimeout(() => finishLine(it, false), hold * scale * 1000));
  }

  function showLine(it, r) {
    try { if (ui && ui.subtitle) ui.subtitle({ speaker: r.speaker, text: r.text, tag: it.opts.tag }); it.shown = true; }
    catch (e) { warnOnce('uisub', '[audio] ui.subtitle failed', e); }
    if (r.cam) setTalking(r.cam, true);
    // A camera line that asks for thumbs shows the thumbs chip; the next camera line hides it (the
    // director can also drive ui.thumbsPrompt directly).
    if (!r.isDave && !CHIP_KEEP.has(it.id) && ui && typeof ui.thumbsPrompt === 'function') {
      try { ui.thumbsPrompt(r.waits === 'thumbs' || r.waits === 'either'); } catch (e) { /* optional */ }
    }
  }

  // The sound that goes with a line: the recorded clip through the PA, or the faint beep,
  // or (Kemi in person, no clip) her breathing from where she is.
  function playSource(it, r, pos, buf) {
    try {
      if (buf) {
        const sp = makeSpatial(pos, 'voice', voiceBus, 1);
        it.spatial = sp;
        const t0 = ctx.currentTime + 0.03;
        duck(true, t0);
        it.ducked = true;
        const vg = ctx.createGain(); it.nodes.push(vg);
        if (!r.isDave) {
          vg.connect(buildPAChain(sp.input));
          playSfx(ctx, 'paClickOn', { out: sp.input, when: t0 });
          playSfx(ctx, 'paClickOff', { out: sp.input, when: t0 + PA_LEAD + buf.duration + 0.05 });
        } else vg.connect(sp.input);
        const src = ctx.createBufferSource();
        src.buffer = buf; src.connect(vg); src.start(t0 + PA_LEAD);
        it.nodes.push(src);
      } else if (r.beep && !r.isDave) {
        // TIMING.BEEP_COUNT intercom squelches (paBeep) at TIMING.BEEP_DB; a run of lines from the same camera gets
        // one softer squelch and no lead.
        const again = r.cam && lastLine.cam === r.cam && performance.now() - lastLine.end < BEEP_REPEAT_SEC * 1000;
        const n = again ? 1 : Math.max(1, TIMING.BEEP_COUNT | 0 || 2);
        const v = beepVolume() * (again ? BEEP_REPEAT_VOLUME : 1);
        for (let i = 0; i < n; i++) {
          const fire = () => { if (!it.finished || i === 0) audio.sfx('paBeep', { position: pos, pattern: 'line', volume: v }); };
          if (i === 0) fire(); else it.timers.push(setTimeout(fire, i * BEEP_GROUP_GAP * 1000));
        }
        return again ? 0 : BEEP_LEAD;
      } else if (r.isDave && pos && r.speaker === 'KEMI') {
        audio.sfx('breath', { position: pos, cycles: 2, volume: 1.2 });
      }
    } catch (e) { warnOnce('src', '[audio] line sound failed', e); }
  }

  function finishLine(it, cut, gap = TIMING.SUB_GAP) {
    if (it.done && current !== it) return;
    if (!it.finished) {
      it.finished = true; it.done = true;
      it.timers.forEach(clearTimeout);
      if (it.shown) { try { ui && ui.clearSubtitle && ui.clearSubtitle(); } catch (e) { /* ignore */ } }
      if (it.cam) { setTalking(it.cam, false); lastLine.cam = it.cam; lastLine.end = performance.now(); }
      if (ctx && it.ducked) duck(false, ctx.currentTime);
      if (ctx && cut) {
        const now = ctx.currentTime;
        for (const n of it.nodes) {
          if (n.gain) { n.gain.cancelScheduledValues(now); n.gain.setValueAtTime(n.gain.value, now); n.gain.linearRampToValueAtTime(0, now + 0.06); }
          if (n.stop) { try { n.stop(now + 0.08); } catch (e) { /* not started */ } }
        }
      }
      if (it.spatial) { const sp = it.spatial; setTimeout(() => sp.dispose(), 1500); }
    }
    // The SUB_GAP pause between lines (none when cut: the next thing should come at once).
    const next = () => {
      if (current === it) current = null;
      it.resolve();
      pump();
    };
    const scale = audio.subScale > 0 ? audio.subScale : 1;
    if (cut || !gap) next();
    else setTimeout(next, gap * scale * 1000);
  }

  function setTalking(cam, on) {
    if (!world || audio.ledOwner) return;
    try {
      if (world.setCameraState) world.setCameraState(cam, { talking: on });
      else if (world.setCameraTalking) world.setCameraTalking(cam, on);
    } catch (e) { /* camera not on this level */ }
  }

  function camPos(cam) {
    if (!world || !world.cameraPosition || !cam) return null;
    return safe(() => world.cameraPosition(cam), null) || null;
  }
  // GUARD = the night guard figure (world.guard), KEMI = the stairwell figure (world.dave).
  function personPos(speaker) {
    const g = speaker === 'GUARD' && world && world.guard;
    if (g && g.position) { const p = safe(() => g.position(), null); if (p) return p.isVector3 ? p : (Array.isArray(p) ? new THREE.Vector3(p[0], 1.6, p[1]) : p); }
    return davePos();
  }
  function davePos() {
    const d = world && world.dave;
    if (!d || !d.position) return null;
    return safe(() => d.position(), null) || null;
  }

  async function loadManifest() {
    try {
      const r = await fetch(MANIFEST_URL, { cache: 'no-store' });
      if (!r.ok) return new Set();
      const j = await r.json();
      const ids = Array.isArray(j) ? j : Array.isArray(j && j.ids) ? j.ids : [];
      return new Set(ids.filter((x) => typeof x === 'string'));
    } catch (e) { return new Set(); }
  }

  function loadVoice(id) {
    if (voiceCache.has(id)) return voiceCache.get(id);
    const p = (async () => {
      try {
        const r = await fetch(VOICE_BASE + encodeURIComponent(id) + '.wav');
        if (!r.ok) return null;
        if ((r.headers.get('content-type') || '').includes('text/html')) return null;
        return normalise(await ctx.decodeAudioData(await r.arrayBuffer()));
      } catch (e) { return null; }
    })();
    voiceCache.set(id, p);
    return p;
  }

  function normalise(buf) {
    let peak = 0;
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
    }
    if (!(peak > 1e-4)) return buf;
    const g = Math.min(4, CLIP_PEAK / peak);
    if (Math.abs(g - 1) < 0.02) return buf;
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < d.length; i++) d[i] *= g;
    }
    return buf;
  }

  // Recorded lines only: bandpass ~300-3400 Hz, horn presence peak, soft saturation.
  function buildPAChain(dest) {
    const f = (type, freq, Q = 0.707, g = 0) => {
      const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = freq; b.Q.value = Q; b.gain.value = g; return b;
    };
    const hp1 = f('highpass', 300, 0.54), hp2 = f('highpass', 300, 1.31);
    const horn = f('peaking', 1900, 1.1, 5);
    const drive = ctx.createGain(); drive.gain.value = 1.4;
    const shaper = ctx.createWaveShaper(); shaper.curve = softClipCurve(2.0); shaper.oversample = '4x';
    const lp1 = f('lowpass', 3400, 0.54), lp2 = f('lowpass', 3400, 1.31);
    const post = ctx.createGain(); post.gain.value = 0.7;
    hp1.connect(hp2); hp2.connect(horn); horn.connect(drive); drive.connect(shaper);
    shaper.connect(lp1); lp1.connect(lp2); lp2.connect(post); post.connect(dest);
    return hp1;
  }

  function duck(on, t) {
    const p = ambBus.gain;
    p.cancelScheduledValues(t);
    p.setValueAtTime(p.value, t);
    p.setTargetAtTime(on ? AMB_DUCK : 1, t, on ? 0.12 : 0.6);
  }

  // -------------------------------------------------------------------------
  // Knocking helpers
  // -------------------------------------------------------------------------
  function knockPos() {
    const p = world && world.objectPosition ? safe(() => world.objectPosition('knock'), null) : null;
    return p || (LEVELS.B1.points && LEVELS.B1.points.knock) || null;
  }
  function knockDistance() {
    const p = toVec(knockPos());
    if (!p) return null;
    const L = listenerPos();
    return Math.hypot(p.x - L.x, p.z - L.z);
  }
  function currentLevel() { return (world && world.level) || levelId || null; }

  // -------------------------------------------------------------------------
  // Ambience per level
  // -------------------------------------------------------------------------
  function surfaceFor(id) { return id === 'B1' ? 'wet' : id === 'EXIT' || id === 'STREET' ? 'grit' : 'concrete'; }

  function roomCentre(level, doorId, y = 1.2) {
    const d = (LEVELS[level].doors || []).find((x) => x.id === doorId);
    if (!d) return null;
    if (d.room) return [(d.room.x[0] + d.room.x[1]) / 2, y, (d.room.z[0] + d.room.z[1]) / 2];
    return [d.at[0], y, d.at[1]];
  }

  function buildAmbience(id) {
    const parts = [];
    const timers = [];
    const add = (name, o) => { const h = audio.loop(name, { ...o, bus: 'amb' }); parts.push(h); return h; };
    let tickFn = null;

    if (id === 'B2') {
      add('hum', { volume: 0.55 });
      add('roomTone', { volume: 0.5 });
      // Plant room machinery behind D-202; louder when the door is open.
      const prPos = roomCentre('B2', 'D-202');
      const pr = prPos ? add('plantHum', { position: prPos, volume: 0.25 }) : null;
      for (const p of [[-9, 0.1, 2], [6, 0.1, -8], [15, 0.1, 9], [-17, 0.1, -4]]) add('drip', { position: p, volume: 0.6 });
      let open = false;
      tickFn = () => {
        if (!pr) return;
        const o = !!(world && world.isOpen && safe(() => world.isOpen('D-202'), false));
        if (o !== open) { open = o; pr.setVolume(o ? 0.9 : 0.25); }
      };
    } else if (id === 'B1') {
      // Darker: deeper room tone with a slow-beating sub, one weak tube, soft drips, far clanks.
      add('roomTone', { volume: 0.7, low: true });
      add('hum', { volume: 0.12, weak: true });
      for (const p of [[-6, 0.1, -2], [10, 0.1, 4], [-12, 0.1, 8], [15, 0.1, -10]]) add('drip', { position: p, volume: 0.5, soft: true });
      const far = () => {
        const L = listenerPos();
        const b = LEVELS.B1.bounds;
        let best = null;
        for (let i = 0; i < 8; i++) {
          const c = [rnd(b.x[0] + 1, b.x[1] - 1), 0.5, rnd(b.z[0] + 1, b.z[1] - 1)];
          const d = Math.hypot(c[0] - L.x, c[2] - L.z);
          if (!best || d > best.d) best = { c, d };
        }
        audio.sfx('distantClank', { position: best.c, volume: 0.5 });
        timers.push(setTimeout(far, rnd(14, 32) * 1000));
      };
      timers.push(setTimeout(far, rnd(8, 15) * 1000));
    } else if (id === 'EXIT') {
      add('roomTone', { volume: 0.45 });
      add('hum', { volume: 0.2, weak: true });
      // Street behind S-001: rain + traffic, muffled (low rumble only) until the door is up.
      const sd = (LEVELS.EXIT.shutters || []).find((s) => s.id === 'S-001');
      const z = sd ? sd.at[1] + 3 : 21;
      const tr = add('traffic', { position: [0, 1.4, z + 6], volume: 0.7 });
      const rn = add('rain', { position: [0, 2.0, z], volume: 0.6 });
      let open = null;
      tickFn = () => {
        const o = !!(world && world.isOpen && safe(() => world.isOpen('S-001'), false));
        if (o !== open) {
          open = o;
          tr.setVolume(o ? 1.2 : 0.7);
          rn.setVolume(o ? 1.1 : 0.35);
          for (const h of [tr, rn]) if (h._spatial) h._spatial.maxCut = o ? 20000 : 420;
        }
      };
    }
    return {
      tick() { if (tickFn) tickFn(); },
      stop(fade) {
        timers.forEach(clearTimeout);
        parts.forEach((p) => p.stop(fade));
      },
    };
  }

  function warnOnce(key, ...args) {
    if (warned.has(key)) return;
    warned.add(key);
    console.warn(...args);
  }

  return audio;
}

function rnd(a, b) { return a + Math.random() * (b - a); }
function wait(sec) { return new Promise((r) => setTimeout(r, sec * 1000)); }
function safe(fn, dflt = false) { try { return fn(); } catch (e) { return dflt; } }
function urlParams() {
  try { return new URLSearchParams(typeof location !== 'undefined' ? location.search : ''); }
  catch (e) { return new URLSearchParams(''); }
}
