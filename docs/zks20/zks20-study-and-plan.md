# zks20 (Zero Knowledge Stamps) — Study & Engineering Plan

**Source:** `docs/zks20/zks20.pdf` — *"zks20: Private Balances for SRC-20 — Zero Knowledge Stamps Litepaper", Dec 1 2026.* (full text: `zks20.txt`)
**Studied:** 2026-12-04. Status of this doc: **study + plan, nothing built, awaiting direction.**

---

## 1. What zks20 is (one paragraph)

zks20 adds **optional private balances to SRC-20 tokens** without wrapping them or
creating a new coin/chain. Tokens stay SRC-20; a **private pool** (a reserved SRC-20
holder name that is *not* a Bitcoin address) holds value as encrypted **notes**. Privacy
is enforced by **Groth16 zero-knowledge proofs** verified by the SRC-20 **indexers**, not
by trust. It is an **indexer-level protocol extension**: it only becomes a mainnet rule
when indexers adopt it together.

## 2. Construction (the crypto)

| Part | What it is |
|---|---|
| **Note** | `{ amount (one tick), owner, salt }`. Unreadable without its keys. Amounts are **64-bit**. |
| **Commitment** | Poseidon-hash fingerprint of a note, published on-chain. |
| **Note tree** | One append-only **32-level** Merkle tree of commitments (~4.29B notes, all ticks). Its **root** stands for every note. |
| **Nullifier** | Published on spend; only the owner can compute it; untraceable to the note; a second spend yields the same nullifier → refused (double-spend protection). |
| **Proof** | **Groth16, 256 bytes.** Proves: (i) spent notes are in the tree under the stated root; (ii) sender holds the keys; (iii) nullifiers correct; (iv) **conservation** — new notes sum = old notes sum, all amounts in 64 bits. Reveals nothing else. **Generated in the browser in a few seconds.** |
| **Delivery** | **320 bytes** — the new note encrypted to the recipient's **viewing key**. The proof also proves the delivery is correct (can't send an unopenable note). Wallet finds its notes by **trial-decrypting every delivery**. |
| **Keys** | **Spend key** (moves) + **viewing key** (reads only; shareable to an auditor). *v1 has no viewing-key export yet.* |

## 3. The four operations

| Op | Does | Public | Hidden |
|---|---|---|---|
| **Shield** | public balance → new private note | sender, tick, amount | who owns the note |
| **Private transfer** | spend 1–8 notes → 1–8 new notes, same tick | that a transfer happened + note counts | tick, amounts, sender, recipient, which notes |
| **Unshield** | spend notes → pay a public BTC address; change stays private | tick, amount, recipient | which notes, owners, the change |
| **Private mint** | mint an open tick straight into a note | tick, amount | who receives |

Sender/recipient binding reuses SRC-20's own rule: **sender = owner of the first input,
recipient = address of the first output.** Nothing in the message can name another sender
→ you can't move someone else's tokens with a crafted message. A private mint's amount is
proof-fixed (over-limit requests are refused whole).

## 4. On-chain carrier (both already largely exist in Wonder)

A zks20 message is short JSON: `{ protocol, operation, commitments, deliveries, nullifiers, proof }`. Two encodings (indexers read both):

| Encoding | How | Cost (shield / transfer 2-in-2-out / unshield) | Notes |
|---|---|---|---|
| **Stamps outputs** | 32-byte pieces as extra **P2WSH** outputs, 1 tx | 29 / 51 / 37 outputs · ≈1250 / 2190 / 1590 vB · **9,570 / 16,830 / 12,210 sats locked forever** | simple, any wallet, but **bloats the UTXO set** |
| **Witness** | into a **Taproot** spend's witness, **commit + reveal** (2 tx) | ≈230 / 405 / 290 vB | cheaper, **locks nothing**, but 2 txs |

**Wonder already has both carriers**: SRC-20 Stamps-output compose (via stampchain) and
the Taproot witness commit/reveal path (`buildInscriptionSend`/`inscriptionSend`). So the
Bitcoin-transaction layer is mostly solved — the new work is the **ZK layer** on top.

## 5. Privacy limits (must be surfaced honestly in UX)

