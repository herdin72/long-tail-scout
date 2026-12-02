'use strict';
// The agent loop: observe -> enrich -> decide -> act -> verify.
const fs = require('fs');
const path = require('path');
const { config: defaultConfig } = require('./config');
const { Ledger, verifyGrounding } = require('./ledger');
const { CoinGecko } = require('./coingecko');
const { SolanaRpc, anchorBrief, briefHash, isAddress } = require('./solana');
const { normalizePools, assess, rank, fmtUsd } = require('./score');

// Majors and stables are not the long tail.
const SKIP_BASE = new Set([
  'So11111111111111111111111111111111111111112', // wSOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);

function makeClients(cfg, deps = {}) {
  const ledger = new Ledger();
  const cg = new CoinGecko({ ...cfg.coingecko, fetchImpl: deps.fetch, ledger, sleep: deps.sleep });
  const rpc = new SolanaRpc({ url: cfg.solana.rpcUrl, fetchImpl: deps.fetch, ledger, minIntervalMs: deps.rpcIntervalMs ?? 400 });
  return { ledger, cg, rpc };
}

async function enrichAndAssess(pools, { cg, rpc, cfg, now, errors }) {
  let mints = new Map();
  try {
    mints = await rpc.getMints(pools.map((p) => p.baseMint));
  } catch (e) {
    errors.push(`Solana RPC: ${e.message}`);
  }
  const items = [];
  for (const p of pools) {
    let info = null;
    let infoCite = null;
    if (cg.supports('tokenInfo')) {
      try {
        const r = await cg.tokenInfo('solana', p.baseMint);
        info = r.data?.data?.attributes || null;
        infoCite = r.cite;
      } catch (e) {
        errors.push(`token info ${p.symbol}: ${e.message}`);
      }
    }
    const mint = mints.get(p.baseMint);
    items.push(assess(p, { mint: mint && mint.isMint ? mint : null, info, infoCite, rules: cfg.scout, now }));
  }
  return items;
}

function buildBrief({ mode, items, ledger, cfg, errors, now, extra = {} }) {
  const ranked = rank(items);
  const count = (d) => ranked.filter((i) => i.decision === d).length;
  const brief = {
    version: 1,
    id: new Date(now).toISOString().replace(/[:.]/g, '-'),
    generatedAt: new Date(now).toISOString(),
    mode,
    network: 'solana',
    coingeckoPlan: cfg.coingecko.plan,
    summary: { scanned: ranked.length, alert: count('ALERT'), watch: count('WATCH'), avoid: count('AVOID') },
    items: ranked,
    errors,
    ledger: ledger.toJSON(),
    attribution: 'Data by CoinGecko API (on-chain data via GeckoTerminal) · Mint checks read directly from Solana',
    ...extra,
  };
  const g = verifyGrounding(brief, ledger);
  brief.grounding = { ok: g.ok, problems: g.problems, citedCalls: ledger.calls.length };
  brief.sha256 = briefHash(brief);
  return brief;
}

function renderMarkdown(brief) {
  const L = [];
  L.push(`# Long Tail Scout brief: ${brief.generatedAt}`);
  L.push('');
  L.push(`Mode: ${brief.mode} · scanned ${brief.summary.scanned} Solana pools · ALERT ${brief.summary.alert} · WATCH ${brief.summary.watch} · AVOID ${brief.summary.avoid}`);
  L.push(`Grounding check: ${brief.grounding.ok ? 'PASS' : 'FAIL'} (${brief.grounding.citedCalls} recorded calls)`);
  L.push('');
  for (const it of brief.items) {
    L.push(`## ${it.decision} · ${it.symbol} (${it.pair}, ${it.dex || 'dex?'})`);
    const f = it.facts;
    L.push(`- Liquidity ${f.liquidityUsd.text} [${f.liquidityUsd.cite}] · 1h volume ${f.volH1.text} · FDV ${f.fdvUsd.text} · age ${f.poolAgeMin.text}`);
    if (f.mintAuthority) L.push(`- On-chain: mint authority ${f.mintAuthority.text}, freeze authority ${f.freezeAuthority.text} [${f.mintAuthority.cite}]`);
    if (f.top10HolderPct) L.push(`- Top 10 holders ${f.top10HolderPct.text} [${f.top10HolderPct.cite}]`);
    L.push(`- Momentum ${f.momentum.text}`);
    for (const r of it.reasons) L.push(`  - (${r.level}) ${r.text} [${r.cite.join(', ')}]`);
    L.push(`- ${it.links.geckoterminal}`);
    L.push('');
  }
  L.push('## Sources');
  for (const c of brief.ledger) L.push(`- ${c.id} ${c.source} ${c.endpoint} → HTTP ${c.status} at ${c.at} (sha256 ${c.sha256})`);
  if (brief.anchor) L.push('', `Anchor: ${brief.anchor.status}${brief.anchor.signature ? ` ${brief.anchor.explorer}` : ''} (memo ${brief.anchor.memo})`);
  L.push('', brief.attribution);
  return L.join('\n');
}

function save(brief, cfg) {
  const dir = path.join(cfg.dataDir, 'briefs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${brief.id}.json`), JSON.stringify(brief, null, 2));
  fs.writeFileSync(path.join(cfg.dataDir, 'latest.json'), JSON.stringify(brief, null, 2));
  fs.writeFileSync(path.join(cfg.dataDir, 'latest.md'), renderMarkdown(brief));
}

// Alert only on tokens we have not alerted before (state kept in dataDir).
function newAlerts(brief, cfg) {
  const file = path.join(cfg.dataDir, 'alerted.json');
  let seen = [];
  try { seen = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  const fresh = brief.items.filter((i) => i.decision === 'ALERT' && !seen.includes(i.mint));
  if (fresh.length) {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify([...seen, ...fresh.map((i) => i.mint)].slice(-500)));
  }
  return fresh;
}

async function notifyTelegram(items, brief, cfg, fetchImpl = globalThis.fetch) {
  if (!cfg.telegram.token || !cfg.telegram.chatId || !items.length) return { sent: 0 };
  const lines = items.map((i) => `ALERT ${i.symbol}: liq ${i.facts.liquidityUsd.text}, momentum ${i.momentum}/100, mint+freeze authority revoked\n${i.links.geckoterminal}`);
  const text = `Long Tail Scout · ${brief.generatedAt}\n\n${lines.join('\n\n')}\n\nData by CoinGecko API`;
  const res = await fetchImpl(`https://api.telegram.org/bot${cfg.telegram.token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: cfg.telegram.chatId, text, disable_web_page_preview: true }),
  });
  return { sent: res.ok ? items.length : 0, status: res.status };
}

async function finish(brief, cfg, deps, ledger) {
  if (!brief.grounding.ok) {
    // Fail closed: an ungrounded brief is saved for debugging but never published.
    brief.published = false;
  } else {
    brief.published = true;
    if (deps.anchor !== false && cfg.solana.keypairPath) {
      brief.anchor = await anchorBrief(brief, { rpcUrl: cfg.solana.anchorRpcUrl, keypairPath: cfg.solana.keypairPath, ledger });
    }
    if (deps.notify !== false) {
      try { brief.notified = await notifyTelegram(newAlerts(brief, cfg), brief, cfg, deps.fetch); } catch (e) { brief.errors.push(`telegram: ${e.message}`); }
    }
  }
  if (deps.save !== false) save(brief, cfg);
  return brief;
}

// Mode 1: scan new + trending Solana pools.
async function runScan(cfg = defaultConfig, deps = {}) {
  const now = deps.now ? deps.now() : Date.now();
  const { ledger, cg, rpc } = makeClients(cfg, deps);
  const errors = [];
  let pools = [];
  for (const [fn, src] of [[() => cg.trendingPools('solana'), 'trending_pools'], [() => cg.newPools('solana'), 'new_pools']]) {
    try {
      const r = await fn();
      pools.push(...normalizePools(r.data, r.cite, src));
    } catch (e) {
      errors.push(`${src}: ${e.message}`);
    }
  }
  const seen = new Set();
  pools = pools.filter((p) => p.poolAddress && isAddress(p.baseMint) && !SKIP_BASE.has(p.baseMint) && !seen.has(p.baseMint) && seen.add(p.baseMint));
  // Half trending, half newest, capped.
  const trending = pools.filter((p) => p.source === 'trending_pools');
  const fresh = pools.filter((p) => p.source === 'new_pools');
  const half = Math.ceil(cfg.scout.maxPools / 2);
  const pick = [...trending.slice(0, half), ...fresh.slice(0, cfg.scout.maxPools - Math.min(half, trending.length))].slice(0, cfg.scout.maxPools);
  const items = await enrichAndAssess(pick, { cg, rpc, cfg, now, errors });
  const brief = buildBrief({ mode: 'scan', items, ledger, cfg, errors, now });
  return finish(brief, cfg, deps, ledger);
}

// Mode 2: due-diligence on one token mint.
async function runToken(mintAddr, cfg = defaultConfig, deps = {}) {
  if (!isAddress(mintAddr)) throw new Error('Please give a Solana token mint address.');
  const now = deps.now ? deps.now() : Date.now();
  const { ledger, cg, rpc } = makeClients(cfg, deps);
  const errors = [];
  let pools = [];
  try {
    const r = await cg.tokenPools('solana', mintAddr);
    pools = normalizePools(r.data, r.cite, 'token_pools').filter((p) => p.baseMint === mintAddr || p.quoteMint === mintAddr);
  } catch (e) {
    errors.push(`token pools: ${e.message}`);
  }
  // Use the deepest pool where this token is the base.
  const asBase = pools.filter((p) => p.baseMint === mintAddr).sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0));
  const items = asBase.length ? await enrichAndAssess([asBase[0]], { cg, rpc, cfg, now, errors }) : [];
  if (!asBase.length) errors.push('No CoinGecko-tracked Solana pool found where this token is the base asset.');
  const brief = buildBrief({ mode: 'token', items, ledger, cfg, errors, now, extra: { query: mintAddr, poolsFound: pools.length } });
  return finish(brief, cfg, { ...deps, notify: false }, ledger);
}

// Mode 3: watch a wallet's long-tail holdings (read-only, public address).
async function runWallet(owner, cfg = defaultConfig, deps = {}) {
  if (!isAddress(owner)) throw new Error('Please give a Solana wallet address.');
  const now = deps.now ? deps.now() : Date.now();
  const { ledger, cg, rpc } = makeClients(cfg, deps);
  const errors = [];
  let holdings = [];
  try { holdings = await rpc.getWalletTokens(owner); } catch (e) { errors.push(`wallet: ${e.message}`); }
  holdings = holdings.filter((h) => !SKIP_BASE.has(h.mint));
  const limit = deps.walletLimit || (cfg.coingecko.plan === 'public' ? 5 : 15);
  const pools = [];
  for (const h of holdings.slice(0, limit)) {
    try {
      const r = await cg.tokenPools('solana', h.mint);
      const best = normalizePools(r.data, r.cite, 'token_pools').filter((p) => p.baseMint === h.mint).sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0))[0];
      if (best) pools.push({ ...best, holding: h });
    } catch (e) { errors.push(`pools for ${h.mint.slice(0, 6)}: ${e.message}`); }
  }
  const items = await enrichAndAssess(pools, { cg, rpc, cfg, now, errors });
  items.forEach((it) => {
    const p = pools.find((x) => x.baseMint === it.mint);
    if (p && p.holding && p.priceUsd !== null) {
      const value = p.holding.amount * p.priceUsd;
      it.facts.holdingValueUsd = { value, text: `${fmtUsd(value)} (${p.holding.amount.toLocaleString('en-US')} tokens)`, cite: [p.holding.cite, p.cite] };
    }
  });
  const brief = buildBrief({ mode: 'wallet', items, ledger, cfg, errors, now, extra: { query: owner, tokensHeld: holdings.length, tokensChecked: Math.min(limit, holdings.length) } });
  return finish(brief, cfg, { ...deps, notify: false }, ledger);
}

module.exports = { runScan, runToken, runWallet, buildBrief, renderMarkdown, newAlerts, SKIP_BASE };
