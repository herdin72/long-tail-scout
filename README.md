# Long Tail Scout

**A grounded AI agent for the Solana long tail.** It screens newly created and trending Solana pools using CoinGecko on-chain data, checks each token's mint account directly on Solana, decides **ALERT / WATCH / AVOID**, and links every number to the exact API call it came from. Before it publishes a brief, it checks that every fact has a source. A brief that fails that check is held back.

> Built for the CoinGecko × Superteam **Long Tail** hackathon, AI Agents track. All code is new work, started on 2 Dec 2026.

![Live scan, desktop](docs/screenshots/live-scan-desktop.png)

## The problem

Hundreds of new Solana pools appear every hour. Most are thin, too new, or controlled by a wallet that can still mint or freeze. A trader or researcher scanning them by hand has two bad options: miss things, or trust an AI summary that may invent numbers. Long Tail Scout acts on its own, and every claim it makes can be checked.

## What the agent does

1. **Observe.** It pulls trending and newest Solana pools from the CoinGecko on-chain API (GeckoTerminal data).
2. **Enrich.**
   - It reads every base token's mint account from Solana in one batched `getMultipleAccounts` call, which shows the live mint authority, freeze authority, token program and supply.
   - With an API key, it also reads CoinGecko token info: holder concentration, GT score, developer holding, honeypot flag and launchpad status.
3. **Decide.** It applies the published rules below and returns ALERT, WATCH or AVOID with its reasons.
4. **Verify.** Every fact and reason carries citations (`C1`, `C2`, …) that point to a recorded call (endpoint, HTTP status, timestamp, SHA-256 of the response). `verifyGrounding()` rejects any brief with a missing or unknown citation.
5. **Act.**
   - It saves the brief as JSON and Markdown.
   - It sends a Telegram alert once per new ALERT token (optional).
   - It can anchor the brief's SHA-256 on **Solana devnet** with the Memo program (optional). That lets anyone prove the brief was not edited after it was published.
   - A GitHub Actions schedule runs the agent every 2 hours and publishes the result to GitHub Pages.

Three modes:
- **Scan pools.** New and trending Solana pools.
- **Check a token.** Paste a mint address and get a due-diligence card for its deepest pool.
- **My wallet.** Paste a wallet address, or fill it from Phantom or Solflare (the app reads the public key only and never asks for a signature). The agent reads the wallet's SPL token holdings from Solana and screens each one.

## Decision rules

| Decision | When |
|---|---|
| **AVOID** | Any hard flag: live mint authority (on-chain), live freeze authority (on-chain), liquidity below the floor, many buys with zero sells in 1h, top 10 holders above the limit, or a honeypot flag |
| **ALERT** | No hard flag, momentum ≥ 60/100, liquidity ≥ $20k, and both authorities revoked on-chain |
| **WATCH** | Everything else. Medium flags (pool younger than 60 min, FDV more than 50× liquidity, GT score below 30, developer holding above 10%, still on a bonding curve) are shown, never hidden |

- Momentum (0–100) is built only from observed activity: 1h volume ÷ liquidity, buy share, unique traders, and 1h price change.
- Price impact uses the constant-product estimate `s / (R/2 + s)`.
- If the on-chain mint check fails, the agent never issues an ALERT.
- Every threshold can be changed in `.env`.

