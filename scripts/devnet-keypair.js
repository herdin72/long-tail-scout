'use strict';
// Creates a DEVNET-ONLY keypair for memo anchoring, outside the repo, and
// prints only the public address. Never use this key for real funds.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Keypair } = require('@solana/web3.js');
const dir = path.join(os.homedir(), '.longtail-scout');
const file = path.join(dir, 'devnet-keypair.json');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
let kp;
if (fs.existsSync(file)) kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, 'utf8'))));
else { kp = Keypair.generate(); fs.writeFileSync(file, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 }); }
console.log(`Devnet keypair file: ${file}`);
console.log(`Public address (fund with devnet SOL at https://faucet.solana.com): ${kp.publicKey.toBase58()}`);
console.log(`Then set SCOUT_SOLANA_KEYPAIR=${file} in .env`);
