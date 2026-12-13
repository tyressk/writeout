// sfx.js: every sound effect in the game, synthesized at runtime (no audio files).
// Primitives + reverb live in sfx_kit.js; more sounds in sfx_v5.js (paBeep, maglock, doorBang, rain, ...)
// and sfx_v6.js (lift, breakers, keys, fire alarm); this file holds the core definitions, the table and the scheduling.
//
// Pure WebAudio, no three.js, so the same code renders in an OfflineAudioContext
// for tests. audio.js owns placement (panners, buses, ducking); this file only
// makes the sound and hands it to `out` (dry) and `rev` (send into the shared
// garage reverb).
//
//   playSfx(ctx, name, { out, rev, when, opts }) -> { duration, stop(fadeSec) }
//   loopSfx(ctx, name, { out, rev, when, opts }) -> { stop(fadeSec), pump(untilTime) }
//   createReverb(ctx, preset) -> ConvolverNode with a generated garage impulse response
//
// Two kinds of definitions:
//   continuous: build(k) wires sources that run until stopped (hum, motors, traffic).
//               One-shot = `dur` seconds with fades; loop = until stop().
//   event:      play(k) schedules one occurrence at k.t0 and returns its length.
//               Loop = re-trigger with a random gap (`gap: [min, max]`), scheduled
//               ahead by a Repeater (realtime: pumped by a timer; offline: pump()).


import {
  rnd, pick, isOffline, makeKit, hit, burst, tone, modes, echo, createReverb,
} from './sfx_kit.js';
import { registerV5 } from './sfx_v5.js';
import { registerV6 } from './sfx_v6.js';

export { softClipCurve, createReverb, makeImpulse } from './sfx_kit.js';

// ---------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------
const DEFS = {};

// Fluorescent tube ballast: 100 Hz buzz with a rattly upper band, slow flicker.
DEFS.hum = {
  continuous: true, dur: 3,
  build(k) {
    const { t0, opts } = k;
    const lvl = opts.weak ? 0.5 : 1;
    const m = k.gain(lvl);
    k.out(m, 1, 0.15);
    const s100 = k.osc('sine', 100); k.chain(s100, k.gain(0.045), m);
    const s50 = k.osc('sine', 50); k.chain(s50, k.gain(0.03), m);
    const saw = k.osc('sawtooth', 100.3);
    k.chain(saw, k.filter('bandpass', 1150, 1.4), k.gain(0.018), m);
    // Ballast buzz: band noise amplitude-modulated at 100 Hz.
    const n = k.noise('white');
    const am = k.gain(0);
    k.chain(n, k.filter('bandpass', 3800, 0.9), am, k.gain(0.035), m);
    const mod = k.osc('sine', 100); k.chain(mod, k.gain(0.5), am.gain);
    const dc = k.ctx.createConstantSource(); dc.offset.value = 0.5; k.srcs.push(dc); dc.connect(am.gain);
    // Slow flicker in the overall level.
    const lfo = k.osc('sine', rnd(0.09, 0.17)); k.chain(lfo, k.gain(0.18 * lvl), m.gain);
    for (const s of [s100, s50, saw, n, mod, dc, lfo]) k.play(s, t0);
  },
};

// Low room tone: air handling and the building itself. B1 version is deeper.
DEFS.roomTone = {
  continuous: true, dur: 3,
  build(k) {
    const { t0, opts } = k;
    const m = k.gain(opts.low ? 1.2 : 1);
    k.out(m, 1, 0.1);
    const b = k.noise('brown');
    k.chain(b, k.filter('lowpass', opts.low ? 90 : 140, 0.7), k.gain(0.22), m);
    const p = k.noise('pink');
    k.chain(p, k.filter('bandpass', opts.low ? 260 : 420, 0.6), k.gain(0.03), m);
    const lfo = k.osc('sine', rnd(0.04, 0.08)); k.chain(lfo, k.gain(0.3), m.gain);
    for (const s of [b, p, lfo]) k.play(s, t0);
    if (opts.low) {   // a sub drone that beats slowly: unease, not melody
      const d1 = k.osc('sine', 41), d2 = k.osc('sine', 41.35);
      d1.connect(k.gain(0.05, m)); d2.connect(k.gain(0.05, m));
      k.play(d1, t0); k.play(d2, t0);
    }
  },
};

// Machinery behind the plant-room door: transformer hum + fan.
DEFS.plantRoomHum = {
  continuous: true, dur: 3,
  build(k) {
    const { t0 } = k;
    const m = k.gain(1);
    k.out(m, 1, 0.3);
    const parts = [[50, 0.12], [100, 0.1], [100.7, 0.05], [150, 0.04], [200, 0.03], [300, 0.012]];
    for (const [f, a] of parts) { const o = k.osc('sine', f); o.connect(k.gain(a, m)); k.play(o, t0); }
    const saw = k.osc('sawtooth', 100);
    k.chain(saw, k.filter('bandpass', 620, 2.2), k.gain(0.03), m); k.play(saw, t0);
    // Fan: band noise with blade-rate amplitude modulation.
    const n = k.noise('pink');
    const fan = k.gain(0.7);
    k.chain(n, k.filter('bandpass', 240, 0.7), fan, k.gain(0.12), m); k.play(n, t0);
    const blade = k.osc('sine', 7.4); k.chain(blade, k.gain(0.3), fan.gain); k.play(blade, t0);
  },
};

