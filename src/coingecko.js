'use strict';
// Small CoinGecko API client: plan-aware base URL and auth header, request
// spacing, short-lived cache, polite retry on 429, and every call recorded in
// the grounding ledger.

const BASES = {
  pro: 'https://pro-api.coingecko.com/api/v3',
  demo: 'https://api.coingecko.com/api/v3',
  public: 'https://api.coingecko.com/api/v3',
};

class CoinGeckoError extends Error {
  constructor(message, status, endpoint) {
    super(message);
    this.status = status;
    this.endpoint = endpoint;
  }
}

class CoinGecko {
  constructor({ plan = 'public', key = '', minIntervalMs = 2500, cacheTtlMs = 60_000, fetchImpl, ledger, sleep } = {}) {
    this.plan = BASES[plan] ? plan : 'public';
    this.key = key;
    this.base = BASES[this.plan];
    this.minIntervalMs = minIntervalMs;
    this.cacheTtlMs = cacheTtlMs;
    this.fetch = fetchImpl || globalThis.fetch;
    this.ledger = ledger;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.cache = new Map();
    this.lastCallAt = 0;
    this.queue = Promise.resolve();
  }

  headers() {
    const h = { accept: 'application/json', 'user-agent': 'long-tail-scout/1.0' };
    if (this.plan === 'pro' && this.key) h['x-cg-pro-api-key'] = this.key;
    if (this.plan === 'demo' && this.key) h['x-cg-demo-api-key'] = this.key;
    return h;
  }

  // Returns { data, cite } where cite is the ledger id of the call.
  get(endpoint, params = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null)).toString();
    const pathq = qs ? `${endpoint}?${qs}` : endpoint;
    const hit = this.cache.get(pathq);
    if (hit && Date.now() - hit.t < this.cacheTtlMs) return Promise.resolve(hit.v);
    // Serialise calls so spacing holds even when callers run in parallel.
    const run = this.queue.then(() => this._get(pathq));
    this.queue = run.catch(() => {});
    return run;
  }

  async _get(pathq, attempt = 0) {
    const wait = this.lastCallAt + this.minIntervalMs - Date.now();
    if (wait > 0) await this.sleep(wait);
    const startedAt = Date.now();
    this.lastCallAt = startedAt;
    let res;
    try {
      res = await this.fetch(this.base + pathq, { headers: this.headers() });
    } catch (e) {
      this.ledger && this.ledger.record({ source: 'coingecko', endpoint: pathq, status: 0, body: String(e.message), startedAt });
      throw new CoinGeckoError(`network error: ${e.message}`, 0, pathq);
    }
    const text = await res.text();
    if (res.status === 429 && attempt < 2) {
      const ra = Number(res.headers.get && res.headers.get('retry-after')) || 0;
      await this.sleep(Math.max(ra * 1000, 15_000 * (attempt + 1)));
      return this._get(pathq, attempt + 1);
    }
    const entry = this.ledger ? this.ledger.record({ source: 'coingecko', endpoint: pathq, status: res.status, body: text, startedAt }) : { id: 'C?' };
    if (!res.ok) {
      let msg = text.slice(0, 200);
      try { msg = JSON.parse(text).status?.error_message || JSON.parse(text).error || msg; } catch (_) {}
      throw new CoinGeckoError(`CoinGecko ${res.status}: ${msg}`, res.status, pathq);
    }
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new CoinGeckoError('invalid JSON from CoinGecko', res.status, pathq); }
    const v = { data, cite: entry.id };
    this.cache.set(pathq, { t: Date.now(), v });
    return v;
  }

  // ---- Endpoints used by the scout ----
  // Keyless access rejected the `include` parameter with HTTP 401 on 2 Dec 2026,
  // so without a key the agent reads token ids from the pool relationships.
  include() {
    return this.plan === 'public' ? undefined : 'base_token,quote_token,dex';
  }
  newPools(network = 'solana', page = 1) {
    return this.get(`/onchain/networks/${network}/new_pools`, { include: this.include(), page });
  }
  trendingPools(network = 'solana', duration = '1h') {
    return this.get(`/onchain/networks/${network}/trending_pools`, { include: this.include(), duration: this.plan === 'public' ? undefined : duration });
  }
  pool(network, address) {
    return this.get(`/onchain/networks/${network}/pools/${address}`, { include: this.include() });
  }
  tokenPools(network, token) {
    return this.get(`/onchain/networks/${network}/tokens/${token}/pools`, { include: this.include() });
  }
  // Paid plans (hackathon Analyst key): richer safety data.
  tokenInfo(network, token) {
    return this.get(`/onchain/networks/${network}/tokens/${token}/info`);
  }
  solPrice() {
    return this.get('/simple/price', { ids: 'solana', vs_currencies: 'usd', include_24hr_change: 'true' });
  }
  ping() {
    return this.get('/ping');
  }
  supports(feature) {
    // Token info (mint/freeze authority, holders, GT score) needs a key.
    if (feature === 'tokenInfo') return this.plan !== 'public';
    return true;
  }
}

module.exports = { CoinGecko, CoinGeckoError, BASES };
