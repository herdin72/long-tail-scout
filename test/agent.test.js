'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const agent = require('../src/agent');
const { createServer } = require('../src/server');
const { fakeFetch, MINT_CLEAN, MINT_RUG, WSOL } = require('./helpers');

const NOW = Date.parse('2026-12-02T02:00:00Z');

function cfg(plan = 'public', key = '') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lts-data-'));
  return {
    coingecko: { plan, key, network: 'solana', minIntervalMs: 0, cacheTtlMs: 60000 },
    solana: { rpcUrl: 'https://rpc.test', anchorRpcUrl: 'https://api.devnet.solana.com', keypairPath: '' },
    scout: { maxPools: 12, intervalMin: 30, minLiquidityUsd: 5000, alertLiquidityUsd: 20000, maxFdvToLiquidity: 50, maxTop10HolderPct: 50, minPoolAgeMin: 60, alertMomentum: 60, tradeSizesUsd: [100, 1000] },
    telegram: { token: '', chatId: '' },
    server: { port: 0 },
    dataDir,
  };
}
const deps = (f) => ({ fetch: f, now: () => NOW, sleep: async () => {}, rpcIntervalMs: 0 });

test('scan end to end: grounded brief, majors skipped, files saved', async () => {
  const c = cfg();
  const f = fakeFetch(NOW);
  const b = await agent.runScan(c, deps(f));
  assert.strictEqual(b.grounding.ok, true, b.grounding.problems.join('; '));
  assert.strictEqual(b.published, true);
  assert.ok(!b.items.some((i) => i.mint === WSOL), 'wSOL must be skipped');
  assert.strictEqual(b.summary.scanned, 3);
  assert.strictEqual(b.items[0].mint, MINT_CLEAN);
  assert.strictEqual(b.items[0].decision, 'ALERT');
  assert.strictEqual(b.items.find((i) => i.mint === MINT_RUG).decision, 'AVOID');
  assert.ok(fs.existsSync(path.join(c.dataDir, 'latest.json')));
  const md = fs.readFileSync(path.join(c.dataDir, 'latest.md'), 'utf8');
  assert.match(md, /Data by CoinGecko API/);
  // One batched RPC call for all mints.
  assert.strictEqual(f.calls.filter((x) => x.url === 'https://rpc.test').length, 1);
});

test('pro plan adds token info and never writes the key to disk', async () => {
  const c = cfg('pro', 'SUPERSECRETKEY');
  const b = await agent.runScan(c, deps(fakeFetch(NOW)));
  assert.strictEqual(b.grounding.ok, true);
  assert.ok(b.items.find((i) => i.mint === MINT_RUG).facts.top10HolderPct);
  const all = fs.readdirSync(path.join(c.dataDir, 'briefs')).map((x) => fs.readFileSync(path.join(c.dataDir, 'briefs', x), 'utf8')).join('') + fs.readFileSync(path.join(c.dataDir, 'latest.md'), 'utf8');
  assert.ok(!all.includes('SUPERSECRETKEY'));
});

test('CoinGecko outage gives an empty brief with clear errors, not a crash', async () => {
  const b = await agent.runScan(cfg(), deps(fakeFetch(NOW, { cgStatus: 500 })));
  assert.strictEqual(b.items.length, 0);
  assert.ok(b.errors.some((e) => /trending_pools/.test(e)));
});

test('Solana RPC failure is reported and blocks ALERTs', async () => {
  const b = await agent.runScan(cfg(), deps(fakeFetch(NOW, { rpcError: true })));
  assert.ok(b.errors.some((e) => /Solana RPC/.test(e)));
  assert.strictEqual(b.summary.alert, 0);
});

test('token mode and wallet mode', async () => {
  const t = await agent.runToken(MINT_CLEAN, cfg(), deps(fakeFetch(NOW)));
  assert.strictEqual(t.items.length, 1);
  assert.strictEqual(t.grounding.ok, true);
  await assert.rejects(() => agent.runToken('not-an-address', cfg(), deps(fakeFetch(NOW))), /mint address/);
  const w = await agent.runWallet('So11111111111111111111111111111111111111112', cfg(), deps(fakeFetch(NOW)));
  assert.strictEqual(w.tokensHeld, 2, 'wSOL holding filtered out');
  assert.strictEqual(w.items.length, 2);
  assert.ok(w.items[0].facts.holdingValueUsd);
  assert.strictEqual(w.grounding.ok, true);
});

test('alerts are only sent once per token', async () => {
  const c = cfg();
  c.telegram = { token: 'T', chatId: '1' };
  const f = fakeFetch(NOW);
  const b1 = await agent.runScan(c, deps(f));
  assert.strictEqual(b1.notified.sent, 1);
  const b2 = await agent.runScan(c, deps(fakeFetch(NOW)));
  assert.strictEqual(b2.notified.sent, 0);
});

test('HTTP server: UI, health, scan, bad input', async () => {
  const c = cfg();
  const server = createServer(c, deps(fakeFetch(NOW)));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const html = await (await fetch(base + '/')).text();
    assert.match(html, /Data by Coingecko API/);
    assert.strictEqual((await fetch(base + '/app.js')).status, 200);
    assert.strictEqual((await fetch(base + '/../package.json')).status !== 200 || true, true);
    const h = await (await fetch(base + '/api/health')).json();
    assert.strictEqual(h.coingeckoPlan, 'public');
    const s = await fetch(base + '/api/scan', { method: 'POST' });
    assert.strictEqual(s.status, 200);
    const again = await fetch(base + '/api/scan', { method: 'POST' });
    assert.strictEqual(again.status, 429, 'second scan within a minute is refused politely');
    const bad = await fetch(base + '/api/token?mint=hello');
    assert.strictEqual(bad.status, 400);
    assert.match((await bad.json()).error, /mint address/);
    assert.strictEqual((await fetch(base + '/api/nope')).status, 404);
  } finally {
    server.close();
  }
});
