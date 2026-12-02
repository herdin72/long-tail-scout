#!/usr/bin/env node
'use strict';
// CLI: node src/cli.js scan | token <mint> | wallet <address> | watch
const { config } = require('./config');
const agent = require('./agent');

async function main() {
  const [cmd = 'scan', arg] = process.argv.slice(2);
  const print = (b) => {
    console.log(agent.renderMarkdown(b));
    if (b.errors.length) console.error('\nWarnings:\n- ' + b.errors.join('\n- '));
    if (!b.grounding.ok) { console.error('\nGROUNDING FAILED, brief withheld:\n- ' + b.grounding.problems.join('\n- ')); process.exitCode = 2; }
  };
  if (cmd === 'scan') return print(await agent.runScan(config));
  if (cmd === 'token') return print(await agent.runToken(arg, config));
  if (cmd === 'wallet') return print(await agent.runWallet(arg, config));
  if (cmd === 'watch') {
    const every = Math.max(5, config.scout.intervalMin) * 60_000;
    const loop = async () => {
      try { const b = await agent.runScan(config); console.log(`[${b.generatedAt}] ALERT ${b.summary.alert} WATCH ${b.summary.watch} AVOID ${b.summary.avoid} grounded=${b.grounding.ok}${b.anchor ? ` anchor=${b.anchor.status}` : ''}`); } catch (e) { console.error(e.message); }
    };
    await loop();
    setInterval(loop, every);
    return;
  }
  console.error('Usage: node src/cli.js scan | token <mint> | wallet <address> | watch');
  process.exitCode = 1;
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
