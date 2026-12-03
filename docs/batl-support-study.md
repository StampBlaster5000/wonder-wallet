# BATL Support — Precise Study (for the smart-tab detail windows)

**Status:** research complete, awaiting direction · **Date:** 2026-12-03 · Terminal-first.
**Source of truth:** `unisat-wallet/bitcoin-asset-timelock-tool` (MIT, TypeScript), normative
`docs/BATL-PROTOCOL.md`, live at `unisat-wallet.github.io/bitcoin-asset-timelock-tool/`.
Reference impl: `src/lib/timelock.ts`, `runestone.ts`, `recovery.ts`. Supersedes the BATL
sections of [onchain-timelock-proposal.md] where they differ.

## THE correction (matters for the tabs)

BATL covers **BRC-20 `transfer` inscriptions + Runes ONLY**. It does **NOT** cover bare/arbitrary
ordinal inscriptions or NFT art. So of our three new BTC tabs:

| Tab | BATL applies? | Notes |
|---|---|---|
| **Runes** | ✅ yes | cleanest — 1-tx lock, data we're already wiring |
| **BRC-20** | ✅ yes (but) | blocked: we have no BRC-20 holdings indexer yet + 5-tx Fractal-style flow |
| **Ordinals** (bare inscriptions) | ❌ NO | not a BATL asset. A Wonder-native inscription lock is possible but would NOT be BATL/UniScan-compatible |

Counterparty + SRC-20: correctly out of scope — SRC-20 is address-based (not UTXO-bindable); CP would need a Wonder-native (non-BATL) lock, which is the separate initiative in the other proposal doc.

## Precise protocol (v1 = `0x01`)

**Lock output = a P2TR address** built from:
- **Internal key = fixed BIP341 NUMS point** `50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0` → no key-path spend exists; the asset can ONLY leave via the committed script path. This is what makes the lock real.
- **Single tapscript leaf** (leaf version `0xc0`):
  `<blocks> OP_CHECKSEQUENCEVERIFY OP_DROP <owner_xonly_pubkey> OP_CHECKSIG`
- `blocks` = relative CSV, **1–65535**, block-based, counted from the **locked UTXO's confirmation** (not from marker-creation time).

**Unlock (after maturity):** script-path spend, `nVersion=2`, **`nSequence = blocks`**, owner signs with `owner_xonly_pubkey`. For a Wonder user the owner key is their own Taproot (BIP86) key derived from the seed → recovery needs only the seed; the public marker is the backstop.

**Public marker — BRC-20 variant:** a dedicated zero-sat `OP_RETURN`, minimal pushes:
`OP_RETURN "BATL"(0x4241544c) | 0x01 | uint16_be(blocks) | owner_xonly(32B) | owner_address_type(1B)`
Output layout: **vout0 = locked transfer inscription, vout1 = OP_RETURN marker.**

**Public marker — Runes variant:** NO second OP_RETURN — the BATL fields are embedded **inside the Runestone** as repeated **Nop tag `127`** pairs (odd tag → ignored by standard decoders, so it does **not** create a cenotaph), placed before `Tag.Body(0)`: magic `0x4241544c`, version `1`, blocks, **pubkey high u128**, **pubkey low u128** (the 32-byte x-only split into two 16-byte big-endian halves `high||low`), address_type. A Rune `edict` moves the rune to the lock output.
Output layout: **vout0 = Runestone OP_RETURN, vout1 = 330-sat lock output, vout2 = optional rune change (`Tag.Pointer=2`), vout3+ = fee change.**

**owner_address_type enum (NOT 0/1):** `81` = P2TR (BIP86, x-only as internal key); `82` = P2WPKH_EVEN (prefix 0x02); `83` = P2WPKH_ODD (prefix 0x03).

**Recovery/scan:** locate marker (BRC-20 = zero-sat OP_RETURN; Runes = six Nop-127 fields in the Runestone) → validate version/blocks/type/32B key → rebuild tapscript + P2TR with the NUMS internal key → **refuse to create an unlock record unless the derived P2TR script byte-exactly matches the output** → confirm unspent + confirmation height → build unlock tx with `nSequence=blocks` only after maturity.

**Networks:** Bitcoin mainnet + Fractal use `bc` address family; test nets use `tb`. Rune-name alphabet: mainnet uppercase, Fractal lowercase. (BRC-20 BATL flow is described in Fractal terms — confirm mainnet-BRC-20 support before promising it.)

## Feasibility for Wonder (detail-window tooling)

**Runes → "⛓ Time-lock (BATL)" in the Rune detail window — RECOMMENDED FIRST.**
- Lock: build a Runestone tx (edict → NUMS-CSV lock output + embedded Nop-127 BATL marker), 330-sat lock output, optional rune-change w/ pointer.
- Monitor: countdown ("spendable in N blocks") from the lock UTXO's confirmation height.
- Reclaim: script-path spend after maturity (nSequence=blocks, owner signs).
- BATL-compatible → UniScan-visible + recoverable by UniSat's own tool. Depends on the Runes holdings read we're wiring now.

**BRC-20 → BATL — DEFER.** Double-blocked: (a) no BRC-20 holdings indexer (same provider gap that blocks the BRC-20 tab at all), (b) 5-tx flow + mainnet-BRC-20 question. Revisit once we pick a BRC-20 indexer.

**Ordinals (bare) → NOT BATL.** Optional future: a *Wonder-native* inscription CSV-lock (same leaf shape) — but non-standard, no UniScan visibility, and inscription-UTXO safety is fiddly. Separate decision; don't imply it's BATL.

## New crypto surface / risks (same discipline as the other timelock proposal)

- **Taproot script-path spend** (tapscript CSV leaf + NUMS internal key + control block) is the main new signing surface. Wonder core uses `@scure/btc-signer` (supports tapscript) → feasible.
- **Runestone encoder/decoder** (LEB128 tags/edicts/pointer + the Nop-127 embedding) is net-new; mirror `runestone.ts`.
- **Byte-exact or bust:** a mis-encoded marker/script = a rune stranded forever or a lock recoverable by nobody. MUST ship golden vectors in `selfTest` + validate on Fractal/testnet before any mainnet lock.
- **No early unlock, ever** — consensus-final. UX must scream the block count / ETA before signing.

## Direction needed
1. **Runes-first BATL** (recommended) — go?
2. BRC-20 BATL: park until we add a BRC-20 indexer (yes?).
3. Ordinals: leave out of BATL entirely, or do you want a Wonder-native inscription lock later (separate, non-interop)?
