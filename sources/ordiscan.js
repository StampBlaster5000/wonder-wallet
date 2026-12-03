/**
 * Ordiscan — unified Ordinals + Runes + BRC-20 holdings by ADDRESS (one clean call each, no
 * per-UTXO scan, no Cloudflare challenge). Replaces the flaky ordinals.com /output scan when a
 * key is present. Server-side only: ORDISCAN_API_KEY never reaches the browser. Cached per
 * address to respect the free-tier request ceiling.
 */
'use strict';

const { fetchJson, cacheGet, cacheSet, pool } = require('./http');

const BASE = 'https://api.ordiscan.com/v1';
const KEY = () => process.env.ORDISCAN_API_KEY || '';
const enabled = () => !!KEY();

async function get(path) {
  const r = await fetchJson(`${BASE}${path}`, { timeout: 8000, headers: { Authorization: `Bearer ${KEY()}` } });
  // Ordiscan envelopes payloads as { data: ... }; an error comes back as { error: { message } }.
  if (r && r.error) throw new Error(r.error.message || 'ordiscan_error');
  return r && r.data;
}

/**
 * Resolve everything an address holds across the three ord meta-protocols. Best-effort per kind:
 * one kind failing (or empty) never sinks the others. Cached 60s per address.
 */
async function getHoldings(address) {
  const ck = `ordiscan:hold:${address}`;
  const hit = cacheGet(ck);
  if (hit !== null) return hit;

  const [insc, runes, brc20] = await Promise.all([
    get(`/address/${encodeURIComponent(address)}/inscriptions`).catch(() => []),
    get(`/address/${encodeURIComponent(address)}/runes`).catch(() => []),
    get(`/address/${encodeURIComponent(address)}/brc20`).catch(() => []),
  ]);

  const out = {
    inscriptions: (insc || []).map((i) => ({
      id: i.inscription_id,
      number: i.inscription_number != null ? i.inscription_number : null,
      mime: i.content_type || null,
    })).filter((i) => i.id),
    // Ordiscan rune balances are display-ready strings (decimals already applied); name is the spaced rune name.
    runes: (runes || []).map((r) => ({ name: r.name, amount: r.balance, symbol: null })).filter((r) => r.name),
    // BRC-20: balance is the full holding; transferrable = the part sitting in transfer inscriptions ready to send.
    brc20: (brc20 || []).map((b) => ({ tick: b.tick, balance: b.balance, available: b.available_balance, transferrable: b.transferrable_balance })).filter((b) => b.tick),
  };
  cacheSet(ck, out, 60_000);
  return out;
}

/** Rune metadata by name: { id:{block,tx}, decimals, symbol, name } (for building edicts). */
async function getRune(name) {
  const r = await get(`/rune/${encodeURIComponent(name)}`).catch(() => null);
  if (!r) return null;
  let id = null; if (r.id) { const [block, tx] = String(r.id).split(':'); id = { block: Number(block), tx: Number(tx) }; }
  return { name: r.name, formattedName: r.formatted_name || r.name, id, decimals: r.decimals || 0, symbol: r.symbol || null };
}

/**
 * Rune-UTXO resolution for Send / BATL-lock: which of the address's UTXOs carry `runeName`, how much
 * (base/atomic units — exactly what a Runestone edict needs), plus the rune's id + decimals. This is the
 * input set the tx builder spends; fee UTXOs come from the wallet's own spendable coin-control set.
 */
async function getRuneUtxos(address, runeName) {
  const [utxos, rune] = await Promise.all([
    get(`/address/${encodeURIComponent(address)}/utxos`).catch(() => []),
    getRune(runeName),
  ]);
  const matching = (utxos || []).filter((u) => (u.runes || []).some((r) => r.name === runeName)).map((u) => {
    const [txid, vout] = String(u.outpoint).split(':');
    const rb = (u.runes || []).find((r) => r.name === runeName);
    return { txid, vout: Number(vout), value: u.value, runeAmount: rb ? String(rb.balance) : '0' };
  });
  return { rune, utxos: matching };
}

