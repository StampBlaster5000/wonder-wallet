# Client-side OLGA SRC-20 Compose — Feasibility Study & Plan

**Goal:** Wonder builds + broadcasts SRC-20 `transfer` / `mint` / `deploy` transactions **itself** (own OLGA encoder + asset-safe UTXO selection + accurate fee + sign + broadcast) instead of calling stampchain's `/api/v2/src20/create`.
**Status:** study DONE 2026-12-15. Encoding **reverse-engineered + proven byte-for-byte** against a real mainnet tx. Build not started — awaiting go.

## Verdict: HIGHLY FEASIBLE — low new surface, big payoff
- The OLGA encoder is **~15 lines** and I **reproduced a real on-chain tx's data byte-for-byte** (tx `af1cf8ca…`, tick `olga`, amt `300000`). Proven, not theoretical.
- Wonder already owns everything else: asset-safe UTXO selection (coin-control), **accurate** `estimateVsize` (WW-C15), signing (`signStamp`/`signCp`/`signProviderPsbt`), broadcast (`api/btc/broadcast`).
- **Payoff:** fixes the fee under-estimation at the root (we price with our own vsize — see stampchain issue [#1352](https://github.com/stampchain-io/stampchain.io/issues/1352)), drops a flaky upstream dependency ([[src101-status]]), pure self-custody, faster (no compose round-trip).
- **Casing is NOT asset-loss-critical** (the indexer normalizes), which de-risks the whole thing.
- **Reads still need an indexer** (balances/holdings) — this is self-COMPOSE + self-BROADCAST only.

## The encoding (authoritative — from `stampchain-io/btc_stamps` indexer source)
```
data   = BE16( len("stamp:"+json) ) + "stamp:" + json          # true 2-byte BIG-ENDIAN length
padded = data + 0x00 … up to a multiple of 32 bytes            # zero-pad
         each 32-byte chunk → a P2WSH output  scriptPubKey = OP_0 PUSH32 <chunk>  (330 sat dust)
tx outputs: vout[0] = recipient (dust, NON-P2WSH) · vout[1..N] = data P2WSH · change LAST (NON-P2WSH)
json   = {"p":"SRC-20","op":"TRANSFER"|"MINT"|"DEPLOY","tick":"<tick>", ...}   # compact, no spaces
```

### Must-gets (each one, if wrong, = tokens don't move / fee burned)
1. **True 2-byte big-endian length** = `len("stamp:"+json)` (6 + JSON bytes). ⚠️ The official `btc-stamps/tx-builder` has a **bug** — it writes only the low byte (`[0x00, len&0xff]`), correct only ≤255 B. We write real BE16: `[(len>>8)&0xff, len&0xff]`.
2. **`vout[0]` = recipient, strictly.** Indexer takes the transfer recipient from output 0. Data chunks collected only from `idx > 0`, in order. For MINT, `vout[0]` = the minter's own receive address (tokens credited there); for DEPLOY it's unused for crediting but must exist. Source = address spending `vin[0]`.
3. **Change must NOT be P2WSH (`0020…`).** The indexer slurps *every* `OP_0 <32-byte>` output at `idx>0` into the data. Use **P2WPKH / P2TR / P2SH / legacy** change. (P2TR `5120…` is safe — starts `0x51`, not `0x00`.)
4. **`amt` = precision-safe DECIMAL string** (`"1.5"`), decimal places **≤ `dec`** or it's invalid. `max`/`lim` = **integer** strings. `dec` = int 0–18, default 18. Range `0 … 2^64−1`. **No** scientific notation, commas, or negatives.
5. **Prefix** is always literal lowercase **`stamp:`**. **Plain uncompressed compact JSON** (SRC-20 is tiny; the optional zlib+msgpack path adds consensus ambiguity for no benefit — avoid).
6. **Dust** per data output = **330 sats** (convention; indexer doesn't check value, but ≥ network dust required).
7. **Only valid at block ≥ 865000** (OLGA activation; before that was bare-multisig — we never emit multisig). **No keyburn** for OLGA.
8. **Casing is forgiving** (indexer lowercases `tick`, uppercases `op`, lowercases `p`) — but match the on-chain norm: `{"p":"SRC-20","op":"TRANSFER","tick":<as-typed>}`. Field order / whitespace irrelevant to parsing; use compact separators to save bytes. No checksum.

## Wonder capability map
| Piece | Status |
|---|---|
| OLGA encoder (the only new code) | ~15 lines, **proven byte-exact** |
| UTXO selection (asset-safe, coin-control) | ✅ have |
| Accurate fee (`estimateVsize`, output-script-aware) | ✅ have — this is what fixes the fee bug |
| PSBT build (outputs + change) | ✅ have (reuse send builder; enforce non-P2WSH change) |
| Signing | ✅ have (`signStamp`/`signProviderPsbt`) |
| Broadcast | ✅ have (`api/btc/broadcast`) |
| Verifier (WW-B01 outputs/recipient) | ✅ have — extend to understand self-composed OLGA (dustData already added) |
| Read balances/holdings | ✅ stays on the indexer (not replaced) |

## Phased build plan (transfer-first, fallback-safe)
- **Phase 0 — golden vectors.** Encode against a set of real on-chain SRC-20 txs (transfer + a divisible/decimal `amt` + a mint + a deploy) and assert **byte-for-byte** match of the data outputs. (Transfer vector already proven.) Add to `selfTest`.
- **Phase 1 — core builder.** `buildSrc20Olga({op,tick,amt|max/lim/dec, recipient, utxos, feeRate})` in `wallet-src` → unsigned PSBT: `vout[0]` recipient dust, data P2WSH chunks, **non-P2WSH** change, fee = `feeRate × estimateVsize`. Fail-closed guards (non-P2WSH change assert; amt/dec validation mirroring the indexer; block-height note).
- **Phase 2 — wire the UI** behind a flag: the SRC-20 send/mint/deploy cards call our builder instead of `api/stamps/src20/create`, **keeping stampchain compose as a fallback** (flag off → old path). Verifier runs on our own PSBT.
- **Phase 3 — validate on-chain.** Testnet4 first; then **one tiny mainnet transfer**, and **confirm the stampchain indexer reads it** (balance moves) before trusting it.
- **Phase 4 — cut over transfer**, then extend to mint/deploy; later ECX e-SRC-20 (same encoder, ECX marker + ECX esplora broadcast).

## Risks
- **Byte-perfection** = the whole risk. Mitigated by golden vectors (proven) + testnet + a watched tiny-mainnet confirmation + keeping stampchain fallback during rollout.
- **The P2WSH-change trap** (#3 above) is the subtle one — a routine change output of the wrong type corrupts the message. Builder must hard-enforce non-P2WSH change.
- **Protocol drift** — if stampchain extends OLGA/SRC-20, we track it (the indexer source is the spec). Fallback flag protects us.
- Reads still depend on the indexer; this doesn't make us fully independent (and shouldn't — indexing the whole SRC-20 ledger is out of scope).