// A single water drop: rising "plink" (bubble resonance) and a tiny tick.
DEFS.drip = {
  gap: [2.5, 8],
  play(k) {
    const { t0 } = k;
    const m = k.gain(k.opts.soft ? 0.6 : 1);
    k.out(m, 1, 1.0);
    const drop = (t, f0, amp) => {
      tone(k, t, { f: f0, f1: f0 * rnd(1.8, 2.6), glide: rnd(0.03, 0.05), peak: 0.32 * amp, a: 0.0015, tau: rnd(0.018, 0.03), to: m });
      burst(k, t, { color: 'white', type: 'highpass', f: 3500, peak: 0.12 * amp, a: 0.0004, tau: 0.004, to: m });
    };
    const f0 = rnd(700, 1600);
    drop(t0, f0, 1);
    if (Math.random() < 0.35) drop(t0 + rnd(0.09, 0.16), f0 * rnd(1.05, 1.3), rnd(0.3, 0.5));
    return 0.5;
  },
};

// Rolling shutter slamming down: brake lets go, the curtain rattles down its guides (speeding up),
// a heavy crash on the floor + a bounce, slats settling, slap-back echo and a big room tail.
// All noise-based on purpose: sine partials (143-2470 Hz, tau up to 0.9 s) through a 5 s convolver
// carry most of the tail energy at the B2 spawn (94%, +32..44 dB over the noise floor) and the
// shutter reads as a church bell.
DEFS.shutterSlam = {
  gap: [6, 10],
  play(k) {
    const { t0, opts } = k;
    const m = k.gain(opts.distant ? 0.55 : 0.75);
    let tail = m;
    if (opts.distant) { tail = k.filter('lowpass', 1800, 0.6); m.connect(tail); }
    k.out(tail, opts.distant ? 0.6 : 1, opts.distant ? 1.2 : 1.0);
    // Long slap-back between the garage's end walls (noise in, so it repeats the crash, no pitch).
    const e = k.gain(0.45); tail.connect(e);
    echo(k, e, { time: rnd(0.31, 0.38), fb: 0.32, lp: 1600, to: k.wet || k.dry });
    // Its own ~5 s tail (ConvolverNode, generated IR): the whole 40 m concrete box answers,
    // independent of where the player stands. Goes to the dry out so it follows the panner.
    if (opts.verb !== false) {
      const big = createReverb(k.ctx, 'big');
      const bg = k.gain(opts.distant ? 0.45 : 0.5);
      tail.connect(big); big.connect(bg); bg.connect(k.dry);
    }

    // Brake/spring release: a dry clack.
    burst(k, t0, { color: 'white', type: 'bandpass', f: 1600, Q: 1.2, peak: 0.25, a: 0.0004, tau: 0.008, to: m });
    burst(k, t0 + 0.004, { color: 'pink', type: 'lowpass', f: 500, peak: 0.25, a: 0.001, tau: 0.03, to: m });
    // The fall: the curtain grinding down its guide rails (a swelling low rumble) under slat
    // clatter that speeds up as it drops.
    const fall = 1.05;
    const rum = k.noise('brown'), rg = k.gain(0);
    k.chain(rum, k.filter('bandpass', 220, 0.6), rg, m);
    rg.gain.setValueAtTime(0, t0);
    rg.gain.linearRampToValueAtTime(1.0, t0 + fall * 0.9);
    rg.gain.setTargetAtTime(0, t0 + fall, 0.02);
    k.play(rum, t0, fall + 0.2);
    const hiss = k.noise('pink'), hg = k.gain(0);
    k.chain(hiss, k.filter('bandpass', 1300, 0.7), hg, m);
    hg.gain.setValueAtTime(0, t0);
    hg.gain.linearRampToValueAtTime(0.16, t0 + fall * 0.9);
    hg.gain.setTargetAtTime(0, t0 + fall, 0.015);
    k.play(hiss, t0, fall + 0.2);
    let t = t0 + 0.06;
    while (t < t0 + fall - 0.01) {
      const p = (t - t0) / fall;
      const a = (0.18 + 0.42 * p) * rnd(0.7, 1.1);
      burst(k, t, { color: 'white', type: 'bandpass', f: rnd(700, 2400), Q: 1.4, peak: a, a: 0.0005, tau: 0.009, to: m });
      burst(k, t + 0.002, { color: 'pink', type: 'lowpass', f: 600, peak: a * 0.8, a: 0.001, tau: 0.018, to: m });
      t += Math.max(0.022, 0.085 - 0.065 * p) * rnd(0.8, 1.2);
    }
    const ti = t0 + fall;
    // Impact: floor thump (one falling glide, gone in ~0.3 s), broadband crack, a noise crash
    // with a low-mid body (steel slats hitting concrete), then the bottom rail bouncing once.
    tone(k, ti, { f: 70, f1: 36, glide: 0.22, peak: 0.9, a: 0.003, tau: 0.13, to: m });
    burst(k, ti, { color: 'white', type: 'lowpass', f: 6000, peak: 0.7, a: 0.0008, tau: 0.03, to: m });
    burst(k, ti, { color: 'pink', type: 'bandpass', f: 320, Q: 0.8, peak: 0.95, a: 0.001, tau: 0.12, to: m });
    burst(k, ti + 0.003, { color: 'white', type: 'bandpass', f: 850, Q: 1.0, peak: 0.55, a: 0.001, tau: 0.08, to: m });
    burst(k, ti + 0.006, { color: 'white', type: 'bandpass', f: 2100, Q: 1.3, peak: 0.3, a: 0.0008, tau: 0.05, to: m });
    const tb = ti + rnd(0.11, 0.15);
    tone(k, tb, { f: 60, f1: 40, glide: 0.12, peak: 0.4, a: 0.003, tau: 0.07, to: m });
    burst(k, tb, { color: 'pink', type: 'bandpass', f: 450, Q: 0.9, peak: 0.45, a: 0.001, tau: 0.06, to: m });
    // Slats settling: a decaying scatter of rattles.
    for (let i = 0; i < 22; i++) {
      const tt = tb + 0.05 + Math.pow(i / 22, 1.5) * 1.1 + rnd(0, 0.03);
      const a = 0.22 * (1 - i / 24);
      burst(k, tt, { color: 'white', type: 'bandpass', f: rnd(600, 2600), Q: 1.8, peak: a, a: 0.0006, tau: 0.008, to: m });
      if (i % 3 === 0) burst(k, tt, { color: 'pink', type: 'lowpass', f: 500, peak: a, a: 0.001, tau: 0.02, to: m });
    }
    return fall + 5.6;   // the convolver tail rings ~5 s past the impact
  },
};

