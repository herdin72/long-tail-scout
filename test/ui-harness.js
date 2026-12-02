'use strict';
// UI harness: serves the real UI with mocked CoinGecko/Solana responses so the
// browser test does not spend API calls. Usage: node test/ui-harness.js <port>
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../src/server');
const { fakeFetch } = require('./helpers');

const now = Date.now();
const cfg = {
  coingecko: { plan: 'pro', key: 'MOCK', network: 'solana', minIntervalMs: 0, cacheTtlMs: 1 },
  solana: { rpcUrl: 'https://rpc.test', anchorRpcUrl: 'https://api.devnet.solana.com', keypairPath: '' },
  scout: { maxPools: 12, intervalMin: 30, minLiquidityUsd: 5000, alertLiquidityUsd: 20000, maxFdvToLiquidity: 50, maxTop10HolderPct: 50, minPoolAgeMin: 60, alertMomentum: 60, tradeSizesUsd: [100, 1000] },
  telegram: { token: '', chatId: '' },
  server: { port: 0 },
  dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'lts-ui-')),
};
const port = Number(process.argv[2] || 8799);
createServer(cfg, { fetch: fakeFetch(now), now: () => now, sleep: async () => {}, rpcIntervalMs: 0, scanGapMs: 2500, anchor: false, notify: false }).listen(port, () => console.log(`ui harness on ${port}`));
