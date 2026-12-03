# Ordinals / BRC-20 / Runes — Considerations & Project Plan

Status: PROPOSAL (2026-10-30), awaiting scope decision. Not started.

## TL;DR
The dangerous part is **largely already built**. Wonder already treats inscription- *and* rune-bearing
UTXOs as **protected** (never spent as fee/change/send) through the same machinery that protects
Counterparty/Stamps coins. So this is mostly a **READ / DISPLAY + intentional-TRANSFER** project, not a
risky from-scratch build. The protective spine is the hard part of a BTC-asset wallet, and it exists.

## What already exists (verified in-tree)
- `sources/ordinals.js` — `outputProtected()` queries an `ord` server `/output` and flags a UTXO if it
  carries **inscriptions OR runes** (`o.inscriptions.length || Object.keys(o.runes).length`); fail-closed on
  unknown/unindexed outpoints. `getProtectedUtxos(utxos, {cap:120})`. (Hiro sunset 2026-03-09 noted in file.)
- `sources/scan.js:15` `classify()` unions `cp.getProtectedUtxos` + `ord.getProtectedUtxos`; tags
  `PROTECT_REASONS.INSCRIPTION` (`core/utxo.js:27`). A UTXO is `spendable` only if BOTH sources cleared it.
- `public/verifier.js:161` (WonderVerify, fail-closed) **refuses to sign** any tx whose inputs include a
  `protected` UTXO — comment literally says "(Counterparty / Stamps / Ordinal)". Re-decodes fresh at sign time.
- `public/coin-control.js` + `public/attach-hold.js` — outpoint-keyed locks/holds, generic (no new storage
  needed for rune/inscription user-locks).
- Taproot (BIP86 `m/86'`) fully derived/signed in `wallet-src/index.js` (`:147`,`:153`,`:309`); registry note
  `core/chains.js:35`: "Selectable account — switch here to interact with Ordinals".

## What's missing
1. **Inventory/display** — protection exists, but there's no way to SEE holdings. `sources/ordinals.js` returns
   only protected flags, not an inscription list or rune balances.
2. **Runes as fungible tokens** — runes currently fold into the INSCRIPTION flag; no balance detail, no `RUNE`
   reason code, no token display, no dedicated indexer path.
3. **Intentional transfers** — sending an inscription (its specific UTXO, postage-aware) and sending runes
   (runestone/edict build + "runic change" safety). Needs `intent.allowInputs` whitelisting + a verifier
   `checkRunes`-style step.
4. **Inscribe / etch / mint** (optional, heaviest) — commit+reveal for inscriptions; runestone etch/mint
   encoding; witness-heavy fee estimation.
5. **Hardware taproot send** — `wallet-src/index.js:393` `buildHwSend` is nativeSegwit-only
   (`throw 'hw_send_type_unsupported'`). Ledger can't send Taproot today = can't send most ordinals.
6. **Dedicated ordinals (Taproot) address UX** — segregate inscription sats from spendable coin. Derivation
   exists; needs surfacing + a sats-segregation decision.
7. **Marketplace PSBT interop** (optional) — `verifier.js:100` `checkSighash` rejects non-SIGHASH_ALL
   (WW-B02); trading needs SINGLE|ANYONECANPAY allowed *safely* + provider (`window.unisat`) ordinal methods.

## The three protocols (don't conflate)
| Protocol | What it is | Wonder analog | Transfer mechanic |
|---|---|---|---|
| **Ordinals (inscriptions)** | arbitrary data on a specific sat (Taproot witness); NFT-like | **Stamps** (UTXO-attached data) | send the specific UTXO; postage/dust aware |
| **BRC-20** | fungible tokens as a *layer on top of* ordinal inscriptions + off-chain indexer | SRC-20 (indexer balances) | 2-step: inscribe "transfer" then send it (clunky) |
| **Runes** | *native* protocol — OP_RETURN runestone + UTXO-attached balances (post-halving) | **Counterparty** (OP_RETURN assets) | edicts in a runestone; runic change must land on a rune-aware output |