// Motorised shutter rolling up (or down): motor drone, slat clatter, end clunk.
// opts.duration (s), opts.manual (hauled by hand, no motor), opts.down.
DEFS.shutterRoll = {
  gap: [1, 2],
  play(k) {
    const { t0, opts } = k;
    const D = opts.duration ?? 2.5;
    const m = k.gain(1);
    k.out(m, 1, 0.5);
    if (!opts.manual) {
      const mot = k.gain(0);
      const s1 = k.osc('sawtooth', 55), s2 = k.osc('sawtooth', 110.6);
      for (const s of [s1, s2]) {
        s.frequency.setValueAtTime(s.frequency.value * 0.7, t0);
        s.frequency.linearRampToValueAtTime(s.frequency.value, t0 + 0.35);
        s.frequency.setValueAtTime(s.frequency.value, t0 + D - 0.2);
        s.frequency.linearRampToValueAtTime(s.frequency.value * 0.6, t0 + D + 0.15);
        s.connect(mot); k.play(s, t0, D + 0.2);
      }
      k.chain(mot, k.filter('lowpass', 420, 0.9), m);
      mot.gain.setValueAtTime(0, t0);
      mot.gain.linearRampToValueAtTime(0.13, t0 + 0.12);
      mot.gain.setValueAtTime(0.13, t0 + D - 0.1);
      mot.gain.linearRampToValueAtTime(0, t0 + D + 0.15);
      // Guide-rail squeal.
      const n = k.noise('white'); const sq = k.gain(0);
      k.chain(n, k.filter('bandpass', rnd(2800, 3600), 12), sq, m);
      sq.gain.setValueAtTime(0, t0);
      sq.gain.linearRampToValueAtTime(0.05, t0 + 0.5);
      sq.gain.linearRampToValueAtTime(0.015, t0 + D * 0.6);
      sq.gain.linearRampToValueAtTime(0, t0 + D);
      k.play(n, t0, D + 0.1);
    }
    // Slats passing over the barrel.
    let t = t0 + 0.05;
    while (t < t0 + D) {
      const p = (t - t0) / D;
      // Hauled by hand: pulls with pauses, heavier hits.
      if (opts.manual && Math.sin(p * Math.PI * 5) < -0.55) { t += 0.05; continue; }
      const amp = (opts.manual ? 0.2 : 0.12) * rnd(0.6, 1.1);
      burst(k, t, { f: rnd(1000, 2800), Q: 3.5, peak: amp, a: 0.0005, tau: 0.007, to: m });
      tone(k, t, { f: rnd(170, 230), peak: amp * 0.8, a: 0.001, tau: 0.02, to: m });
      t += (opts.manual ? 0.09 : 0.065) * rnd(0.75, 1.25);
    }
    // End stop.
    const te = t0 + D;
    tone(k, te, { f: 95, f1: 60, glide: 0.15, peak: 0.5, a: 0.002, tau: 0.08, to: m });
    burst(k, te, { color: 'pink', type: 'lowpass', f: 1800, peak: 0.4, a: 0.001, tau: 0.03, to: m });
    burst(k, te, { color: 'white', type: 'bandpass', f: 700, Q: 1.1, peak: 0.25, a: 0.001, tau: 0.05, to: m });   // a noise burst: ringing partials here sound like a bell
    return D + 1.0;
  },
};

// Heavy gate motor far away (puzzle 2 tells you which way by this sound).
DEFS.gateMotor = {
  continuous: true, dur: 4,
  build(k) {
    const { t0 } = k;
    const m = k.gain(1);
    k.out(m, 1, 0.6);
    const spin = (o, f) => {   // spin up from 60% speed
      o.frequency.setValueAtTime(f * 0.6, t0);
      o.frequency.exponentialRampToValueAtTime(f, t0 + 0.9);
    };
    const s1 = k.osc('sawtooth', 50); spin(s1, 50);
    k.chain(s1, k.filter('lowpass', 320, 1.2), k.gain(0.28), m);
    const s2 = k.osc('square', 100.8); spin(s2, 100.8);
    k.chain(s2, k.filter('bandpass', 210, 1.5), k.gain(0.07), m);
    // Gearbox whine with a slight wobble.
    const w = k.osc('triangle', 420); spin(w, 420);
    const vib = k.osc('sine', 5.5); k.chain(vib, k.gain(6), w.frequency);
    k.chain(w, k.filter('bandpass', 430, 5), k.gain(0.06), m);
    // Chain rattle: band noise chopped by a square LFO.
    const n = k.noise('white'); const ch = k.gain(0);
    k.chain(n, k.filter('bandpass', 2200, 1.8), ch, k.gain(0.09), m);
    const chop = k.osc('square', 11); k.chain(chop, k.gain(0.5), ch.gain);
    const dc = k.ctx.createConstantSource(); dc.offset.value = 0.5; k.srcs.push(dc); dc.connect(ch.gain);
    for (const s of [s1, s2, w, vib, n, chop, dc]) k.play(s, t0);
  },
};

