/**
 * eStamps — Bitcoin Stamps on the eCash (ECX) chain, indexed by ecx.stampchain.io. ECX is a Bitcoin
 * Core v31.1 fork that shares Bitcoin's addresses + pre-fork UTXO set, so eStamps live at the SAME
 * addresses as BTC Stamps — only the ledger/indexer differs. The ecx.stampchain.io API mirrors
 * stampchain.io's shape, so this reuses the same /stamps/balance mapping as sources/stamps.js.
 */
'use strict';

const { fetchJson } = require('./http');
const { decodeTick, fmtSrc20 } = require('./stamps'); // reuse SRC-20 tick-decode + amount formatting (parity)

const BASE = process.env.ESTAMPS_API || 'https://ecx.stampchain.io/api/v2';

/**
 * eStamp holdings for an ECX (= Bitcoin-format) address. Mirrors stampchain /stamps/balance:
 * { data: [{ stamp, estamp_number, cpid, stamp_url, stamp_mimetype, balance, divisible, supply, ... }] }.
 */
async function getStampsBalance(address) {
  let res = null;
  try { res = await fetchJson(`${BASE}/stamps/balance/${encodeURIComponent(address)}?limit=500`); } catch (_) {}
  const rows = (res && (res.data || res.stamps)) || [];
  return rows.map((s) => ({
    stamp: s.stamp,
    estamp: s.estamp_number != null ? s.estamp_number : null, // the ECX-chain index (distinct from the global `stamp`)
    cpid: s.cpid || null,
    img: s.stamp_url || null,         // absolute ecx.stampchain.io URL — proxy via /api/img for display
    mime: s.stamp_mimetype || null,
    qty: s.balance != null ? Number(s.balance) : (s.quantity != null ? Number(s.quantity) : 1),
    divisible: !!s.divisible,
  })).filter((s) => s.stamp != null);
}

/**
 * e-SRC-20 holdings for an ECX address. Mirrors stampchain /src20/balance:
 * { data: [{ tick, amt, deploy_img, ... }] } (flat; group-wrapped fallback kept for safety).
 */
async function getSrc20Balance(address) {
  let res = null;
  try { res = await fetchJson(`${BASE}/src20/balance/${encodeURIComponent(address)}?limit=500`); } catch (_) {}
  let rows = (res && res.data) || [];
  if (rows.length && rows[0] && rows[0].data) rows = rows.map((g) => g.data).flat(); // group-wrapped fallback
  return rows.map((x) => ({
    tick: decodeTick(x.tick),                              // emoji/escaped ticks → real chars (parity with SRC-20)
    amount: fmtSrc20(x.amt ?? x.amount ?? x.balance),      // strip trailing zeros + group (was raw → "lots of zeros")
    img: x.deploy_img || x.img || null,                   // RAW cover URL — the token renderer wraps it in api/img (don't pre-wrap)
  })).filter((x) => x.tick);
}

/** Combined ECX asset snapshot: eStamps + e-SRC-20 (parallel, best-effort). */
async function getAssets(address) {
  const [estampsList, esrc20] = await Promise.all([
    getStampsBalance(address).catch(() => []),
    getSrc20Balance(address).catch(() => []),
  ]);
  return { estamps: estampsList, esrc20 };
}

/** Single eStamp detail (by stamp number or tx hash). */
async function getStamp(id) {
  return fetchJson(`${BASE}/stamps/${encodeURIComponent(id)}`).catch(() => ({}));
}

module.exports = { getStampsBalance, getSrc20Balance, getAssets, getStamp, BASE };