- **Shield & unshield amounts are public** — a 1,000 shield then a 1,000 unshield links by timing+amount. Mitigate: wait, split, mix with others. Bigger/busier pool = better.
- **Anonymity set = the pool for that tick.** A young pool hides little.
- **Bitcoin stays public** — the carrier tx, its **fee address** and time are visible. Use a **fresh fee address** per private transfer so it's unlinked from the holder's other addresses.
- **Tokens outside the pool stay fully public.**
- **Units:** 64-bit; a tick is private in the finest unit at which its max supply fits (very large / many-decimal ticks are private in coarser units).

## 6. Trust & status (the HARD GATE)

- **Trusted setup.** Groth16 needs a one-time setup; whoever keeps the secret leftovers could **forge proofs and mint tokens into the pool**. Remedy = a **multi-party ceremony** (safe if ≥1 participant is honest).
- **v1 is TESTNET ONLY** — regtest / signet / testnet. Keys are **single-party dev keys, no value.** **The pool is refused on Bitcoin mainnet until a public ceremony produces real keys.**
- **No consensus of its own** — becomes a mainnet ledger rule only when **indexers adopt it together.**

➡️ **Implication for Wonder:** exactly like ECX-testnet and testnet-mode — we can build and ship a **testnet-only** experience now, but **mainnet zks20 is impossible until (a) the ceremony ships real keys and (b) an SRC-20 indexer we can reach supports it.** Any mainnet UI stays hard-gated behind a feature flag.

---

## 7. Fit with Wonder (why this is on-brand)

- **Self-custody ethos:** proving happens **in the browser**; spend/viewing keys derive from the user's seed and never leave. Perfectly aligned with [[all-local-self-custody]].
- **We already own the surface:** native SRC-20 deploy/mint, e-SRC-20 on ECX, the Stamps-output compose, the Taproot witness carrier, the smart-asset tabs, and a unified signing boundary. zks20 is an *additive* layer on the SRC-20 we already do.
- **Differentiator:** first self-custodial wallet with native **private SRC-20** would be a genuine edge, same way native .btc / stamps / XCP-69 are.

## 8. The #1 blocker (confirm before any build)