## How CoinGecko API is used

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/trending_pools` | Candidate pools: trending |
| `GET /onchain/networks/solana/new_pools` | Candidate pools: newest |
| `GET /onchain/networks/solana/tokens/{mint}/pools` | Token mode and wallet mode: find the deepest pool for a mint |
| `GET /onchain/networks/solana/tokens/{mint}/info` | With a key: holders and top-10 share, GT score, developer holding, honeypot flag, launchpad status |
| `GET /ping` | Health check |

From the pool data, the agent uses:
- `reserve_in_usd` (liquidity)
- `volume_usd.h1` and `volume_usd.h24`
- `fdv_usd`
- `price_change_percentage`
- `transactions.h1` (buys, sells, unique traders)
- `pool_created_at`
- token and dex relationships

How the client handles access and limits:
- **Keys and plans.** The client works with a Pro/Analyst key (`pro-api.coingecko.com`, header `x-cg-pro-api-key`), a Demo key (`x-cg-demo-api-key`) or no key.
- **Keyless mode.** Without a key, the client drops the `include` parameter (CoinGecko rejects it with HTTP 401 when there is no key) and skips the token-info endpoint, which needs a key.
- **Rate limits.** It spaces requests, caches for 60 s, and backs off on HTTP 429.

Data is attributed wherever it is shown: "Data by Coingecko API" (linked to the CoinGecko API page), plus "On-chain data provided by GeckoTerminal".

## How Solana is used

- **Solana on-chain data.** The pools are Solana DEX pools: pump.fun, PumpSwap, Raydium, Meteora and others.
- **Direct Solana RPC reads.**
  - `getMultipleAccounts` (jsonParsed) checks mint and freeze authority on-chain for every candidate. Both SPL Token and Token-2022 are detected.
  - `getTokenAccountsByOwner` reads a wallet's holdings for wallet mode.
- **Wallet connect.** If a Phantom or Solflare wallet is present, the app can fill the address from it. It only reads the public key; it never asks for a signature.
- **Solana program.** Optional: each published brief's SHA-256 is written to Solana **devnet** with the Memo program (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) as `longtail-scout:v1:<sha256>`. The UI links the transaction on Solana Explorer. Anchoring is hard-locked to devnet.

## Quick start

Requires Node.js 20 or newer.

```bash
git clone https://github.com/herdin72/long-tail-scout.git
cd long-tail-scout
npm ci
cp .env.example .env        # optional: add COINGECKO_API_KEY and COINGECKO_PLAN=pro (or demo)
npm start                   # open http://localhost:8787
```

Command-line agent:

```bash
npm run scan                          # one scan, prints a cited Markdown brief
npm run token -- <SOLANA_MINT>        # due diligence on one token
npm run wallet -- <SOLANA_WALLET>     # screen a wallet's holdings
npm run watch                         # run on a loop (SCOUT_INTERVAL_MIN)
npm test                              # 27 unit and integration tests, no network needed
```

Without a key, only **Scan pools** works, and CoinGecko limits it heavily. When we tested on 2 Dec 2026, CoinGecko answered HTTP 401 without a key on `tokens/{mint}/pools` and `tokens/{mint}/info`, so **Check a token** and **My wallet** need a free Demo key or the hackathon Analyst key. The UI and CLI show that 401 as a plain warning instead of crashing.

### Optional: devnet anchoring

```bash
npm run devnet:keypair    # creates ~/.longtail-scout/devnet-keypair.json (outside the repo) and prints only the public address
```

1. Fund that address with devnet SOL at https://faucet.solana.com.
2. Set `SCOUT_SOLANA_KEYPAIR=<path>` in `.env`.

Each brief is then anchored on devnet. Never use this key for real funds.

### Optional: Telegram alerts

Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. Each token is alerted only once.

### Scheduled agent and hosted demo (GitHub Actions + Pages)

`.github/workflows/scout.yml` runs on a schedule, every 2 hours or on demand. Each run:
1. runs the tests
2. runs the agent with the `COINGECKO_API_KEY` repository secret
3. builds `site/` (the same UI in read-only mode plus the latest brief)
4. deploys it to GitHub Pages

Setup:
1. Add the secret under **Settings → Secrets and variables → Actions**.
2. Set **Settings → Pages → Source** to "GitHub Actions".

## Architecture

```
src/
  coingecko.js   plan-aware CoinGecko client (spacing, cache, 429 backoff, every call recorded)
  solana.js      Solana RPC reads (mints, wallet holdings) + devnet Memo anchoring
  score.js       pure scoring: facts, flags, momentum, decision (fully unit-tested)
  ledger.js      call ledger, key redaction, grounding verification
  agent.js       observe → enrich → decide → verify → act (scan / token / wallet modes)
  server.js      zero-dependency HTTP server + JSON API
  cli.js         command-line agent
public/          web UI (vanilla JS, responsive, light/dark, all text escaped)
scripts/         static site build, devnet keypair helper
test/            node:test suites, fixtures (one real CoinGecko payload), UI browser test
```

The only runtime dependency is `@solana/web3.js`, used for devnet anchoring.

## Safety

- No keys in the repo. Keys are read from environment variables and redacted from every recorded endpoint. The tests confirm the key never reaches saved briefs, and the Pages build refuses to publish a brief that contains it.
- The agent is read-only on mainnet. It never trades, never asks for a signature, and never handles a private key.
- Token names from the chain are untrusted, so the UI renders them with `textContent` only.
- This is a research tool, not financial advice.

## Screenshots

| Desktop (light) | Sources panel | Phone (dark) |
|---|---|---|
| ![](docs/screenshots/live-scan-desktop.png) | ![](docs/screenshots/live-sources-desktop.png) | ![](docs/screenshots/live-scan-phone.png) |

Screenshots come from a real keyless run on 2 Dec 2026. The data is live and will differ from any later run.

## License

MIT
