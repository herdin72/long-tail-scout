'use strict';
// Front-end. All data is inserted with textContent (token names are untrusted).
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const statusEl = $('#status');
  let current = null;

  function setStatus(text, isError) {
    statusEl.textContent = text || '';
    statusEl.classList.toggle('error', Boolean(isError));
  }

  function setBusy(on) {
    document.querySelectorAll('button.primary').forEach((b) => { b.disabled = on; });
  }

  async function api(url, opts) {
    let res;
    const o = Object.assign({}, opts, { headers: Object.assign({ 'x-soft-errors': '1' }, (opts && opts.headers) || {}) });
    try { res = await fetch(url, o); } catch (e) { throw new Error('Could not reach the Long Tail Scout server.'); }
    let body = null;
    try { body = await res.json(); } catch (_) { /* non-JSON */ }
    if (!res.ok || (body && body.error && body.httpStatus)) {
      const err = new Error((body && body.error) || `Request failed (${res.status})`);
      err.brief = body && body.brief;
      throw err;
    }
    return body;
  }

  // ---- Tabs ----
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => { x.classList.toggle('active', x === t); x.setAttribute('aria-selected', String(x === t)); });
    document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.dataset.panel !== t.dataset.tab; });
  }));

  // ---- Wallet adapters (read the public key only; nothing is signed) ----
  const provider = window.phantom?.solana || window.solflare || window.solana;
  if (provider && typeof provider.connect === 'function') {
    const btn = $('#connect');
    btn.hidden = false;
    btn.addEventListener('click', async () => {
      try {
        const r = await provider.connect();
        const pk = (r && r.publicKey) || provider.publicKey;
        if (pk) $('#walletInput').value = pk.toString();
      } catch (e) { setStatus('Wallet connection was cancelled.', true); }
    });
  }

  // ---- Rendering ----
  function citeChip(id) {
    const b = el('button', 'cite', id);
    b.type = 'button';
    b.title = 'Show the source call';
    b.addEventListener('click', () => {
      const box = $('#sourcesBox');
      box.open = true;
      document.querySelectorAll('#sources li').forEach((li) => li.classList.toggle('hl', li.dataset.id === id));
      const target = document.querySelector(`#sources li[data-id="${id}"]`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    return b;
  }

  const FACTS = [
    ['liquidityUsd', 'Liquidity'], ['volH1', '1h volume'], ['volH24', '24h volume'], ['fdvUsd', 'FDV'],
    ['fdvToLiquidity', 'FDV / liquidity'], ['chgH1', '1h price'], ['poolAgeMin', 'Pool age'], ['txH1', '1h trades'],
    ['impact1000', 'Impact $1k'], ['mintAuthority', 'Mint authority'], ['freezeAuthority', 'Freeze authority'],
    ['top10HolderPct', 'Top 10 holders'], ['holders', 'Holders'], ['gtScore', 'GT score'], ['devHoldingPct', 'Dev holding'],
    ['holdingValueUsd', 'Your holding'], ['momentum', 'Momentum'],
  ];

  function renderCard(it) {
    const card = el('article', `card ${it.decision}`);
    const head = el('div', 'card-head');
    head.append(el('span', `badge ${it.decision}`, it.decision), el('span', 'sym', it.symbol || '?'), el('span', 'pair', `${it.pair || ''}${it.dex ? ' · ' + it.dex : ''}`));
    card.append(head);
    const facts = el('div', 'facts');
    for (const [k, label] of FACTS) {
      const f = it.facts && it.facts[k];
      if (!f) continue;
      const d = el('div', 'fact');
      d.append(el('span', 'k', label));
      const v = el('span', 'v', f.text);
      (f.cite || []).forEach((c) => v.append(citeChip(c)));
      d.append(v);
      facts.append(d);
    }
    card.append(facts);
    const ul = el('ul', 'reasons');
    for (const r of it.reasons || []) {
      const li = el('li', r.level, r.text);
      (r.cite || []).forEach((c) => li.append(citeChip(c)));
      ul.append(li);
    }
    card.append(ul);
    const links = el('div', 'links');
    const a1 = el('a', '', 'GeckoTerminal'); a1.href = it.links.geckoterminal; a1.target = '_blank'; a1.rel = 'noopener';
    const a2 = el('a', '', 'Mint on Solana Explorer'); a2.href = it.links.explorerMint; a2.target = '_blank'; a2.rel = 'noopener';
    links.append(a1, a2, el('span', 'mono muted', it.mint ? `${it.mint.slice(0, 6)}…${it.mint.slice(-6)}` : ''));
    card.append(links);
    return card;
  }

  function render(brief) {
    current = brief;
    const items = $('#items');
    items.replaceChildren();
    const sum = $('#summary');
    sum.replaceChildren();
    sum.hidden = false;
    const stat = (n, label) => { const s = el('div', 'stat'); s.append(el('b', '', String(n)), el('span', '', label)); return s; };
    sum.append(
      stat(brief.summary.scanned, `${brief.mode === 'wallet' ? 'holdings' : 'pools'} checked`),
      stat(brief.summary.alert, 'ALERT'), stat(brief.summary.watch, 'WATCH'), stat(brief.summary.avoid, 'AVOID'),
      stat(brief.grounding.ok ? 'PASS' : 'FAIL', `grounding · ${brief.grounding.citedCalls} calls`),
    );
    if (brief.anchor) {
      const p = el('p', 'anchor');
      if (brief.anchor.signature) {
        p.append('Anchored on Solana devnet: ');
        const a = el('a', 'mono', brief.anchor.signature.slice(0, 16) + '…'); a.href = brief.anchor.explorer; a.target = '_blank'; a.rel = 'noopener';
        p.append(a);
      } else {
        p.textContent = `Devnet anchor ${brief.anchor.status}${brief.anchor.reason ? ': ' + brief.anchor.reason : ''}`;
      }
      items.append(p);
    }
    if (!brief.items.length) items.append(el('div', 'empty', brief.errors && brief.errors.length ? 'Nothing to show. ' + brief.errors.join(' · ') : 'No long-tail pools matched this time.'));
    brief.items.forEach((it) => items.append(renderCard(it)));
    const src = $('#sources');
    src.replaceChildren();
    for (const c of brief.ledger || []) {
      const li = el('li', '', `${c.id} · ${c.source} · ${c.endpoint} · HTTP ${c.status} · ${c.at} · sha256 ${c.sha256}`);
      li.dataset.id = c.id;
      src.append(li);
    }
    const warn = (brief.errors || []).length ? ` Warnings: ${brief.errors.join(' · ')}` : '';
    setStatus(`Brief generated ${new Date(brief.generatedAt).toLocaleString()} (${brief.mode}, Coingecko ${brief.coingeckoPlan} access).${warn}`, !brief.grounding.ok);
  }

  async function run(label, fn) {
    setBusy(true);
    setStatus(label);
    try { render(await fn()); }
    catch (e) { if (e.brief) render(e.brief); setStatus(e.message, true); }
    finally { setBusy(false); }
  }

  $('#runScan').addEventListener('click', () => run('The agent is scanning Solana pools…', () => api('/api/scan', { method: 'POST' })));
  $('#runToken').addEventListener('click', () => {
    const v = $('#mintInput').value.trim();
    if (!v) return setStatus('Paste a token mint address first.', true);
    run('Checking this token…', () => api('/api/token?mint=' + encodeURIComponent(v)));
  });
  $('#runWallet').addEventListener('click', () => {
    const v = $('#walletInput').value.trim();
    if (!v) return setStatus('Paste a wallet address first.', true);
    run('Reading wallet holdings from Solana…', () => api('/api/wallet?address=' + encodeURIComponent(v)));
  });

  // ---- Boot ----
  // Live mode: talks to the Node server. Static mode (GitHub Pages): shows the
  // latest brief the scheduled agent run published as latest.json.
  function staticMode() {
    document.querySelectorAll('button.primary, #connect').forEach((b) => { b.disabled = true; });
    document.querySelectorAll('.panel').forEach((p) => {
      const n = el('p', 'static-note', 'Hosted demo: this page shows the brief from the agent\'s latest scheduled run. Run it locally (see README) to scan on demand.');
      p.prepend(n);
    });
    fetch('latest.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('no brief'))))
      .then((b) => { $('#health').textContent = `Scheduled run · Coingecko ${b.coingeckoPlan}`; render(b); })
      .catch(() => { $('#health').textContent = 'hosted demo'; setStatus('The scheduled agent has not published a brief yet.', true); });
  }
  const meta = document.querySelector('meta[name="lts-mode"]');
  if (meta && meta.content === 'static') return staticMode();
  api('/api/health')
    .then((h) => {
      $('#health').textContent = `Coingecko: ${h.coingeckoPlan} · Solana RPC: ${h.solanaRpc}${h.anchoring ? ' · devnet anchoring on' : ''}`;
      return api('/api/latest').then(render).catch(() => setStatus('No brief yet. Press "Run the agent now".'));
    })
    .catch(staticMode);
})();
