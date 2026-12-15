/* Wonder Wallet — unified signing verifier.
   Phase 0 of the XCP-69 / Market build, and the remediation for the pentest's core theme:
   "verification lives per-screen, not per-signature." This is ONE fail-closed boundary that every
   NEW Counterparty compose flow (Market swap / liquidity / limit / dispense · XCP-69 mint / create)
   MUST pass before a signature is released. It locally RE-DECODES the server-composed transaction and
   proves it matches the user's explicit intent:

     1. Outputs   — BTC leaves only to the source (change) or an address the user actually stated.
     2. Recipient — every intended Counterparty destination is truly baked into the tx: as a payment
                    output OR encoded (hash160 / witness program) in the CP data — so a tampered
                    composer cannot silently redirect an asset (covers the hidden enhanced_send case).
     3. Fee       — the miner fee is within the ceiling the user approved, and non-negative.
     4. Inputs    — every input is re-checked against FRESH coin-control: spendable, not frozen, not
                    time-locked, not asset-bearing (Counterparty/Stamps/Ordinal), not unknown. This is
                    the gap the pentest found (WW-C02 / WW-B04): the old flows verified outputs but
                    never re-validated the inputs at signing time.

   Any failure THROWS — nothing is signed. Modeled on the byte-honest, fail-closed philosophy of the
   XCP Wallet extension's re-pack verifier (MIT), adapted to Wonder's own core primitives
   (WonderCore.decodeTxOutputs / psbtInputs / addrHash) and the /coincontrol classifier.

   Dependency-injected (see `configure`) so the pure logic is unit-testable in Node (tests/verifier). */
