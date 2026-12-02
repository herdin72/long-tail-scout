'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Ledger, verifyGrounding, redact } = require('../src/ledger');
const { CoinGecko } = require('../src/coingecko');
const { anchorBrief, briefHash, parseMint, isAddress } = require('../src/solana');
const { response } = require('./helpers');

test('grounding check rejects uncited and unknown citations', () => {
  const l = new Ledger();
  l.record({ source: 'coingecko', endpoint: '/x', status: 200, body: {} });
  const ok = verifyGrounding({ items: [{ symbol: 'A', facts: { a: { cite: ['C1'] } }, reasons: [{ cite: ['C1'] }] }] }, l);
  assert.strictEqual(ok.ok, true);
  const bad = verifyGrounding({ items: [{ symbol: 'A', facts: { a: { cite: [] }, b: { cite: ['C5'] } }, reasons: [] }] }, l);
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.problems.length, 2);
});

test('keys are redacted from recorded endpoints', () => {
  assert.strictEqual(redact('/ping?x_cg_pro_api_key=SECRET123&a=1'), '/ping?x_cg_pro_api_key=***&a=1');
});

test('pro plan uses the pro host and header, and never puts the key in the URL', async () => {
  const seen = [];
  const cg = new CoinGecko({ plan: 'pro', key: 'TESTKEY', minIntervalMs: 0, fetchImpl: async (url, init) => { seen.push({ url, init }); return response(200, { ok: 1 }); }, ledger: new Ledger() });
  await cg.ping();
  assert.match(seen[0].url, /^https:\/\/pro-api\.coingecko\.com\/api\/v3\/ping$/);
  assert.strictEqual(seen[0].init.headers['x-cg-pro-api-key'], 'TESTKEY');
  assert.ok(!seen[0].url.includes('TESTKEY'));
});

test('demo plan uses the demo header on the public host', async () => {
  const seen = [];
  const cg = new CoinGecko({ plan: 'demo', key: 'DEMOKEY', minIntervalMs: 0, fetchImpl: async (url, init) => { seen.push({ url, init }); return response(200, {}); }, ledger: new Ledger() });
  await cg.ping();
  assert.match(seen[0].url, /^https:\/\/api\.coingecko\.com\//);
  assert.strictEqual(seen[0].init.headers['x-cg-demo-api-key'], 'DEMOKEY');
  assert.strictEqual(cg.supports('tokenInfo'), true);
});

test('public plan sends no key and skips key-only endpoints', async () => {
  const cg = new CoinGecko({ plan: 'public', minIntervalMs: 0, fetchImpl: async (url, init) => { assert.ok(!init.headers['x-cg-pro-api-key'] && !init.headers['x-cg-demo-api-key']); return response(200, {}); }, ledger: new Ledger() });
  await cg.ping();
  assert.strictEqual(cg.supports('tokenInfo'), false);
});

test('429 is retried politely, then succeeds; errors surface the API message', async () => {
  let n = 0;
  const sleeps = [];
  const cg = new CoinGecko({ plan: 'public', minIntervalMs: 0, sleep: async (ms) => { sleeps.push(ms); }, fetchImpl: async () => (++n === 1 ? response(429, 'slow down', { 'retry-after': '3' }) : response(200, { gecko_says: 'ok' })), ledger: new Ledger() });
  const r = await cg.ping();
  assert.strictEqual(r.data.gecko_says, 'ok');
  assert.ok(sleeps.some((ms) => ms >= 15000));
  const cg2 = new CoinGecko({ plan: 'public', minIntervalMs: 0, fetchImpl: async () => response(401, { status: { error_code: 401, error_message: 'Requests without API key are not allowed' } }), ledger: new Ledger() });
  await assert.rejects(() => cg2.ping(), /401: Requests without API key/);
});

test('responses are cached within the TTL', async () => {
  let n = 0;
  const cg = new CoinGecko({ plan: 'public', minIntervalMs: 0, fetchImpl: async () => { n++; return response(200, {}); }, ledger: new Ledger() });
  await cg.ping(); await cg.ping();
  assert.strictEqual(n, 1);
});

test('mint parsing and address validation', () => {
  assert.strictEqual(isAddress('So11111111111111111111111111111111111111112'), true);
  assert.strictEqual(isAddress('0xabc'), false);
  assert.strictEqual(isAddress('IlO0'.padEnd(40, '1')), false);
  const m = parseMint({ owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', data: { parsed: { type: 'mint', info: { mintAuthority: null, freezeAuthority: 'F'.padEnd(40, '1'), supply: '1', decimals: 0 } } } }, 'C2');
  assert.strictEqual(m.program, 'token-2022');
  assert.strictEqual(m.mintAuthority, null);
  assert.ok(m.freezeAuthority);
  assert.strictEqual(parseMint(null, 'C2').exists, false);
});

test('devnet anchor: builds a memo with the brief hash, refuses non-devnet, skips without a keypair', async () => {
  const web3 = require('@solana/web3.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lts-'));
  const kpFile = path.join(dir, 'kp.json');
  fs.writeFileSync(kpFile, JSON.stringify(Array.from(web3.Keypair.generate().secretKey)));
  const brief = { id: 'x', items: [] };
  const built = await anchorBrief(brief, { rpcUrl: 'https://api.devnet.solana.com', keypairPath: kpFile, send: false });
  assert.strictEqual(built.status, 'built');
  assert.strictEqual(built.memo, `longtail-scout:v1:${briefHash(brief)}`);
  const main = await anchorBrief(brief, { rpcUrl: 'https://api.mainnet-beta.solana.com', keypairPath: kpFile, send: false });
  assert.strictEqual(main.status, 'skipped');
  const none = await anchorBrief(brief, { rpcUrl: 'https://api.devnet.solana.com', keypairPath: '', send: false });
  assert.strictEqual(none.status, 'skipped');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('brief hash ignores the anchor field and changes when content changes', () => {
  const a = briefHash({ id: 1, items: [1] });
  assert.strictEqual(a, briefHash({ id: 1, items: [1], anchor: { status: 'anchored' } }));
  assert.notStrictEqual(a, briefHash({ id: 1, items: [2] }));
});
