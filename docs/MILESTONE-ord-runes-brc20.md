# Milestone — Ordinals · Runes · BRC-20 (transfers + BATL time-locks)

**Date:** 2026-12-03 · **App:** v0.54.37 · **Core:** 0.12.0 · Terminal-first.

Wonder's dashboard asset table gained three Bitcoin meta-protocol asset types as **smart tabs**
(holdings-derived — a category only shows a tab, count-badged, when the active address holds it),
with **send** and, where the standard supports it, **BATL time-lock** tooling in each asset's detail view.

## What shipped

| Asset | Display | Transfer | BATL time-lock | Rare sats |
|---|---|---|---|---|
| **Runes** | ✅ | ✅ Runestone edict | ✅ CSV/NUMS Taproot + Nop-127 marker | — |
| **Ordinals** | ✅ | ✅ offset-safe inscription move | n/a (not a BATL asset) | ✅ satributes + sat number |
| **BRC-20** | ✅ | ✅ existing transfer inscriptions | ✅ (marker + lock) | — |

- **Smart tabs + rename:** the old generic Tokens/Collectibles split into **XCP · SRC-20 · Stamps**
  (BTC), with Ordinals/Runes/BRC-20 appearing when held. Active-session-address only (no aggregation).
- **Safety carried over:** fees only from coin-control `spendable` UTXOs (never an asset-bearing /
  frozen / timelocked / attach-held output); explicit preview (sats + s/vB + vsize); irreversible-action
  confirmation; BATL "no early unlock, ever" warning.

## Engine (`wallet-src/runes.js`, core 0.12.0)

- **Runestone** LEB128 codec (edicts delta-encoded + pointer); cross-decoded against a real mainnet rune
  tx vs a production indexer (byte-accurate).
- **BATL** (per `docs/batl-support-study.md`, UniSat BATL v1): fixed BIP341 NUMS internal key + a single
  CSV tapscript leaf `<blocks> OP_CSV OP_DROP <ownerXonly> OP_CHECKSIG`; Runes marker embedded as odd
  Nop-127 Runestone tags; BRC-20 marker as a zero-sat `OP_RETURN`. Owner key = the signer's own Taproot
  key → seed-recoverable. A full **lock → script-path reclaim round-trip** finalizes in `selfTest`.
- Tx assembly: `buildRuneMove` (rune transfer + lock), `buildInscriptionSend` (ordinal + BRC-20 transfer,
  and BRC-20 BATL lock). All covered by `selfTest` golden vectors (`runes`, `runesTx`, `inscriptionTx`,
  `brc20Lock`) — 14/14 core checks green; the wallet hard-stops on any regression.

## Data providers (server-side only; keys never reach the browser)

- **Ordiscan** (`ORDISCAN_API_KEY`) — unified holdings (inscriptions + runes + BRC-20) by address, rune/
  inscription-UTXO resolution, satributes. Replaced the Cloudflare-flaky ordinals.com scan.
- **UniSat** (`UNISAT_API_KEY`) — the one thing Ordiscan can't answer cheaply: which BRC-20 **transfer
  inscriptions** an address holds for a ticker (authoritative, one call). UTXO resolved via Ordiscan.
- Inscription content served through the SSRF-pinned, HTML-sandboxed stamp proxy.

## Verified

Build → sign → finalize proven live in-browser for all three (Runes send+lock, Ordinals send, BRC-20
send+lock) against the real endpoints. **Not yet broadcast on-chain** (test seed owns none of these assets)
— the first real move is the on-chain confirmation; everything structural is proven.

## Deferred (circle back)

- **BRC-20 send from *available* balance** — requires inscribing a new transfer inscription first
  (commit/reveal Taproot envelope). Today you can send/lock BRC-20 already in a transfer inscription
  (`transferrable`); turning `available` → `transferrable` is the inscribe step still to build.
- **Extension parity** — this milestone is **Terminal-only**. The shared backend (endpoints + providers)
  already serves the extension, but the extension popup UI + its bundled core do NOT have these features
  yet. Porting + a Chrome Web Store resubmit is a separate effort.
- Runes tab shows base units (decimals divide = display polish).
