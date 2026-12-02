'use strict';
// Builds the GitHub Pages site: the same UI in "static" mode plus the latest
// brief. Contains no keys: briefs never store them (tests check this).
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.join(root, 'site');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const f of ['style.css', 'app.js']) fs.copyFileSync(path.join(root, 'public', f), path.join(out, f));
let html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
html = html.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n  <meta name="lts-mode" content="static">')
  .replace('href="/style.css"', 'href="style.css"').replace('src="/app.js"', 'src="app.js"');
fs.writeFileSync(path.join(out, 'index.html'), html);
const latest = path.join(process.env.SCOUT_DATA_DIR || path.join(root, 'data'), 'latest.json');
if (fs.existsSync(latest)) {
  const brief = fs.readFileSync(latest, 'utf8');
  if (process.env.COINGECKO_API_KEY && brief.includes(process.env.COINGECKO_API_KEY)) throw new Error('refusing to publish: key found in brief');
  fs.copyFileSync(latest, path.join(out, 'latest.json'));
  fs.copyFileSync(latest.replace(/\.json$/, '.md'), path.join(out, 'latest.md'));
}
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log('site/ built' + (fs.existsSync(path.join(out, 'latest.json')) ? ' with latest brief' : ' (no brief yet)'));
