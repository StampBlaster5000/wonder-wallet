# Quantum-Safe Bitcoin — Watch List

Living tracker of post-quantum Bitcoin developments relevant to Wonder Wallet, so we can
**adopt when the right primitive stabilizes.** Monitor-only unless a line says otherwise.
Wonder's stack today is **classical ECC** (secp256k1 via @scure/btc-signer, Ed25519, BIP39/32) —
no PQC. Last reviewed: 2026-12-07.

## The core problem
A large fault-tolerant quantum computer runs **Shor's algorithm** → derives a private key
from an exposed public key, breaking secp256k1 (BTC/ETH) and Ed25519 (SOL). Hashes are only
*weakened* by Grover (quadratic), not broken → **hash-based signatures are the near-term escape
hatch.** ~7M BTC sit in quantum-exposed (reused/Taproot/spent-pubkey) addresses.

## Tracked developments

| Item | What | Status (Dec 2026) | Fork? | Wonder relevance |
|---|---|---|---|---|
| **PQSB** (Espresso Systems — Fisch/Bünz) | **Practical Quantum Safe Bitcoin** (paper: "Introspection Signatures: Hash-Based One-Time Signatures for Bitcoin Script", Dec 4 2026). Vault **locks coins behind a hash commitment — NO public key on-chain**; spend reveals a hash-based one-time sig (+ normal ECDSA on the carrier). PQSB-legacy + **PQSB-segwit**. <20s sign on M3. **COST: PQSB-segwit <$1 fee (mainnet test tx ≈$2)** — travels the normal network, no miner deal. Corrects the earlier ~$200 figure (that was StarkWare/Fireblocks). **SPEND-ONCE: each vault spends once → asset re-locks into a NEW vault** (one-time-sig nature). | Paper + **first mainnet tx Dec 6 2026**; **TAP Wallet shipped it** for BTC/Ordinals/TAP/DMT-NAT; "Quantum Punks" ordinals + a claimed quantum-safe inscription (ZK_shark). **Unaudited, experimental** (<0.001 BTC test locks). | **No fork** | **HIGHEST** — has paper + public repo (`Trac-Systems/intercom-qord`), buildable, fits self-custody. Candidate for a Wonder "Quantum-Safe Vault." See [[pqsb-quantum-safe]]. |
| **StarkWare QSB** | First no-fork quantum-safe BTC tx (Winternitz/WOTS). | Mainnet Aug 26 2026 (block 964,199). | No fork | Superseded in practice by PQSB (QSB = legacy-only, one-tx-at-a-time, ~$200). |
| **Bram Cohen — layered-ring few-time signature** | A **few-time signature (FTS)** primitive — "a stack of identical rings of hash nodes whose offsets halve from layer to layer" — meant to **replace FORS at the bottom of a SPHINCS-style STATELESS hash-based signature.** MIT. | **Research only** — paper + coverage-analysis code, **2 commits, NOT an implementation**, no sizes quoted, not Bitcoin-specific. | n/a (primitive) | **Upstream/foundational.** Not adoptable directly. Matters because it targets the real pain — **hash-based signature SIZE/cost.** A smaller FTS → smaller SPHINCS+-style sigs → cheaper quantum-safe Bitcoin (feeds PQSB-style schemes + the SLH-DSA option in BIP-360). Monitor; adopt only once it lands in a usable scheme. |
| **BIP-360 / P2MR** (was P2QRH) | New quantum-resistant address type (ML-DSA / SLH-DSA / FALCON); removes Taproot key-path. | **Draft, not adopted.** | **Soft fork** | The permanent track. When it activates, Wonder adds the new sig type via our unified signing boundary. |
| **Core-dev pledge** | 9 Bitcoin Core devs pledged post-quantum signature proposals by **end of Jan 2027**; Jeremy Rubin 4-opcode proposal (Dec 4 2026); tied to Anthropic lattice paper. | Announced early Dec 2026. | Soft fork | Signals the standard is ~months out — informs "build PQSB now vs. wait." |