// Lock solenoid releasing, bolt retracting, short hinge creak.
DEFS.doorClunk = {
  gap: [2, 4],
  play(k) {
    const { t0, opts } = k;
    const m = k.gain(0.65);
    k.out(m, 1, 0.7);
    burst(k, t0, { color: 'white', type: 'highpass', f: 2200, peak: 0.5, a: 0.0003, tau: 0.006, to: m });
    tone(k, t0, { f: 165, f1: 110, glide: 0.06, peak: 0.55, a: 0.001, tau: 0.05, to: m });
    modes(k, t0, [[820, 0.07, 0.12], [1370, 0.05, 0.09], [2210, 0.03, 0.06]], 1, m);
    const tb = t0 + rnd(0.1, 0.14);
    burst(k, tb, { color: 'pink', type: 'lowpass', f: 650, peak: 0.6, a: 0.002, tau: 0.04, to: m });
    tone(k, tb, { f: 98, f1: 70, glide: 0.1, peak: 0.55, a: 0.002, tau: 0.08, to: m });
    modes(k, tb, [[310, 0.06, 0.25], [575, 0.04, 0.18]], 1, m);
    if (opts.creak !== false) {
      // Hinge creak: a buzzy, jittery saw through a narrow resonance.
      const tc = t0 + 0.35, D = rnd(0.5, 0.8);
      const s = k.osc('sawtooth', 68);
      for (let i = 0; i <= 10; i++) s.frequency.setValueAtTime(rnd(48, 95), tc + (i / 10) * D);
      const g = k.gain(0);
      k.chain(s, k.filter('bandpass', 1050, 9), k.filter('peaking', 2300, 4, 8), g, m);
      g.gain.setValueAtTime(0, tc);
      g.gain.linearRampToValueAtTime(0.12, tc + 0.08);
      g.gain.linearRampToValueAtTime(0.05, tc + D * 0.7);
      g.gain.linearRampToValueAtTime(0, tc + D);
      k.play(s, tc, D + 0.05);
    }
    return 1.4;
  },
};

// Steel fire door pulled shut hard.
DEFS.doorSlam = {
  gap: [4, 7],
  play(k) {
    const { t0 } = k;
    const m = k.gain(0.55);
    k.out(m, 1, 1.0);
    // Air pushed ahead of the door.
    const n = k.noise('pink'); const wg = k.gain(0); const lp = k.filter('lowpass', 300, 0.7);
    k.chain(n, lp, wg, m);
    lp.frequency.setValueAtTime(300, t0); lp.frequency.exponentialRampToValueAtTime(1400, t0 + 0.12);
    wg.gain.setValueAtTime(0, t0); wg.gain.linearRampToValueAtTime(0.12, t0 + 0.11); wg.gain.linearRampToValueAtTime(0, t0 + 0.13);
    k.play(n, t0, 0.2);
    const ti = t0 + 0.12;
    tone(k, ti, { f: 64, f1: 40, glide: 0.2, peak: 0.95, a: 0.002, tau: 0.14, to: m });
    burst(k, ti, { color: 'white', type: 'lowpass', f: 3800, peak: 0.75, a: 0.0008, tau: 0.025, to: m });
    burst(k, ti, { color: 'pink', type: 'bandpass', f: 280, Q: 0.8, peak: 0.6, a: 0.001, tau: 0.06, to: m });
    // Steel leaf body: band noise, not ringing partials (those read as a bell).
    burst(k, ti + 0.002, { color: 'white', type: 'bandpass', f: 650, Q: 1.0, peak: 0.4, a: 0.001, tau: 0.08, to: m });
    burst(k, ti + 0.004, { color: 'white', type: 'bandpass', f: 1500, Q: 1.3, peak: 0.2, a: 0.0008, tau: 0.05, to: m });
    // Latch catching, frame rattle.
    burst(k, ti + 0.05, { color: 'white', type: 'highpass', f: 3000, peak: 0.3, a: 0.0004, tau: 0.004, to: m });
    for (let i = 0; i < 3; i++) {
      burst(k, ti + 0.11 + i * rnd(0.04, 0.07), { f: rnd(900, 1800), Q: 4, peak: 0.12 / (i + 1), a: 0.0005, tau: 0.007, to: m });
    }
    return 2.2;
  },
};

// Three slow knocks on a steel door (from inside the stairwell). opts.count.
DEFS.knock3 = {
  gap: [2.5, 4.5],
  play(k) {
    const { t0, opts } = k;
    const m = k.gain(1);
    const lp = k.filter('lowpass', 2200, 0.6);
    m.connect(lp);
    k.out(lp, 1, 0.55);
    const count = opts.count ?? 3;
    let t = t0;
    for (let i = 0; i < count; i++) {
      const a = rnd(0.85, 1);
      tone(k, t, { f: 125 * rnd(0.95, 1.05), f1: 82, glide: 0.06, peak: 0.7 * a, a: 0.002, tau: 0.045, to: m });
      burst(k, t, { f: 1200, Q: 1, peak: 0.3 * a, a: 0.0008, tau: 0.012, to: m });
      modes(k, t, [[182, 0.12, 0.13], [267, 0.09, 0.11], [413, 0.06, 0.08], [618, 0.035, 0.06]], a, m);
      t += rnd(0.95, 1.1);   // slow, deliberate
    }
    return (t - t0) + 0.4;
  },
};

