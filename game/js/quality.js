// quality.js: the Low / Medium / High render tier (no THREE import: node tests can load it).
// Lookup order: ?q=low|medium|high (aliases med, hi) > localStorage['writeout.quality'] > Auto.
// Auto (assess()): the browser's GPU class (WebGL renderer string), CPU cores, device memory, max texture
// size and screen load (pixels each tier would render), then GET /api/system (server/sysinfo.py): when the page is
// served from this machine and the local llama-servers use its GPU (or its CPU with few cores, or free
// RAM is low), one step down so Dave's replies stay quick. main.js may lower it once more after
// measuring the first seconds of play; nothing ever raises it.
// Runtime-safe parts (pixel ratio, light budget, shadows) apply at once; antialiasing, Lambert vs
// Standard materials and texture sizes are fixed when the world is built (needsReload).

export const TIERS = ['low', 'medium', 'high'];
const KEY = 'writeout.quality';

const PARAMS = {
  low: {
    antialias: false, dprCap: 0.85, maxPointLights: 5, lambert: true, shadows: false, shadowMapSize: 0,
    aniso: 2, texScale: 0.5, tyreSeg: 12, fovRays: 64,
    deskFeed: { w: 256, h: 144, fps: 4 }, deskTiles: { w: 160, h: 90, fps: 1 }, faceTex: 48, npcFaceTex: 64,
  },
  medium: {
    antialias: true, dprCap: 1.25, maxPointLights: Infinity, lambert: false, shadows: false, shadowMapSize: 0,
    aniso: 8, texScale: 1, tyreSeg: 18, fovRays: 96,
    deskFeed: { w: 320, h: 180, fps: 6 }, deskTiles: { w: 192, h: 108, fps: 1 }, faceTex: 64, npcFaceTex: 128,
  },
  high: {
    antialias: true, dprCap: 2, maxPointLights: Infinity, lambert: false, shadows: true, shadowMapSize: 1024,
    aniso: 16, texScale: 2, tyreSeg: 24, fovRays: 128,
    deskFeed: { w: 480, h: 270, fps: 10 }, deskTiles: { w: 256, h: 144, fps: 2 }, faceTex: 64, npcFaceTex: 128,
  },
};
const ALIAS = { low: 'low', lo: 'low', medium: 'medium', med: 'medium', mid: 'medium', high: 'high', hi: 'high' };
const norm = (v) => ALIAS[String(v || '').trim().toLowerCase()] || null;
const LABEL = { low: 'Low', medium: 'Medium', high: 'High' };

function paramsFor(tier) {
  const p = { ...PARAMS[tier] };
  if (tier === 'high') {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    p.dprCap = Math.min(dpr, 2);
  }
  return p;
}

