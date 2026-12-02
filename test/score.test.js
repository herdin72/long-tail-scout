'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { normalizePools, assess, priceImpactPct, rank } = require('../src/score');
const { poolsPayload, MINT_CLEAN, MINT_RUG, MINT_THIN } = require('./helpers');

const RULES = { minLiquidityUsd: 5000, alertLiquidityUsd: 20000, maxFdvToLiquidity: 50, maxTop10HolderPct: 50, minPoolAgeMin: 60, alertMomentum: 60, tradeSizesUsd: [100, 1000] };
const NOW = Date.parse('2026-12-02T02:00:00Z');
const clean = { isMint: true, mintAuthority: null, freezeAuthority: null, program: 'spl-token', cite: 'C9' };

test('price impact follows the constant-product estimate', () => {
  assert.strictEqual(priceImpactPct(null, 100), null);
  assert.ok(Math.abs(priceImpactPct(20000, 1000) - (1000 / 11000) * 100) < 1e-9);
});

test('normalizes the real CoinGecko new_pools payload', () => {
  const real = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'new_pools.real.json'), 'utf8'));
  const pools = normalizePools(real, 'C1', 'new_pools');
  assert.strictEqual(pools.length, real.data.length);
  for (const p of pools) {
    assert.ok(p.poolAddress, 'pool address');
    assert.ok(p.baseMint && p.baseMint.length >= 32, 'base mint');
    assert.strictEqual(p.cite, 'C1');
  }
});

test('clean pool with momentum is an ALERT, and every fact is cited', () => {
  const pools = normalizePools(poolsPayload(NOW), 'C1', 'trending_pools');
  const it = assess(pools.find((p) => p.baseMint === MINT_CLEAN), { mint: clean, rules: RULES, now: NOW });
  assert.strictEqual(it.decision, 'ALERT');
  for (const f of Object.values(it.facts)) assert.ok(f.cite.length > 0);
  for (const r of it.reasons) assert.ok(r.cite.length > 0);
});

test('live mint authority forces AVOID', () => {
  const pools = normalizePools(poolsPayload(NOW), 'C1', 'trending_pools');
  const it = assess(pools.find((p) => p.baseMint === MINT_RUG), { mint: { ...clean, mintAuthority: 'Auth'.padEnd(43, '9') }, rules: RULES, now: NOW });
  assert.strictEqual(it.decision, 'AVOID');
  assert.ok(it.reasons.some((r) => r.code === 'MINT_AUTHORITY'));
});

test('thin liquidity forces AVOID with an impact estimate', () => {
  const pools = normalizePools(poolsPayload(NOW), 'C1', 'trending_pools');
  const it = assess(pools.find((p) => p.baseMint === MINT_THIN), { mint: clean, rules: RULES, now: NOW });
  assert.strictEqual(it.decision, 'AVOID');
  const r = it.reasons.find((x) => x.code === 'THIN_LIQUIDITY');
  assert.ok(r && /about \d+%/.test(r.text));
});

test('without an on-chain mint check the agent never ALERTs', () => {
  const pools = normalizePools(poolsPayload(NOW), 'C1', 'trending_pools');
  const it = assess(pools.find((p) => p.baseMint === MINT_CLEAN), { mint: null, rules: RULES, now: NOW });
  assert.notStrictEqual(it.decision, 'ALERT');
});

test('many buys and zero sells is flagged as a possible honeypot', () => {
  const payload = poolsPayload(NOW);
  payload.data[0].attributes.transactions.h1 = { buys: 50, sells: 0, unique_traders: 40 };
  const p = normalizePools(payload, 'C1', 'new_pools')[0];
  const it = assess(p, { mint: clean, rules: RULES, now: NOW });
  assert.strictEqual(it.decision, 'AVOID');
  assert.ok(it.reasons.some((r) => r.code === 'NO_SELLS'));
});

test('token-info holder concentration uses its own citation', () => {
  const p = normalizePools(poolsPayload(NOW), 'C1', 'new_pools')[0];
  const it = assess(p, { mint: clean, info: { holders: { count: 10, distribution_percentage: { top_10: '90' } }, gt_score: 12 }, infoCite: 'C7', rules: RULES, now: NOW });
  assert.strictEqual(it.decision, 'AVOID');
  const r = it.reasons.find((x) => x.code === 'HOLDER_CONCENTRATION');
  assert.deepStrictEqual(r.cite, ['C7']);
  assert.ok(it.reasons.some((x) => x.code === 'LOW_GT_SCORE'));
});

test('missing numbers never crash and show n/a', () => {
  const payload = poolsPayload(NOW);
  const a = payload.data[0].attributes;
  a.reserve_in_usd = null; a.fdv_usd = null; a.volume_usd = {}; a.price_change_percentage = {}; a.transactions = {}; a.pool_created_at = null;
  const it = assess(normalizePools(payload, 'C1', 'new_pools')[0], { mint: null, rules: RULES, now: NOW });
  assert.strictEqual(it.decision, 'AVOID');
  assert.strictEqual(it.facts.liquidityUsd.text, 'n/a');
});

test('rank puts ALERT first and AVOID last', () => {
  const out = rank([{ decision: 'AVOID', momentum: 99 }, { decision: 'ALERT', momentum: 1 }, { decision: 'WATCH', momentum: 5 }]);
  assert.deepStrictEqual(out.map((x) => x.decision), ['ALERT', 'WATCH', 'AVOID']);
});
