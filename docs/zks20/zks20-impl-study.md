# zks20 — Reference Implementation Study (`n4kashu/src20_zks`)

**Studied 2026-12-15** from the **private** repo `github.com/n4kashu/src20_zks` (cloned read-only via the user's token; author `n4kashu` is a Bitcoin-Stamps-ecosystem dev — their repos include `btc_stamps`, `BTCStampsExplorer`, `stamps_sdk`, `tx-builder`, `segwit-p2wsh-data-mvp`). Branch `claude/project-thread-0akhyb`, last push 2026-12-01.

## Verdict — this REVERSES the earlier "no implementation" finding
zks20 now has a **complete, working reference implementation** (not a litepaper): circuits + WASM prover + Rust verifier + an indexer + a browser wallet + a regtest Docker harness. It is **testnet-only with dev keys** (mainnet refused by wallet AND node until a public trusted-setup ceremony), but it is **genuinely integrable now**, and it is built on the **same libraries, same seed, and same on-chain carrier Wonder already uses / is already building**. (My earlier `[[zks20-study]]` concluded "no public impl" — that was correct for *public* search; this repo is private. Superseded.)

## Architecture
- **Circuits** (`crates/zks20-circuits`, Rust R1CS, **arkworks, BN254**, Poseidon, tree **depth 32**): three circuits —
  - `mint` (nPublic 8) → serves **mint** and **shield**
  - `spend_2x2` (2-in/2-out, nPublic 13) and `spend_8x8` (8-in/8-out, nPublic 25) → serve **transfer** and **unshield** (unused slots zeroed)
- **Prover** (`crates/zks20-prover`, arkworks **Groth16** → **WASM**, rayon-parallel): witness-gen + proving **in the browser**. Proof = **256 bytes**.
- **Verifier** (`crates/zks20-verify`, Rust): verifier + pool rules; **copied into the companion `src20` indexer** via `tools/sync-zks.sh` (sha256-pinned) so wallet and indexer share identical crypto.
- **Crypto lib** (`packages/zks20-crypto`, TypeScript): notes, depth-32 commitment tree, **Poseidon** (`poseidon-lite`), **BabyJubjub** keys (`@zk-kit/baby-jubjub`), message format, proof byte layout, `zks1_` addresses.
- **Wallet** (`wallet/`, Chrome **MV3** extension): popup + full-page workspace + offscreen session host + page provider `window.zksWallet`; built on **`@scure/btc-signer` + bip32 + bip39** (the *same stack as Wonder*); browser proving in a worker.
- **Explorer/indexer**: the `src20` companion repo serves the explorer at `/zks20/` and runs the zks20-verify rules; holds no keys.
- **Regtest harness** (`compose.regtest.yaml`, `docker/`): bitcoind 28.1 + key setup + indexer + wallet build; indexer on `:3081`. `tools/battery.sh` = full test battery.

## The two things that make integration unusually clean for Wonder
1. **Same on-chain carrier we're already building.** `wallet/src/core/txbuild.ts` `framed()` = `[2-byte BE length] + "stamp:" + message + zero-pad ×32` → P2WSH 330-sat data outputs, **output 0 = recipient** — **byte-identical to the OLGA framing we reverse-engineered in [[olga-clientside-compose]]**. The only difference is the payload JSON is `{"p":"zks-20",…}` instead of `{"p":"SRC-20",…}`. **Our `buildSrc20Olga` work is the transport for zks20 too.** (A second **witness/Taproot** transport also exists — commit+reveal, leaf `… IF "zks20" <pushes> ENDIF` — which maps to our existing `buildInscriptionSend` path for larger messages.)
2. **Same seed.** `wallet/src/core/keys.ts`: the zks20 spend secret = `HMAC-SHA512("zks20/spend/v1/<network>", seed) mod (subgroupOrder-1) + 1` over the **same BIP39 seed**, Bitcoin key at `m/84'/coin'/0'/0/0`. Wonder derives the identical zks20 key from its existing seed with one HMAC → **backup/restore recovers zks20 notes automatically**.

## Message format (`packages/zks20-crypto/src/message.ts`, read by the indexer)
One JSON object `{"p":"zks-20","op":…}`:
- **shield/mint:** `tick, amt, c(1 commitment), d(1 delivery, 320 B), proof(256 B)`
- **transfer:** `root, exp, n(1–8 nullifiers), c(1–8), d, proof`
- **unshield:** `tick, amt, root, exp, n(1–8), c(0 or 1), d, proof`
- 32-byte values = 64-hex; `d` (delivery) = 320 B base64; `proof` = 256 B base64. `amt` = decimal ≤ per-tick decimals. Pool max per note = 2⁶³−1.
- **Private address** `zks1_…`: domain(network-bind) + packed spend key + packed view key + checksum. **View key is separable** (auditor read-only) — matches the litepaper.

## Status / gates (unchanged in spirit, now concrete)
- **TEST-ONLY** (regtest/signet/testnet). **Dev keys** = PSE Powers-of-Tau (power 17) + **one** local phase-2 contribution per circuit → single-party → forgeable → **mainnet refused by both wallet and node** until a public ceremony (`scripts/ceremony/`, *not run* in v1).
- **Needs a zks20-aware indexer** (the `src20` companion). Currently regtest/local; testnet/signet when the author deploys one, or we run our own from the repo + Docker.
- Unaudited; AI-assisted build (branch `claude/project-thread-…`); derived from the author's larger "GUI" zk-ledger engine.

## How Wonder would integrate (proposed, if greenlit)
1. **Keys:** derive the zks20 spend+view keys from the Wonder seed (one HMAC; fold into the one-file backup).
2. **Bundle** `zks20-crypto` (TS) + the `zks20-prover` **WASM** (browser proving in a Web Worker — Terminal-first; mobile proving perf TBD, same caveat as PQSB).
3. **Carrier:** reuse our OLGA compose for the `p:zks-20` payload (and the witness transport for big messages) → our signing → broadcast.
4. **Reads:** a zks20 indexer endpoint (deploy the `src20` stack, or point at the author's when available) for tree root, note deliveries (trial-decrypt with the view key), nullifier set, pool balance per tick.
5. **UX:** shield / unshield / private-send / private-mint on the SRC-20 asset, with a "Private pool" sub-balance in the smart tabs ([[smart-asset-tabs]]).
6. **Gate:** testnet-only behind a flag; mainnet stays hard-off until the ceremony ships real keys AND an indexer is adopted.

## Risks
- **Security-critical ZK + unaudited dev keys** — never mainnet on dev keys. Our own review + golden vectors (prove our encoded message validates against the indexer on regtest).
- **Indexer dependency** — reads require a zks20 indexer; we don't control its uptime/deployment.
- **Browser/mobile proving perf** (arkworks Groth16 WASM) — Terminal-first; measure mobile.
- **Pre-release, moving** — AI-built, single author, branchy; coordinate with `n4kashu` (the user has the relationship/access).

**Local clone (read-only, token scrubbed):** `/data/app-groups/bitcoin_wallet/_zks_ext/src20_zks` (outside the wonder-wallet git repo; re-clone with the token to build).