// PA relay click + speaker cone pop + a breath of mains hum.
DEFS.paClickOn = {
  gap: [1, 2],
  play(k) {
    const { t0 } = k;
    const m = k.gain(1); k.out(m, 1, 0.3);
    burst(k, t0, { color: 'white', type: 'highpass', f: 2500, peak: 0.35, a: 0.0002, tau: 0.003, to: m });
    tone(k, t0 + 0.004, { f: 140, f1: 90, glide: 0.04, peak: 0.35, a: 0.001, tau: 0.025, to: m });
    const h = k.osc('sine', 100); const hg = k.gain(0);
    h.connect(hg); hg.connect(m);
    hg.gain.setValueAtTime(0, t0); hg.gain.linearRampToValueAtTime(0.03, t0 + 0.02); hg.gain.setTargetAtTime(0, t0 + 0.05, 0.08);
    k.play(h, t0, 0.5);
    return 0.35;
  },
};
DEFS.paClickOff = {
  gap: [1, 2],
  play(k) {
    const { t0 } = k;
    const m = k.gain(1); k.out(m, 1, 0.3);
    burst(k, t0, { color: 'pink', type: 'bandpass', f: 2600, Q: 0.6, peak: 0.12, a: 0.001, tau: 0.05, to: m });
    burst(k, t0 + 0.03, { color: 'white', type: 'highpass', f: 2000, peak: 0.3, a: 0.0002, tau: 0.003, to: m });
    tone(k, t0 + 0.034, { f: 120, f1: 70, glide: 0.04, peak: 0.25, a: 0.001, tau: 0.02, to: m });
    return 0.3;
  },
};

// Dirty contacts: a scatter of clicks and a dropout of hiss. opts.duration.
DEFS.crackle = {
  gap: [0.5, 3],
  play(k) {
    const { t0, opts } = k;
    const D = opts.duration ?? rnd(0.18, 0.32);
    const m = k.gain(opts.level ?? 1); k.out(m, 1, 0.1);
    const n = Math.floor(D * rnd(50, 90));
    for (let i = 0; i < n; i++) {
      const t = t0 + Math.random() * D;
      burst(k, t, { color: 'white', type: 'bandpass', f: rnd(1200, 4200), Q: rnd(0.8, 2), peak: rnd(0.05, 0.3), a: 0.0002, tau: rnd(0.0006, 0.003), to: m });
    }
    burst(k, t0, { color: 'pink', type: 'bandpass', f: 2200, Q: 0.7, peak: 0.06, a: 0.01, tau: D / 3, to: m });
    return D + 0.05;
  },
};

// One footstep on concrete. opts.run, opts.surface ('concrete'|'wet'|'grit'), opts.pan.
DEFS.footstep = {
  gap: [0.45, 0.6],
  play(k) {
    const { t0, opts, ctx } = k;
    const run = !!opts.run;
    const m = k.gain(run ? 1.25 : 1);
    let node = m;
    if (opts.pan && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = opts.pan; m.connect(p); node = p; }
    k.out(node, 1, 0.35);
    const v = rnd(0.8, 1.1);
    // Heel.
    burst(k, t0, { color: 'pink', type: 'lowpass', f: 1400 * rnd(0.8, 1.2), Q: 0.9, peak: 0.5 * v, a: 0.001, tau: run ? 0.014 : 0.02, to: m });
    tone(k, t0, { f: 95 * rnd(0.88, 1.12), f1: 60, glide: 0.05, peak: 0.3 * v, a: 0.001, tau: 0.03, to: m });
    // Toe roll + grit scuff.
    const tt = t0 + (run ? rnd(0.035, 0.05) : rnd(0.06, 0.09));
    burst(k, tt, { color: 'pink', type: 'bandpass', f: 1100 * rnd(0.85, 1.2), Q: 1, peak: 0.18 * v, a: 0.001, tau: 0.012, to: m });
    burst(k, t0 + 0.01, { color: 'white', type: 'highpass', f: 3500, peak: (opts.surface === 'grit' ? 0.12 : 0.05) * v, a: 0.004, tau: 0.03, to: m });
    if (opts.surface === 'wet' && Math.random() < 0.4) {
      burst(k, t0 + 0.005, { color: 'white', type: 'bandpass', f: rnd(1800, 3200), Q: 1.2, peak: 0.09, a: 0.003, tau: 0.035, to: m });
    }
    return 0.35;
  },
};

// Someone running (Dave at the exit): a run of footsteps. opts.duration, opts.approach (gets
// louder). As a loop (audio.loop('runFootsteps')) the 1.4 s runs chain into one runner; audio.js
// adds his panting on top and moves the panner with him.
DEFS.runFootsteps = {
  gap: [0, 0.1],
  play(k) {
    const { t0, opts } = k;
    const D = opts.duration ?? 1.4;
    const m = k.gain(1); k.out(m, 1, 0);   // each step already sends to reverb
    if (opts.approach) { m.gain.setValueAtTime(0.25, t0); m.gain.linearRampToValueAtTime(1, t0 + D); }
    let t = t0, i = 0;
    while (t < t0 + D) {
      const sub = makeKit(k.ctx, t, m, k.wet, { run: true, surface: opts.surface || 'grit', pan: i % 2 ? 0.08 : -0.08 });
      DEFS.footstep.play(sub);
      k.srcs.push(...sub.srcs);
      t += rnd(0.33, 0.39); i++;
    }
    return D + 0.35;
  },
};

