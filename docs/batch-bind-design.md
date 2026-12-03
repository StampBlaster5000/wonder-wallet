# Batch Bind / Unbind — Design Spec (Phase 0)

**Status:** awaiting sign-off · **Author:** Wonder · **Date:** 2026-09-14 · Terminal-first, local until user confirms.

## Goal

Let a seller select many Counterparty assets and, in **one gesture**, bind each to its own
Bitcoin UTXO (attach) — so they can then be listed as **atomic PSBT sales** on a marketplace,
skipping per-asset dispenser setup. And the reverse: select many asset-UTXOs and unbind them
(detach) in one gesture. This is the prerequisite plumbing for cheap multi-item listings.

## Protocol reality (verified against counterparty-core source)

- `attach.compose(db, source, asset, quantity, utxo_value=None, destination_vout=None, ...)` —
  **one asset per message, one message per Bitcoin tx.** No batching field exists. So binding N
  assets = **N separate transactions**, N new dust UTXOs (546 sats default each).
- Therefore "sign ONE Bitcoin transaction for 10 assets" is **impossible**. What IS deliverable is
  **one approval → the wallet signs & broadcasts all N automatically** (hot wallet). Ledger requires
  **N device confirmations** — stated honestly in the UI, no illusion.
- `detach` is per-UTXO: it spends one asset-UTXO as input and frees its asset(s) back to the
  address. Bulk detach = N txs too.
- **`exclude_utxos` (protocol-level safety):** CP's own `compose_attach` docstring says to pass
  `exclude_utxos` so the composer does not fund a *subsequent* tx from a just-created attach UTXO —
  auto-exclusion only kicks in *after* the attach confirms. This is the key guard for a chained batch.
- **`inputs_set`** (`txid:vout`) lets us pin exact inputs → deterministic chaining.
- Our server already forwards arbitrary compose params and sets `allow_unconfirmed_inputs=true`
  (server.js:622), so CP funds tx#(k+1) from tx#k's unconfirmed change automatically.

## Architecture — the batch-session engine (`window.WWBatch`, new `public/batch.js`)

Sequential, fail-closed loop over the selected items. Per item:

1. **Compose** the single attach/detach via the existing server proxy, passing:
   - `exclude_utxos` = **running set of every attach output created so far this batch**
     (identical to the `WWAttachHold` entries for this address) → CP can never fund a later tx
     from an asset UTXO.
   - (attach, optional) `inputs_set` = the prior tx's **change** outpoint → deterministic chain.
2. **Verify** with the existing `WonderVerify` boundary — *no bypass*. Batch mode only supplies
   `allowInputs`:
   - attach → the wallet's own freshly-created **change** outpoints (pure BTC, to source). Never an
     asset output.
   - detach → the specific asset-UTXO being intentionally spent (already supported via `allowInputs`).
3. **Sign** (hot: programmatic, no prompt; Ledger: one device confirm).
4. **Broadcast**, then record to `WWPending` (over-commit) + `WWAttachHold` (fresh-attach protect).
5. Append `{txid, changeVout, changeValue}` to the chain; advance.

## Safety invariants (the "safeties")

1. **Asset outputs are never whitelisted.** `allowInputs` only ever contains self-created BTC change
   (attach) or the deliberately-selected detach UTXO. The attach dust outputs go into `WWAttachHold`
   (protected) — never spent by the batch.
2. **Full verifier runs on every tx.** Outputs-to-source, fee ceiling, SIGHASH_ALL, recipient checks
   all still fire per tx. Belt-and-suspenders with CP's `exclude_utxos`.
3. **Fail-closed stop.** Any compose/verify/sign/broadcast failure halts the batch immediately,
   reports "completed X of N," leaves nothing half-signed or orphaned (broadcast txs are valid and
   independent / a valid chain — no rollback needed, fewer items bound is clearly reported).
4. **Cost ceiling up front.** Total = Σ(dust + fee) shown before approval; refuse before signing if
   the address can't cover it.
5. **Mempool cap.** ≤ ~25 chained unconfirmed per burst; beyond that, checkpoint (wait a
   confirmation) — surfaced in the UI.
6. **Hardware honesty.** Ledger = N confirmations, stated plainly; only the hot wallet gets the
   smooth "approve once" path.

## UX

- **Bulk attach:** checkbox multi-select on the asset list → review modal (each asset, per-item 546
  dust, total fee, grand-total BTC, tx-count + Ledger note) → "Approve & Bind N" → live per-item
  progress (⏳ compose → ✍️ sign → 📡 broadcast → ✓ bound) with Stop → done: "N bound — ready to list."
- **Bulk detach:** multi-select asset-UTXOs → review (total fee, spare-BTC check, honest fee note) →
  same progress UX.
- **Seam (out of scope now):** a "List bound assets" hook for a future PSBT-marketplace initiative.

## Phases

- **Phase 0** — this spec (sign-off). ← you are here
- **Phase 1** — `WWBatch` engine + verifier `allowInputs`/`exclude_utxos` wiring; Node-harness tested.
- **Phase 2** — Bulk-attach UI.
- **Phase 3** — Bulk-detach UI.
- **Phase 4** — Security & UX audit + build + local delivery (no push until confirmed).

## Open items resolved in Phase 1

1. Confirm `/coincontrol` surfaces unconfirmed self-change and how it classifies it (determines if the
   verifier even sees the chained input; `allowInputs` covers it either way).
2. Per-tx fee/vsize across the chain — reuse `estimateVsize` / `WWFee`.
3. Live smoke of `exclude_utxos` + `inputs_set` acceptance on the attach compose (single tx first).

## Scope guard

Binding only. The PSBT marketplace listing/settlement is a **separate initiative**. SRC-20 cannot be
UTXO-bound (address-based) — excluded. Pure Counterparty assets/stamps only.