## Primitive cheat-sheet (so the table reads clearly)
- **WOTS/WOTS+** — Winternitz one-time signature. Hash-based, one-time (reuse leaks key).
- **FORS / few-time signature (FTS)** — the "sign a few times safely" layer at the bottom of SPHINCS+. Bram Cohen's "layered ring" is an alternative FTS here.
- **SPHINCS+ / SLH-DSA** — stateless hash-based signature (hypertree of WOTS+ + an FTS). NIST-standardized as SLH-DSA; one of BIP-360's options. Big signatures = the cost problem these FTS improvements attack.
- **Stateful (LMS/XMSS)** — smaller but you must never reuse an index (dangerous for wallets).

## PQSB mechanics (verified 2026-12-13, from reference impls + repo)
- **A vault = a standard `bc1q…` P2WSH output** (SegWit v0; a legacy variant also exists). The witness script commits to a pool of **HASH160(secret opening)** values (~79–127 commitments depending on "**level**" = quantum-security strength in bits) **plus one ordinary secp256k1 key** for a final `OP_CHECKSIG`. "**Introspection signatures**": a one-time hash signature + a PoW puzzle bound to the exact tx, verified using Script's *existing* ECDSA digest check — that's the no-fork trick.
- **One-time use, period.** "Persist the signed tx BEFORE broadcast, and **never sign this vault again**." Reusing a vault risks the key.
- **Many vaults per wallet, deterministically derived** (e.g. `m/8780'/coin'/level'/index'` or `m/9393'/coin'/v'`), like HD addresses. So you hold **one vault per protected UTXO**, each its own address/index; no protocol cap — the real limit is spend-once + state tracking. Repo confirms "**one sale vault per item**."
- **Asset binding is UTXO-based.** You lock the specific asset-carrying UTXO (ordinal/DMT/Stamp/CP-attached) into the P2WSH vault; the asset rides with it. **Account-based assets (SRC-20) are NOT addressed** by the paper/repo (they cover ordinals + DMT only).

## OPEN QUESTION — vaulting SRC-20 (account-based)
SRC-20 balances are attributed by the **stampchain indexer to a Bitcoin ADDRESS** (first-input-owner rule), not to a UTXO. A PQSB vault *is* a real P2WSH `bc1q…` address, so in theory: SRC-20 TRANSFER → vault address → indexer credits it there → future transfer is authored by spending the PQSB-locked vault UTXO (quantum-safe). **Unverified / to study:** (a) does stampchain's SRC-20 indexer cleanly attribute balances to a P2WSH vault address? (b) SRC-20 partial-transfer leaves a remaining balance that must re-attribute to a NEW vault under the spend-once model. TAP Wallet vaulting account-ish TAP/DMT-NAT is suggestive but uses a *different* indexer. **If solved, quantum-safe SRC-20 = a Wonder differentiator nobody advertises yet.**

## PQSB repo landscape + review (2026-12-14)
It's now **several repos**, not one:
- **`EspressoSystems/PQSB`** (canonical) — paper (`introspection-pqsb.pdf`) + **Lean 4 proofs** + reference impl (**Legacy + SegWit** locks, CPU/CUDA/Metal GPU solvers, CLI, browser builder). **64 commits, ~18 open issues, ~29 PRs = actively developed.** MIT (paper/explorer unlicensed).
- **`blockvault-ai/pqsb`** — packaged **npm `@blockvault-ai/pqsb`** JS/WASM lib, clean API (`createVault/estimateSpend/spendVault/selftest`), **WebGPU or WASM** signing, levels, MIT, ESM/Node 20.19+. **20 commits, 2 open PRs, benchmarks 2026-12-09.** ← **most practical integration path for Wonder.**
- **`blockvault-ai/wdk-wallet-btc-pqvault`** — Tether WDK wallet module wrapping the above; mainnet/testnet/regtest; "each account is a vault."
- **`1swaraj/pqwallet`** — 3rd-party WIP wallet (unaudited) built against a pinned Espresso commit; mempool.space relay.
- **`Trac-Systems/intercom-qord`** — quantum ordinals/DMT (TAP). Still ordinals+DMT only; **no SRC-20**.