// Key ring jingle, key going in, lock turning (an extra). opts.jingleOnly,
// opts.lockOnly.
DEFS.keys = {
  gap: [1.5, 3],
  play(k) {
    const { t0, opts } = k;
    const m = k.gain(1); k.out(m, 1, 0.4);
    const shakes = opts.lockOnly ? [] : [0, rnd(0.25, 0.35), rnd(0.55, 0.7)];
    for (const s of shakes) {
      const n = Math.floor(rnd(6, 10));
      for (let i = 0; i < n; i++) {
        const t = t0 + s + Math.pow(Math.random(), 1.5) * 0.22;
        const f = rnd(2600, 6400), a = rnd(0.03, 0.08);
        modes(k, t, [[f, a, rnd(0.02, 0.06)], [f * 2.76, a * 0.5, 0.02], [f * 1.51, a * 0.4, 0.03]], 1, m, 0);
        burst(k, t, { color: 'white', type: 'highpass', f: 5000, peak: a * 0.6, a: 0.0003, tau: 0.002, to: m });
      }
    }
    if (opts.jingleOnly) return 1.1;
    // Key into the cylinder: a scrape with pin clicks.
    const ti = t0 + (opts.lockOnly ? 0.05 : 1.15);
    const n = k.noise('white'); const g = k.gain(0); const bp = k.filter('bandpass', 2600, 3);
    k.chain(n, bp, g, m);
    bp.frequency.setValueAtTime(2200, ti); bp.frequency.linearRampToValueAtTime(3400, ti + 0.28);
    g.gain.setValueAtTime(0, ti); g.gain.linearRampToValueAtTime(0.07, ti + 0.04); g.gain.linearRampToValueAtTime(0, ti + 0.3);
    k.play(n, ti, 0.35);
    for (let i = 0; i < 5; i++) burst(k, ti + 0.04 + i * 0.05, { color: 'white', type: 'bandpass', f: 4200, Q: 3, peak: 0.12, a: 0.0002, tau: 0.003, to: m });
    // Turn: cam click, then the bolt.
    const tt = ti + 0.55;
    burst(k, tt, { color: 'white', type: 'highpass', f: 2500, peak: 0.25, a: 0.0003, tau: 0.004, to: m });
    tone(k, tt + 0.09, { f: 150, f1: 95, glide: 0.05, peak: 0.45, a: 0.001, tau: 0.045, to: m });
    burst(k, tt + 0.09, { color: 'pink', type: 'lowpass', f: 900, peak: 0.35, a: 0.001, tau: 0.03, to: m });
    return tt - t0 + 0.6;
  },
};

// Out-of-breath panting (Dave running / shouting). opts.cycles (default 3; the loop uses 1 per event).
DEFS.breath = {
  gap: [0.02, 0.15],
  play(k) {
    const { t0, opts } = k;
    const m = k.gain(1); k.out(m, 1, 0.25);
    const cycles = opts.cycles ?? 3;
    let t = t0;
    for (let c = 0; c < cycles; c++) {
      const last = c === cycles - 1 && cycles > 1;
      // Inhale: higher, thinner, quieter.
      const iD = rnd(0.28, 0.36);
      const n1 = k.noise('pink'); const g1 = k.gain(0);
      k.chain(n1, k.filter('bandpass', rnd(1700, 2100), 1.1), k.filter('highpass', 700, 0.7), g1, m);
      g1.gain.setValueAtTime(0, t); g1.gain.linearRampToValueAtTime(0.16, t + iD * 0.7); g1.gain.linearRampToValueAtTime(0, t + iD);
      k.play(n1, t, iD + 0.02);
      t += iD + rnd(0.02, 0.06);
      // Exhale: breathy "hah" with formants and a hint of voice.
      const eD = last ? rnd(0.8, 1.0) : rnd(0.38, 0.5);
      const n2 = k.noise('pink'); const g2 = k.gain(0);
      const f1 = k.filter('bandpass', rnd(750, 900), 1.4), f2 = k.filter('bandpass', rnd(1250, 1500), 1.6);
      n2.connect(f1); n2.connect(f2); f1.connect(g2); f2.connect(g2); g2.connect(m);
      g2.gain.setValueAtTime(0, t); g2.gain.linearRampToValueAtTime(0.5, t + 0.035); g2.gain.setTargetAtTime(0, t + 0.06, eD / 3.5);
      k.play(n2, t, eD + 0.1);
      const vo = k.osc('sawtooth', rnd(105, 125)); const vg = k.gain(0);
      vo.frequency.setValueAtTime(vo.frequency.value, t); vo.frequency.linearRampToValueAtTime(vo.frequency.value * 0.85, t + eD);
      k.chain(vo, k.filter('lowpass', 700, 0.7), vg, m);
      vg.gain.setValueAtTime(0, t); vg.gain.linearRampToValueAtTime(0.025, t + 0.03); vg.gain.setTargetAtTime(0, t + 0.05, eD / 5);
      k.play(vo, t, eD);
      t += eD + rnd(0.04, 0.12);
    }
    return t - t0 + 0.1;
  },
};