The litepaper names **no repo, no circuit artifacts, no indexer endpoint.** To build the
*real* thing we need:
1. **Circuit artifacts** — the Groth16 **proving key + verification key + witness-generator WASM** (circom/snarkjs). These are produced by the setup; without them we cannot prove or verify. (And they're big — proving keys are often several MB → lazy-load.)
2. A **zks20-aware indexer** (testnet) exposing: current tree root, note commitments, deliveries per tick, nullifier set, pool balance. Does **stampchain** (or whoever) run one on signet/testnet?
3. The exact **note/key scheme** (almost certainly BabyJubjub keys + Poseidon, with the circuit's precise field layout) and the **message JSON schema** + **delivery encryption** scheme, byte-exact, so our messages validate.

**Without (1)+(2) we can only build a mocked demo.**

### 8.1 Availability check — result (2026-12-04)

A web + GitHub search found **no public zks20 artifacts whatsoever**: no repo, no circom
circuits / snarkjs keys / prover, no zks20-aware indexer, no testnet/signet endpoint, no
demo wallet, and no trusted-setup ceremony announced. The official Stamps indexer
(`stampchain-io/btc_stamps`) supports SRC-20/721/101/OLGA but **not** zks20, and no
stampchain/Stamps-community mention of it surfaced. The **litepaper itself is anonymous**
— LaTeX PDF (pdfTeX, Dec 1 2026, +01:00/European tz), **no author, title, URL, handle, or
repo** in the text, metadata, or link annotations.

**Closest living prior art (study this): [SBRC-20 — "shielded BRC-20"](https://docs.sbrc20.com/)**
(`sbrc20.com`). Architecturally near-identical — private tokens on Bitcoin via a zk
private indexer, ops `deploy/mint/transfer/shield/xfer/unshield`, on-chain
`commitments/nullifiers/proofs`, a single xfer+unshield circuit, roadmap of "indexer +
circuit on signet/testnet," an in-browser shield/unshield wallet, and a relayer network —
**but it targets BRC-20 (ordinals/inscriptions), not SRC-20 (Stamps)**, and its own
code/testnet status reads as roadmap, not confirmed-live. zks20 may be a rebrand/fork/
adaptation of the SBRC-20 idea onto SRC-20. Other same-pattern projects on other chains:
`RLProtocol/vanish`, `thedevoorsol/zPOOL` (Solana), `DemiG33k/mina-shielded-pool` (Mina).

**Verdict: zks20 is a pre-release litepaper with no shipped artifacts.** This is therefore
a **co-design / co-development** effort with the (currently unknown) authors, OR a
**mock-indexer testnet prototype** we build to prove the UX — *not* an integration against
a live protocol. Before committing engineering, we need from the author: the canonical
repo + circuit artifacts + indexer, or an explicit "help us build the reference impl" ask.

---

## 9. Phased build plan (testnet-first, mainnet hard-gated)

**Phase 0 — Validate the surface (blocker).** Obtain circuit artifacts + a reachable testnet indexer + the exact message/key/delivery schemas. If absent, scope becomes "co-design + a mock-indexer demo." *(Gate: do not start Phase 1 until this is answered.)*

**Phase 1 — Deterministic keys (core).** Derive **spend + viewing keys** from the Wonder seed (new derivation path; BabyJubjub/Poseidon per the circuit). Must be deterministic → **backup/restore recovers all notes** (fold into the all-in-one backup, [[all-in-one-backup]]). Golden-vector test in `selfTest`. Keyless-relative functions, no session needed to unit-test.

**Phase 2 — Read layer (notes & private balance).** Server proxy routes to the zks20 indexer (`sources/zks20.js`): tree root + path, deliveries per tick, nullifier set, pool total. Client **note scan**: trial-decrypt deliveries with the viewing key → owned notes → private balance. Watch for scan cost (cache the last-scanned tree index; incremental). Surface a **"Private" sub-balance** on the SRC-20 asset in the smart-asset tabs ([[smart-asset-tabs]]).

**Phase 3 — Prover (WASM, in a worker).** Bundle snarkjs Groth16 prover + lazy-loaded proving key + witness WASM. Build the witness inputs per op; prove **off the main thread** (Web Worker) with a progress UI ("proving…"). Verify our own proof client-side before broadcast (fail-closed).

**Phase 4 — The four operations.** For each (shield / private transfer / unshield / private mint): assemble the message (commitments, deliveries, nullifiers, proof) → **encode** (default **witness** = cheaper + no UTXO bloat; **Stamps-output** fallback for wallets/paths that need 1-tx) → sign the carrier BTC tx via the existing **signProvider/signCp** boundary (sender/recipient = first-input/first-output, already how our SRC-20 send works) → broadcast. Reuse `inscriptionSend` (witness) and the stamps compose (P2WSH).

**Phase 5 — UX + honest privacy guidance.** Shield / Unshield / Private-send / Private-mint actions in the SRC-20 detail modal. Inline **privacy warnings**: anonymity-set size for the tick, shield/unshield-are-public caveat, timing-link warning, **fresh-fee-address** nudge, unit-granularity note. Clear **experimental** framing.

**Phase 6 — Testnet-only gate + mainnet flag.** Hard-disable on mainnet (banner: "zks20 runs on test networks only — dev keys, no value, until the trusted-setup ceremony"). A single feature flag flips mainnet on when real keys + indexer adoption land. Mirrors ECX-testnet being wired-but-inert ([[ecash-ecx-support]], [[testnet-mode]]).

**Later / their roadmap:** viewing-key export (auditor), smaller message encodings, wider anonymity set with use, the ceremony itself.

## 10. Risks

- **Security-critical new crypto surface** (Poseidon, BabyJubjub, Groth16 prove/verify, note encryption). A bug can **leak privacy or burn notes** → needs careful review + golden vectors, same rigor as the signing boundary ([[pentest-remediation-initiative]]).
- **Proving-key size & browser/mobile proving performance** (seconds on desktop; mobile may be rough).
- **UTXO-bloat ethics** of the Stamps-output encoding (prefer witness).
- **Mainnet is blocked on others** (ceremony + indexer consensus) — so near-term this is a **testnet showcase**, valuable for being first but not spendable value yet.
- **Trusted-setup dependency** — we must only ever ship with ceremony keys on mainnet, never dev keys.
