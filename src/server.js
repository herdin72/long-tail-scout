'use strict';
// Tiny HTTP server: serves the web UI and a JSON API. No framework.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { config } = require('./config');
const agent = require('./agent');

const PUB = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

let busy = null; // one agent run at a time
let lastScanAt = 0;

// The web UI sends `x-soft-errors: 1`: expected, handled states (no brief yet,
// cooldown, bad input) then come back as HTTP 200 with { error, httpStatus } so
// the browser console stays clean. API clients without the header get real codes.
function send(res, status, obj) {
  const soft = res.req && res.req.headers['x-soft-errors'] === '1' && status >= 400;
  const body = JSON.stringify(soft ? { ...obj, httpStatus: status } : obj);
  res.writeHead(soft ? 200 : status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

async function exclusive(fn) {
  if (busy) return { busy: true };
  busy = fn();
  try { return { value: await busy }; } finally { busy = null; }
}

function readLatest(cfg = config) {
  try { return JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'latest.json'), 'utf8')); } catch (_) { return null; }
}

function createServer(cfg = config, deps = {}) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/health') {
        return send(res, 200, { ok: true, coingeckoPlan: cfg.coingecko.plan, solanaRpc: new URL(cfg.solana.rpcUrl).host, anchoring: Boolean(cfg.solana.keypairPath), busy: Boolean(busy) });
      }
      if (url.pathname === '/api/latest') {
        const b = readLatest(cfg);
        return b ? send(res, 200, b) : send(res, 404, { error: 'No brief yet. Run a scan first.' });
      }
      if (url.pathname === '/api/scan' && req.method === 'POST') {
        const minGap = deps.scanGapMs ?? (cfg.coingecko.plan === 'public' ? 60_000 : 15_000);
        if (Date.now() - lastScanAt < minGap) {
          const b = readLatest(cfg);
          return send(res, 429, { error: `Please wait ${Math.ceil((minGap - (Date.now() - lastScanAt)) / 1000)}s between scans.`, brief: b });
        }
        const r = await exclusive(() => agent.runScan(cfg, deps));
        if (r.busy) return send(res, 409, { error: 'The agent is already running. Try again in a moment.' });
        lastScanAt = Date.now();
        return send(res, 200, r.value);
      }
      if (url.pathname === '/api/token') {
        const mint = (url.searchParams.get('mint') || '').trim();
        const r = await exclusive(() => agent.runToken(mint, cfg, deps));
        if (r.busy) return send(res, 409, { error: 'The agent is already running. Try again in a moment.' });
        return send(res, 200, r.value);
      }
      if (url.pathname === '/api/wallet') {
        const addr = (url.searchParams.get('address') || '').trim();
        const r = await exclusive(() => agent.runWallet(addr, cfg, deps));
        if (r.busy) return send(res, 409, { error: 'The agent is already running. Try again in a moment.' });
        return send(res, 200, r.value);
      }
      if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Unknown endpoint' });

      // Static files
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const file = path.normalize(path.join(PUB, rel));
      if (!file.startsWith(PUB)) { res.writeHead(403); return res.end('forbidden'); }
      fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
        res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
        res.end(buf);
      });
    } catch (e) {
      // Input errors (bad address) and upstream failures come back as JSON, never a crash.
      send(res, /address/i.test(e.message) ? 400 : 502, { error: e.message });
    }
  });
}

function startAutorun(cfg = config) {
  const every = Math.max(5, cfg.scout.intervalMin) * 60_000;
  const tick = async () => {
    const r = await exclusive(() => agent.runScan(cfg));
    if (r.value) { lastScanAt = Date.now(); console.log(`[autorun] ${r.value.generatedAt} alert=${r.value.summary.alert} watch=${r.value.summary.watch} avoid=${r.value.summary.avoid} grounded=${r.value.grounding.ok}`); }
  };
  setInterval(() => tick().catch((e) => console.error('[autorun]', e.message)), every);
  tick().catch((e) => console.error('[autorun]', e.message));
}

if (require.main === module) {
  const server = createServer();
  server.listen(config.server.port, () => {
    console.log(`Long Tail Scout on http://localhost:${config.server.port} (CoinGecko plan: ${config.coingecko.plan})`);
    if (process.env.SCOUT_AUTORUN === '1') startAutorun();
  });
}

module.exports = { createServer };