// Muffled street: low rumble plus cars hissing past on a wet road.
DEFS.traffic = {
  continuous: true, dur: 8,
  build(k) {
    const { t0 } = k;
    const m = k.gain(1); k.out(m, 1, 0.2);
    const b = k.noise('brown');
    const rl = k.gain(1);
    k.chain(b, k.filter('lowpass', 260, 0.7), rl, k.gain(0.3), m); k.play(b, t0);
    const lfo = k.osc('sine', 0.06); k.chain(lfo, k.gain(0.3), rl.gain); k.play(lfo, t0);
    // Passing cars are events inside this continuous sound.
    k.repeat((t) => {
      const D = rnd(3.5, 6), A = rnd(0.25, 0.6);
      const n = k.noise('pink'), lp = k.filter('lowpass', 300, 0.8), g = k.gain(0);
      k.chain(n, lp, g, m);
      lp.frequency.setValueAtTime(250, t); lp.frequency.linearRampToValueAtTime(rnd(800, 1200), t + D * 0.5); lp.frequency.linearRampToValueAtTime(250, t + D);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(A, t + D * 0.5); g.gain.linearRampToValueAtTime(0, t + D);
      k.play(n, t, D + 0.05);
      // Tyres on wet tarmac: the hiss is what makes it read as "rain-wet street".
      const h = k.noise('white'), hb = k.filter('bandpass', rnd(1600, 2400), 0.7), hg = k.gain(0);
      k.chain(h, hb, hg, m);
      hg.gain.setValueAtTime(0, t + D * 0.15); hg.gain.linearRampToValueAtTime(A * 0.12, t + D * 0.5); hg.gain.linearRampToValueAtTime(0, t + D * 0.85);
      k.play(h, t, D + 0.05);
      return rnd(2.5, 8);
    }, t0 + rnd(0.3, 2));
  },
};

// --- extras (not in the contract list; used by audio.js ambience / available to the director) ---

// Something metal dropped far off in the dark (B1 ambience). Noise clank + thud, no ringing
// partials (tuned modes with a 0.7 s decay sound like a distant bell every 14-32 s).
DEFS.distantClank = {
  gap: [12, 30],
  play(k) {
    const { t0 } = k;
    const m = k.gain(1);
    const lp = k.filter('lowpass', 1300, 0.6); m.connect(lp);
    k.out(lp, 0.5, 1.6);
    const base = rnd(0.8, 1.25);
    tone(k, t0, { f: 90 * base, f1: 55, glide: 0.1, peak: 0.4, a: 0.002, tau: 0.06, to: m });
    burst(k, t0, { color: 'pink', type: 'bandpass', f: 420 * base, Q: 1.0, peak: 0.45, a: 0.001, tau: 0.07, to: m });
    burst(k, t0 + 0.003, { color: 'white', type: 'bandpass', f: 1100 * base, Q: 1.3, peak: 0.25, a: 0.0008, tau: 0.04, to: m });
    if (Math.random() < 0.6) {   // it bounces once
      const tb = t0 + rnd(0.18, 0.3);
      burst(k, tb, { color: 'pink', type: 'bandpass', f: 500 * base, Q: 1.0, peak: 0.2, a: 0.001, tau: 0.04, to: m });
      burst(k, tb, { color: 'pink', type: 'lowpass', f: 900, peak: 0.12, a: 0.001, tau: 0.02, to: m });
    }
    return 2.0;
  },
};

// Breaker/contactor clack and a tube that tries to strike and fails (LIGHTS-FAIL).
DEFS.switchClick = {
  gap: [1, 3],
  play(k) {
    const { t0, opts } = k;
    const m = k.gain(1); k.out(m, 1, 0.6);
    burst(k, t0, { color: 'white', type: 'highpass', f: 1800, peak: 0.4, a: 0.0003, tau: 0.005, to: m });
    tone(k, t0, { f: 120, f1: 80, glide: 0.04, peak: 0.45, a: 0.001, tau: 0.04, to: m });
    if (opts.fail === false) return 0.4;
    // Starters ticking, a tube flickering a buzz, then nothing.
    let t = t0 + 0.4;
    for (let i = 0; i < 3; i++) {
      burst(k, t, { color: 'white', type: 'bandpass', f: 3000, Q: 2, peak: 0.15, a: 0.0003, tau: 0.004, to: m });
      const s = k.osc('sawtooth', 100); const g = k.gain(0);
      k.chain(s, k.filter('bandpass', 1500, 1.5), g, m);
      const bd = rnd(0.05, 0.12);
      g.gain.setValueAtTime(0, t + 0.01); g.gain.linearRampToValueAtTime(0.06, t + 0.02); g.gain.linearRampToValueAtTime(0, t + 0.02 + bd);
      k.play(s, t, bd + 0.05);
      t += rnd(0.35, 0.6);
    }
    return t - t0 + 0.3;
  },
};

registerV5(DEFS);
registerV6(DEFS);

export const SFX_NAMES = Object.keys(DEFS);
// The contract's sfx list (ARCHITECTURE.md, Audio). The rest of SFX_NAMES are extras.
export const CONTRACT_SFX = ['hum', 'drip', 'paBeep', 'paClick', 'relayClick', 'staticBurst', 'lensWhirr', 'deskClick',
  'servo', 'maglock', 'doorSlam', 'doorBang', 'shutterSlam', 'shutterRoll', 'gateMotor', 'knock3', 'knockFast',
  'footstep', 'runFootsteps', 'traffic', 'rain', 'plantHum',
  // sfx_v6.js
  'breakerClunk', 'liftDing', 'liftDoors', 'keyJingle', 'keyTurn', 'paperSlide', 'fireAlarm', 'liftHum'];