// ---------------- GPU class from the WebGL renderer string ----------------
// Classes: software (no real GPU), weak (old integrated, phones, VMs), integrated (modern iGPU, Apple M
// base), discrete (GeForce GTX 9xx+ / RTX, Radeon RX / Pro, Arc A/B, Apple M Pro/Max/Ultra), unknown.
const SOFTWARE = /SwiftShader|llvmpipe|softpipe|lavapipe|Software Adapter|Software Rasterizer|Microsoft Basic Render|GDI Generic/i;
const MOBILE_VM = /Mali|Adreno|PowerVR|Immortalis|Xclipse|Tegra|VideoCore|Apple A\d|SVGA3D|VirtualBox|virgl/i;
const DISCRETE = /GeForce (GTX|RTX)|\bRTX\b|Quadro|TITAN|NVIDIA (A|L|T)\d{2,4}\b|Radeon (RX|Pro|VII)|Arc [AB]\d{3}|Apple M\d+ (Pro|Max|Ultra)/i;
const APU = /RX Vega \d+ Graphics/i;   // Ryzen 2400G/3400G: an iGPU despite the "RX"
const INTEGRATED = /Iris|\bXe\b|Radeon Graphics|Radeon Vega|Vega \d+ Graphics|Radeon \d{3}M\b|\bArc\b|Adreno X\d|Apple M\d+|GeForce (MX|GT\b)|Intel.*\((ADL|RPL|TGL|MTL|LNL|ARL|PTL|DG2)/i;
const WEAK = /Intel|GMA|GeForce|Radeon (HD|R\d)|Mobility Radeon|ATI|Mesa/i;

const clean = (raw) => String(raw || '').replace(/\((TM|R)\)/gi, '').replace(/\s+/g, ' ').trim();

/** Vendor of a renderer string: 'nvidia' | 'amd' | 'intel' | 'apple' | null. */
export function gpuVendor(raw) {
  const s = clean(raw);
  if (/NVIDIA|GeForce|Quadro|RTX|TITAN/i.test(s)) return 'nvidia';
  if (/AMD|Radeon|ATI\b/i.test(s)) return 'amd';
  if (/Intel|Iris|\bArc\b/i.test(s)) return 'intel';
  if (/Apple/i.test(s)) return 'apple';
  return null;
}

/** Short GPU name for notes: "RTX 3080", "Radeon RX 6800M", "Iris Xe", "Apple M1 Pro". */
export function shortGpu(raw) {
  let s = clean(raw);
  if (!s) return 'unknown GPU';
  if (SOFTWARE.test(s)) return 'software renderer';
  const similar = /, or similar$/i.test(s);                                          // Firefox's buckets
  if (similar) return `${shortGpu(s.replace(/, or similar$/i, ''))} or similar`;
  if (s.startsWith('ANGLE (')) s = s.slice(7).replace(/^[^,]*,\s*/, '');            // drop the vendor field
  s = s.replace(/ANGLE Metal Renderer:\s*/i, '')
    .split(/\s+Direct3D|,\s*D3D|,?\s+OpenGL|,\s*Vulkan|,\s*Unspecified|,\s*Metal/i)[0]
    .replace(/\s*\([^)]*\)/g, '').replace(/\/.*$/, '').replace(/\)+$/, '')          // (0x2206), (radeonsi ...), /PCIe/SSE2
    .replace(/^(Mesa |NVIDIA GeForce |NVIDIA |AMD |Intel |ATI )+/i, '').trim();
  if (/^Graphics$/i.test(s)) return 'Intel Graphics';                              // Mesa "Intel(R) Graphics (ADL GT2)"
  if (!/^Radeon Graphics$/i.test(s)) s = s.replace(/ Graphics$/i, '');            // "Iris Xe Graphics" -> "Iris Xe"
  return s.slice(0, 28) || 'unknown GPU';
}

/** GPU class of a renderer string (see the class list above). */
export function classifyGpu(raw) {
  const s = clean(raw);
  if (!s || /^(Mozilla|WebKit WebGL|Apple GPU)$/i.test(s)) return 'unknown';   // name hidden (Safari, privacy modes)
  if (SOFTWARE.test(s)) return 'software';
  if (/, or similar$/i.test(s)) return /GeForce GTX 980/i.test(s) ? 'discrete' : 'unknown';   // Firefox's buckets
  if (APU.test(s) || shortGpu(s) === 'Intel Graphics') return 'integrated';      // + Lunar/Arrow Lake "Intel(R) Graphics"
  if (DISCRETE.test(s)) {
    const gtx = s.match(/GTX (\d{3,4})/i);
    return gtx && Number(gtx[1]) < 900 ? 'integrated' : 'discrete';                // GTX 6xx/7xx: about iGPU level now
  }
  if (INTEGRATED.test(s)) return 'integrated';
  if (MOBILE_VM.test(s) || WEAK.test(s)) return 'weak';
  return 'unknown';
}

// ---------------- the assessment ----------------
const PX_4K = 3840 * 2160;

