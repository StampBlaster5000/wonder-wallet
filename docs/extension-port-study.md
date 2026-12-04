# Extension Port Study — Ordinals · Runes · BRC-20 milestone → the Chrome extension

**Date:** 2026-12-03 · studying what it takes to bring v0.54.37 / core 0.12.0 (Runes/Ordinals/BRC-20
transfers + BATL + rare sats) to the extension. No code changed — analysis + plan.

## How the extension is actually built (key facts)

`extension/build-ext.mjs` assembles `extension/dist/` by **copying the shared `public/` modules**
(`wallet-core.js`, `wallet-ui.js`, `verifier.js`, `pending.js`, `attach-hold.js`, `cp-flow.js`,
`markets.js`, …) + the extension-only sources (`popup.js`, `popup.css`, `background.js`, provider stack).
Backend reads go through the **same stateless proxy** as the Terminal — so every new endpoint
(`/ord`, `/rune-utxos`, `/inscription-utxo`, `/brc20-transferables`) and both providers
(Ordiscan + UniSat) **already serve the extension**. No server work at all.

There are **two UI surfaces** in the extension, with **different gaps**:

### 1. Expanded view (`expanded.html`) — FULL parity on a REBUILD (zero porting)
`openTerminal()` opens `expanded.html`, which `build-ext.mjs` generates loading the **shared
`wallet-ui.js` + `wallet-core.js`** — the exact files this milestone modified. So **rebuilding the
extension (`node extension/build-ext.mjs`) gives the expanded "full wallet" view 100% of the milestone**
immediately: smart tabs, Ordinals/Runes/BRC-20, transfers, BATL, rare sats. Nothing to port.

### 2. Compact popup (`popup.js`, ~363 KB) — needs a real PORT (UI only, not crypto)
`popup.html` does **not** load `wallet-ui.js`; the popup has its **own** dashboard renderer in `popup.js`
(vanilla, `var`/`document.*`, its own modal + fee + broadcast helpers). Today it shows the **old
two-tab model** (`.asset-tabs` → "Tokens" / "Collectibles", `tab='tokens'`, `loadAssets`/`renderAssetBody`).
It has **none** of: smart tabs (XCP/SRC-20/Stamps), Ordinals/Runes/BRC-20 holdings, the detail modals,
transfer/BATL flows, or rare sats.
- **The engine is FREE here:** `popup.html` already loads `wallet-core.js`, so `WonderCore.runeSend /
  batlLock / inscriptionSend / runes` are callable in the popup after a rebuild. The port is **UI + flows
  only** — no new crypto.
- **Plumbing already exists to reuse:** popup.js already does native BTC + SRC-20 + CP sends (fee presets,
  coin-control `spendable` selection, `api/btc/broadcast`, pending ledger). The rune/ordinal/brc20 flows
  slot onto that same plumbing.

## Port plan (compact popup)

1. **Rebuild first** → ship/verify the expanded view (full parity, free). Good interim win.
2. **Smart tabs:** replace the static Tokens/Collectibles `.atab` bar with a holdings-derived tab set
   (XCP · SRC-20 · Stamps · Ordinals · Runes · BRC-20 when held, count-badged), mirroring
   `wallet-ui.js`'s `CAT_SPECS`/`dashCats` but in popup.js idiom.
3. **Holdings render:** lazy `/ord` enrichment (ordinals grid / runes rows / brc20 rows), reusing the
   popup's existing list/tile rendering style.
4. **Detail + flows:** port `batlAssetDetailModal`, the rune send/lock flows, `ordDetailModal` (+ rare-sat
   satribute chips via `/api/ord/inscription/:id`), the inscription send flow, and `brc20Flow`
   (transfer/lock of existing transfer inscriptions via `/brc20-transferables`) — each calling the
   already-available `WonderCore` methods and the popup's fee/coin-control/broadcast helpers.
5. **CSS:** most new styles are inlined in the shared code already; add the few tab/`sat-chip`/picker
   rules to `popup.css`.

**Effort:** moderate and bounded — it's re-expressing ~5 flows + the tab renderer in popup.js's vanilla
style. The hard parts (engine, endpoints, providers, golden vectors) are done and shared.

## Chrome Web Store resubmit

- Version already bumped (0.54.37). Build: `node extension/build-ext.mjs` → `node extension/make-zip.mjs`
  → upload the zip → review.
- Gotchas (from prior submissions): **132-char** manifest description cap; **don't touch the manifest
  during an active review**; each update = version bump + re-upload + fresh review.
- Ledger paths in the popup stay gated as today; testnet behavior unchanged.

## Recommended sequencing

- **Phase 1 (cheap):** rebuild → expanded view has full parity now. Optionally ship that.
- **Phase 2:** port the compact popup (the real work, UI/flows).
- **Phase 3:** rebuild + zip + CWS resubmit once the popup matches.

Caveat carried from the Terminal: none of Runes/Ordinals/BRC-20 has been **broadcast on-chain** yet, so a
real-asset shakedown should precede a store release that advertises these as live.
