'use strict';
// Shared test helpers: synthetic CoinGecko / Solana payloads and a fake fetch.

const MINT_CLEAN = 'CLEANmint'.padEnd(43, '1');
const MINT_RUG = 'RUGmint'.padEnd(43, '2');
const MINT_THIN = 'THNmint'.padEnd(43, '3');
const WSOL = 'So11111111111111111111111111111111111111112';

function pool({ addr, mint, symbol, liq, vol1h, fdv, chg1h = 5, buys = 40, sells = 30, traders = 60, ageMin = 600, now }) {
  return {
    id: `solana_${addr}`,
    type: 'pool',
    attributes: {
      address: addr,
      name: `${symbol} / SOL`,
      pool_created_at: new Date(now - ageMin * 60000).toISOString(),
      base_token_price_usd: '0.01',
      fdv_usd: fdv === null ? null : String(fdv),
      market_cap_usd: null,
      reserve_in_usd: liq === null ? null : String(liq),
      volume_usd: { h1: String(vol1h), h24: String(vol1h * 10) },
      price_change_percentage: { h1: String(chg1h), h24: '10' },
      transactions: { h1: { buys, sells, buyers: traders, sellers: 10, unique_traders: traders }, h24: { buys: buys * 10, sells: sells * 10 } },
    },
    relationships: {
      base_token: { data: { id: `solana_${mint}`, type: 'token' } },
      quote_token: { data: { id: `solana_${WSOL}`, type: 'token' } },
      dex: { data: { id: 'raydium', type: 'dex' } },
    },
  };
}

function token(mint, symbol) {
  return { id: `solana_${mint}`, type: 'token', attributes: { address: mint, name: symbol + ' Token', symbol, decimals: 6 } };
}

function poolsPayload(now) {
  return {
    data: [
      pool({ addr: 'POOLclean111111111111111111111111111111111', mint: MINT_CLEAN, symbol: 'CLEAN', liq: 80000, vol1h: 90000, fdv: 900000, chg1h: 20, buys: 300, sells: 120, traders: 150, now }),
      pool({ addr: 'POOLrug1111111111111111111111111111111111', mint: MINT_RUG, symbol: 'RUG', liq: 50000, vol1h: 20000, fdv: 400000, now }),
      pool({ addr: 'POOLthin111111111111111111111111111111111', mint: MINT_THIN, symbol: 'THIN', liq: 900, vol1h: 50, fdv: 200000, now }),
      // A major: must be skipped by the scanner.
      { ...pool({ addr: 'POOLsol1111111111111111111111111111111111', mint: WSOL, symbol: 'SOL', liq: 9e6, vol1h: 1e6, fdv: 1e9, now }) },
    ],
    included: [token(MINT_CLEAN, 'CLEAN'), token(MINT_RUG, 'RUG'), token(MINT_THIN, 'THIN'), token(WSOL, 'SOL')],
  };
}

function mintAccount(mintAuthority, freezeAuthority) {
  return {
    owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    data: { parsed: { type: 'mint', info: { mintAuthority, freezeAuthority, supply: '1000000000000', decimals: 6, isInitialized: true } }, program: 'spl-token' },
  };
}

const MINTS = {
  [MINT_CLEAN]: mintAccount(null, null),
  [MINT_RUG]: mintAccount('Auth'.padEnd(43, '9'), null),
  [MINT_THIN]: mintAccount(null, null),
};

function response(status, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text, headers: { get: (k) => headers[k.toLowerCase()] ?? null } };
}

// Fake fetch covering every endpoint the agent uses. Records calls.
function fakeFetch(now, opts = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    if (/api\.coingecko\.com|pro-api\.coingecko\.com/.test(url)) {
      if (opts.cgStatus) return response(opts.cgStatus, { status: { error_code: opts.cgStatus, error_message: 'boom' } });
      if (/\/trending_pools|\/new_pools/.test(url)) return response(200, poolsPayload(now));
      const tp = url.match(/\/tokens\/([^/]+)\/pools/);
      if (tp) {
        const p = poolsPayload(now);
        return response(200, { data: p.data.filter((d) => d.relationships.base_token.data.id === `solana_${tp[1]}`), included: p.included });
      }
      const ti = url.match(/\/tokens\/([^/]+)\/info/);
      if (ti) return response(200, { data: { id: `solana_${ti[1]}`, type: 'token', attributes: { gt_score: 70, holders: { count: 1234, distribution_percentage: { top_10: ti[1] === MINT_CLEAN ? '22.5' : '81.0' } }, mint_authority: 'no', freeze_authority: 'no', is_honeypot: 'unknown', developer_holding_percentage: '2.0' } } });
      return response(404, { error: 'not mocked' });
    }
    if (init.method === 'POST' && !/telegram/.test(url)) {
      const body = JSON.parse(init.body);
      if (opts.rpcError) return response(200, { jsonrpc: '2.0', id: body.id, error: { code: 429, message: 'Too many requests' } });
      if (body.method === 'getMultipleAccounts') return response(200, { jsonrpc: '2.0', id: body.id, result: { context: { slot: 1 }, value: body.params[0].map((m) => MINTS[m] || null) } });
      if (body.method === 'getTokenAccountsByOwner') {
        const isLegacy = body.params[1].programId.startsWith('Tokenkeg');
        const value = isLegacy ? [MINT_CLEAN, MINT_RUG, WSOL].map((mint) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { uiAmount: 1000, decimals: 6 } } } } } })) : [];
        return response(200, { jsonrpc: '2.0', id: body.id, result: { context: { slot: 1 }, value } });
      }
    }
    if (/telegram/.test(url)) return response(200, { ok: true });
    return response(404, 'not mocked');
  };
  fn.calls = calls;
  return fn;
}

module.exports = { fakeFetch, poolsPayload, response, MINT_CLEAN, MINT_RUG, MINT_THIN, WSOL };
