// sfx_kit.js: the synthesis primitives and the generated garage reverb shared by sfx.js,
// sfx_v5.js and sfx_v6.js. Pure WebAudio (no three.js), so it renders in an OfflineAudioContext for tests.

const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const isOffline = (ctx) => typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;

// ---------------------------------------------------------------------------
// Shared buffers (per context)
// ---------------------------------------------------------------------------
const NOISE = new WeakMap();
function noiseBuffer(ctx, color = 'white') {
  let m = NOISE.get(ctx);
  if (!m) NOISE.set(ctx, (m = {}));
  if (m[color]) return m[color];
  const sr = ctx.sampleRate, len = Math.floor(sr * 4), xf = Math.floor(sr * 0.05);
  const buf = ctx.createBuffer(2, len, sr);
  const d = new Float32Array(len + xf);
  for (let ch = 0; ch < 2; ch++) {
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < len + xf; i++) {
      const w = Math.random() * 2 - 1;
      if (color === 'white') d[i] = w;
      else if (color === 'pink') {        // Paul Kellet's refined pink filter
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520; b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.0168980;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      } else {                            // brown: leaky integrator
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.5;
      }
    }
    // Seamless loop: generate xf extra samples and fold them over the start, so the
    // sample after d[len-1] (= the start) continues the signal (brown noise would click).
    const out = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) out[i] = d[i];
    for (let i = 0; i < xf; i++) {
      const a = i / xf;
      out[i] = d[i] * a + d[len + i] * (1 - a);
    }
  }
  return (m[color] = buf);
}

const CURVES = new Map();
function softClipCurve(drive) {
  if (CURVES.has(drive)) return CURVES.get(drive);
  const n = 2048, c = new Float32Array(n), norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(x * drive) / norm;
  }
  CURVES.set(drive, c);
  return c;
}
export { softClipCurve };

// ---------------------------------------------------------------------------
// Kit: small helpers bound to one sound instance. Tracks its sources so a
// continuous sound can be stopped as a whole.
// ---------------------------------------------------------------------------
function makeKit(ctx, t0, dry, wet, opts) {
  const srcs = [];
  const k = {
    ctx, t0, dry, wet, opts, srcs,
    gain(v = 1, to) {
      const g = ctx.createGain(); g.gain.value = v;
      if (to) g.connect(to);
      return g;
    },
    filter(type, f, Q = 0.707, dB = 0) {
      const b = ctx.createBiquadFilter();
      b.type = type; b.frequency.value = f; b.Q.value = Q; b.gain.value = dB;
      return b;
    },
    chain(...nodes) {
      for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
      return nodes[nodes.length - 1];
    },
    osc(type, f) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
      srcs.push(o); return o;
    },
    noise(color = 'white') {
      const s = ctx.createBufferSource();
      s.buffer = noiseBuffer(ctx, color); s.loop = true;
      srcs.push(s); return s;
    },
    // Start a source at t (random buffer offset so repeated noise never repeats).
    play(src, t, dur) {
      if (src.buffer) src.start(t, Math.random() * (src.buffer.duration - 0.2));
      else src.start(t);
      if (dur != null) src.stop(t + dur);
    },
    // Route a node to the dry output and (optionally) the reverb send.
    out(node, dryAmt = 1, wetAmt = 0) {
      if (dryAmt > 0) node.connect(k.gain(dryAmt, dry));
      if (wet && wetAmt > 0) node.connect(k.gain(wetAmt, wet));
      return node;
    },
    stopAll(t) { for (const s of srcs) { try { s.stop(t); } catch (e) { /* not started */ } } },
  };
  return k;
}

// Percussive envelope: linear attack, exponential decay (time constant tau).
function hit(p, t, peak, a, tau) {
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, t + a);
  p.setTargetAtTime(0, t + a, tau);
}
// Noise burst through a filter. Returns the envelope gain node (already connected to o.to).
function burst(k, t, o) {
  const n = k.noise(o.color || 'white');
  let node = n;
  const f1 = k.filter(o.type || 'bandpass', o.f, o.Q ?? 0.707);
  node.connect(f1); node = f1;
  if (o.type2) { const f2 = k.filter(o.type2, o.f2, o.Q2 ?? 0.707); node.connect(f2); node = f2; }
  const g = k.gain(0);
  node.connect(g);
  const a = o.a ?? 0.001;
  hit(g.gain, t, o.peak, a, o.tau);
  g.connect(o.to);
  k.play(n, t, a + o.tau * 8 + 0.02);
  return g;
}
// Pitched blip with optional glide.
function tone(k, t, o) {
  const s = k.osc(o.type || 'sine', o.f);
  if (o.f1) {
    s.frequency.setValueAtTime(o.f, t);
    s.frequency.exponentialRampToValueAtTime(o.f1, t + (o.glide ?? 0.1));
  }
  const g = k.gain(0);
  const a = o.a ?? 0.001;
  hit(g.gain, t, o.peak, a, o.tau);
  s.connect(g); g.connect(o.to);
  k.play(s, t, a + o.tau * 8 + 0.02);
  return g;
}
// Inharmonic ringing partials (struck metal). list: [[freq, amp, tau], ...]
function modes(k, t, list, scale, to, detune = 0.006) {
  for (const [f, amp, tau] of list) {
    tone(k, t, { f: f * (1 + rnd(-detune, detune)), peak: amp * scale, a: 0.0015, tau, to });
  }
}
// Feedback echo (slap between parallel concrete walls).
function echo(k, input, { time, fb, lp, to }) {
  const d = k.ctx.createDelay(2); d.delayTime.value = time;
  const f = k.filter('lowpass', lp, 0.5);
  const g = k.gain(fb);
  input.connect(d); d.connect(f); f.connect(g); g.connect(d);
  f.connect(to);
}

