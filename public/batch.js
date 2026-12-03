/* Wonder Wallet — batch-session state for bulk attach / detach.

   Binding N assets to N UTXOs (or detaching N) is N separate Bitcoin transactions — Counterparty's
   attach message carries exactly one asset (verified against counterparty-core). This module holds the
   PURE, testable state that makes running that N-tx burst safe and chainable in one gesture. It does no
   signing, no DOM, no network — cp-actions.js is the executor that consumes this state.

   Two protocol levers, tracked here as the burst progresses:
     • excludeUtxos()  — every attach output created so far. Passed to each later CP compose as
                         `exclude_utxos` so Counterparty's own coin-selection can NEVER fund a
                         subsequent tx from a just-created asset UTXO (its docstring warns auto-exclusion
                         only kicks in AFTER the attach confirms). Belt-and-suspenders with the verifier.
     • chainChange()   — every pure-BTC change outpoint this batch created (to the source address).
                         Whitelisted as the verifier's `allowInputs` so tx #(k+1) may spend tx #k's still-
                         unconfirmed change — WITHOUT ever whitelisting an asset output.

   Nothing here reads localStorage or the clock — deterministic and unit-testable. */
'use strict';
(function () {
  // Bitcoin Core's default unconfirmed-ancestor chain limit. A single burst can queue at most this many
  // chained unconfirmed txs before the mempool rejects the next; beyond it we checkpoint (wait a conf).
  const MEMPOOL_CAP = 25;

  function create(opts) {
    const address = String((opts && opts.address) || '');
    const kind = (opts && opts.kind) === 'detach' ? 'detach' : 'attach';
    const items = ((opts && opts.items) || []).slice();
    const chain = []; // per broadcast: { txid, attachOutpoint|null, changeOutpoint|null }
    let stopped = false;

    return {
      address, kind, items,
      get length() { return items.length; },
      get done() { return chain.length; },
      get isStopped() { return stopped; },
      stop() { stopped = true; },

      // Attach outputs created so far ("txid:vout") — exclude_utxos for later composes (protect assets).
      excludeUtxos() { return chain.map((c) => c.attachOutpoint).filter(Boolean); },
      // Self-created BTC change outpoints so far — verifier allowInputs (permit chaining, never assets).
      chainChange() { return chain.map((c) => c.changeOutpoint).filter(Boolean); },
      lastChange() { const c = chain[chain.length - 1]; return (c && c.changeOutpoint) || null; },

      // Record a successful broadcast. attachOutpoint = the new asset dust UTXO (attach only);
      // changeOutpoint = the pure-BTC change back to source (funds the next tx in the chain).
      record(rec) {
        if (!rec || !rec.txid) return;
        chain.push({ txid: rec.txid, attachOutpoint: rec.attachOutpoint || null, changeOutpoint: rec.changeOutpoint || null });
      },

      // We've queued `done` chained unconfirmed txs; the next would exceed the mempool ancestor limit.
      atCap() { return chain.length >= MEMPOOL_CAP; },
      remaining() { return Math.max(0, items.length - chain.length); },
      summary() { return { kind, total: items.length, done: chain.length, stopped, txids: chain.map((c) => c.txid) }; },
    };
  }

  window.WWBatch = { create, MEMPOOL_CAP };
})();
