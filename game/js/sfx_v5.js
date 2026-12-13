// sfx_v5.js: the PA sounds (lines are subtitles only, so the faint PA beep is how you find the
// speaking camera), Dave's exit, camera/desk details.
// registerV5(DEFS) adds them to sfx.js's table. Same definition format as sfx.js.

import { rnd, burst, tone, modes } from './sfx_kit.js';

export function registerV5(DEFS) {
  // ---------------------------------------------------------------------------
  // PA and camera sounds (lines are subtitles only, so the PA beep is how you find
  // the speaking camera).
  // ---------------------------------------------------------------------------

  // The operator keying his talkback mic: a key-down click, a short burst of band-limited radio
  // static ("kssh") and a key-up click with a squelch tail. Plays on every line, so it stays soft;
  // broadband noise (700 Hz-3.4 kHz) cuts through the 100 Hz tube hum and localises through the
  // HRTF panner better than a pure tone, and does not ring through the reverb like a church bell.
  //   opts.pattern: 'line' (default) one key-up squelch (0.4 s);
  //                 'call' three quick clicks of static: the "find the voice" call (0.5 s).
  //   opts.level: gain multiplier (default 1).
  // SQ_PEAK sets the 'line' burst level that BEEP_REF_DB / TIMING.BEEP_DB are calibrated for in the
  // audio.js chain (offline render, HRTF, BEEP_DB -8): burst RMS -24.5 dB at 3 m, -26.7 dB at 15 m.
  const SQ_PEAK = 0.2;
  DEFS.paBeep = {
    gap: [1.5, 3],
    play(k) {
      const { t0, opts } = k;
      const m = k.gain(opts.level ?? 1);
      k.out(m, 1, 0.18);
      const click = (t, a) => {
        burst(k, t, { color: 'white', type: 'bandpass', f: 2600, Q: 0.9, peak: 0.16 * a, a: 0.0002, tau: 0.0025, to: m });
        burst(k, t + 0.001, { color: 'pink', type: 'lowpass', f: 900, peak: 0.08 * a, a: 0.0005, tau: 0.006, to: m });
      };
      // Static: white noise through the radio's passband, flat gate with a little grain.
      const squelch = (t, d, a, fc) => {
        const n = k.noise('white'), g = k.gain(0);
        k.chain(n, k.filter('highpass', 700, 0.7), k.filter('bandpass', fc, 0.9), k.filter('lowpass', 3400, 0.7), g, m);
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(a, t + 0.006);
        for (let x = t + 0.02; x < t + d - 0.01; x += 0.012) g.gain.setValueAtTime(a * rnd(0.7, 1), x);
        g.gain.setValueAtTime(a, t + d - 0.008);
        g.gain.setTargetAtTime(0, t + d - 0.008, 0.012);
        k.play(n, t, d + 0.12);
      };
      const a = SQ_PEAK;
      if (opts.pattern === 'call') {
        [1500, 1800, 2150].forEach((fc, i) => { const t = t0 + 0.02 + i * 0.14; click(t, 0.8); squelch(t + 0.004, 0.07, a * 0.9, fc); });
        return 0.02 + 2 * 0.14 + 0.2;
      }
      click(t0 + 0.01, 1);
      squelch(t0 + 0.015, 0.17, a, 1700);
      click(t0 + 0.19, 0.7);
      squelch(t0 + 0.195, 0.05, a * 0.45, 2200);   // squelch tail as the key comes up
      return 0.4;
    },
  };

  // Aliases under the contract's names.
  DEFS.paClick = DEFS.paClickOn;
  DEFS.plantHum = DEFS.plantRoomHum;

  // A camera relay latching when it links to you: two small mechanical ticks.
  DEFS.relayClick = {
    gap: [1, 2],
    play(k) {
      const { t0 } = k;
      const m = k.gain(0.8); k.out(m, 1, 0.25);
      burst(k, t0, { color: 'white', type: 'highpass', f: 2600, peak: 0.3, a: 0.0002, tau: 0.0025, to: m });
      tone(k, t0, { f: 1900, peak: 0.05, a: 0.0005, tau: 0.01, to: m });
      const t1 = t0 + rnd(0.025, 0.035);
      burst(k, t1, { color: 'white', type: 'bandpass', f: 3800, Q: 1.5, peak: 0.18, a: 0.0002, tau: 0.002, to: m });
      tone(k, t1, { f: 210, f1: 150, glide: 0.02, peak: 0.12, a: 0.001, tau: 0.012, to: m });
      return 0.25;
    },
  };

  // CCTV feed static: band noise with dropouts. opts.duration (default 0.35 s).
  DEFS.staticBurst = {
    gap: [1, 3],
    play(k) {
      const { t0, opts } = k;
      const D = opts.duration ?? 0.35;
      const m = k.gain(0); k.out(m, 1, 0.1);
      const n = k.noise('white');
      k.chain(n, k.filter('highpass', 500, 0.7), k.filter('lowpass', 6500, 0.7), m);
      // Choppy envelope: random level every ~20 ms.
      let t = t0;
      m.gain.setValueAtTime(0, t);
      while (t < t0 + D) {
        m.gain.linearRampToValueAtTime(Math.random() < 0.15 ? 0.02 : rnd(0.08, 0.2), t + 0.004);
        t += rnd(0.012, 0.03);
      }
      m.gain.linearRampToValueAtTime(0, t0 + D + 0.02);
      k.play(n, t0, D + 0.05);
      return D + 0.06;
    },
  };

  // Lens focus motor: a tiny whine that rises, then a tick when it settles.
  DEFS.lensWhirr = {
    gap: [1, 3],
    play(k) {
      const { t0, opts } = k;
      const D = opts.duration ?? 0.42;
      const m = k.gain(1); k.out(m, 1, 0.2);
      const o = k.osc('sawtooth', 160);
      o.frequency.setValueAtTime(160, t0);
      o.frequency.exponentialRampToValueAtTime(260, t0 + D);
      const wob = k.osc('sine', 38); k.chain(wob, k.gain(14), o.frequency);
      const g = k.gain(0);
      k.chain(o, k.filter('bandpass', 2100, 3), g, m);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.12, t0 + 0.04);
      g.gain.setValueAtTime(0.12, t0 + D - 0.05);
      g.gain.linearRampToValueAtTime(0, t0 + D);
      k.play(o, t0, D + 0.02); k.play(wob, t0, D + 0.02);
      burst(k, t0 + D, { color: 'white', type: 'highpass', f: 3000, peak: 0.1, a: 0.0002, tau: 0.002, to: m });
      return D + 0.12;
    },
  };

  // The guard at his desk: a mouse/key click (heard through the open PA mic).
  DEFS.deskClick = {
    gap: [0.15, 0.6],
    play(k) {
      const { t0, opts } = k;
      const m = k.gain(1); k.out(m, 1, 0.05);
      const n = opts.count ?? (Math.random() < 0.5 ? 1 : 2);
      let t = t0;
      for (let i = 0; i < n; i++) {
        burst(k, t, { color: 'white', type: 'bandpass', f: rnd(3000, 4200), Q: 1.4, peak: 0.16, a: 0.0002, tau: 0.002, to: m });
        burst(k, t + 0.035, { color: 'white', type: 'bandpass', f: rnd(2200, 3000), Q: 1.4, peak: 0.07, a: 0.0002, tau: 0.002, to: m });
        t += rnd(0.11, 0.17);
      }
      return t - t0 + 0.05;
    },
  };

  // PTZ camera panning to look: stepper whine with fine ticks. opts.duration (default 0.8 s).
  DEFS.servo = {
    gap: [1, 3],
    play(k) {
      const { t0, opts } = k;
      const D = opts.duration ?? 0.8;
      const m = k.gain(1); k.out(m, 1, 0.3);
      const o = k.osc('square', 310);
      o.frequency.setValueAtTime(260, t0);
      o.frequency.linearRampToValueAtTime(330, t0 + 0.12);
      o.frequency.setValueAtTime(330, t0 + D - 0.12);
      o.frequency.linearRampToValueAtTime(240, t0 + D);
      const g = k.gain(0);
      k.chain(o, k.filter('bandpass', 1300, 2.5), g, m);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.07, t0 + 0.05);
      g.gain.setValueAtTime(0.07, t0 + D - 0.06);
      g.gain.linearRampToValueAtTime(0, t0 + D);
      k.play(o, t0, D + 0.02);
      for (let t = t0 + 0.03; t < t0 + D; t += 0.045) {
        burst(k, t, { color: 'white', type: 'bandpass', f: 4200, Q: 3, peak: 0.03, a: 0.0002, tau: 0.0015, to: m });
      }
      burst(k, t0 + D, { color: 'pink', type: 'bandpass', f: 1500, Q: 1, peak: 0.12, a: 0.0005, tau: 0.006, to: m });
      return D + 0.1;
    },
  };

  // Door maglock releasing: the magnet's mains buzz cuts, the armature drops (clunk),
  // the door eases off the frame. opts.lock: the reverse (magnet grabs: clunk then buzz).
  DEFS.maglock = {
    gap: [2, 4],
    play(k) {
      const { t0, opts } = k;
      const m = k.gain(0.7); k.out(m, 1, 0.6);
      const buzz = (ta, tb) => {
        const o = k.osc('sawtooth', 100); const g = k.gain(0);
        k.chain(o, k.filter('bandpass', 600, 2), g, m);
        g.gain.setValueAtTime(0, ta); g.gain.linearRampToValueAtTime(0.05, ta + 0.02);
        g.gain.setValueAtTime(0.05, tb - 0.01); g.gain.linearRampToValueAtTime(0, tb);
        k.play(o, ta, tb - ta + 0.02);
      };
      const clunk = (t) => {
        burst(k, t, { color: 'white', type: 'highpass', f: 2000, peak: 0.45, a: 0.0003, tau: 0.005, to: m });
        tone(k, t, { f: 150, f1: 95, glide: 0.05, peak: 0.6, a: 0.001, tau: 0.05, to: m });
        burst(k, t + 0.004, { color: 'pink', type: 'lowpass', f: 700, peak: 0.5, a: 0.002, tau: 0.035, to: m });
        modes(k, t, [[640, 0.07, 0.14], [1130, 0.05, 0.1], [1980, 0.03, 0.06]], 1, m);
      };
      if (opts.lock) {
        clunk(t0);
        buzz(t0 + 0.02, t0 + 0.35);
        return 0.9;
      }
      buzz(t0, t0 + 0.28);
      clunk(t0 + 0.28);
      // The door settles off the frame: a short low thud.
      tone(k, t0 + 0.42, { f: 85, f1: 60, glide: 0.08, peak: 0.25, a: 0.004, tau: 0.06, to: m });
      return 1.1;
    },
  };

  // A steel door kicked/flung open against the wall (Dave bursting out of the stairwell):
  // push-bar clack, the leaf swinging, then the bang of the door hitting the wall + rattle.
  DEFS.doorBang = {
    gap: [4, 7],
    play(k) {
      const { t0 } = k;
      const m = k.gain(0.55); k.out(m, 1, 1.0);
      // Panic bar.
      burst(k, t0, { color: 'white', type: 'highpass', f: 1800, peak: 0.5, a: 0.0003, tau: 0.006, to: m });
      tone(k, t0, { f: 240, f1: 170, glide: 0.03, peak: 0.4, a: 0.001, tau: 0.03, to: m });
      modes(k, t0, [[1250, 0.06, 0.08], [2100, 0.04, 0.05]], 1, m);
      // Air of the swing.
      const n = k.noise('pink'); const wg = k.gain(0); const lp = k.filter('lowpass', 500, 0.7);
      k.chain(n, lp, wg, m);
      wg.gain.setValueAtTime(0, t0 + 0.04); wg.gain.linearRampToValueAtTime(0.1, t0 + 0.2); wg.gain.linearRampToValueAtTime(0, t0 + 0.24);
      k.play(n, t0, 0.3);
      // Leaf hits the wall.
      const ti = t0 + 0.24;
      tone(k, ti, { f: 80, f1: 45, glide: 0.18, peak: 0.9, a: 0.002, tau: 0.12, to: m });
      burst(k, ti, { color: 'white', type: 'lowpass', f: 4500, peak: 0.8, a: 0.0006, tau: 0.02, to: m });
      burst(k, ti, { color: 'pink', type: 'bandpass', f: 350, Q: 0.8, peak: 0.6, a: 0.001, tau: 0.05, to: m });
      modes(k, ti, [[173, 0.13, 0.45], [289, 0.1, 0.38], [452, 0.08, 0.3], [690, 0.06, 0.22], [1010, 0.045, 0.15], [1530, 0.03, 0.09]], 1, m);
      // Bounce back and rattle.
      const tb = ti + rnd(0.16, 0.22);
      tone(k, tb, { f: 90, f1: 60, glide: 0.1, peak: 0.3, a: 0.002, tau: 0.06, to: m });
      for (let i = 0; i < 4; i++) {
        burst(k, tb + 0.05 + i * rnd(0.04, 0.07), { f: rnd(900, 2000), Q: 4, peak: 0.14 / (i + 1), a: 0.0005, tau: 0.007, to: m });
      }
      return 2.2;
    },
  };

  // Fast pounding on the stairwell door: fists, harder and irregular. opts.count (default 5).
  DEFS.knockFast = {
    gap: [1.2, 2.2],
    play(k) {
      const { t0, opts } = k;
      const m = k.gain(1);
      const lp = k.filter('lowpass', 2600, 0.6);
      m.connect(lp);
      k.out(lp, 1, 0.6);
      const count = opts.count ?? 5;
      let t = t0;
      for (let i = 0; i < count; i++) {
        const a = rnd(0.8, 1);
        tone(k, t, { f: 115 * rnd(0.92, 1.06), f1: 70, glide: 0.06, peak: 0.8 * a, a: 0.002, tau: 0.05, to: m });
        burst(k, t, { color: 'pink', type: 'bandpass', f: 900, Q: 0.9, peak: 0.35 * a, a: 0.0008, tau: 0.015, to: m });
        modes(k, t, [[182, 0.14, 0.14], [267, 0.1, 0.12], [413, 0.07, 0.09], [618, 0.04, 0.06]], a, m);
        t += rnd(0.17, 0.26);
      }
      return (t - t0) + 0.4;
    },
  };

  // Rain on the street beyond the exit: wide hiss, gutter splatter, scattered drops.
  DEFS.rain = {
    continuous: true, dur: 6,
    build(k) {
      const { t0 } = k;
      const m = k.gain(1); k.out(m, 1, 0.15);
      const h = k.noise('pink');
      k.chain(h, k.filter('highpass', 900, 0.6), k.filter('lowpass', 7500, 0.6), k.gain(0.16), m);
      const lo = k.noise('brown');
      k.chain(lo, k.filter('lowpass', 320, 0.7), k.gain(0.12), m);
      // Slow swell, like gusts.
      const lfo = k.osc('sine', rnd(0.07, 0.12)); k.chain(lfo, k.gain(0.2), m.gain);
      for (const s of [h, lo, lfo]) k.play(s, t0);
      // Drops on metal/puddles: small events inside the bed.
      k.repeat((t) => {
        const n = 1 + Math.floor(Math.random() * 3);
        for (let i = 0; i < n; i++) {
          const tt = t + Math.random() * 0.08;
          if (Math.random() < 0.5) tone(k, tt, { f: rnd(1800, 3800), f1: rnd(2500, 5000), glide: 0.02, peak: rnd(0.02, 0.05), a: 0.0005, tau: 0.01, to: m });
          else burst(k, tt, { color: 'white', type: 'bandpass', f: rnd(2500, 6000), Q: 2, peak: rnd(0.03, 0.07), a: 0.0003, tau: 0.004, to: m });
        }
        return rnd(0.04, 0.16);
      }, t0 + 0.05);
    },
  };
}