(function (root) {
  'use strict';

  // Injected dependencies — real globals in the browser, mockable in Node tests.
  const D = {
    core: (typeof window !== 'undefined' && window.WonderCore) || null,
    fetchFn: (typeof fetch !== 'undefined') ? ((...a) => fetch(...a)) : null,
    // Local per-UTXO freeze / time-lock overlay — same source coin-control.js writes (ww:utxo:<addr>).
    getMeta: (addr) => { try { return (typeof window !== 'undefined' && window.WWStore) ? (window.WWStore.lsGet('ww:utxo:' + addr, {}) || {}) : {}; } catch (_) { return {}; } },
  };
  function configure(overrides) { Object.assign(D, overrides || {}); return D; }

  // Mainnet + testnet Bitcoin address shapes (bech32 v0/v1, legacy 1…/3…, testnet tb1/m/n/2…).
  const RE_BTC_ADDR = /^((bc1|tb1)[a-z0-9]{8,87}|[123mn2][a-km-zA-HJ-NP-Z1-9]{25,39})$/;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const fmt = (n) => Number(n).toLocaleString('en-US');
  function vErr(code, msg) { const e = new Error(msg); e.code = code; e.verifier = true; return e; }

  const psbtOf = (c) => c && (c.psbt || c.rawtransaction || c.rawtx || c.tx);
  // Fail closed: if we cannot READ the composed tx, we refuse to sign it.
  function outputs(c) {
    const p = psbtOf(c);
    if (!p) throw vErr('no_tx', 'The composed transaction is missing — nothing to verify, so nothing is signed.');
    try { return D.core.decodeTxOutputs(p) || []; }
    catch (_) { throw vErr('decode_outputs', 'Could not decode the composed transaction’s outputs — refusing to sign what cannot be read.'); }
  }
  function inputsOf(c) {
    const p = psbtOf(c);
    try { return D.core.psbtInputs(p) || []; }
    catch (_) { throw vErr('decode_inputs', 'Could not decode the composed transaction’s inputs — refusing to sign.'); }
  }

  // ── 1. Outputs — BTC may only leave to change (source) or an explicitly-allowed / stated address ──
  // SRC-20/Stamps use the OLGA encoding, which carries its payload in small **dust P2WSH "data" outputs**
  // that are neither the source nor the recipient (unlike Counterparty, whose data rides a valueless
  // OP_RETURN). For such data-carrier sends the caller sets intent.dustData, and we permit outputs at or
  // below a tight dust ceiling (they can hold only negligible value) while STILL blocking any real,
  // above-dust payment to an unexpected address. This mirrors minting.js's stampSpendSafe for the local
  // path; plain BTC / Counterparty sends leave intent.dustData unset and stay strict.
  const DATA_DUST_CEIL = 1000; // sats — OLGA data outputs are ~330; a siphon would be far larger
  function checkOutputs(c, intent) {
    const allowed = new Set();
    if (intent.from) allowed.add(String(intent.from).trim());
    (intent.allowed || []).forEach((a) => { if (a) allowed.add(String(a).trim()); });
    (intent.dests || []).forEach((a) => { if (a) allowed.add(String(a).trim()); }); // a classic send pays the dest as an output
    const dustCeil = intent.dustData ? (Number(intent.dustCeil) || DATA_DUST_CEIL) : 0;
    for (const o of outputs(c)) {
      if (o.opReturn || !o.value || !o.address) continue; // CP data / valueless / undecodable → not a spendable payment
      if (dustCeil && Number(o.value) <= dustCeil) continue; // OLGA/Stamp dust data output — negligible value, allowed
      if (!allowed.has(o.address)) throw vErr('bad_output', 'Aborted — the composed transaction pays BTC to an unexpected address (' + o.address + '). It may have been tampered with; nothing was signed.');
    }
    return true;
  }

  // ── 2. Recipient — each intended CP destination must appear as an output OR inside the CP data ──
  function checkRecipients(c, intent) {
    const dests = [...new Set((intent.dests || []).map((d) => String(d).trim()).filter((d) => RE_BTC_ADDR.test(d)))];
    if (!dests.length) return { list: [] };
    const data = String(c.data || '').toLowerCase();
    const outAddrs = new Set(); for (const o of outputs(c)) if (o.address) outAddrs.add(o.address);
    const list = [];
    for (const d of dests) {
      const inOut = outAddrs.has(d);
      let h = ''; try { h = D.core.addrHash(d) || ''; } catch (_) {}
      const inData = !!(h && data.includes(String(h).toLowerCase()));
      if (!inOut && !inData) throw vErr('bad_recipient', 'Aborted — the intended recipient ' + d + ' is not present in the composed transaction (neither as a payment output nor encoded in the Counterparty data). It may redirect your asset; nothing was signed.');
      list.push({ addr: d, via: inData ? 'Counterparty data' : 'payment output' });
    }
    return { list };
  }

  // ── 3. Fee — non-negative, and within the ceiling the user approved ──
  function checkFee(c, intent) {
    const raw = c.btc_fee != null ? c.btc_fee : (c.fee != null ? c.fee : null);
    if (raw == null) return { fee: null };
    const fee = Number(raw);
    if (!isFinite(fee) || fee < 0) throw vErr('bad_fee', 'Aborted — the composed transaction reports an invalid miner fee; nothing was signed.');
    if (intent.feeMaxSats != null && fee > Number(intent.feeMaxSats)) throw vErr('fee_exceeds', 'Aborted — the miner fee (' + fmt(fee) + ' sats) exceeds the limit you approved (' + fmt(intent.feeMaxSats) + ' sats). Nothing was signed.');
    return { fee };
  }

  // ── 5. SIGHASH — every input must commit to ALL outputs (WW-B02). ──
  // SIGHASH_ALL (0x01) commits to every input AND every output, so no output can be swapped after you
  // approve. SINGLE / NONE / ANYONECANPAY (e.g. 0x83 = SINGLE|ANYONECANPAY) leave other outputs mutable
  // — the post-approval change-theft class the pentest demonstrated draining a 98,000-sat "change" output.
  // Reject anything but ALL unless a dedicated protocol-bound flow explicitly opts in (intent.allowSighash).
  function checkSighash(c, intent) {
    const allowed = new Set([0x01]); // SIGHASH_ALL
    (intent.allowSighash || []).forEach((s) => allowed.add(Number(s)));
    const ins = inputsOf(c);
    let nonAll = 0;
    for (const inp of ins) {
      const sh = inp.sighashType != null ? Number(inp.sighashType) : (inp.sighash != null ? Number(inp.sighash) : null);
      if (sh == null) continue; // unspecified in the PSBT → the signer uses SIGHASH_ALL → safe
      if (!allowed.has(sh)) throw vErr('bad_sighash', 'Aborted — an input is set to sign with a non-standard SIGHASH flag (0x' + sh.toString(16) + ') that leaves other outputs mutable after you approve. This is the post-approval change-theft pattern; nothing was signed.');
      if (sh !== 0x01) nonAll++;
    }
    return { checked: ins.length, nonAll };
  }

  // ── 6. Replacement (RBF) — a fee bump must reuse the parent's EXACT inputs + keep its payment (WW-B03). ──
  // No-op unless intent.parentInputs is supplied (the outpoints "txid:vout" of the tx being replaced). A
  // replacement that adds/drops inputs may not conflict with the parent and can become a SECOND payment;
  // one that drops the recipient output redirects funds. Both must be impossible for a bump.
  function checkReplacement(c, intent) {
    if (!intent.parentInputs) return { skipped: 'not a replacement' };
    const parent = new Set((intent.parentInputs || []).map(String));
    const cur = new Set(inputsOf(c).map((i) => i.txid + ':' + i.index));
    for (const k of cur) if (!parent.has(k)) throw vErr('rbf_extra_input', 'Aborted — the replacement spends an input (' + k + ') that was not in the parent it claims to bump. A bump must reuse only the original inputs or it becomes a second payment. Nothing was signed.');
    for (const k of parent) if (!cur.has(k)) throw vErr('rbf_missing_input', 'Aborted — the replacement drops a parent input (' + k + '); it would not conflict with (replace) the original. Nothing was signed.');
    if (intent.preserveOutputs) {
      const outs = outputs(c);
      for (const po of intent.preserveOutputs) {
        const ok = outs.some((o) => o.address === po.address && (po.value == null || Number(o.value) === Number(po.value)));
        if (!ok) throw vErr('rbf_output_dropped', 'Aborted — the replacement no longer pays the original recipient ' + po.address + (po.value != null ? ' (' + fmt(po.value) + ' sats)' : '') + '. A fee bump must preserve the payment. Nothing was signed.');
      }
    }
    return { parentInputs: parent.size, replacementInputs: cur.size };
  }

  // ── 4. Inputs — re-check every input against FRESH coin-control (fail closed). The pentest gap. ──
  async function checkInputs(c, intent) {
    if (intent.checkInputs === false) return { skipped: 'input check disabled for this flow' };
    if (!intent.from) return { skipped: 'no source address' };
    const ins = inputsOf(c);
    if (!ins.length) return { checked: 0 };
    if (!D.fetchFn) throw vErr('no_fetch', 'Aborted — cannot fetch coin-control to confirm inputs are safe; failing closed.');
    let cc;
    try { cc = await D.fetchFn('api/btc/' + encodeURIComponent(intent.from) + '/coincontrol').then((r) => r.json()); }
    catch (_) { throw vErr('cc_unavailable', 'Aborted — could not fetch fresh coin-control data to confirm the inputs are safe to spend. Failing closed; nothing was signed.'); }
    if (!cc || !Array.isArray(cc.utxos)) throw vErr('cc_bad', 'Aborted — coin-control data was unreadable; failing closed. Nothing was signed.');
    const meta = D.getMeta(intent.from) || {}, now = Date.now();
    const byKey = {};
    cc.utxos.forEach((u) => {
      const m = meta[u.utxo] || {};
      u._frozen = !!m.frozen;
      u._timelocked = !!(m.freezeUntil && new Date(m.freezeUntil).getTime() > now);
      byKey[u.txid + ':' + u.vout] = u;
    });
    const allow = new Set((intent.allowInputs || []).map(String)); // e.g. an intentional detach outpoint
    for (const inp of ins) {
      const key = inp.txid + ':' + inp.index;
      if (allow.has(key)) continue;
      const u = byKey[key];
      let why = null;
      if (typeof window !== 'undefined' && window.WWAttachHold && window.WWAttachHold.has(key)) why = 'a freshly-attached asset UTXO still confirming — held to protect the asset until Counterparty indexes it';
      else if (!u) why = 'a UTXO that isn’t in this address’s current spendable set (unknown provenance)';
      else if (u.category === 'protected') why = 'an asset-bearing UTXO (Counterparty / Stamps / Ordinal) — protected from spending';
      else if (u.category !== 'spendable') why = 'a ' + u.category + ' UTXO (never presumed safe)';
      else if (u._frozen) why = 'a UTXO you froze';
      else if (u._timelocked) why = 'a UTXO you time-locked';
      if (why) throw vErr('bad_input', 'Aborted — the composed transaction would spend ' + why + '. This can burn an asset or spend a protected coin; nothing was signed.');
    }
    return { checked: ins.length };
  }

  // ── The boundary: run every check in order, fail closed, return a report on success ──
  async function verify(c, intent) {
    intent = intent || {};
    const report = { ok: false };
    checkOutputs(c, intent); report.outputs = true;
    report.recipients = checkRecipients(c, intent);
    report.fee = checkFee(c, intent);
    report.sighash = checkSighash(c, intent);         // WW-B02 — reject non-ALL sighash (change theft)
    report.replacement = checkReplacement(c, intent); // WW-B03 — RBF must reuse parent inputs + payment
    report.inputs = await checkInputs(c, intent);
    report.ok = true;
    return report;
  }
  // Verify, then hand off to the caller's signer (local engine or connected wallet). Nothing signs
  // unless every check passes. Returns whatever signFn returns.
  async function verifyAndSign(c, intent, signFn) {
    await verify(c, intent);
    return signFn(c);
  }

  // A green "verified" banner for confirm screens (failures surface as thrown errors elsewhere).
  function bannerHtml(report) {
    if (!report || !report.ok) return '';
    const rows = ['✓ Outputs verified — BTC leaves only to you or your stated recipient'];
    if (report.recipients && report.recipients.list) report.recipients.list.forEach((x) => rows.push('✓ Recipient <b>' + esc(x.addr) + '</b> <span class="fine">(via ' + esc(x.via) + ')</span>'));
    if (report.inputs && report.inputs.checked) rows.push('✓ ' + report.inputs.checked + ' input' + (report.inputs.checked === 1 ? '' : 's') + ' re-checked — none frozen, asset-bearing, or unknown');
    if (report.sighash && report.sighash.checked && !report.sighash.nonAll) rows.push('✓ Every input commits to all outputs (SIGHASH_ALL) — no output can change after you approve');
    if (report.replacement && report.replacement.parentInputs) rows.push('✓ Fee bump reuses the original inputs and keeps the payment');
    if (report.fee && report.fee.fee != null) rows.push('✓ Miner fee within your approved limit');
    return '<div class="cp-verified">' + rows.join('<br>') + '</div>';
  }

  const API = { verify, verifyAndSign, bannerHtml, configure, RE_BTC_ADDR, checks: { checkOutputs, checkRecipients, checkFee, checkSighash, checkReplacement, checkInputs } };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; // Node (regression tests)
  if (typeof window !== 'undefined') window.WonderVerify = API;              // Browser (Terminal + extension)
})(this);
