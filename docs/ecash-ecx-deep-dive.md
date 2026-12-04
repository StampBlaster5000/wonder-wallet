# Deep Dive — eCash (ECX) wallet support

**Date:** 2026-12-04 · research for adding ECX to Wonder. Source: `ecash.com/fast-facts` + the canonical
repo `github.com/ecash-com/fast-facts` (docs 02 keys/addresses, 03 replay, 04 APIs). Study only.

## ⚠️ Name collision — read this first
There are **two unrelated chains called "eCash."** The one at the link the user gave (`ecash.com`) is
**ECX** — a **fork of Bitcoin Core v31.1** with **Drivechains (BIP300/301)**, SHA-256d PoW. It is NOT the
well-known **XEC** (the Avalanche/BCHA fork with `ecash:` CashAddr + SLP/ALP eTokens). This study is about
**ECX**. UI must label it clearly to avoid user confusion with XEC.

## What ECX is
- Ticker **ECX**; Bitcoin Core v31.1 fork; SHA-256d (identical PoW to Bitcoin).
- **Shares Bitcoin's genesis + pre-fork UTXO set.** Any seed that held BTC at block **973,727** controls
  the matching ECX. Mainnet activates at the next difficulty adjustment, block **973,728**.
- Currently **betanet** ("reviewed 24 Sep 2026"). Very early; public infra is best-effort, no SLA.
- Drivechains are optional L2s — irrelevant to basic send/receive; defer.

## Why this is EASY for Wonder (keys/signing/units)
ECX is, for wallet purposes, **Bitcoin with a parallel ledger + one locktime marker**:
- **Derivation:** no custom SLIP-44 coin type — treated as coin type `0'` (Bitcoin). BIP84 `m/84'/0'/0'`,
  BIP86 taproot — **the exact paths Wonder already derives.**
- **Addresses:** identical — P2PKH `1…` (0x00), P2SH `3…` (0x05), SegWit `bc1q…`, Taproot `bc1p…`, HRP `bc`,
  WIF `0x80`, xpub/xprv `0x0488B21E`/`0x0488ADE4`. "A BTC address IS an ECX address and vice versa."
- **Curve/sig:** secp256k1, ECDSA + Schnorr (taproot). **No sighash change.** → **`@scure/btc-signer`
  works unchanged.** Wonder's whole signing core applies as-is.
- **Unit:** 1 ECX = 100,000,000 sats (8 decimals) — same as BTC.

→ Wonder already derives the addresses and can already sign the transactions. Net-new signing work ≈ one
line (the locktime marker).

## Reads + broadcast — near drop-in
ECX runs a **Blockstream-Esplora REST API** (the same shape Wonder already uses for BTC via mempool.space):
- Base: `https://esplora.ecash.ninja` (+ `.com` mirror). No auth/key, no SLA.
- `GET /address/{addr}` (balance), `/address/{addr}/utxo`, `/address/{addr}/txs`, `/tx/{txid}`,
  `/tx/{txid}/hex`, `/blocks/tip/height`, `/fee-estimates`, and **`POST /tx`** (raw hex) for broadcast —
  exactly like Wonder's existing BTC source.
- Also available: Fulcrum/Electrum (`ssl://fulcrum.ecash.ninja:50002`), Blockbook (`blockbook.ecash.ninja`,
  coin `ECX`), a mempool.space-style `/api/` explorer, and Core JSON-RPC if self-hosting.
- ⚠️ Genesis hash == Bitcoin's, so an indexer "cannot tell eCash from Bitcoin" — verify you're on ECX by
  checking the tip/hash at height 973,728. (The ECX Esplora is ECX-specific, so reads are correct.)
→ A new `sources/ecash.js` pointed at the ECX Esplora reuses Wonder's existing Esplora client almost verbatim.

## 🔴 The hard part — replay protection (get this wrong = users spend real BTC)
Because ECX shares addresses AND the pre-fork UTXO set with Bitcoin, a transaction can **replay** across
chains. This is the single serious responsibility.
- **ECX replay marker (mainnet):** `nLockTime = 499999998` (`LOCKTIME_THRESHOLD - 2`) **with ≥1 input
  `nSequence < 0xffffffff`**. Wonder's RBF sequence `0xfffffffd` already satisfies the sequence rule, so the
  marker is effectively just `tx.lockTime = 499999998` on ECX sends.
- **Betanet marker is DIFFERENT:** `499999999`. Must be parameterized per network (like our netctx), or
  signing on the wrong network gives zero replay protection.
- **One-directional:** a marked ECX tx is *non-final on Bitcoin* → rejected → can't replay onto BTC. **But a
  plain BTC tx (no marker) CAN replay onto ECX.** The BTC side is protected by **split order**, not a marker.
- **Coin splitting** (required for pre-fork holders): snapshot at block 973,727 → **split on eCash FIRST**
  (sweep every pre-fork UTXO to fresh addresses, ideally a new ECX-dedicated seed, with the marker) → wait
  deep confirmations → only then resume BTC on verified-split UTXOs → keep the marker on all future ECX txs.
- **CLTV incompatible:** the magic locktime fails every CLTV check, so HTLC/CLTV-vault/Lightning timelocks
  need a separate path on ECX. (Our BATL rune lock is CSV-relative, not CLTV, and is a BTC feature — so not
  directly affected, but any future CLTV-vault on ECX would be.)

## Feasibility verdict
**Technically one of the cheapest chains Wonder could add** — addresses + signing are free, reads/broadcast
are a drop-in Esplora source, units match. The real work is the **replay-safe send path + coin-splitting
flow + unambiguous UX** separating the shared-address BTC and ECX ledgers. That safety bar is high (on par
with custody), but well-scoped.

## Build-plan sketch (if greenlit)
1. **`sources/ecash.js`** — Esplora client (balance/utxos/tx/fees/broadcast) at a configurable `ECASH_ESPLORA`
   base; server routes `/api/ecash/:addr`, `/utxo`, `/tx`, `/fees`, `POST /broadcast`.
2. **Signing:** add an ECX network to the send builders that sets `tx.lockTime = <marker>` (marker
   parameterized: mainnet `499999998` / betanet `499999999`) and asserts ≥1 non-final input. Golden-vector
   it: an ECX tx must be `non-final` on BTC (testmempoolaccept-style assertion) and final on ECX.
3. **UX/model:** present ECX as a distinct network sharing the BTC address (balance read from the ECX
   Esplora), clearly labeled "eCash (ECX)" and visually separated from BTC so a user never confuses the two
   ledgers or sends to the wrong one.
4. **Coin-splitting flow:** a "split pre-fork coins" action (sweep to fresh ECX addresses with the marker,
   eCash-first, deep-confirm) + plain-English warnings. This is the user-protection centerpiece.
5. **Guards:** never send ECX without the marker; warn that a *BTC* send pre-split can move ECX too; verify
   the ECX tip/height so reads can't be silently BTC.

## Open decisions
1. **Is it worth building now?** ECX is betanet, tiny, early — real but unproven. Build now, or watch until
   mainnet (block 973,728) + liquidity?
2. **Scope:** send/receive + balance only (fast), or include the coin-splitting flow (the safety-complete
   version)? I'd argue splitting is mandatory if we advertise ECX support to pre-fork holders.
3. **Surface:** Terminal first (per our norm), extension later.
