/**
 * UniSat Open API — used ONLY for the one thing Ordiscan can't answer cheaply: which BRC-20 `transfer`
 * inscriptions an address currently holds for a ticker (authoritative, one call). Server-side only;
 * UNISAT_API_KEY never reaches the browser.
 */
'use strict';

const { fetchJson } = require('./http');

const BASE = 'https://open-api.unisat.io';
const KEY = () => process.env.UNISAT_API_KEY || '';
const enabled = () => !!KEY();

async function uget(path) {
  const r = await fetchJson(`${BASE}${path}`, { timeout: 9000, headers: { Authorization: `Bearer ${KEY()}` } });
  if (!r || r.code !== 0) throw new Error((r && r.msg) || 'unisat_error');
  return r.data;
}

/** BRC-20 transfer inscriptions held for `tick`: [{ inscriptionId, amount, satoshi }]. */
async function brc20Transferable(address, tick) {
  const d = await uget(`/v1/indexer/address/${encodeURIComponent(address)}/brc20/${encodeURIComponent(tick)}/transferable-inscriptions`);
  return ((d && d.detail) || []).map((x) => ({
    inscriptionId: x.inscriptionId,
    amount: (x.data && (x.data.amt != null ? x.data.amt : x.data.amount)) != null ? String(x.data.amt != null ? x.data.amt : x.data.amount) : String(x.amount || ''),
    satoshi: x.satoshi != null ? x.satoshi : null,
  }));
}

module.exports = { enabled, brc20Transferable, BASE };
