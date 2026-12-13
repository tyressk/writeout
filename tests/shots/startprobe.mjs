// probe: after the title click, does the game reach FREE and keep running? Real GPU (WSL d3d12), EXTRA = URL query.
import puppeteer from 'puppeteer-core';
const URL0 = process.env.URL || 'http://127.0.0.1:8791/';
const CHROME = process.env.CHROME || process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
const T0 = Date.now(); const log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 30000,
  args: (process.env.SW ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-accelerated-2d-canvas'] : ['--use-angle=gl', '--use-gl=angle', '--enable-gpu']).concat(['--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--window-size=960,540']) });
if (!process.env.SW) { const w = await browser.newPage(); await w.goto(URL0 + 'nothere.html').catch(() => {}); await w.evaluate(() => { document.createElement('canvas').getContext('webgl2'); }); await w.close(); }
const page = await browser.newPage();
await page.setViewport({ width: 960, height: 540 });
page.on('pageerror', (e) => log('PAGEERROR ' + e.message));
page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/404/.test(m.text())) log('CONSOLE', m.type(), m.text().slice(0, 160)); });
page.on('error', (e) => log('CRASH', e.message));
await page.goto(URL0 + '?' + (process.env.EXTRA || ''), { waitUntil: 'load', timeout: 90000 });
await page.waitForFunction(() => window.__game && window.__game.ready, { timeout: 120000, polling: 500 });
log('ready');
await page.mouse.click(480, 100);
for (let i = 0; i < 10; i++) {
  await new Promise((r) => setTimeout(r, 4000));
  const s = await page.evaluate(() => { const g = window.__game; return { st: g.director.state, t: +(g.director.time || 0).toFixed(1), mem: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null }; }).catch((e) => 'ERR ' + e.message.slice(0, 60));
  log(JSON.stringify(s));
  if (typeof s === 'string') break;
}
await browser.close().catch(() => {});
