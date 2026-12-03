# On-Chain UTXO Time-Locks — Proposal (Phase 0 / research)

**Status:** proposal for direction · **Date:** 2026-09-14 · Terminal-first, local until approved.

## The ask

Evolve Wonder's *local soft-locks* into *advanced on-chain UTXO tools*. Study UniSat's BATL tool;
either adopt it, build off it, or cook a better proposal for Wonder's ecosystem.

## Where Wonder is now

Local soft-locks only: `ww:utxo:<addr>` localStorage — `frozen` (indefinite) + `freezeUntil` (a
date → `timelocked` until then). Enforced solely by Wonder (coin-control never selects them; the
verifier `checkInputs` rejects `_timelocked` inputs). Included in the backup file. **Not consensus-
enforced** — only Wonder honors them; another wallet or cleared storage spends them freely.

## What UniSat BATL does (reference)

- **P2TR + CSV** relative timelock (blocks), **script-path** spend after expiry.
- Public `OP_RETURN "BATL" <ver> <uint16 lock-blocks> <x-only-pubkey> <owner-addr-type>` marker →
  any compatible tool re-derives the lock address and recovers even if localStorage is wiped.
- **BRC-20 + Runes only.** Not Counterparty/Stamps, not arbitrary UTXOs, not absolute dates.
- MIT, open, UniScan-visible. Keys never leave the wallet.

## What's actually useful for Wonder (the gaps we can own)

1. **Absolute date locks (CLTV), not just relative blocks (CSV).** "Lock until 1 Jan 2027" is a far
   more natural *vault* UX than "lock for 52,560 blocks." BATL is CSV-only → Wonder differentiates by
   offering **CLTV(unix-time) + CLTV(block-height) + CSV(relative)**.
2. **Our ecosystem: Counterparty assets + classic Stamps + plain BTC** — nobody offers on-chain
   timelock for CP assets, and Wonder just shipped the `attach`-to-UTXO primitive that makes it
   possible (lock the asset's UTXO). *(SRC-20 excluded — address-based, not UTXO-bindable, same limit
   as bulk-bind.)*
3. **Seed-derived recovery, zero new secrets.** The lock script's internal key derives from the
   Wonder seed at a dedicated path → recovery needs only the seed (already in the one backup file).
   The public marker is a backstop. Nothing extra to lose — fits Wonder's self-custody model.
4. **Upgrade path from soft-locks.** Coin-control gains "🔒 soft (Wonder-only)" vs "⛓ on-chain
   (consensus-enforced)"; one click promotes a soft freeze into a real lock.
5. **Interop, not reinvention.** Emit a **BATL-compatible marker** so Wonder locks show in UniScan and
   are recoverable by any BATL tool; **decode** BATL markers so Wonder can display/recover UniSat-made
   locks (BRC-20/Runes) when the seed matches.

## Recommendation — Hybrid: Wonder-native engine, BATL-compatible

Build a Wonder-native timelock engine (CLTV+CSV Taproot, seed-derived, our assets) that speaks BATL
where it overlaps. Standards-friendly where possible, differentiated where it matters.

### Honest constraints (state these up front)

- **New core crypto:** Taproot **script-path** spend — tapscript leaf with `OP_CLTV`/`OP_CSV`, control
  block, leaf-key signature. Wonder core uses `@scure/btc-signer` (supports tapscript) → feasible, but
  this is the main new signing surface. Needs golden vectors + testnet4 before any mainnet.
- **Locktime plumbing:** CLTV spends must set the tx `nLockTime` (and input sequence `< 0xffffffff`);
  CSV needs the `nSequence` encoding. Wonder's builder must set these on redeem.
- **CP-asset locks need validation:** Counterparty follows an asset to the first non-OP_RETURN output
  when a UTXO is spent, so moving an asset UTXO into a P2TR CLTV/CSV output *should* carry it, and the
  script-path redeem carries it back. Almost certainly works — but **must be proven on testnet4**
  before shipping. The lock tx is an intentional spend of the asset UTXO → verifier `allowInputs`
  (same mechanism as detach/bulk).
- **Verifier awareness:** the lock output address is derived/known, so `checkOutputs` must treat it as
  an allowed destination (not "unexpected address").
- **No early unlock — ever.** Absolute/relative locks are consensus-final; the user *cannot* change
  their mind before expiry. This is the point, but the UX must scream it ("guard with your life",
  like the backup file). A wrong date = coins stuck until then.
- **Fee nuance:** a locked UTXO can't be CPFP'd/spent before expiry (fine, expected).

## Phased plan

- **Phase 1 — Core script engine (no UI).** `wonder-src`: derive Taproot CLTV+CSV lock addresses from
  the seed; build + sign the script-path redeem. Golden vectors in `selfTest`; validate on testnet4.
  Prove the crypto before any product surface.
- **Phase 2 — BTC on-chain vault (UI).** Lock plain BTC until a date / height / N-blocks; monitor
  (countdown + "spendable in N blocks"); redeem after expiry. New coin-control action "⛓ On-chain
  lock"; promote a soft-lock → on-chain. Verifier + backup coverage of lock records.
- **Phase 3 — Counterparty-asset on-chain lock.** Attach-aware: lock a CP-asset UTXO; redeem brings
  the asset back. Extend the marker for the CP asset. (Gated on the Phase-1 testnet CP validation.)
- **Phase 4 — BATL interop.** Emit BATL-compatible markers (UniScan visibility); decode/import
  external BATL locks (BRC-20/Runes) and recover them if the seed matches.
- **Phase 5 — Polish & parity.** Activity-window integration, backup coverage, then extension parity
  (later, per Terminal-first).

## Alternatives considered

- **A. Adopt BATL as-is** (BRC-20/Runes, CSV-only). Rejected as the primary: Wonder's assets aren't
  BRC-20/Runes, so the overlap is thin — we'd be bolting on a foreign asset feature. Keep as the
  *interop* layer (Phase 4), not the core.
- **B. Wonder-native only, ignore BATL.** Rejected: loses free explorer visibility + cross-wallet
  recovery for the asset types that do overlap. Cheap to stay compatible.
- **C. Hybrid (recommended).** Native engine + BATL compatibility. Best coverage, differentiates on
  absolute-date + CP-asset locks, stays interoperable.

## Open questions for direction

1. Primary use case first — **BTC vault (savings)** or **CP-asset/stamp lock (collector escrow)**?
2. Absolute-date locks a must-have for v1 (recommended yes), or CSV-relative parity with BATL first?
3. BATL interop now (Phase 4) or later — is UniScan visibility valuable to you?
