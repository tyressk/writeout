// sfx_v6.js: the lift, breaker, key, paper and fire-alarm sounds. registerV6(DEFS) adds them to sfx.js's table.
// Same definition format as sfx.js (continuous: build(k) / event: play(k) -> seconds).
//   one-shots: breakerClunk liftDing liftDoors keyJingle keyTurn paperSlide
//   loops:     fireAlarm (electric bell, loud but band-limited so it never shrieks), liftHum
// All synthesized, no files.

import { rnd, burst, tone, modes } from './sfx_kit.js';

export function registerV6(DEFS) {
  // A big breaker handle thrown back up (heard at the board, from the desk reset): spring snap,
  // the handle hitting its stop, a low enclosure thump and a short contactor buzz.
  DEFS.breakerClunk = {
    gap: [2, 4],
    play(k) {
      const { t0 } = k;
      const m = k.gain(0.75); k.out(m, 1, 0.5);
      burst(k, t0, { color: 'white', type: 'highpass', f: 2600, peak: 0.55, a: 0.0002, tau: 0.004, to: m });
      tone(k, t0 + 0.004, { f: 210, f1: 120, glide: 0.04, peak: 0.7, a: 0.001, tau: 0.045, to: m });
      burst(k, t0 + 0.006, { color: 'pink', type: 'lowpass', f: 900, peak: 0.55, a: 0.002, tau: 0.04, to: m });
      modes(k, t0 + 0.004, [[520, 0.06, 0.12], [910, 0.05, 0.09], [1730, 0.035, 0.06], [2620, 0.02, 0.04]], 1, m);
      // Steel cabinet answering.
      tone(k, t0 + 0.02, { f: 72, f1: 55, glide: 0.1, peak: 0.35, a: 0.004, tau: 0.1, to: m });
      // Contactor pulling in somewhere behind the board: 100 Hz buzz, a quarter second.
      const o = k.osc('sawtooth', 100); const g = k.gain(0);
      k.chain(o, k.filter('bandpass', 500, 1.5), g, m);
      const tb = t0 + 0.12;
      g.gain.setValueAtTime(0, tb); g.gain.linearRampToValueAtTime(0.05, tb + 0.02);
      g.gain.setValueAtTime(0.05, tb + 0.22); g.gain.linearRampToValueAtTime(0, tb + 0.3);
      k.play(o, tb, 0.32);
      return 0.9;
    },
  };

  // Lift arrival chime: one soft bell "ding" (two struck partial sets a third apart).
  DEFS.liftDing = {
    gap: [3, 5],
    play(k) {
      const { t0 } = k;
      const m = k.gain(0.5); k.out(m, 1, 0.5);
      const bell = (t, f, a) => modes(k, t, [[f, 0.16 * a, 0.55], [f * 2.0, 0.05 * a, 0.3], [f * 2.76, 0.035 * a, 0.18], [f * 5.4, 0.012 * a, 0.07]], 1, m, 0.001);
      bell(t0 + 0.01, 1046.5, 1);
      bell(t0 + 0.34, 830.6, 0.9);
      return 2.4;
    },
  };

  // Lift doors sliding open: motor whine up, rubber-wheel rumble, soft stop thud.
  DEFS.liftDoors = {
    gap: [3, 6],
    play(k) {
      const { t0, opts } = k;
      const dur = opts.duration ?? 1.5;
      const m = k.gain(0.6); k.out(m, 1, 0.35);
      const o = k.osc('sawtooth', 160); const og = k.gain(0);
      k.chain(o, k.filter('bandpass', 700, 2.2), og, m);
      o.frequency.setValueAtTime(140, t0);
      o.frequency.linearRampToValueAtTime(230, t0 + dur * 0.4);
      o.frequency.linearRampToValueAtTime(150, t0 + dur);
      og.gain.setValueAtTime(0, t0); og.gain.linearRampToValueAtTime(0.03, t0 + 0.15);
      og.gain.setValueAtTime(0.03, t0 + dur - 0.2); og.gain.linearRampToValueAtTime(0, t0 + dur);
      k.play(o, t0, dur + 0.05);
      const n = k.noise('brown'); const ng = k.gain(0);
      k.chain(n, k.filter('lowpass', 380, 0.8), ng, m);
      ng.gain.setValueAtTime(0, t0); ng.gain.linearRampToValueAtTime(0.22, t0 + 0.2);
      ng.gain.setValueAtTime(0.22, t0 + dur - 0.25); ng.gain.linearRampToValueAtTime(0, t0 + dur);
      k.play(n, t0, dur + 0.05);
      tone(k, t0 + dur, { f: 95, f1: 60, glide: 0.08, peak: 0.35, a: 0.003, tau: 0.07, to: m });
      burst(k, t0 + dur, { color: 'pink', type: 'lowpass', f: 1200, peak: 0.2, a: 0.001, tau: 0.03, to: m });
      return dur + 0.5;
    },
  };

  // A key ring picked up: a handful of small bright metal taps on top of each other.
  DEFS.keyJingle = {
    gap: [1, 2],
    play(k) {
      const { t0, opts } = k;
      const m = k.gain(0.5); k.out(m, 1, 0.25);
      const n = opts.count ?? 9;
      let t = t0;
      for (let i = 0; i < n; i++) {
        const a = rnd(0.4, 1);
        modes(k, t, [[rnd(2600, 3400), 0.05 * a, 0.05], [rnd(4300, 5600), 0.035 * a, 0.035], [rnd(6800, 8200), 0.02 * a, 0.02]], 1, m, 0.02);
        burst(k, t, { color: 'white', type: 'highpass', f: 5000, peak: 0.05 * a, a: 0.0002, tau: 0.003, to: m });
        t += rnd(0.025, 0.09);
      }
      return (t - t0) + 0.25;
    },
  };

  // Key into the fire door lock and turned: scrape in, two pin clicks, the bolt throwing.
  DEFS.keyTurn = {
    gap: [2, 4],
    play(k) {
      const { t0 } = k;
      const m = k.gain(0.65); k.out(m, 1, 0.4);
      const s = k.noise('white'); const sg = k.gain(0);
      k.chain(s, k.filter('bandpass', 3800, 1.6), sg, m);
      sg.gain.setValueAtTime(0, t0); sg.gain.linearRampToValueAtTime(0.06, t0 + 0.05);
      sg.gain.linearRampToValueAtTime(0, t0 + 0.22);
      k.play(s, t0, 0.25);
      for (const dt of [0.07, 0.13, 0.18]) burst(k, t0 + dt, { color: 'white', type: 'bandpass', f: 4200, Q: 3, peak: 0.08, a: 0.0002, tau: 0.004, to: m });
      const tb = t0 + 0.42;
      burst(k, tb, { color: 'white', type: 'highpass', f: 1800, peak: 0.4, a: 0.0003, tau: 0.006, to: m });
      tone(k, tb, { f: 260, f1: 150, glide: 0.04, peak: 0.45, a: 0.001, tau: 0.04, to: m });
      modes(k, tb, [[760, 0.05, 0.1], [1420, 0.035, 0.07], [2350, 0.02, 0.05]], 1, m);
      return 0.85;
    },
  };

  // A sheet of paper pushed under a door: a short dry swish that slows to a stop.
  DEFS.paperSlide = {
    gap: [2, 4],
    play(k) {
      const { t0 } = k;
      const m = k.gain(0.7); k.out(m, 1, 0.3);
      const n = k.noise('pink'); const bp = k.filter('bandpass', 2600, 0.8); const g = k.gain(0);
      k.chain(n, k.filter('highpass', 700, 0.7), bp, g, m);
      bp.frequency.setValueAtTime(3200, t0); bp.frequency.exponentialRampToValueAtTime(1500, t0 + 0.75);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.32, t0 + 0.08);
      g.gain.linearRampToValueAtTime(0.2, t0 + 0.45);
      g.gain.linearRampToValueAtTime(0, t0 + 0.8);
      k.play(n, t0, 0.85);
      // Fingertip flick at the end.
      burst(k, t0 + 0.78, { color: 'white', type: 'bandpass', f: 2000, Q: 1.2, peak: 0.08, a: 0.0005, tau: 0.01, to: m });
      return 1.0;
    },
  };

  // Fire alarm: an electric bell (hammer ~17 strikes/s on a gong). Loud, but the gong partials sit
  // 900-3500 Hz and are low-passed, so it reads as "alarm" without stabbing the ears.
  DEFS.fireAlarm = {
    continuous: true, dur: 4,
    build(k) {
      const { t0, opts } = k;
      const m = k.gain(opts.level ?? 0.55);
      const lp = k.filter('lowpass', 5200, 0.6);
      m.connect(lp); k.out(lp, 1, 0.55);
      const rate = opts.rate ?? 17;
      const base = opts.f ?? 1180;
      k.repeat((t) => {
        modes(k, t, [[base, 0.09, 0.05], [base * 1.52, 0.05, 0.035], [base * 2.31, 0.03, 0.025], [base * 2.98, 0.015, 0.015]], rnd(0.85, 1), m, 0.002);
        burst(k, t, { color: 'white', type: 'bandpass', f: 3000, Q: 1, peak: 0.025, a: 0.0003, tau: 0.003, to: m });
        return 1 / rate * rnd(0.97, 1.03);
      }, t0 + 0.01);
    },
  };

  // Lift machinery with power back: a low motor hum and a faint transformer whine.
  DEFS.liftHum = {
    continuous: true, dur: 3,
    build(k) {
      const { t0 } = k;
      const m = k.gain(0.6); k.out(m, 1, 0.12);
      const a = k.osc('sine', 50); k.chain(a, k.gain(0.05), m);
      const b = k.osc('sine', 150); k.chain(b, k.gain(0.02), m);
      const c = k.osc('sawtooth', 100); k.chain(c, k.filter('bandpass', 420, 2), k.gain(0.012), m);
      const lfo = k.osc('sine', rnd(0.2, 0.35)); k.chain(lfo, k.gain(0.12), m.gain);
      for (const s of [a, b, c, lfo]) k.play(s, t0);
    },
  };
}

export const V6_SFX = ['breakerClunk', 'liftDing', 'liftDoors', 'keyJingle', 'keyTurn', 'paperSlide', 'fireAlarm', 'liftHum'];