/** Which UTXO carries inscription `id` (for an offset-safe transfer): { txid, vout, value }. */
async function getInscriptionUtxo(address, id) {
  const utxos = await get(`/address/${encodeURIComponent(address)}/utxos`).catch(() => []);
  const u = (utxos || []).find((x) => (x.inscriptions || []).includes(id));
  if (!u) return null;
  const [txid, vout] = String(u.outpoint).split(':');
  return { txid, vout: Number(vout), value: u.value };
}

/** One /utxos fetch → Map(inscriptionId → {txid,vout,value}) for the address's current UTXOs. */
async function inscriptionUtxoMap(address) {
  const ck = `ordiscan:insmap:${address}`;
  const hit = cacheGet(ck); if (hit !== null) return hit;
  const utxos = await get(`/address/${encodeURIComponent(address)}/utxos`).catch(() => []);
  const m = new Map();
  for (const u of (utxos || [])) { const [txid, vout] = String(u.outpoint).split(':'); for (const id of (u.inscriptions || [])) m.set(id, { txid, vout: Number(vout), value: u.value }); }
  cacheSet(ck, m, 60_000);
  return m;
}

/** Full inscription detail incl. satributes + sat number (rare-sat display). */
async function getInscription(id) {
  const d = await get(`/inscription/${encodeURIComponent(id)}`).catch(() => null);
  if (!d) return null;
  return { id: d.inscription_id, number: d.inscription_number, mime: d.content_type || null, sat: d.sat != null ? d.sat : null,
    satributes: Array.isArray(d.satributes) ? d.satributes : [], owner: d.owner_address || null, contentUrl: d.content_url || null,
    brc20Action: d.brc20_action || null };
}

/**
 * BRC-20 transfer inscriptions currently held for `tick` (Phase A: send/lock EXISTING transfer
 * inscriptions = `transferrable_balance`). Intersects owned inscribed UTXOs with per-inscription
 * brc20_action=TRANSFER for the tick. Capped + cached (inscription detail is immutable → long TTL).
 */
async function getBrc20Transferables(address, tick, { cap = 80 } = {}) {
  const ck = `ordiscan:brc20tr:${address}:${tick}`;
  const hit = cacheGet(ck); if (hit !== null) return hit;
  // Ordiscan only exposes brc20_action in per-inscription DETAIL (the list field is always null), so we
  // scan the address's owned inscribed UTXOs and read each detail (cached — detail is immutable). Capped
  // to stay under the free-tier rate limit: `scanned`/`capped` are returned so the UI can flag a heavy
  // address where some transfer inscriptions may be beyond the scan (→ robust path = a dedicated BRC-20
  // transferable-inscriptions indexer, e.g. UniSat).
  const utxos = await get(`/address/${encodeURIComponent(address)}/utxos`).catch(() => []);
  const cands = [];
  for (const u of (utxos || [])) {
    const [txid, vout] = String(u.outpoint).split(':');
    for (const id of (u.inscriptions || [])) cands.push({ id, txid, vout: Number(vout), value: u.value });
  }
  const scan = cands.slice(0, cap);
  const dets = await pool(scan, (c) => getInscription(c.id).catch(() => null), 5);
  const out = [];
  scan.forEach((c, i) => {
    const a = dets[i] && dets[i].brc20Action;
    if (a && String(a.type).toUpperCase() === 'TRANSFER' && String(a.tick) === String(tick)) {
      out.push({ inscriptionId: c.id, amount: a.amount, txid: c.txid, vout: c.vout, value: c.value });
    }
  });
  const res = { tick, inscriptions: out, scanned: scan.length, capped: cands.length > cap };
  cacheSet(ck, res, 60_000);
  return res;
}

module.exports = { enabled, getHoldings, getRune, getRuneUtxos, getInscriptionUtxo, getInscription, getBrc20Transferables, inscriptionUtxoMap, BASE };