/** What the browser can tell (all optional): { renderer, cores, memGB, maxTex, px (screen CSS pixels), dpr }. */
export function browserFacts() {
  const f = { renderer: null, cores: null, memGB: null, maxTex: null, px: null, dpr: null };
  try {
    const nav = globalThis.navigator || {};
    f.cores = Number(nav.hardwareConcurrency) || null;
    f.memGB = Number(nav.deviceMemory) || null;   // Chrome only, capped at 8
    const scr = globalThis.screen;
    if (scr?.width) { f.px = scr.width * scr.height; f.dpr = globalThis.devicePixelRatio || 1; }
    if (typeof document === 'undefined') return f;
    const c = document.createElement('canvas');
    const o = { powerPreference: 'high-performance' };   // same card the game renders on (dual-GPU laptops)
    const gl = c.getContext('webgl2', o) || c.getContext('webgl', o);
    if (!gl) { f.renderer = 'no WebGL'; return f; }
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    f.renderer = String((ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) || '');
    f.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || null;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* keep what was read so far */ }
  return f;
}

/** Why the local models make this machine busier (null = they don't): sys is GET /api/system. */
export function modelLoad(sys, renderer, sameMachine = true) {
  if (!sys || !sameMachine) return null;
  if (sys.models?.where === 'local') {
    if (sys.models.on_gpu) {
      const v = gpuVendor(renderer), gpus = sys.gpus || [];
      if (!gpus.length || !v || gpus.some((g) => g.vendor === v)) return 'models share this GPU';
    } else if ((sys.cpu_cores || 99) <= 8) return 'models use the CPU';
  }
  if (sys.ram_avail_mib && sys.ram_avail_mib < 2048) return 'low free RAM';
  return null;
}

/**
 * The Auto tier. facts: browserFacts(); sys: GET /api/system (or null); sameMachine: the page comes from
 * this machine's backend (the server's resources are the browser's). Returns { tier, cls, gpu, reasons, why }.
 */
export function assess(facts = {}, sys = null, { sameMachine = true } = {}) {
  const cls = facts.renderer === 'no WebGL' ? 'software' : classifyGpu(facts.renderer);
  const gpu = shortGpu(facts.renderer);
  const base = [gpu], caps = [];
  if (facts.cores) base.push(`${facts.cores} cores`);
  let i = { software: 0, weak: 0, integrated: 1, unknown: 1, discrete: 2 }[cls];
  const cap = (max, why) => { if (i > max) { i = max; caps.push(why); } };
  if (facts.cores && facts.cores < 8) cap(1, `${facts.cores} cores`);   // never Low alone: Brave reports a random 2+
  if (facts.memGB && facts.memGB < 4) cap(0, `${facts.memGB} GB RAM`);
  else if (facts.memGB && facts.memGB < 8) cap(1, `${facts.memGB} GB RAM`);
  if (facts.maxTex && facts.maxTex < 4096) cap(0, 'small textures only');
  else if (facts.maxTex && facts.maxTex < 8192) cap(1, 'small textures only');
  // Pixels a tier would render full-screen: its pixel-ratio cap cuts a HiDPI screen down.
  const px = (t) => (facts.px || 0) * Math.min(facts.dpr || 1, t === 'high' ? 2 : PARAMS[t].dprCap) ** 2;
  if (px('high') > 1.2 * PX_4K) cap(1, '5K+ screen');
  if (px('medium') >= 0.9 * PX_4K && cls !== 'discrete') cap(0, '4K screen');
  const busy = modelLoad(sys, facts.renderer, sameMachine);
  if (busy) { if (i > 0) i -= 1; caps.push(busy); }
  const tier = TIERS[i];
  const reasons = [...base, ...caps];
  const why = [gpu, ...(caps.length ? caps : base.slice(1))].join(', ');
  return { tier, cls, gpu, reasons, why };
}

/** GET /api/system with a hard time limit; null when missing (static page, offline) or slow. */
export async function fetchSystem(url = '/api/system', ms = 600) {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = setTimeout(() => ac?.abort(), ms);
  try {
    const r = await Promise.race([fetch(url, { cache: 'no-store', signal: ac?.signal }), new Promise((res) => setTimeout(() => res(null), ms))]);
    return r && r.ok ? await r.json() : null;
  } catch { return null; } finally { clearTimeout(t); }
}

const sameMachine = () => {
  try { return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(globalThis.location?.hostname); } catch { return false; }
};

// ---------------- state ----------------
function readStored() {
  try { return norm(globalThis.localStorage?.getItem(KEY)); } catch { return null; }
}

