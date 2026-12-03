/**
 * Ordinals/Runes per-UTXO detection (Phase 0 §2). Best-effort via a public
 * `ord` server. NOTE: Hiro's API sunsets 2026-03-09 — we use an ord `/output`
 * endpoint, and the robust end-state is self-hosting `ord`.
 */
'use strict';

const { fetchJson, pool, cacheGet, cacheSet } = require('./http');

const BASE = process.env.ORD_API || 'https://ordinals.com';

/** Returns true if the output carries an inscription or rune. */
async function outputProtected(utxo) {
  const key = `ord:${utxo}`;
  const hit = cacheGet(key);
  if (hit !== null) return hit;
  try {
    const o = await fetchJson(`${BASE}/output/${utxo}`, { timeout: 6000 });
    // WW-B06: only a well-formed, positively-indexed response may clear an output. An ord 404 means the
    // index couldn't resolve the outpoint — NOT that it proved the output inscription/rune-free — and a
    // 200 with wrong-typed fields must not clear it either. Require indexed===true + an array
    // `inscriptions` + a plain-object `runes`; otherwise return UNKNOWN and DO NOT negative-cache it, so a
    // 404 / outage / malformed body re-checks next time instead of sticking "clear" for five minutes.
    const okShape = o && o.indexed === true && Array.isArray(o.inscriptions) && o.runes && typeof o.runes === 'object' && !Array.isArray(o.runes);
    if (!okShape) return false; // unknown — not cached
    const val = o.inscriptions.length > 0 || Object.keys(o.runes).length > 0;
    cacheSet(key, val, 300_000); // cache only a genuine determination
    return val;
  } catch (_) { return false; } // 404 / non-JSON / timeout ⇒ UNKNOWN, not cached (do not negative-cache)
}

/**
 * Scan a list of utxos for inscriptions (capped + concurrency-limited to stay
 * friendly to the public ord server and the host watchdog).
 */
async function getProtectedUtxos(utxos, { cap = 120 } = {}) {
  const scanned = utxos.slice(0, cap);
  const flags = await pool(scanned, (u) => outputProtected(`${u.txid}:${u.vout}`), 6);
  const protectedSet = new Set();
  scanned.forEach((u, i) => { if (flags[i] === true) protectedSet.add(`${u.txid}:${u.vout}`); });
  return { protectedSet, scannedCount: scanned.length, capped: utxos.length > cap };
}

// ── Holdings surfacing (Ordinals + Runes tabs) ───────────────────────────────────────────────
// Same `ord /output` the protection scan uses, but we keep the real payload (inscription ids +
// rune balances) instead of collapsing to a boolean. Heavier (per-UTXO + per-inscription meta),
// so the wallet loads it lazily and only to POPULATE the already-rendered fast tabs.

/** Full per-output detail (cached): { inscriptions:[id], runes:{NAME:{amount,divisibility,symbol}} } or null if not cleanly indexed. */
async function outputDetail(utxo) {
  const key = `orddetail:${utxo}`;
  const hit = cacheGet(key);
  if (hit !== null) return hit;
  try {
    const o = await fetchJson(`${BASE}/output/${utxo}`, { timeout: 6000 });
    const okShape = o && o.indexed === true && Array.isArray(o.inscriptions) && o.runes && typeof o.runes === 'object' && !Array.isArray(o.runes);
    if (!okShape) return null; // unknown — do NOT negative-cache (same WW-B06 discipline as outputProtected)
    const det = { inscriptions: o.inscriptions.slice(), runes: o.runes };
    cacheSet(key, det, 300_000);
    return det;
  } catch (_) { return null; }
}

/** Inscription metadata (cached, best-effort): { number, mime }. */
async function inscriptionMeta(id) {
  const key = `ordmeta:${id}`;
  const hit = cacheGet(key);
  if (hit !== null) return hit;
  try {
    const m = await fetchJson(`${BASE}/inscription/${id}`, { timeout: 6000 });
    const meta = {
      number: m && (m.number != null ? m.number : (m.inscription_number != null ? m.inscription_number : null)),
      mime: (m && (m.content_type || m.contentType)) || null,
    };
    cacheSet(key, meta, 600_000);
    return meta;
  } catch (_) { return { number: null, mime: null }; }
}

/** Format a rune's integer base-unit balance by its divisibility (no float rounding — string math). */
function formatRune(raw, div) {
  div = Number(div) || 0;
  let big; try { big = BigInt(String(raw)); } catch (_) { return String(raw); }
  if (div <= 0) return big.toString();
  const s = big.toString().padStart(div + 1, '0');
  const whole = s.slice(0, s.length - div);
  const frac = s.slice(s.length - div).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

/**
 * Resolve the Ordinals (inscriptions) + Runes an address actually holds. Capped + concurrency-
 * limited (friendly to the public ord server + the host watchdog). Runes aggregate across outputs.
 */
async function getHoldings(utxos, { cap = 120, metaCap = 60 } = {}) {
  const scanned = (utxos || []).slice(0, cap);
  const dets = await pool(scanned, (u) => outputDetail(`${u.txid}:${u.vout}`), 6);
  const inscrIds = [];
  const runeAgg = new Map(); // name -> { raw: BigInt, divisibility, symbol }
  dets.forEach((d) => {
    if (!d) return;
    d.inscriptions.forEach((id) => { if (id && !inscrIds.includes(id)) inscrIds.push(id); });
    for (const [name, rv] of Object.entries(d.runes || {})) {
      const amt = rv && (rv.amount != null ? rv.amount : rv);
      let raw; try { raw = BigInt(String(amt)); } catch (_) { raw = 0n; }
      const cur = runeAgg.get(name) || { raw: 0n, divisibility: (rv && rv.divisibility) || 0, symbol: (rv && rv.symbol) || null };
      cur.raw += raw;
      runeAgg.set(name, cur);
    }
  });
  const metaTargets = inscrIds.slice(0, metaCap);
  const metas = await pool(metaTargets, (id) => inscriptionMeta(id), 6);
  const metaById = {}; metaTargets.forEach((id, i) => { metaById[id] = metas[i] || { number: null, mime: null }; });
  const inscriptions = inscrIds.map((id) => ({ id, number: metaById[id] ? metaById[id].number : null, mime: metaById[id] ? metaById[id].mime : null }));
  const runes = [...runeAgg.entries()].map(([name, v]) => ({ name, amount: formatRune(v.raw, v.divisibility), symbol: v.symbol }));
  return { inscriptions, runes, scannedCount: scanned.length, capped: (utxos || []).length > cap };
}

module.exports = { outputProtected, getProtectedUtxos, outputDetail, inscriptionMeta, getHoldings, formatRune, BASE };
