// The Auto quality pick (quality.js): GPU classes from WebGL renderer strings and the tier rules.
// node game/js/story/tests/test_quality.mjs
import { classifyGpu, shortGpu, gpuVendor, assess, modelLoad, quality } from '../../quality.js';

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
const eq = (a, b, m) => ok(a === b, `${m}: ${JSON.stringify(a)}${a === b ? '' : ` (want ${JSON.stringify(b)})`}`);

const GPUS = [
  // [renderer string, class, short name]
  ['ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 (0x00002206) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'RTX 3080'],
  ['ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11-31.0.15.3623)', 'discrete', 'RTX 4090'],
  ['ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3080/PCIe/SSE2, OpenGL 4.5.0)', 'discrete', 'RTX 3080'],
  ['NVIDIA GeForce RTX 3080/PCIe/SSE2', 'discrete', 'RTX 3080'],
  ['ANGLE (NVIDIA, NVIDIA GeForce GTX 1060 6GB Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'GTX 1060 6GB'],
  ['ANGLE (NVIDIA, NVIDIA GeForce GTX 750 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'GTX 750 Ti'],
  ['ANGLE (NVIDIA, NVIDIA GeForce MX450 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'MX450'],
  ['ANGLE (NVIDIA, NVIDIA RTX A2000 Laptop GPU Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'RTX A2000 Laptop GPU'],
  ['ANGLE (AMD, AMD Radeon RX 6800 XT (0x000073BF) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'Radeon RX 6800 XT'],
  ['AMD Radeon RX 6800M (radeonsi, navi22, LLVM 19.1.7, DRM 3.61, 6.12.1-arch1-1)', 'discrete', 'Radeon RX 6800M'],
  ['ANGLE (AMD, AMD Radeon RX 6700M (radeonsi navi22 LLVM 19.1.7), OpenGL 4.6)', 'discrete', 'Radeon RX 6700M'],
  ['ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001681) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'Radeon Graphics'],
  ['AMD Radeon Graphics (radeonsi, rembrandt, LLVM 19.1.7, DRM 3.61)', 'integrated', 'Radeon Graphics'],
  ['ANGLE (AMD, AMD Radeon(TM) Vega 8 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'Radeon Vega 8'],
  ['ANGLE (AMD, AMD Radeon 780M Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'Radeon 780M'],
  ['ANGLE (AMD, Radeon RX Vega 56 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'Radeon RX Vega 56'],
  ['ANGLE (AMD, AMD Radeon R7 200 Series Direct3D11 vs_5_0 ps_5_0, D3D11)', 'weak', 'Radeon R7 200 Series'],
  ['ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'Iris Xe'],
  ['ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'Arc A770'],
  ['ANGLE (Intel, Intel(R) Arc(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'Arc'],
  ['ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'weak', 'UHD Graphics 630'],
  ['ANGLE (Intel, Intel(R) HD Graphics 520 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'weak', 'HD Graphics 520'],
  ['Mesa Intel(R) UHD Graphics 620 (KBL GT2)', 'weak', 'UHD Graphics 620'],
  ['Mesa Intel(R) Graphics (ADL GT2)', 'integrated', 'Intel Graphics'],
  ['Mesa Intel(R) Xe Graphics (TGL GT2)', 'integrated', 'Xe'],
  ['ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)', 'integrated', 'Apple M1'],
  ['ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)', 'discrete', 'Apple M2 Pro'],
  ['Apple M4 Max', 'discrete', 'Apple M4 Max'],
  ['Apple GPU', 'unknown', 'Apple GPU'],
  ['Mali-G78 MP14', 'weak', 'Mali-G78 MP14'],
  ['Adreno (TM) 740', 'weak', 'Adreno 740'],
  ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', 'software', 'software renderer'],
  ['llvmpipe (LLVM 15.0.7, 256 bits)', 'software', 'software renderer'],
  ['ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)', 'software', 'software renderer'],
  ['ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar', 'discrete', 'GTX 980 or similar'],
  ['ANGLE (AMD, Radeon R9 200 Series Direct3D11 vs_5_0 ps_5_0), or similar', 'unknown', 'Radeon R9 200 Series or similar'],
  ['ANGLE (AMD, AMD Radeon(TM) RX Vega 11 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'Radeon RX Vega 11'],
  ['ANGLE (Intel, Intel(R) Arc(TM) 140V GPU (16GB) (0x000064A0) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'Arc 140V GPU'],
  ['ANGLE (Intel, Intel(R) Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'Intel Graphics'],
  ['ANGLE (Qualcomm, Qualcomm(R) Adreno(TM) X1-85 GPU Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'Qualcomm Adreno X1-85 GPU'],
  ['Mozilla', 'unknown', 'Mozilla'],
  ['', 'unknown', 'unknown GPU'],
];
for (const [raw, cls, short] of GPUS) {
  eq(classifyGpu(raw), cls, `class  ${raw || '(empty)'}`);
  eq(shortGpu(raw), short, `name   ${raw || '(empty)'}`);
}
eq(gpuVendor(GPUS[0][0]), 'nvidia', 'vendor RTX');
eq(gpuVendor(GPUS[11][0]), 'amd', 'vendor Radeon Graphics');
eq(gpuVendor(GPUS[17][0]), 'intel', 'vendor Iris');
eq(gpuVendor('Apple M1'), 'apple', 'vendor Apple');

// ---------------- tier rules ----------------
const RTX = GPUS[0][0], RX = GPUS[9][0], IRIS = GPUS[17][0], RADEON_IGPU = GPUS[11][0], UHD = GPUS[20][0], SWS = GPUS[31][0];
const FHD = 1920 * 1080, QHD = 2560 * 1440, UHD4K = 3840 * 2160, K5 = 5120 * 2880;
const t = (facts, sys, o) => assess(facts, sys, o).tier;

eq(t({ renderer: RTX, cores: 16, memGB: 8, maxTex: 16384, px: FHD }), 'high', 'RTX 3080 + 16 cores, 1080p');
eq(t({ renderer: RTX, cores: 16, px: UHD4K }), 'high', 'RTX 3080 on a 4K screen');
eq(t({ renderer: RTX, cores: 16, px: K5 }), 'medium', 'RTX 3080 on a 5K screen');
eq(t({ renderer: RTX, cores: 6 }), 'medium', 'discrete + 6 cores');
eq(t({ renderer: RTX, cores: 2 }), 'medium', 'discrete + 2 cores (Brave reports random counts)');
eq(t({ renderer: RTX, cores: 16, memGB: 4 }), 'medium', 'discrete + 4 GB');
eq(t({ renderer: RTX, cores: 16, memGB: 2 }), 'low', 'discrete + 2 GB');
eq(t({ renderer: RTX, cores: 16, maxTex: 4096 }), 'medium', 'discrete, 4096 textures');
eq(t({ renderer: RTX }), 'high', 'discrete, nothing else known');
eq(t({ renderer: RX, cores: 16, px: QHD }), 'high', 'Radeon RX 6800M + 16 cores');
eq(t({ renderer: IRIS, cores: 8, px: FHD }), 'medium', 'Iris Xe 1080p');
eq(t({ renderer: IRIS, cores: 8, px: UHD4K }), 'low', 'Iris Xe on a 4K screen');
eq(t({ renderer: RADEON_IGPU, cores: 16, px: 2880 * 1800 }), 'medium', 'Radeon iGPU 2880x1800');
eq(t({ renderer: GPUS[25][0], cores: 8, px: 1470 * 956, dpr: 2 }), 'medium', 'Apple M1 Retina laptop');
eq(t({ renderer: GPUS[25][0], cores: 8, px: 2560 * 1440, dpr: 2 }), 'medium', 'Apple M1 on a 5K screen at 2x');
eq(t({ renderer: GPUS[25][0], cores: 8, px: 1920 * 1080, dpr: 2 }), 'medium', 'Apple M1 on a 4K screen at 2x');
eq(t({ renderer: IRIS, cores: 8, px: 1280 * 720, dpr: 3 }), 'medium', 'Iris Xe 4K laptop at 300%');
eq(t({ renderer: RTX, cores: 16, px: 2560 * 1440, dpr: 1.5 }), 'high', 'RTX 3080 on 4K at 150%');
eq(t({ renderer: UHD, cores: 8 }), 'low', 'UHD 630');
eq(t({ renderer: SWS, cores: 16 }), 'low', 'SwiftShader');
eq(t({ renderer: 'no WebGL' }), 'low', 'no WebGL');
eq(t({ renderer: 'Apple GPU', cores: 8, px: FHD }), 'medium', 'hidden GPU name');

// models on this machine (GET /api/system)
const sysPC = { cpu_cores: 16, ram_avail_mib: 20000, gpus: [{ vendor: 'nvidia', name: 'NVIDIA GeForce RTX 3080', vram_total_mib: 10240, vram_used_mib: 8173 }],
  models: { where: 'local', on_gpu: true, count: 3, tunnel: false } };
const sysTunnel = { cpu_cores: 16, ram_avail_mib: 19000, gpus: [{ vendor: 'amd', name: 'AMD GPU', vram_total_mib: 12272, vram_used_mib: 15 }],
  models: { where: 'remote', on_gpu: false, count: 0, tunnel: true } };
const pcFacts = { renderer: RTX, cores: 16, memGB: 8, maxTex: 16384, px: QHD };
const a = assess(pcFacts, sysPC);
eq(a.tier, 'medium', 'RTX 3080 shared with local models -> medium');
eq(a.why, 'RTX 3080, models share this GPU', 'shared why');
eq(t(pcFacts, sysPC, { sameMachine: false }), 'high', 'page from another machine: server GPU not ours');
eq(t({ renderer: RX, cores: 16 }, sysTunnel), 'high', 'models through a tunnel (remote): no step');
eq(t({ renderer: IRIS, cores: 16 }, sysPC), 'medium', 'Intel iGPU while models use the NVIDIA card: no step');
eq(t({ renderer: RX, cores: 16 }, { ...sysTunnel, models: { where: 'local', on_gpu: true } }), 'medium', 'AMD laptop with local models on its AMD GPU');
eq(t({ renderer: 'Apple M2 Pro', cores: 12 }, { cpu_cores: 12, gpus: [], models: { where: 'local', on_gpu: true } }), 'medium', 'Mac unified memory + local models');
eq(t({ renderer: IRIS, cores: 8 }, { cpu_cores: 8, gpus: [], models: { where: 'local', on_gpu: false } }), 'low', 'models on 8 CPU cores -> step down');
eq(modelLoad({ cpu_cores: 32, gpus: [], models: { where: 'local', on_gpu: false } }, IRIS), null, 'models on 32 CPU cores: fine');
eq(modelLoad({ cpu_cores: 16, ram_avail_mib: 1500, gpus: [], models: { where: 'unknown' } }, RTX), 'low free RAM', 'low free RAM');
eq(t(pcFacts, null), 'high', 'no /api/system: browser answer');
eq(t({ renderer: UHD, cores: 4 }, sysPC), 'low', 'never below low');
const hi = assess({ renderer: RTX, cores: 16, px: FHD });
eq(hi.why, 'RTX 3080, 16 cores', 'high why');
ok(hi.reasons.includes('16 cores') && hi.reasons[0] === 'RTX 3080', `reasons ${JSON.stringify(hi.reasons)}`);

// state in node: Auto, no stored choice, and the Auto chip helpers
eq(quality.source, 'auto', 'node: auto source');
ok(/^Auto: (Low|Medium|High) - /.test(quality.autoNote()), `autoNote ${quality.autoNote()}`);
const info = await quality.useSystem(Promise.resolve(sysPC));
ok(info.system === sysPC && Array.isArray(info.reasons), 'useSystem keeps the system answer');
quality.set('high', { reason: 'user', persist: false });
eq(quality.auto, false, 'manual choice clears auto');
quality.useAuto();
eq(quality.auto, true, 'Auto chip sets auto again');
eq(quality.info.source, 'auto', 'info.source');
eq(quality.set(quality.tier, { reason: 'user', persist: false }), true, 'pinning the Auto tier counts');
eq(quality.auto, false, 'pinned: auto off');
eq(quality.set(quality.tier, { reason: 'user', persist: false }), false, 'same tier again: no change');

console.log(fails ? `${fails} FAILED` : 'ALL OK');
process.exit(fails ? 1 : 0);
