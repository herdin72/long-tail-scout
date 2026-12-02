'use strict';
// The grounding ledger. Every external call the agent makes is recorded here
// with a short id (e.g. "C3"). Every number in a brief must point at one of
// these ids, and verifyGrounding() refuses a brief that cites anything else.
const crypto = require('crypto');

class Ledger {
  constructor() {
    this.calls = [];
  }

  record({ source, endpoint, status, body, startedAt }) {
    const id = `C${this.calls.length + 1}`;
    const text = typeof body === 'string' ? body : JSON.stringify(body ?? null);
    const entry = {
      id,
      source, // "coingecko" | "solana-rpc" | "solana-devnet"
      endpoint: redact(endpoint),
      status,
      at: new Date(startedAt || Date.now()).toISOString(),
      sha256: crypto.createHash('sha256').update(text).digest('hex').slice(0, 16),
      bytes: Buffer.byteLength(text),
    };
    this.calls.push(entry);
    return entry;
  }

  has(id) {
    return this.calls.some((c) => c.id === id);
  }

  get(id) {
    return this.calls.find((c) => c.id === id);
  }

  toJSON() {
    return this.calls.slice();
  }
}

// Never let a key leak into logs, briefs or the UI.
function redact(s) {
  return String(s)
    .replace(/(x_cg_(?:pro|demo)_api_key=)[^&]+/gi, '$1***')
    .replace(/(api[-_]?key=)[^&]+/gi, '$1***');
}

// A brief is grounded when every fact carries at least one citation and every
// citation exists in the ledger. Returns { ok, problems[] }.
function verifyGrounding(brief, ledger) {
  const problems = [];
  const visit = (fact, where) => {
    if (!fact || typeof fact !== 'object') return;
    if (!Array.isArray(fact.cite) || fact.cite.length === 0) {
      problems.push(`${where}: no citation`);
      return;
    }
    for (const id of fact.cite) if (!ledger.has(id)) problems.push(`${where}: unknown citation ${id}`);
  };
  for (const item of brief.items || []) {
    for (const [k, f] of Object.entries(item.facts || {})) visit(f, `${item.symbol}.${k}`);
    for (const r of item.reasons || []) visit(r, `${item.symbol}.reason`);
  }
  return { ok: problems.length === 0, problems };
}

module.exports = { Ledger, verifyGrounding, redact };
