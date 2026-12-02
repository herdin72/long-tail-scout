// Browser test: phone + desktop, light + dark, every panel, error states, 0 console errors.
// Needs Playwright + Chromium (dev only). Run: node test/browser-test.mjs
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pwPath = process.env.PLAYWRIGHT_PATH || 'playwright';
const { chromium } = require(pwPath);
const SHOTS = process.env.SHOTS || '/tmp/lts-ui-shots';
mkdirSync(SHOTS, { recursive: true });

const port = 8799;
const srv = spawn(process.execPath, [new URL('./ui-harness.js', import.meta.url).pathname, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => srv.stdout.once('data', r));
const base = `http://127.0.0.1:${port}`;
const launch = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
const browser = await chromium.launch(launch);
const problems = [];
const results = [];

async function check(name, viewport, scheme) {
  await new Promise((r) => setTimeout(r, 2600));
  const ctx = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: viewport.width < 500 ? 2 : 1 });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  await page.goto(base + '/');
  await page.waitForSelector('#health:not(:has-text("checking"))');
  // Empty state before any scan (the 404 from /api/latest is expected and handled).
  const emptyMsg = await page.textContent('#status');
  // Scan
  await page.click('#runScan');
  await page.waitForSelector('.card');
  const cards = await page.$$eval('.card', (els) => els.map((e) => e.className));
  // Citation chip opens sources and highlights the call
  await page.click('.card .cite');
  const hl = await page.$$eval('#sources li.hl', (els) => els.length);
  // Horizontal overflow check
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.screenshot({ path: `${SHOTS}/${name}-scan.png`, fullPage: true });
  // Second scan too soon -> polite error, previous brief still shown
  await page.click('#runScan');
  await page.waitForSelector('#status.error');
  const tooSoon = await page.textContent('#status');
  // Token tab: empty input, bad input, good input
  await page.click('.tab[data-tab="token"]');
  await page.click('#runToken');
  const emptyErr = await page.textContent('#status');
  await page.fill('#mintInput', 'not-a-mint');
  await page.click('#runToken');
  await page.waitForFunction(() => /mint address/.test(document.querySelector('#status').textContent));
  const badErr = await page.textContent('#status');
  await page.fill('#mintInput', 'CLEANmint'.padEnd(43, '1'));
  await page.click('#runToken');
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
  await page.screenshot({ path: `${SHOTS}/${name}-token.png`, fullPage: true });
  // Wallet tab
  await page.click('.tab[data-tab="wallet"]');
  await page.fill('#walletInput', 'So11111111111111111111111111111111111111112');
  await page.click('#runWallet');
  await page.waitForFunction(() => /wallet/.test(document.querySelector('#status').textContent) && document.querySelectorAll('.card').length === 2);
  const holding = await page.$$eval('.fact .k', (els) => els.some((e) => e.textContent === 'Your holding'));
  await page.screenshot({ path: `${SHOTS}/${name}-wallet.png`, fullPage: true });
  const attr = await page.textContent('.attr');
    const realErrs = errs;
  const r = { name, cards: cards.length, hl, overflow, emptyMsg, tooSoon: tooSoon.trim(), emptyErr, badErr, holding, attribution: /Data by Coingecko API/.test(attr), consoleErrors: realErrs };
  if (realErrs.length) problems.push(`${name}: console errors ${realErrs.join(' | ')}`);
  if (overflow > 1) problems.push(`${name}: horizontal overflow ${overflow}px`);
  if (!hl) problems.push(`${name}: citation chip did not highlight a source`);
  if (!holding) problems.push(`${name}: wallet holding value missing`);
  if (!r.attribution) problems.push(`${name}: attribution missing`);
  results.push(r);
  await ctx.close();
}

async function staticCheck() {
  const { execFileSync } = await import('node:child_process');
  const http = await import('node:http');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = new URL('..', import.meta.url).pathname;
  // Use the brief the harness produced through the UI run above.
  const latest = await (await fetch(base + '/api/latest')).text();
  const tmp = fs.mkdtempSync('/tmp/lts-site-');
  fs.writeFileSync(path.join(tmp, 'latest.json'), latest);
  fs.writeFileSync(path.join(tmp, 'latest.md'), '# test');
  execFileSync(process.execPath, [path.join(root, 'scripts/build-static.js')], { env: { ...process.env, SCOUT_DATA_DIR: tmp } });
  const site = path.join(root, 'site');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
  const s = http.createServer((q, r) => { const f = path.join(site, q.url === '/' ? 'index.html' : q.url.split('?')[0]); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': types[path.extname(f)] || 'text/plain' }); r.end(fs.readFileSync(f)); });
  await new Promise((r) => s.listen(8798, r));
  for (const [name, vp] of [['static-phone', { width: 390, height: 844 }], ['static-desktop', { width: 1366, height: 800 }]]) {
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('pageerror', (e) => errs.push('pageerror ' + e.message));
    await page.goto('http://127.0.0.1:8798/');
    await page.waitForSelector('.card');
    const disabled = await page.$eval('#runScan', (b) => b.disabled);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
    results.push({ name, cards: (await page.$$('.card')).length, disabled, overflow, consoleErrors: errs });
    if (errs.length) problems.push(`${name}: console errors ${errs.join(' | ')}`);
    if (overflow > 1) problems.push(`${name}: overflow`);
    if (!disabled) problems.push(`${name}: run button should be disabled in static mode`);
    await ctx.close();
  }
  s.close();
  fs.rmSync(site, { recursive: true, force: true });
}

try {
  await check('phone-light', { width: 390, height: 844 }, 'light');
  await check('phone-dark', { width: 360, height: 740 }, 'dark');
  await check('desktop-light', { width: 1366, height: 800 }, 'light');
  await check('desktop-dark', { width: 1920, height: 1080 }, 'dark');
  // Static (GitHub Pages) mode: build site/ from the harness brief and load it.
  await staticCheck();
} finally {
  await browser.close();
  srv.kill();
}
console.log(JSON.stringify({ results, problems }, null, 2));
process.exitCode = problems.length ? 1 : 0;