export const hasSfx = (name) => Object.prototype.hasOwnProperty.call(DEFS, name);
export const isLoopable = (name) => !!DEFS[name];

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------
// A Repeater schedules events ahead of time; realtime contexts pump it from a timer.
function makeRepeaterHost(ctx) {
  const reps = [];
  let timer = null;
  const host = {
    stopped: false,
    add(fire, firstAt) {
      reps.push({ fire, next: firstAt });
      if (!isOffline(ctx) && !timer) {
        timer = setInterval(() => host.pump(ctx.currentTime + 1.2), 250);
        host.pump(ctx.currentTime + 1.2);
      }
    },
    pump(until) {
      if (host.stopped) return;
      for (const r of reps) {
        let guard = 0;
        while (r.next < until && guard++ < 200) r.next += Math.max(0.05, r.fire(r.next));
      }
    },
    stop() { host.stopped = true; if (timer) clearInterval(timer); timer = null; },
  };
  return host;
}

function fadeOut(ctx, g, when, fade) {
  const p = g.gain;
  p.cancelScheduledValues(when);
  p.setValueAtTime(p.value, when);
  p.setTargetAtTime(0, when, Math.max(0.005, fade / 4));
}

// One-shot. Returns { duration, stop(fadeSec) }.
export function playSfx(ctx, name, { out, rev = null, when, opts = {} } = {}) {
  const def = DEFS[name];
  if (!def) throw new Error(`unknown sfx "${name}"`);
  const t0 = when ?? ctx.currentTime + 0.01;
  const g = ctx.createGain(); g.connect(out);
  const w = rev ? ctx.createGain() : null; if (w) w.connect(rev);
  const k = makeKit(ctx, t0, g, w, opts);
  const host = makeRepeaterHost(ctx);
  k.repeat = (fire, first) => host.add(fire, first);
  let duration;
  if (def.continuous) {
    duration = opts.duration ?? def.dur;
    def.build(k);
    // Fades so a continuous sound can be used as a one-shot without clicks.
    for (const p of [g.gain, ...(w ? [w.gain] : [])]) {
      p.setValueAtTime(0, t0);
      p.linearRampToValueAtTime(1, t0 + Math.min(0.3, duration / 4));
      p.setValueAtTime(1, t0 + duration - Math.min(0.5, duration / 4));
      p.linearRampToValueAtTime(0, t0 + duration);
    }
    host.pump(t0 + duration);
    host.stop();
    k.stopAll(t0 + duration + 0.05);
  } else {
    duration = def.play(k);
  }
  return {
    duration,
    stop(fade = 0.05) {
      const now = ctx.currentTime;
      host.stop();
      fadeOut(ctx, g, now, fade); if (w) fadeOut(ctx, w, now, fade);
      k.stopAll(now + fade + 0.05);
    },
  };
}

// Loop until stop(). Returns { stop(fadeSec), setVolume(v), pump(untilTime) }.
export function loopSfx(ctx, name, { out, rev = null, when, opts = {} } = {}) {
  const def = DEFS[name];
  if (!def) throw new Error(`unknown sfx "${name}"`);
  const t0 = when ?? ctx.currentTime + 0.01;
  const g = ctx.createGain(); g.connect(out);
  const w = rev ? ctx.createGain() : null; if (w) w.connect(rev);
  const fadeIn = opts.fadeIn ?? 0.4;
  for (const p of [g.gain, ...(w ? [w.gain] : [])]) { p.setValueAtTime(0, t0); p.linearRampToValueAtTime(1, t0 + fadeIn); }
  const host = makeRepeaterHost(ctx);
  const kits = [];
  if (def.continuous) {
    const k = makeKit(ctx, t0, g, w, opts);
    k.repeat = (fire, first) => host.add(fire, first);
    def.build(k);
    kits.push(k);
  } else {
    const [gmin, gmax] = def.gap || [0.5, 1.5];
    // Event loops default to one breath/knock group per event.
    const evOpts = name === 'breath' ? { cycles: 1, ...opts } : opts;
    host.add((t) => {
      const k = makeKit(ctx, t, g, w, evOpts);
      k.repeat = () => {};
      const d = def.play(k);
      return d + rnd(gmin, gmax);
    }, t0);
  }
  return {
    pump: (until) => host.pump(until),
    setVolume(v) { /* audio.js scales outside; kept for API symmetry */ g.gain.setTargetAtTime(v, ctx.currentTime, 0.1); },
    stop(fade = 0.5) {
      const now = ctx.currentTime;
      host.stop();
      fadeOut(ctx, g, now, fade); if (w) fadeOut(ctx, w, now, fade);
      for (const k of kits) k.stopAll(now + fade + 0.1);
      // Event sources already stop themselves; disconnect once everything has rung out.
      if (!isOffline(ctx)) setTimeout(() => { try { g.disconnect(); w && w.disconnect(); } catch (e) { /* gone */ } }, (fade + 3) * 1000);
    },
  };
}

// Estimated speaking time for a subtitle when no clip exists (storyboard rule).
export function estimateDuration(text) {
  return Math.max(1.2, 0.065 * String(text || '').length);
}
