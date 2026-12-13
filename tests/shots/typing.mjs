// Typing mode (typing_mode.js): title chips, then ?typing=1&start=FREE, a typed note through the bar.
//   SCRIPT=tests/shots/typing.mjs OUT=/tmp/shots/typing bash tests/shots/run.sh
import puppeteer from 'puppeteer-core';
const OUT = process.env.OUT || '/tmp/shots/typing';
const URL0 = process.env.URL || 'http://127.0.0.1:8791/';
const CHROME = process.env.CHROME || process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now(); const log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 60000,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-accelerated-2d-canvas', '--window-size=1280,720'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text().slice(0, 200)); });
await page.goto(URL0 + '?q=low' + (process.env.EXTRA || ''), { waitUntil: 'load', timeout: 90000 });
await page.waitForFunction(() => window.__game && window.__game.ready, { timeout: 120000, polling: 500 });
log('ready');
// pick typing on the title card
await page.evaluate(() => { const b = [...document.querySelectorAll('.start-settings .chip')].find((x) => /Type them/.test(x.textContent)); b && b.click(); });
await sleep(400);
await page.evaluate(() => { const b = [...document.querySelectorAll('.start-settings .chip')].find((x) => x.textContent === 'Skip intro'); b && b.click(); });
await sleep(400);
await page.screenshot({ path: `${OUT}/title.jpg`, type: 'jpeg', quality: 80 });
log('title', await page.evaluate(() => localStorage.getItem('writeout.input') + ' ' + localStorage.getItem('writeout.startAt')));
await page.mouse.click(640, 120);
await page.waitForFunction(() => window.__game.director.state === 'FREE', { timeout: 60000, polling: 500 }).catch(() => log('not FREE', 'state'));
log('state', await page.evaluate(() => window.__game.director.state), 'bar', await page.evaluate(() => !!document.querySelector('.typebar')),
  'webcam', await page.evaluate(() => window.__game.webcam?.status));
await sleep(3000);
await page.keyboard.press('Enter');
await sleep(200);
log('focused', await page.evaluate(() => document.activeElement?.tagName));
await page.keyboard.type('open 905');
await page.screenshot({ path: `${OUT}/typing.jpg`, type: 'jpeg', quality: 80 });
await page.keyboard.press('Enter');
await sleep(9000);
await page.screenshot({ path: `${OUT}/answer.jpg`, type: 'jpeg', quality: 80 });
log('rows', JSON.stringify(await page.evaluate(() => (window.__game.director.log || []).slice(-6).map((r) => `${r.src}:${r.step}:${(r.meta && r.meta.id) || r.text}`))));
console.log('errors', JSON.stringify(errors.slice(0, 8)));
await browser.close();
