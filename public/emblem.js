/* Wonder Wallet — Phase 7c Emblem Vault bridge.
   My Vaults (inventory) · "Vault now" wrap (create → deposit → mint) · Redeem.
   No API key. Client personal_signs; server proxies Emblem + builds calldata;
   client signs+broadcasts the EVM tx via the proven pipeline. */
'use strict';
(function () {
  const C = window.WonderCore;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const short = (a) => (a && a.length > 16 ? a.slice(0, 8) + '…' + a.slice(-6) : a);

  let ACCOUNT = 0, ETH = null, BTC = null, ASSET_CTX = null, LAST_VAULTS = [];
  let SEL = new Set(), SEL_COL = null; // bulk-mint: selected tokenIds + the collection contract they all belong to
  let ONBACK = null; // optional caller-supplied "‹ Back" handler (set by open); e.g. the extension's Advanced Tools

  // Persist created-but-unminted vaults locally so the BTC deposit address is NEVER lost
  // if the window closes or the user lacks ETH to mint right away. (The address is also
  // recoverable from Emblem's API, but this is an immediate, offline-safe backup.)
  const pendKey = (eth) => `ww:emblem:pending:${String(eth || '').toLowerCase()}`;
  function loadPending(eth) { try { return JSON.parse(localStorage.getItem(pendKey(eth)) || '[]'); } catch (_) { return []; } }
  function savePending(eth, rec) {
    const list = loadPending(eth).filter((x) => String(x.tokenId) !== String(rec.tokenId));
    list.unshift(rec); try { localStorage.setItem(pendKey(eth), JSON.stringify(list.slice(0, 50))); } catch (_) {}
  }
  function removePending(eth, tokenId) {
    try { localStorage.setItem(pendKey(eth), JSON.stringify(loadPending(eth).filter((x) => String(x.tokenId) !== String(tokenId)))); } catch (_) {}
  }
  const btcDeposit = (v) => (v.addresses || []).find((a) => /^btc$/i.test(a.coin)) || (v.addresses || []).find((a) => a.address) || null;
  // Resolve a vault's curated collection (contract address + name + chain) for bulk mint.
  // Bulk mint batches vaults that share ONE collection contract, so every selectable vault
  // must resolve to one. Prefers the API's targetContract; the local creation record fills gaps.
  function colOf(v) {
    const tc = v && v.targetContract;
    if (tc && typeof tc === 'object') {
      const chain = Object.keys(tc).find((k) => /^\d+$/.test(k)) || '1';
      const addr = tc[chain];
      if (addr && /^0x[0-9a-fA-F]{40}$/.test(String(addr))) return { addr: String(addr), name: tc.name || (v.name && v.name !== 'Loading...' ? v.name : 'Collection'), chainId: Number(chain) };
    }
    return null;
  }

  // ── WW-C06: authenticate the vault deposit address before any irreversible send ──
  // The deposit address comes from the Emblem API and is prefilled into a real asset send. Wonder can't
  // derive it independently, but it CAN (a) reject anything that isn't a well-formed Bitcoin address and
  // (b) bind the send to the address captured when the vault was created — so a read response that later
  // substitutes an attacker deposit address is caught here, before the asset moves. Fail closed.
  const RE_BTC = /^((bc1|tb1)[a-z0-9]{8,87}|[123mn2][a-km-zA-HJ-NP-Z1-9]{25,39})$/;
  const validDepositAddr = (a) => typeof a === 'string' && RE_BTC.test(a.trim());
  const pendingAddr = (tokenId) => { try { return (loadPending(ETH).find((p) => String(p.tokenId) === String(tokenId)) || {}).address || null; } catch (_) { return null; } };
  function guardDeposit(tokenId, addr) {
    if (!validDepositAddr(addr)) throw new Error('The vault deposit address is not a valid Bitcoin address — refusing to send your asset there.');
    const orig = pendingAddr(tokenId);
    if (orig && String(orig).trim() !== String(addr).trim()) throw new Error('Aborted — this vault’s deposit address (' + addr + ') does not match the one saved when the vault was created (' + orig + '). It may have been substituted; nothing was sent.');
    return String(addr).trim();
  }
  // Standing notice: vaulting spans two chains.
  const TWOCHAIN_WARN = `<div class="vault-warn"><b>⚠ This is a two-chain flow — you'll need both Bitcoin and Ethereum.</b>
    <ul style="margin:6px 0 0;padding-left:18px"><li><b>Bitcoin</b> — to send your asset (a BTC tx + miner fee) to the vault's deposit address.</li>
    <li><b>Ethereum</b> — to mint the vault NFT afterwards (pays the mint price + gas).</li></ul>
    <div style="margin-top:6px">The deposit address is <b>saved under “My Vaults”</b>, so if you run out of ETH or close the window you can come back and finish — your asset is never stranded.</div></div>`;

  function modal(html) {
    let m = $('#embmodal');
    if (!m) { m = document.createElement('div'); m.id = 'embmodal'; m.className = 'modal'; m.innerHTML = '<div class="modal-card cc-card" id="embCard"></div>'; document.body.appendChild(m); m.addEventListener('click', (e) => { if (e.target.id === 'embmodal') close(); }); }
    $('#embCard').innerHTML = html; m.hidden = false; return $('#embCard');
  }
  // Closes via the top-right ✕; returns to the dApp dashboard when it was opened from there.
  function close() { const m = $('#embmodal'); if (m) m.hidden = true; if (window.DappDashboard && window.DappDashboard.returnToHub) window.DappDashboard.returnToHub(); }
  async function copy(t, b) { try { await navigator.clipboard.writeText(t); if (b) { const o = b.textContent; b.textContent = 'copied ✓'; setTimeout(() => (b.textContent = o), 1200); } } catch (_) {} }

  async function open(account, ethAddress, btcAddress, startTab, opts) {
    ACCOUNT = account; ETH = ethAddress; BTC = btcAddress;
    ONBACK = (opts && opts.onBack) || null;
    if (startTab !== 'wrap') ASSET_CTX = null; // generic open clears asset scope; vaultAsset keeps it
    const onWrap = startTab === 'wrap';
    // A caller supplying onBack (e.g. the extension's Advanced Tools) also gets a ‹ Back arrow;
    // every case closes via the same top-right ✕.
    const backBtn = ONBACK ? `<button class="p-ibtn" id="embBack" title="Back">←</button>` : '';
    const headR = `<button class="m-close-x" id="embx" title="Close" aria-label="Close">✕</button>`;
    modal(`<div class="cc-head">${backBtn}<div style="flex:1;min-width:0"><h3 class="m-title" style="margin:0">Emblem Vault bridge</h3>
      <div class="cp-addr">Vaults owned by ${esc(ethAddress)}</div></div>${headR}</div>
      <div class="cp-filters" style="margin:6px 0 12px"><button class="ccf ${onWrap ? '' : 'on'}" id="tabVaults">My Vaults</button><button class="ccf ${onWrap ? 'on' : ''}" id="tabWrap">Vault an asset</button></div>
      <div id="embBody"><div class="statusline load">Loading…</div></div>`);
    $('#embx').onclick = close;
    { const eb = $('#embBack'); if (eb) eb.onclick = () => { close(); if (ONBACK) ONBACK(); }; }
    $('#tabVaults').onclick = myVaults;
    $('#tabWrap').onclick = wrapStart;
    onWrap ? wrapStart() : myVaults();
  }

  async function myVaults() {
    $('#tabVaults')?.classList.add('on'); $('#tabWrap')?.classList.remove('on');
    const body = $('#embBody'); body.innerHTML = '<div class="statusline load">Loading your vaults…</div>';
    let vaults = [];
    try { vaults = (await fetch(`api/emblem/vaults/${ETH}?type=created`).then((r) => r.json())).vaults || []; } catch (_) {}
    // Merge any locally-saved pending vaults the API hasn't surfaced yet (creation can lag),
    // so a freshly-created vault's deposit address is visible immediately.
    const seen = new Set(vaults.map((v) => String(v.tokenId)));
    const pend = loadPending(ETH);
    const pendById = {}; pend.forEach((p) => { pendById[String(p.tokenId)] = p; });
    const synthTC = (p) => (p && p.contract ? { [String(p.chainId || 1)]: p.contract, name: p.contractName || p.name } : null);
    // Enrich API vaults that lack a collection contract from this device's creation record (enables bulk-select).
    vaults.forEach((v) => { if (!colOf(v)) { const tc = synthTC(pendById[String(v.tokenId)]); if (tc) v.targetContract = tc; } });
    pend.forEach((p) => {
      if (seen.has(String(p.tokenId))) return;
      vaults.push({ tokenId: p.tokenId, name: p.name, addresses: p.address ? [{ coin: p.coin || 'BTC', address: p.address }] : [], status: 'unminted', _local: true, _asset: p.asset, targetContract: synthTC(p) });
    });
    LAST_VAULTS = vaults;
    if (!vaults.length) { body.innerHTML = '<div class="fine">No Emblem vaults found for this address. Use “Vault an asset” to wrap a Bitcoin / Counterparty asset into a vault.</div>'; return; }
    body.innerHTML = vaults.map((v) => {
      const unminted = !v.status || v.status === 'unminted' || v._local;
      const dep = btcDeposit(v);
      const nm = v.name && v.name !== 'Loading...' ? v.name : 'Vault';
      const bulkable = unminted && !!colOf(v); // only vaults with a known collection contract can be batched
      const cbox = bulkable ? `<input type="checkbox" class="emb-sel" data-sel="${esc(v.tokenId)}" title="Select for bulk mint" style="margin:0 8px 0 0;transform:scale(1.15);accent-color:var(--gold2,#d4af37);cursor:pointer">` : '';
      return `<div class="vault-card">
        <div class="vault-h" style="display:flex;align-items:center">${cbox}<span class="acct-lab">${esc(nm)}</span><span class="acct-hint" style="margin-left:auto">#${esc(v.tokenId)} · ${esc(v.status || 'unminted')}</span></div>
        ${dep ? `<div class="vault-dep"><span class="k">${esc(dep.coin)} deposit address — send your asset here</span>
          <div class="dep-row"><code class="dep-addr">${esc(dep.address)}</code><button class="mini" data-copy="${esc(dep.address)}">Copy</button></div></div>`
          : (unminted ? '<div class="fine">Deposit address loading… reopen My Vaults in a moment.</div>' : '')}
        <div class="vault-actions">
          ${unminted
            ? `${dep ? `<button class="mini gold" data-send="${esc(v.tokenId)}">Send asset to vault</button>` : ''}<button class="mini" data-mint="${esc(v.tokenId)}">I've deposited · Mint NFT</button>`
            : (v.claimedBy ? '<span class="fine">claimed</span>' : `<button class="mini" data-redeem="${esc(v.tokenId)}">Redeem</button>`)}
        </div></div>`;
    }).join('') + '<div id="embBulkBar"></div>';
    body.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = (e) => copy(b.dataset.copy, e.target)));
    body.querySelectorAll('[data-redeem]').forEach((b) => (b.onclick = () => redeem(b.dataset.redeem)));
    body.querySelectorAll('[data-mint]').forEach((b) => (b.onclick = () => resumeMint(b.dataset.mint)));
    body.querySelectorAll('[data-send]').forEach((b) => (b.onclick = () => sendToVault(b.dataset.send)));
    // Prune selection to what's still shown & bulk-eligible, then wire checkboxes + the bar.
    const selectable = new Set([...body.querySelectorAll('[data-sel]')].map((c) => c.dataset.sel));
    [...SEL].forEach((id) => { if (!selectable.has(String(id))) SEL.delete(id); });
    if (!SEL.size) SEL_COL = null;
    body.querySelectorAll('[data-sel]').forEach((cb) => { cb.checked = SEL.has(cb.dataset.sel); cb.onchange = () => toggleSel(cb.dataset.sel); });
    renderBulkBar();
  }
  // ── Bulk mint: selection, action bar, confirm, execute ──
  const selCol = () => LAST_VAULTS.map(colOf).find((c) => c && SEL_COL && c.addr.toLowerCase() === SEL_COL.toLowerCase()) || null;
  function toggleSel(tokenId) {
    const v = LAST_VAULTS.find((x) => String(x.tokenId) === String(tokenId));
    const col = v && colOf(v); if (!col) return;
    if (SEL.has(tokenId)) { SEL.delete(tokenId); if (!SEL.size) SEL_COL = null; }
    else {
      if (SEL_COL && col.addr.toLowerCase() !== SEL_COL.toLowerCase()) SEL.clear(); // switching collections resets the batch
      SEL_COL = col.addr; SEL.add(tokenId);
    }
    document.querySelectorAll('#embBody [data-sel]').forEach((cb) => { cb.checked = SEL.has(cb.dataset.sel); });
    renderBulkBar();
  }
  function renderBulkBar() {
    const bar = $('#embBulkBar'); if (!bar) return;
    if (SEL.size < 2) { bar.innerHTML = SEL.size === 1 ? '<div class="fine" style="text-align:center;padding:8px 4px">Select 2+ vaults from the same collection to mint them together in one transaction.</div>' : ''; return; }
    const col = selCol();
    bar.innerHTML = `<div style="position:sticky;bottom:0;display:flex;gap:10px;align-items:center;justify-content:space-between;margin-top:12px;padding:10px 12px;background:var(--card,#161616);border:1px solid var(--gold2,#d4af37);border-radius:12px">
      <div style="min-width:0"><b>${SEL.size} vaults selected</b><div class="fine">${esc((col && col.name) || 'one collection')} · one signature, one transaction</div></div>
      <button class="primary" id="bbGo" style="white-space:nowrap">Bulk mint ${SEL.size} →</button></div>`;
    $('#bbGo').onclick = bulkConfirm;
  }
  function bulkConfirm() {
    if (SEL.size < 2) return;
    const ids = [...SEL], col = selCol();
    const list = ids.map((id) => { const v = LAST_VAULTS.find((x) => String(x.tokenId) === String(id)) || {}; const nm = v.name && v.name !== 'Loading...' ? ' · ' + esc(v.name) : ''; return `#${esc(id)}${nm}`; }).join('<br>');
    modal(`<h3 class="m-title">Bulk mint ${ids.length} vaults</h3>
      <p class="fine">Collection: <b>${esc((col && col.name) || '—')}</b></p>
      <div class="cp-src" style="max-height:150px;overflow:auto;font-size:12px;line-height:1.7">${list}</div>
      <div class="warn" style="margin-top:10px">You'll sign <b>one</b> message authorizing all ${ids.length} vaults, then send <b>one</b> Ethereum transaction paying the <b>combined</b> mint price + gas. Each vault must already be <b>funded</b> (asset deposited &amp; confirmed) — an unfunded vault makes the whole batch revert (you'd lose only gas). Mint not-yet-funded vaults individually instead.</div>
      <div id="bulkStatus" class="statusline" hidden></div>
      <div class="wbtns"><button class="ghost" id="bcBack">Back</button><button class="primary" id="bcGo">Sign &amp; continue</button></div>`);
    $('#bcBack').onclick = () => open(ACCOUNT, ETH, BTC, undefined, ONBACK ? { onBack: ONBACK } : undefined);
    $('#bcGo').onclick = () => bulkMint(ids, col);
  }
  async function bulkMint(ids, col) {
    const s = $('#bulkStatus'); s.hidden = false; s.className = 'statusline load'; s.textContent = 'Signing & fetching bulk mint authorization…';
    try {
      if (!col || !col.addr) throw new Error('Could not resolve the collection contract for these vaults.');
      // MUST match the signer's message exactly: default (lexicographic) sort, order-independent.
      const message = `Curated Minting: ${ids.map(String).sort().join(',')}`;
      const signature = C.ethPersonalSign(message, ACCOUNT);
      const built = await fetch('api/emblem/mint-bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tokenIds: ids, contractAddress: col.addr, contractName: col.name, chainId: col.chainId || 1, message, signature, toAddress: ETH }) }).then((r) => r.json());
      if (built.error) throw new Error(built.detail || built.error);
      await evmConfirm({ to: built.to, valueWei: built.valueWei, data: built.data, label: `Bulk mint ${built.count} vaults`, human: `${built.count} × ${col.name}`, statusEl: s, expectTo: EMBLEM_MINT, gasCap: Math.min(12000000, 400000 + 250000 * built.count),
        priceLabel: `Mint price · ${built.count} vaults`, feeNote: `The mint price is the <b>combined</b> Emblem fee for all ${built.count} vaults. You pay Ethereum gas <b>once</b> for the whole batch — that's the saving vs. minting one at a time.`,
        onDone: () => { (built.tokenIds || ids).forEach((t) => removePending(ETH, t)); SEL.clear(); SEL_COL = null; myVaults(); } });
    } catch (e) {
      s.className = 'statusline err';
      const raw = e.message || 'bulk mint error';
      // The signer rejects the whole batch if any vault isn't ready — point the user at the usual cause.
      const hint = /upstream|500|reject|sign|fail/i.test(raw) ? ' — make sure every selected vault is funded (asset deposited & confirmed) and not already minted, then retry. You can also mint them one at a time.' : '';
      s.textContent = 'Failed: ' + raw + hint;
    }
  }
  // Resume an unminted vault: show the deposit reminder + mint button (after depositing/funding ETH).
  function resumeMint(tokenId) {
    const v = LAST_VAULTS.find((x) => String(x.tokenId) === String(tokenId)) || {};
    const dep = btcDeposit(v);
    modal(`<h3 class="m-title">Mint vault #${esc(tokenId)}</h3>
      ${dep ? `<p class="fine">Deposit address (send your asset here first if you haven't):</p><div class="cp-src">${esc(dep.address)}</div>` : ''}
      <div class="warn" style="margin-top:12px">Minting signs a message and sends an Ethereum transaction paying the mint price + gas. You need ETH in this account.</div>
      <div id="mintStatus" class="statusline" hidden></div>
      <div class="wbtns"><button class="ghost" id="mBack">Back</button><button class="primary" id="mGo">Mint NFT</button></div>`);
    $('#mBack').onclick = () => open(ACCOUNT, ETH, BTC);
    $('#mGo').onclick = () => mint(tokenId);
  }
  // WW-C06: a vault's deposit address is only as trustworthy as its origin. guardDeposit cross-checks it
  // against the address saved locally when the vault was created ON THIS DEVICE (savePending) — strong.
  // But a vault surfaced by the API with NO local record (created on another device, or after the pending
  // record was cleared post-mint) has nothing to cross-check against, and silently trusting the server's
  // address is the exact WW-C06 substitution risk. So: cross-checked → send; unverifiable → make the user
  // explicitly confirm the address against the Emblem app before we hand it to CP Send. Fail closed on any
  // mismatch/invalid. Shared by both send buttons (My Vaults + the deposit step) so the guard can't be
  // reached by only one path.
  function depositBlocked(e) {
    modal(`<h3 class="m-title">Deposit blocked</h3><div class="warn" style="border-color:#c0392b;color:#e74c3c;margin:8px 0">⚠ ${esc(e.message)}</div><div class="wbtns"><button class="ghost" id="dbX">Close</button></div>`);
    const b = $('#dbX'); if (b) b.onclick = close;
  }
  function beginVaultSend(tokenId, rawAddr, asset, onErr) {
    let addr;
    try { addr = guardDeposit(tokenId, rawAddr); } catch (e) { (onErr || depositBlocked)(e); return; }
    const doSend = () => { const pf = { destination: addr }; if (asset) pf.asset = asset; if (window.CpActions) window.CpActions.quick(ACCOUNT, BTC, 'send', pf); };
    if (pendingAddr(tokenId)) return doSend(); // matched this device's creation record — trusted
    // No local creation record → cannot cross-check. Require explicit human verification.
    modal(`<h3 class="m-title">Verify deposit address</h3>
      <div class="warn" style="margin:8px 0">⚠ This vault (#${esc(tokenId)}) has no creation record on this device, so Wonder can’t cross-check its deposit address for you. If it’s wrong, your asset is sent to a stranger and is <b>unrecoverable</b>.</div>
      <p class="fine">Confirm this <b>exactly</b> matches the deposit address shown for this vault in the <b>Emblem app</b> before continuing:</p>
      <div class="cp-src" style="word-break:break-all">${esc(addr)}</div>
      <div class="wbtns"><button class="ghost" id="uvCancel">Cancel</button><button class="primary" id="uvGo">I’ve verified — continue</button></div>`);
    $('#uvCancel').onclick = () => open(ACCOUNT, ETH, BTC, undefined, ONBACK ? { onBack: ONBACK } : undefined);
    $('#uvGo').onclick = doSend;
  }
  // Send an asset from this wallet straight to a vault's deposit address (pre-fills CP Send).
  function sendToVault(tokenId) {
    const v = LAST_VAULTS.find((x) => String(x.tokenId) === String(tokenId)) || {};
    const dep = btcDeposit(v);
    if (!dep) return;
    beginVaultSend(tokenId, dep.address, v._asset);
  }

  // ── Vault now (wrap) ──
  async function wrapStart() {
    $('#tabWrap')?.classList.add('on'); $('#tabVaults')?.classList.remove('on');
    const body = $('#embBody'); body.innerHTML = '<div class="statusline load">Loading vaultable collections…</div>';
    try {
      let cols = (await fetch('api/emblem/curated').then((r) => r.json())).filter((c) => c.mintable);
      // Vaulting a specific Counterparty/Stamp asset → only collections that deposit on Bitcoin.
      if (ASSET_CTX) { const btcCols = cols.filter((c) => /btc/i.test(c.addressChain)); if (btcCols.length) cols = btcCols; }
      body.innerHTML = `${ASSET_CTX ? `<p class="fine">Vaulting <b>${esc(ASSET_CTX.label || ASSET_CTX.asset)}</b> into an Emblem Vault NFT. Pick a collection, create the vault, then send the asset to its deposit address — all in one flow.</p>` : '<p class="fine">Wrap a Bitcoin / Counterparty / Stamps asset into an Emblem Vault NFT on Ethereum.</p>'}
        ${TWOCHAIN_WARN}
        <label class="cpf"><span>Collection</span><select id="wrapCol" class="m-in">${cols.map((c, i) => `<option value="${i}">${esc(c.name)} · ${esc(c.addressChain)} · ${esc(c.collectionType)}</option>`).join('')}</select></label>
        <div id="wrapStatus" class="statusline" hidden></div>
        <div class="wbtns"><button class="primary" id="wrapCreate">I understand — create vault</button></div>`;
      $('#wrapCreate').onclick = () => createVault(cols[Number($('#wrapCol').value)]);
    } catch (e) { body.innerHTML = `<div class="statusline err">${esc(e.message)}</div>`; }
  }

  async function createVault(col) {
    const s = $('#wrapStatus'); s.hidden = false; s.className = 'statusline load'; s.textContent = 'Creating vault & generating deposit address… (can take ~30s)';
    const chainId = Object.keys(col.contracts)[0] || '1';
    const template = { fromAddress: ETH, toAddress: ETH, chainId: Number(chainId), experimental: true,
      targetContract: { [chainId]: col.contracts[chainId], name: col.name, description: 'Vaulted via Wonder Wallet' },
      targetAsset: { image: col.image || '', name: 'Loading...' } };
    try {
      const v = await fetch('api/emblem/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ template }) }).then((r) => r.json());
      if (v.error) throw new Error(v.detail || v.error);
      // Persist immediately — the deposit address must survive a window close / lack of ETH.
      const dep = btcDeposit(v) || (v.addresses || [])[0];
      if (!dep || !validDepositAddr(dep.address)) throw new Error('Emblem returned an invalid or missing Bitcoin deposit address — not saving this vault. Please try again.');
      savePending(ETH, { tokenId: v.tokenId, coin: dep.coin || 'BTC', address: dep.address, name: col.name, createdAt: Date.now(), asset: ASSET_CTX ? ASSET_CTX.asset : null, contract: col.contracts[chainId], contractName: col.name, chainId: Number(chainId) });
      depositStep(col, v);
    } catch (e) { s.className = 'statusline err'; s.textContent = e.message === 'This operation was aborted' || /create_failed/.test(e.message) ? 'Emblem’s create endpoint is slow/unavailable right now — try again shortly.' : 'Failed: ' + e.message; }
  }

  function depositStep(col, vault) {
    const dep = (vault.addresses || []).find((a) => a.coin === col.addressChain) || btcDeposit(vault) || (vault.addresses || [])[0];
    const body = $('#embBody');
    body.innerHTML = `<h3 class="m-title">Vault #${esc(vault.tokenId)}</h3>
      <div class="vault-saved">✓ Saved under <b>My Vaults</b> — this address won't be lost if you close the window.</div>
      <p class="fine">Send your <b>${esc(ASSET_CTX ? (ASSET_CTX.label || ASSET_CTX.asset) : col.name)}</b> asset to this vault deposit address (${esc(dep?.coin)}):</p>
      <div class="cp-src">${esc(dep?.address || '—')}</div>
      <div class="wbtns" style="margin:8px 0">
        <button class="mini" id="depCopy">Copy address</button>
        ${dep?.address ? `<button class="mini gold" id="depSend">Send ${esc(ASSET_CTX ? 'asset' : 'asset')} to vault →</button>` : ''}
      </div>
      <div class="warn" style="margin-top:6px">After the deposit confirms, mint the vault NFT (signs a message + sends an Ethereum tx paying the mint price + gas). No ETH yet? Come back later via <b>My Vaults</b>.</div>
      <div id="mintStatus" class="statusline" hidden></div>
      <div class="wbtns"><button class="ghost" id="depBack">My Vaults</button><button class="primary" id="depMint">I've deposited · Mint</button></div>`;
    $('#depCopy').onclick = (e) => copy(dep?.address, e.target);
    const ds = $('#depSend'); if (ds) ds.onclick = () => beginVaultSend(vault.tokenId, dep.address, ASSET_CTX ? ASSET_CTX.asset : null, (e) => { const st = $('#mintStatus'); if (st) { st.hidden = false; st.className = 'statusline err'; st.textContent = e.message; } });
    $('#depBack').onclick = myVaults;
    $('#depMint').onclick = () => mint(vault.tokenId);
  }

  async function mint(tokenId) {
    const s = $('#mintStatus'); s.hidden = false; s.className = 'statusline load'; s.textContent = 'Signing & fetching mint authorization…';
    try {
      const signature = C.ethPersonalSign(`Curated Minting: ${tokenId}`, ACCOUNT);
      const built = await fetch('api/emblem/mint', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tokenId, signature, chainId: 1 }) }).then((r) => r.json());
      if (built.error) throw new Error(built.detail || built.error);
      await evmConfirm({ to: built.to, valueWei: built.valueWei, data: built.data, label: 'Mint vault', human: `Vault #${tokenId}`, statusEl: s, expectTo: EMBLEM_MINT, priceLabel: 'Mint price', feeNote: "The mint price is Emblem's protocol fee to mint this vault as an NFT on Ethereum. The network fee (gas) goes to Ethereum validators — not Emblem.", onDone: () => removePending(ETH, tokenId) });
    } catch (e) { s.className = 'statusline err'; s.textContent = 'Failed: ' + (e.message || 'mint error'); }
  }

  // ── Redeem (unvault) ──
  async function redeem(tokenId) {
    modal(`<h3 class="m-title">Redeem vault #${tokenId}</h3>
      <p class="fine">“Crack open” unwraps the vault: an Ethereum unvault transaction, then Emblem's key service releases the underlying asset's keys. This permanently ends the vault's transferability.</p>
      <div class="warn">Unvault sends an on-chain tx (pays the unvault price + gas). The underlying-key retrieval uses Emblem's Torus signer service.</div>
      <div id="redeemStatus" class="statusline" hidden></div>
      <div class="wbtns"><button class="ghost" id="rdBack">Back</button><button class="primary" id="rdGo">Sign & unvault</button></div>`);
    $('#rdBack').onclick = () => open(ACCOUNT, ETH, BTC);
    $('#rdGo').onclick = async () => {
      const s = $('#redeemStatus'); s.hidden = false; s.className = 'statusline load'; s.textContent = 'Signing & fetching unvault authorization…';
      try {
        const signature = C.ethPersonalSign(`Unvault: ${tokenId}`, ACCOUNT);
        const built = await fetch('api/emblem/unvault', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tokenId, signature, chainId: 1 }) }).then((r) => r.json());
        if (built.error) throw new Error(built.detail || built.error);
        await evmConfirm({ to: built.to, valueWei: built.valueWei, data: built.data, label: 'Unvault', human: `Vault #${tokenId}`, statusEl: s, expectTo: EMBLEM_UNVAULT, priceLabel: 'Unvault price', feeNote: "The unvault price is Emblem's protocol fee to crack open the vault and release the underlying asset's keys. The network fee (gas) goes to Ethereum validators — not Emblem." });
      } catch (e) { s.className = 'statusline err'; s.textContent = 'Failed: ' + (e.message || 'unvault error'); }
    };
  }

  // ETH→USD (cached ~60s) so every fee shows a dollar value beside the ETH amount.
  let ETH_USD = null, ETH_USD_AT = 0;
  async function ethUsd() {
    if (ETH_USD != null && Date.now() - ETH_USD_AT < 60000) return ETH_USD;
    try { const p = await fetch('api/prices').then((r) => r.json()); if (p && p.ethereum) { ETH_USD = Number(p.ethereum); ETH_USD_AT = Date.now(); } } catch (_) {}
    return ETH_USD;
  }
  const fmtUsd = (n) => (n == null || !isFinite(n)) ? null : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const ethCell = (eth, px) => { const u = px != null ? fmtUsd(eth * px) : null; return `${eth.toLocaleString('en-US', { maximumFractionDigits: 8 })} ETH${u ? ` <span style="opacity:.65;font-weight:600">≈ ${u}</span>` : ''}`; };

  // shared EVM confirm+broadcast (prepare → sign → broadcast)
  // Official Emblem contracts (pinned — impersonation scams exist; §11). Verified before signing.
  const EMBLEM_MINT = '0x23859b51117dbFBcdEf5b757028B18d7759a4460';
  const EMBLEM_UNVAULT = '0x214C964bBd3640971E111d3a994CbB89b296a9ad';
  async function evmConfirm({ to, valueWei, data, label, human, statusEl, onDone, expectTo, gasCap, priceLabel, feeNote }) {
    // SECURITY: the tx is composed server-side — verify it targets the pinned Emblem contract
    // (not an attacker address) and has sane gas before we sign anything.
    if (expectTo && String(to).toLowerCase() !== expectTo.toLowerCase()) throw new Error('Aborted — transaction target is not the official Emblem contract. The compose response may have been tampered with.');
    statusEl.textContent = 'Preparing Ethereum transaction…';
    const prep = await fetch('api/eth/prepare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: ETH, to, valueWei, data, network: (window.WWNet ? window.WWNet.evm() : 'ethereum') }) }).then((r) => r.json());
    if (prep.error) throw new Error(prep.detail || prep.error);
    const gasLim = parseInt(prep.gasLimit, 16), maxFee = BigInt(prep.maxFeePerGas);
    if (!(gasLim > 0) || gasLim > (gasCap || 2000000) || maxFee > 3000000000000n) throw new Error('Aborted — abnormal gas parameters returned by the server.');
    const maxGasEth = Number(BigInt(gasLim) * maxFee) / 1e18;
    const signed = C.sendEvm({ account: ACCOUNT, to, valueWei, data, nonce: prep.nonce, chainId: prep.chainId, maxFeePerGas: prep.maxFeePerGas, maxPriorityFeePerGas: prep.maxPriorityFeePerGas, gasLimit: prep.gasLimit });
    const valEth = Number(BigInt(valueWei)) / 1e18;
    const px = await ethUsd();            // ETH USD (null if unavailable → ETH shown alone)
    const totEth = valEth + maxGasEth;    // worst-case total the user could pay
    const priceCell = valEth === 0 ? '<b style="color:var(--gold2,#d4af37)">Free</b>' : `<b>${ethCell(valEth, px)}</b>`;
    statusEl.className = 'statusline';
    statusEl.innerHTML = `<div class="prev-flow"><div class="pf"><span>${esc(label)}</span><b>${esc(human)}</b></div>
      <div class="pf"><span>${esc(priceLabel || 'Mint price')}</span>${priceCell}</div>
      <div class="pf"><span>Network fee (max gas)</span><b>${ethCell(maxGasEth, px)}</b></div>
      <div class="pf" style="border-top:1px solid rgba(255,255,255,.12);margin-top:2px;padding-top:6px"><span><b>Total (max)</b></span><b>${ethCell(totEth, px)}</b></div>
      <div class="pf"><span>To</span><b class="mono" style="font-size:11px">${esc(to)}</b></div></div>
      ${feeNote ? `<div class="fine" style="margin-top:6px">${feeNote}</div>` : ''}
      <button class="primary" id="embBroadcast">Broadcast</button>`;
    $('#embBroadcast').onclick = async () => {
      statusEl.className = 'statusline load'; statusEl.textContent = 'Broadcasting…';
      try {
        const r = await fetch('api/eth/broadcast', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ raw: signed.raw, network: (window.WWNet ? window.WWNet.evm() : 'ethereum') }) }).then((x) => x.json());
        if (r.error) throw new Error(r.detail || r.error);
        statusEl.className = 'statusline'; statusEl.innerHTML = `Sent ✓ — <a href="https://etherscan.io/tx/${encodeURIComponent(r.txhash)}" target="_blank" rel="noopener" style="color:var(--gold2)">${esc(String(r.txhash).slice(0, 18))}…</a>`;
        // Keep the receipt visible: turn Broadcast into Done (runs onDone on click) — no auto-return.
        const eb = $('#embBroadcast'); if (eb) { eb.textContent = 'Done'; eb.disabled = false; eb.onclick = () => { try { if (onDone) onDone(); } catch (_) {} }; }
      } catch (err) { statusEl.className = 'statusline err'; statusEl.textContent = 'Rejected: ' + (err.message || 'broadcast failed'); }
    };
  }

  // Chained "vault THIS asset" entry: open straight into the wrap flow scoped to an asset.
  function vaultAsset(account, ethAddress, btcAddress, asset, opts) {
    ASSET_CTX = { asset, label: (opts && opts.label) || asset, kind: (opts && opts.kind) || 'cp' };
    open(account, ethAddress, btcAddress, 'wrap');
  }

  window.EmblemBridge = { open, vaultAsset };
})();