## Scope tiers
- **Tier 1 — View + Receive + Safe-send (MVP).** Show inscriptions (Collectibles) + rune balances (Tokens),
  receive to the Taproot address, send an inscription by its UTXO. Reuses the existing protection + verifier.
  *Highest value, smallest surface.*
- **Tier 2 — Rune transfers + dedicated ordinals address + hardware Taproot send.**
- **Tier 3 — Inscribe / etch / mint** (commit-reveal, runestone etch).
- **Tier 4 — Marketplace PSBT trading + provider ordinal methods.**

## Phased plan (recommended: ship Tier 1, then reassess)
- **Phase 0 — Decisions** (below). Pick scope tier, indexer, address model, surface(s).
- **Phase 1 — Read layer.** Add `sources/runes.js` + expand `sources/ordinals.js` to return inventory
  (address → inscriptions; address → rune balances). New `GET /api/ord/*` + `/api/runes/*` routes via the
  existing `wrap`+limiter+`fetchJson`/`safePinnedFetch` pattern; per-source fixed upstream bases = the
  allowlist; cache TTLs. Fallback/cross-check (learned from stampchain aggregate flakiness).
- **Phase 2 — Display.** Add `RUNE` reason code (`core/utxo.js`) and split runes out of the INSCRIPTION flag
  in `scan.classify`. Render inscriptions into the Collectibles grid (`renderDashAssets` `public/wallet-ui.js:1563`,
  tiles `:1619`) with an ordinal detail modal; render rune balances into the Tokens branch (`:1574`). Note: tab
  markup is duplicated across 3 render sites (HD/hw/watch) — touch all three.
- **Phase 3 — Safe-send inscriptions.** Single-UTXO transfer flow, postage/dust handling, whitelist the exact
  outpoint via `intent.allowInputs` (same mechanism attach/detach uses, `cp-actions.js:169`); verifier stays
  strict on everything else.
- **Phase 4 — Rune transfers.** Runestone/edict encoder (LEB128, protocol tag), a verifier `checkRunes` step
  (edict targets/amounts + runic-change output correctness), coin selection that gathers the right rune UTXOs
  and routes change to a rune-aware output. This is the subtle one — rune change loss is the new "burn" risk.
- **Phase 5 (optional) — Inscribe/etch/mint.** Commit+reveal; runestone etch/mint; witness-fee estimation
  (we already have output-script-aware `estimateVsize`, WW-C15).
- **Phase 6 (optional) — Marketplace/provider.** Carefully widen `checkSighash` for SINGLE|ANYONECANPAY under
  tight constraints; add `window.unisat` ordinal methods to the provider.
- **Testing throughout** — extend `tests/verifier-txshape.cjs` / `tests/verifier.cjs` with ordinal+rune input
  cases; use Testnet Mode (testnet4) for live send flows; golden runestone-encode vectors in selfTest.

## Decisions needed from you (Phase 0)
1. **Scope** — Tier 1 MVP only, or commit further? (Recommend: build Tier 1, then decide.)
2. **Indexer** — ord server (`ordinals.com`, self-hostable) vs UniSat / ordiscan / best-in-slot (richer,
   rate-limited, may need an API key). Inventory needs more than the current `/output` protection check.
3. **Address model** — dedicated "Ordinals (Taproot)" address to segregate inscription sats from spendable
   coin (the Xverse/UniSat pattern), yes/no?
4. **Surfaces** — Terminal-first (per our focus) then extension parity, or both at once?
5. **Strategic** — this makes Wonder the only wallet covering Counterparty + Stamps + SRC-20 + Ordinals +
   BRC-20 + Runes. Worth the surface vs. staying laser-focused on the CP/Stamps community?

## Risks
- **Rune change loss** (Phase 4) — the one genuinely new catastrophic path; runic change to a non-rune-aware
  output burns value. The verifier `checkRunes` step must treat this like we treat asset-burn today.
- **Indexer trust/staleness** — we rely on a third party to say which UTXO holds what; keep the fail-closed
  "unknown ⇒ protected" stance (already how `ordinals.js` behaves).
- **Hardware Taproot gap** — until `buildHwSend` supports Taproot, Ledger users can view but not send ordinals.
- **BRC-20 is the weakest ROI** — clunky 2-step transfers, pure indexer state; consider view-only first.
