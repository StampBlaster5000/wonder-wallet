/* Wonder Wallet — fresh-attach protected hold.

   A Counterparty `attach` moves an asset onto a NEW dust UTXO. In the window between broadcasting
   that tx and Counterparty indexing it, a fresh coin-control scan hasn't seen the attachment yet, so
   it would classify the (still-unconfirmed) asset UTXO as `spendable` — and a send / consolidation in
   that window could spend and BURN the just-attached asset.

   This records the attach outpoint locally the moment it broadcasts, and every spend path
   (verifier.checkInputs, coin-control, send selection) treats it as protected until the asset scan
   confirms it (reconcile) or a safety grace window elapses. localStorage-backed; mirrors WWPending. */
'use strict';
(function () {
  const KEY = 'ww:attachhold';
  const GRACE_MS = 24 * 60 * 60 * 1000; // safety net: drop a stale hold after 24h even if never rescanned
  const now = () => Date.now();
  const norm = (a) => String(a == null ? '' : a).trim();

  function load() { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (_) { return {}; } }
  function save(m) { try { localStorage.setItem(KEY, JSON.stringify(m)); } catch (_) {} }

  // Record the freshly-attached asset outpoint ("txid:vout") for `address`.
  function add(address, outpoint) {
    const a = norm(address), k = norm(outpoint);
    if (!a || !k) return;
    const m = load(); m[k] = { address: a, at: now() }; save(m);
  }
  function has(outpoint) { const m = load(); const e = m[norm(outpoint)]; if (!e) return false; if (now() - (e.at || 0) > GRACE_MS) { remove(outpoint); return false; } return true; }
  // Held, non-expired outpoints (optionally scoped to an address). Prunes grace-expired entries on read.
  function list(address) {
    const m = load(), a = norm(address), t = now(), out = []; let changed = false;
    for (const k of Object.keys(m)) {
      if (t - (m[k].at || 0) > GRACE_MS) { delete m[k]; changed = true; continue; }
      if (!a || m[k].address === a) out.push(k);
    }
    if (changed) save(m);
    return out;
  }
  function remove(outpoint) { const m = load(); if (m[norm(outpoint)]) { delete m[norm(outpoint)]; save(m); } }
  // Once the asset scan confirms an outpoint IS protected (Counterparty indexed it), the local hold is
  // redundant → drop it. protectedKeys = iterable/Set of "txid:vout" the scan now reports protected.
  function reconcile(address, protectedKeys) {
    const set = protectedKeys instanceof Set ? protectedKeys : new Set(protectedKeys || []);
    const m = load(), a = norm(address); let changed = false;
    for (const k of Object.keys(m)) { if ((!a || m[k].address === a) && set.has(k)) { delete m[k]; changed = true; } }
    if (changed) save(m);
  }

  window.WWAttachHold = { add, has, list, remove, reconcile };
})();