// ---------------------------------------------------------------------------
// Garage reverb: generated impulse response.
// ---------------------------------------------------------------------------
const REVERB_PRESETS = {
  // rt60: seconds to -60 dB; damp: HF cutoff at t=0, falls over time (concrete eats highs);
  // flutter: period of the floor/ceiling flutter echo (3 m slab gap ~ 17.5 ms).
  B2:     { seconds: 3.4, rt60: 2.6, damp: 7000, flutter: 0.0175, flutterGain: 0.28, early: 1.0 },
  B1:     { seconds: 4.2, rt60: 3.4, damp: 4500, flutter: 0.0175, flutterGain: 0.32, early: 1.0 },
  STREET: { seconds: 2.0, rt60: 1.4, damp: 6000, flutter: 0.012,  flutterGain: 0.2,  early: 0.7 },
  EXIT:   { seconds: 2.4, rt60: 1.7, damp: 6000, flutter: 0.014,  flutterGain: 0.22, early: 0.8 },   // the exit hall
  big:    { seconds: 6.0, rt60: 5.0, damp: 5000, flutter: 0.0175, flutterGain: 0.3,  early: 1.2 },
};
export function makeImpulse(ctx, preset = 'B2') {
  const p = typeof preset === 'string' ? (REVERB_PRESETS[preset] || REVERB_PRESETS.B2) : preset;
  const sr = ctx.sampleRate, len = Math.floor(sr * p.seconds);
  const buf = ctx.createBuffer(2, len, sr);
  const early = [0.009, 0.014, 0.021, 0.029, 0.037, 0.048, 0.061, 0.077, 0.094, 0.118];
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let y = 0;
    const pre = Math.floor(sr * 0.006);
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / sr;
      const env = Math.pow(10, (-3 * t) / p.rt60);
      // High frequencies decay faster than lows: the lowpass closes over time.
      const fc = 350 + p.damp * Math.exp(-t / (p.rt60 * 0.3));
      const a = Math.exp((-TAU * fc) / sr);
      y = (1 - a) * (Math.random() * 2 - 1) + a * y;
      const fadeIn = Math.min(1, t / 0.012);
      d[i] = y * env * fadeIn * (1 + 2.5 * (1 - a));   // rough make-up for the filter loss
    }
    // Discrete early reflections (pillars, walls), different per ear for width.
    for (const e of early) {
      const idx = Math.floor((e + rnd(-0.002, 0.002) + (ch ? 0.0013 : 0)) * sr);
      if (idx < len) d[idx] += (Math.random() < 0.5 ? -1 : 1) * p.early * 0.5 * Math.exp(-e / 0.06);
    }
    // Flutter echo between floor and ceiling: the metallic ring of a parking garage.
    const fl = Math.floor(sr * p.flutter);
    for (let i = fl; i < len; i++) d[i] += p.flutterGain * d[i - fl];
  }
  return buf;
}
const IR_CACHE = new WeakMap();   // ctx -> { preset: AudioBuffer }
export function createReverb(ctx, preset = 'B2') {
  const c = ctx.createConvolver();
  c.normalize = true;
  let m = IR_CACHE.get(ctx);
  if (!m) IR_CACHE.set(ctx, (m = {}));
  // Reuse the impulse per context: building one costs ~20 ms of CPU.
  if (typeof preset !== 'string') c.buffer = makeImpulse(ctx, preset);
  else c.buffer = m[preset] || (m[preset] = makeImpulse(ctx, preset));
  return c;
}

export { TAU, rnd, pick, isOffline, noiseBuffer, makeKit, hit, burst, tone, modes, echo, REVERB_PRESETS };