function initial() {
  let q = null;
  try { q = norm(new URLSearchParams(globalThis.location?.search || '').get('q')); } catch { /* node */ }
  if (q) return { tier: q, auto: false, source: 'url' };
  const s = readStored();
  if (s) return { tier: s, auto: false, source: 'stored' };
  return { tier: 'medium', auto: true, source: 'auto' };   // assessed just below
}

const listeners = new Set();
const init = initial();
const facts = browserFacts();
const autoNow = (sys) => ({ ...assess(facts, sys, { sameMachine: sameMachine() }), facts, system: sys, sameMachine: sameMachine() });
let autoInfo = autoNow(null);
if (init.auto) init.tier = autoInfo.tier;

export const quality = {
  tier: init.tier,
  auto: init.auto,
  source: init.source,
  gpu: facts.renderer,
  p: paramsFor(init.tier),
  /** The tier the world was built with (materials, AA, texture sizes stay until a reload). */
  built: init.tier,
  TIERS,
  /** Debug: what Auto saw and picked (window.__game.quality.info). fps = the play-start measurement. */
  get info() { return { ...autoInfo, current: quality.tier, source: quality.source }; },
  params: (tier) => paramsFor(norm(tier) || 'medium'),
  set(tier, { persist = true, reason = 'user' } = {}) {
    const t = norm(tier);
    if (!t) return false;
    if (t === quality.tier) {                 // pinning the tier Auto already picked: store it, nothing to apply
      if (reason !== 'user' || !quality.auto) return false;
      quality.auto = false;
      quality.source = 'user';
      if (persist) { try { globalThis.localStorage?.setItem(KEY, t); } catch { /* private mode */ } }
      return true;
    }
    const old = quality.tier;
    quality.tier = t;
    quality.p = paramsFor(t);
    quality.auto = reason === 'auto';
    if (reason !== 'auto') quality.source = 'user';
    if (persist) { try { globalThis.localStorage?.setItem(KEY, t); } catch { /* private mode */ } }
    for (const cb of [...listeners]) { try { cb(t, old, reason); } catch (e) { console.warn('[quality] listener', e); } }
    return true;
  },
  /** Boot, before the world is built: add the server's view (GET /api/system) to the Auto pick. */
  async useSystem(sysPromise) {
    const sys = await sysPromise;
    autoInfo = autoNow(sys || null);
    if (quality.auto && quality.tier !== autoInfo.tier) {
      quality.tier = quality.built = autoInfo.tier;
      quality.p = paramsFor(autoInfo.tier);
    }
    return autoInfo;
  },
  /** The "Auto" setting: forget the stored choice and take the assessed tier. Returns true if it changed. */
  useAuto() {
    try { globalThis.localStorage?.removeItem(KEY); } catch { /* private mode */ }
    try {                                     // drop ?q= too, or it wins again after a reload
      const u = new URL(globalThis.location.href);
      if (u.searchParams.has('q')) { u.searchParams.delete('q'); globalThis.history.replaceState(null, '', u); }
    } catch { /* node */ }
    autoInfo = autoNow(autoInfo.system);
    quality.source = 'auto';
    const changed = quality.set(autoInfo.tier, { persist: false, reason: 'auto' });
    quality.auto = true;
    return changed;
  },
  /** "Auto: High - RTX 3080, 16 cores". */
  autoNote: () => `Auto: ${LABEL[autoInfo.tier]} - ${autoInfo.why}`,
  noteFps(fps, lowered) { autoInfo = { ...autoInfo, fps, lowered: !!lowered }; },
  /** Next tier round the cycle (F3): low -> medium -> high -> low. */
  next() { return TIERS[(TIERS.indexOf(quality.tier) + 1) % TIERS.length]; },
  lower() { const i = TIERS.indexOf(quality.tier); return i > 0 ? TIERS[i - 1] : null; },
  onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  needsReload(oldTier, newTier = quality.tier) {
    const a = paramsFor(norm(oldTier) || 'medium'), b = paramsFor(norm(newTier) || 'medium');
    return a.antialias !== b.antialias || a.lambert !== b.lambert || a.texScale !== b.texScale;
  },
  label: (t = quality.tier) => LABEL[t] || t,
};
