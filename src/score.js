'use strict';
// Pure scoring logic. No network here, so it is fully unit-tested.
// Every fact and every reason carries `cite` (ledger ids) so the brief stays
// grounded: the agent never states a number it did not read.

const n = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

// Turn a CoinGecko onchain JSON:API pool list into flat pool records.
function normalizePools(payload, cite, source) {
  const included = new Map((payload.included || []).map((i) => [i.id, i]));
  return (payload.data || []).map((p) => {
    const a = p.attributes || {};
    const rel = p.relationships || {};
    const base = included.get(rel.base_token?.data?.id)?.attributes || {};
    const quote = included.get(rel.quote_token?.data?.id)?.attributes || {};
    const baseId = rel.base_token?.data?.id || '';
    const quoteId = rel.quote_token?.data?.id || '';
    return {
      cite,
      source, // "new_pools" | "trending_pools" | "token_pools" | "pool"
      poolAddress: a.address,
      name: a.name,
      dex: rel.dex?.data?.id || null,
      baseMint: base.address || baseId.replace(/^solana_/, ''),
      quoteMint: quote.address || quoteId.replace(/^solana_/, ''),
      symbol: base.symbol || (a.name || '').split(' / ')[0] || '?',
      tokenName: base.name || null,
      quoteSymbol: quote.symbol || (a.name || '').split(' / ')[1] || null,
      createdAt: a.pool_created_at || null,
      priceUsd: n(a.base_token_price_usd),
      fdvUsd: n(a.fdv_usd),
      marketCapUsd: n(a.market_cap_usd),
      liquidityUsd: n(a.reserve_in_usd),
      volH1: n(a.volume_usd?.h1),
      volH24: n(a.volume_usd?.h24),
      chgH1: n(a.price_change_percentage?.h1),
      chgH24: n(a.price_change_percentage?.h24),
      txH1: a.transactions?.h1 || null,
      txH24: a.transactions?.h24 || null,
    };
  });
}

// Price impact of selling/buying `sizeUsd` into a constant-product pool whose
// total reserve is `liquidityUsd` (half on each side): impact = s / (R/2 + s).
function priceImpactPct(liquidityUsd, sizeUsd) {
  if (!liquidityUsd || liquidityUsd <= 0) return null;
  const side = liquidityUsd / 2;
  return (sizeUsd / (side + sizeUsd)) * 100;
}

function ageMinutes(createdAt, now) {
  if (!createdAt) return null;
  const t = Date.parse(createdAt);
  return Number.isFinite(t) ? Math.max(0, (now - t) / 60000) : null;
}

