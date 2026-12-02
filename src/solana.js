'use strict';
// Solana integration:
//  1. Reads mint accounts straight from Solana (getMultipleAccounts, jsonParsed)
//     so mint/freeze authority and supply are checked on-chain, not trusted
//     from metadata.
//  2. Reads a wallet's SPL token holdings (getTokenAccountsByOwner) for the
//     "watch my wallet" mode.
//  3. Optionally anchors each brief's SHA-256 on Solana devnet with the Memo
//     program, so anyone can verify a brief was not edited after the fact.

const crypto = require('crypto');
const fs = require('fs');

const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function isAddress(s) {
  return typeof s === 'string' && BASE58.test(s);
}

class SolanaRpc {
  constructor({ url, fetchImpl, ledger, minIntervalMs = 400 } = {}) {
    this.url = url;
    this.fetch = fetchImpl || globalThis.fetch;
    this.ledger = ledger;
    this.minIntervalMs = minIntervalMs;
    this.last = 0;
    this.id = 0;
  }

  async call(method, params) {
    const wait = this.last + this.minIntervalMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const startedAt = Date.now();
    this.last = startedAt;
    const body = JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params });
    let res, text;
    try {
      res = await this.fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      text = await res.text();
    } catch (e) {
      this.ledger && this.ledger.record({ source: 'solana-rpc', endpoint: method, status: 0, body: String(e.message), startedAt });
      throw new Error(`Solana RPC network error: ${e.message}`);
    }
    const entry = this.ledger ? this.ledger.record({ source: 'solana-rpc', endpoint: method, status: res.status, body: text, startedAt }) : { id: 'S?' };
    let json;
    try { json = JSON.parse(text); } catch (_) { throw new Error(`Solana RPC ${res.status}: invalid JSON`); }
    if (json.error) throw new Error(`Solana RPC error ${json.error.code}: ${json.error.message}`);
    return { result: json.result, cite: entry.id };
  }

  // Returns Map(mint -> { mintAuthority, freezeAuthority, supply, decimals, program, cite })
  async getMints(mints) {
    const out = new Map();
    const list = [...new Set(mints.filter(isAddress))];
    for (let i = 0; i < list.length; i += 10) { // some public RPCs cap getMultipleAccounts at 10
      const chunk = list.slice(i, i + 10);
      const { result, cite } = await this.call('getMultipleAccounts', [chunk, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
      (result?.value || []).forEach((acc, j) => {
        out.set(chunk[j], parseMint(acc, cite));
      });
    }
    return out;
  }

  async getWalletTokens(owner) {
    if (!isAddress(owner)) throw new Error('not a valid Solana address');
    const holdings = [];
    for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
      const { result, cite } = await this.call('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
      for (const a of result?.value || []) {
        const info = a.account?.data?.parsed?.info;
        const amt = info?.tokenAmount;
        if (!info || !amt || Number(amt.uiAmount) <= 0) continue;
        holdings.push({ mint: info.mint, amount: Number(amt.uiAmount), decimals: amt.decimals, cite });
      }
    }
    return holdings;
  }
}

function parseMint(acc, cite) {
  if (!acc) return { exists: false, cite };
  const parsed = acc.data?.parsed;
  if (!parsed || parsed.type !== 'mint') return { exists: true, isMint: false, cite };
  const info = parsed.info || {};
  return {
    exists: true,
    isMint: true,
    program: acc.owner === TOKEN_2022_PROGRAM_ID ? 'token-2022' : 'spl-token',
    mintAuthority: info.mintAuthority || null,
    freezeAuthority: info.freezeAuthority || null,
    supply: info.supply,
    decimals: info.decimals,
    cite,
  };
}

function briefHash(brief) {
  // Hash a canonical copy without the anchor field itself.
  const { anchor, ...rest } = brief;
  return crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex');
}

function loadKeypair(web3, file) {
  if (!file || !fs.existsSync(file)) return null;
  const secret = Uint8Array.from(JSON.parse(fs.readFileSync(file, 'utf8')));
  return web3.Keypair.fromSecretKey(secret);
}

// Builds (and, if send=true and funded, sends) a devnet memo transaction
// carrying "longtail-scout:v1:<sha256>". Never touches mainnet.
async function anchorBrief(brief, { rpcUrl, keypairPath, send = true, ledger } = {}) {
  const hash = briefHash(brief);
  const memo = `longtail-scout:v1:${hash}`;
  let web3;
  try { web3 = require('@solana/web3.js'); } catch (_) { return { status: 'skipped', reason: '@solana/web3.js not installed', memo, hash }; }
  if (!/devnet/.test(rpcUrl || '')) return { status: 'skipped', reason: 'anchoring is devnet-only', memo, hash };
  const kp = loadKeypair(web3, keypairPath);
  if (!kp) return { status: 'skipped', reason: 'no devnet keypair configured', memo, hash };
  const ix = new web3.TransactionInstruction({ keys: [], programId: new web3.PublicKey(MEMO_PROGRAM_ID), data: Buffer.from(memo, 'utf8') });
  const tx = new web3.Transaction().add(ix);
  tx.feePayer = kp.publicKey;
  if (!send) return { status: 'built', memo, hash, payer: kp.publicKey.toBase58(), instructions: tx.instructions.length };
  const conn = new web3.Connection(rpcUrl, 'confirmed');
  const startedAt = Date.now();
  try {
    const bal = await conn.getBalance(kp.publicKey);
    if (bal < 10_000) return { status: 'skipped', reason: 'devnet keypair has no SOL for the fee', memo, hash, payer: kp.publicKey.toBase58() };
    const sig = await web3.sendAndConfirmTransaction(conn, tx, [kp], { commitment: 'confirmed' });
    const entry = ledger ? ledger.record({ source: 'solana-devnet', endpoint: 'sendTransaction(memo)', status: 200, body: sig, startedAt }) : null;
    return { status: 'anchored', cluster: 'devnet', signature: sig, memo, hash, payer: kp.publicKey.toBase58(), cite: entry && entry.id, explorer: `https://explorer.solana.com/tx/${sig}?cluster=devnet` };
  } catch (e) {
    return { status: 'failed', reason: String(e.message).slice(0, 200), memo, hash };
  }
}

module.exports = { SolanaRpc, parseMint, anchorBrief, briefHash, isAddress, MEMO_PROGRAM_ID };
