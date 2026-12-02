'use strict';
// Central configuration. Everything comes from environment variables so that
// no key is ever written into the repository. See .env.example.
const fs = require('fs');
const path = require('path');

function loadDotEnv(file) {
  // Minimal .env loader (no dependency). Existing env vars win.
  try {
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m || line.trim().startsWith('#')) continue;
      let v = m[2];
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (process.env[m[1]] === undefined) process.env[m[1]] = v;
    }
  } catch (_) { /* no .env file is fine */ }
}

loadDotEnv(path.join(__dirname, '..', '.env'));

function num(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function plan() {
  // pro  = paid / hackathon Analyst key  -> pro-api.coingecko.com + x-cg-pro-api-key
  // demo = free Demo key                 -> api.coingecko.com     + x-cg-demo-api-key
  // public = no key (keyless, low limits, some endpoints unavailable)
  const p = (process.env.COINGECKO_PLAN || '').toLowerCase();
  const key = process.env.COINGECKO_API_KEY || '';
  if (p === 'pro' || p === 'demo' || p === 'public') return key || p === 'public' ? p : 'public';
  return key ? 'pro' : 'public';
}

const config = {
  coingecko: {
    plan: plan(),
    key: process.env.COINGECKO_API_KEY || '',
    network: 'solana',
    // Minimum gap between CoinGecko calls (ms). Keyless access is heavily limited.
    minIntervalMs: num('COINGECKO_MIN_INTERVAL_MS', plan() === 'pro' ? 150 : 2500),
    cacheTtlMs: num('COINGECKO_CACHE_TTL_MS', 60_000),
  },
  solana: {
    rpcUrl: process.env.SOLANA_RPC_URL || 'https://solana-rpc.publicnode.com',
    // Memo anchoring is optional and devnet-only by design.
    anchorCluster: 'devnet',
    anchorRpcUrl: process.env.SOLANA_ANCHOR_RPC_URL || 'https://api.devnet.solana.com',
    keypairPath: process.env.SCOUT_SOLANA_KEYPAIR || '',
  },
  scout: {
    maxPools: num('SCOUT_MAX_POOLS', 12),
    intervalMin: num('SCOUT_INTERVAL_MIN', 30),
    minLiquidityUsd: num('SCOUT_MIN_LIQUIDITY_USD', 5_000),
    alertLiquidityUsd: num('SCOUT_ALERT_LIQUIDITY_USD', 20_000),
    maxFdvToLiquidity: num('SCOUT_MAX_FDV_TO_LIQ', 50),
    maxTop10HolderPct: num('SCOUT_MAX_TOP10_PCT', 50),
    minPoolAgeMin: num('SCOUT_MIN_POOL_AGE_MIN', 60),
    alertMomentum: num('SCOUT_ALERT_MOMENTUM', 60),
    tradeSizesUsd: [100, 1000],
  },
  telegram: {
    token: process.env.TELEGRAM_BOT_TOKEN || '',
    chatId: process.env.TELEGRAM_CHAT_ID || '',
  },
  server: { port: num('PORT', 8787) },
  dataDir: process.env.SCOUT_DATA_DIR || path.join(__dirname, '..', 'data'),
};

module.exports = { config, loadDotEnv };