const fmtUsd = (v) => (v === null ? 'n/a' : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}k` : `$${v.toFixed(v < 1 ? 4 : 0)}`);
const fmtPct = (v) => (v === null ? 'n/a' : `${v.toFixed(1)}%`);

function assess(pool, { mint, info, infoCite, rules, now = Date.now() }) {
  const facts = {};
  const reasons = [];
  const c = [pool.cite];
  const add = (key, value, text, cite) => { facts[key] = { value, text, cite }; };
  const flag = (level, code, text, cite) => reasons.push({ level, code, text, cite });

  // ---- Facts (all read from data) ----
  const age = ageMinutes(pool.createdAt, now);
  add('liquidityUsd', pool.liquidityUsd, fmtUsd(pool.liquidityUsd), c);
  add('volH1', pool.volH1, fmtUsd(pool.volH1), c);
  add('volH24', pool.volH24, fmtUsd(pool.volH24), c);
  add('fdvUsd', pool.fdvUsd, fmtUsd(pool.fdvUsd), c);
  add('chgH1', pool.chgH1, fmtPct(pool.chgH1), c);
  add('poolAgeMin', age, age === null ? 'n/a' : age < 120 ? `${Math.round(age)} min` : age < 2880 ? `${(age / 60).toFixed(1)} h` : `${(age / 1440).toFixed(0)} days`, c);
  const buys = n(pool.txH1?.buys) ?? 0;
  const sells = n(pool.txH1?.sells) ?? 0;
  const traders = n(pool.txH1?.unique_traders) ?? n(pool.txH1?.buyers) ?? null;
  add('txH1', { buys, sells, traders }, `${buys} buys / ${sells} sells${traders !== null ? `, ${traders} traders` : ''} (1h)`, c);
  for (const s of rules.tradeSizesUsd) {
    const imp = priceImpactPct(pool.liquidityUsd, s);
    add(`impact${s}`, imp, imp === null ? 'n/a' : `${imp.toFixed(2)}% for a $${s} trade (x*y=k estimate)`, c);
  }
  const fdvLiq = pool.fdvUsd && pool.liquidityUsd ? pool.fdvUsd / pool.liquidityUsd : null;
  add('fdvToLiquidity', fdvLiq, fdvLiq === null ? 'n/a' : `${fdvLiq.toFixed(1)}x`, c);

  // ---- Risk checks ----
  if (pool.liquidityUsd === null) flag('high', 'NO_LIQUIDITY_DATA', 'Pool reserve is not reported, so exit cost is unknown.', c);
  else if (pool.liquidityUsd < rules.minLiquidityUsd) {
    const imp = priceImpactPct(pool.liquidityUsd, 1000);
    flag('high', 'THIN_LIQUIDITY', `Liquidity ${fmtUsd(pool.liquidityUsd)} is below the ${fmtUsd(rules.minLiquidityUsd)} floor; a $1,000 trade would move price about ${imp.toFixed(0)}%.`, c);
  }
  if (age !== null && age < rules.minPoolAgeMin) flag('medium', 'TOO_NEW', `Pool is only ${facts.poolAgeMin.text} old.`, c);
  if (fdvLiq !== null && fdvLiq > rules.maxFdvToLiquidity) flag('medium', 'FDV_VS_LIQUIDITY', `FDV is ${fdvLiq.toFixed(0)}x the pool liquidity.`, c);
  if (buys >= 20 && sells === 0) flag('high', 'NO_SELLS', `${buys} buys and zero sells in the last hour: selling may be blocked.`, c);

  if (mint) {
    const mc = [mint.cite];
    add('mintAuthority', mint.mintAuthority, mint.mintAuthority ? `active (${short(mint.mintAuthority)})` : 'revoked', mc);
    add('freezeAuthority', mint.freezeAuthority, mint.freezeAuthority ? `active (${short(mint.freezeAuthority)})` : 'revoked', mc);
    add('tokenProgram', mint.program || null, mint.program || 'n/a', mc);
    if (mint.mintAuthority) flag('high', 'MINT_AUTHORITY', 'Mint authority is still live on-chain: supply can be inflated.', mc);
    if (mint.freezeAuthority) flag('high', 'FREEZE_AUTHORITY', 'Freeze authority is still live on-chain: holder accounts can be frozen.', mc);
  }

  if (info) {
    const ic = [infoCite];
    const top10 = n(info.holders?.distribution_percentage?.top_10);
    if (top10 !== null) {
      add('top10HolderPct', top10, fmtPct(top10), ic);
      if (top10 > rules.maxTop10HolderPct) flag('high', 'HOLDER_CONCENTRATION', `Top 10 holders own ${fmtPct(top10)} of supply.`, ic);
    }
    if (info.holders?.count != null) add('holders', info.holders.count, String(info.holders.count), ic);
    if (info.gt_score != null) {
      add('gtScore', n(info.gt_score), n(info.gt_score).toFixed(0), ic);
      if (n(info.gt_score) < 30) flag('medium', 'LOW_GT_SCORE', `GeckoTerminal trust score is ${n(info.gt_score).toFixed(0)}/100.`, ic);
    }
    if (info.is_honeypot === true || info.is_honeypot === 'yes') flag('high', 'HONEYPOT', 'CoinGecko flags this token as a honeypot.', ic);
    const dev = n(info.developer_holding_percentage);
    if (dev !== null) {
      add('devHoldingPct', dev, fmtPct(dev), ic);
      if (dev > 10) flag('medium', 'DEV_HOLDING', `Developer wallet holds ${fmtPct(dev)} of supply.`, ic);
    }
    if (info.launchpad_details && info.launchpad_details.completed === false) flag('medium', 'BONDING_CURVE', `Still on a launchpad bonding curve (${n(info.launchpad_details.graduation_percentage) ?? '?'}% graduated).`, ic);
    if (info.gt_verified === true) add('gtVerified', true, 'yes', ic);
  }

  // ---- Momentum 0..100 (only from observed activity) ----
  let momentum = 0;
  const parts = [];
  if (pool.liquidityUsd && pool.volH1 !== null) {
    const turnover = pool.volH1 / pool.liquidityUsd; // 1h volume / liquidity
    const s = Math.min(40, turnover * 40);
    momentum += s; parts.push(`turnover ${turnover.toFixed(2)}x`);
  }
  if (buys + sells > 0) {
    const ratio = buys / (buys + sells);
    const s = Math.max(0, (ratio - 0.5) * 2) * 25;
    momentum += s; parts.push(`buy share ${(ratio * 100).toFixed(0)}%`);
  }
  if (traders !== null) { const s = Math.min(20, traders / 5); momentum += s; parts.push(`${traders} traders`); }
  if (pool.chgH1 !== null) { const s = Math.max(0, Math.min(15, pool.chgH1 / 2)); momentum += s; parts.push(`1h ${fmtPct(pool.chgH1)}`); }
  momentum = Math.round(Math.min(100, momentum));
  add('momentum', momentum, `${momentum}/100 (${parts.join(', ') || 'no activity'})`, c);

  // ---- Decision ----
  const highs = reasons.filter((r) => r.level === 'high');
  let decision = 'WATCH';
  if (highs.length) decision = 'AVOID';
  else if (momentum >= rules.alertMomentum && (pool.liquidityUsd || 0) >= rules.alertLiquidityUsd && mint && !mint.mintAuthority && !mint.freezeAuthority) decision = 'ALERT';
  if (decision === 'ALERT') reasons.push({ level: 'info', code: 'MOMENTUM', text: `Momentum ${momentum}/100 with ${fmtUsd(pool.liquidityUsd)} liquidity and no live mint/freeze authority.`, cite: [pool.cite, mint.cite] });
  if (decision === 'WATCH' && !reasons.length) reasons.push({ level: 'info', code: 'NO_RED_FLAGS', text: `No red flags yet; momentum ${momentum}/100 is below the alert bar of ${rules.alertMomentum}.`, cite: c });
  else if (decision === 'WATCH') reasons.push({ level: 'info', code: 'WATCH', text: 'No hard red flag, but not strong enough to alert.', cite: c });

  return {
    symbol: pool.symbol,
    tokenName: pool.tokenName,
    pair: pool.name,
    dex: pool.dex,
    poolAddress: pool.poolAddress,
    mint: pool.baseMint,
    source: pool.source,
    decision,
    momentum,
    riskCount: { high: highs.length, medium: reasons.filter((r) => r.level === 'medium').length },
    facts,
    reasons,
    links: {
      geckoterminal: `https://www.geckoterminal.com/solana/pools/${pool.poolAddress}`,
      solscanToken: `https://solscan.io/token/${pool.baseMint}`,
      explorerMint: `https://explorer.solana.com/address/${pool.baseMint}`,
    },
  };
}

function short(a) { return a ? `${a.slice(0, 4)}…${a.slice(-4)}` : a; }

const ORDER = { ALERT: 0, WATCH: 1, AVOID: 2 };
function rank(items) {
  return items.slice().sort((a, b) => ORDER[a.decision] - ORDER[b.decision] || b.momentum - a.momentum);
}

module.exports = { normalizePools, assess, priceImpactPct, ageMinutes, rank, fmtUsd, fmtPct };