**Contributor/maintainer notes to weigh (verbatim-ish):**
- "This is experimental software. Do not trust it with coins you cannot afford to lose." **"Nothing here has been audited."** No external-audit timetable, no native-wallet-support timetable.
- **Lean proofs cover the paper's MATH only, NOT the scripts** — "no proof has been machine-checked for the scripts themselves." "Legacy PQSB's list selections have no clamp" (correctness = argument+tests, not proof).
- **"A mistake in a script, in key generation, or in handling `lock.json` can lose the coins for good."** Demo stores **secrets in plaintext**.
- **Levels:** 64/72 = testnet/regtest only; **80 = mainnet default** (~2^27 tries); 88 = mainnet desktop-GPU. For real SegWit value "choose 80 bits or more."
- **Signing = a PoW nonce grind.** ~17s M3 / 0.76s RTX5090, but **geometric variance** — "1 spend in 20 needs ~3× the mean." **Mobile: throttled; level 88 not run on phone; iOS/Safari, Apple-Silicon, low-end Android GPUs UNTESTED.** WebGPU needs a secure context (HTTPS ✓ we have).
- One-time: "A lock is spent once. The tools refuse a second, different spend." **Persist `spent.tx` BEFORE broadcasting.**

**Implications for a Wonder build:**
1. **Integration path exists** — `@blockvault-ai/pqsb` (WASM/WebGPU, client-side) fits self-custody + the Terminal. Mind our artifact's devDep pruning ([[npm-prunes-devdeps]]) → it'd be a client bundle, not a server dep.
2. **Mobile signing is the real UX risk** (PWA/phone GPU throttling + variance) — desktop Terminal first; warn/measure on mobile. Fits [[terminal-first-focus]].
3. **Correctness is safety-critical + unproven at the script layer** → our own review + golden vectors + a hard "persist-before-broadcast, never re-sign" invariant; testnet-only gate first (levels 64/72), mainnet behind a flag at level 80+.
4. SRC-20 still unaddressed anywhere → our open question stands (and stays a potential differentiator).

## Vault-creation UX + "atomic attach+vault" question (2026-12-14)
- **Creating a vault NEVER needs the PQSB grind** — the grind is only for spending OUT. Creation = derive a fresh vault P2WSH (instant, local) + ONE ordinary **ECDSA** tx moving the asset/UTXO into it. Fast.
- **Entry point:** a **"🛡 Protect / Move to Quantum Vault"** button on the **asset detail card** (per-asset, beside Send), + the `🛡 Vault` tab as the container. Mirrors how BATL send/timelock buttons live on the asset detail.
- **Already-UTXO assets** (ordinals, bare BTC, a stamp UTXO, an already-attached CP asset): create-vault = one ordinary tx sending that UTXO → vault address. One signing. ✅
- **OPEN (verify in spike): atomic attach + vault in ONE tx for address-held Counterparty assets.** CP attach binds an asset to a NEW dust UTXO (destination_vout intra-tx). IF CP's attach compose lets the destination output be an **arbitrary P2WSH** (the PQSB vault script), then attach-directly-onto-the-vault-output = **one ordinary-signed tx = "bind + vault" atomically.** If CP attach only targets its own constructed output/address, it's **2 steps** (attach → CP-move into vault). Spending OUT later (a CP move spending the vault UTXO) just needs the PQSB witness — CP doesn't care how the input is authorized, so the round-trip is plausible. **Confirm against CP attach compose semantics.** (SRC-20 doesn't use attach → separate open question above.)

## Wonder posture
- **Now:** classical ECC only; offer quantum *hygiene* (prefer `bc1q`, avoid address reuse, don't park cold funds on Taproot).
- **Near-term candidate:** a **PQSB "Quantum-Safe Vault"** (study [[pqsb-quantum-safe]] → phased plan) — the only approach that's both no-fork AND has shipping artifacts.
- **Long-term:** adopt BIP-360/P2MR (SLH-DSA etc.) when the soft fork activates; our signing boundary is positioned for a new sig type.
- **Watch, don't build:** Bram Cohen's FTS and other primitive research — adopt only once folded into a usable, ideally audited scheme.
