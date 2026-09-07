/**
 * Emblem Vault bridge (Phase 7c). Server-proxies the open Emblem API (no key gate
 * — the apiKey is a non-enforced label) and builds the on-chain calldata for
 * buyWithSignedPrice / unvaultWithSignedPrice. Keys stay client-side: the browser
 * personal_signs the mint/unvault message, we fetch the signed price + assemble
 * the tx, the client signs+broadcasts via the EVM pipeline. ABI encoder verified
 * byte-identical to ethers.
 */
'use strict';

const { fetchJson, cacheGet, cacheSet } = require('./http');
const { keccak_256 } = require('@noble/hashes/sha3');

const V2 = process.env.EMBLEM_V2 || 'https://v2.emblemvault.io';
const V3 = process.env.EMBLEM_V3 || 'https://v3.emblemvault.io';
const HANDLER = '0x23859b51117dbFBcdEf5b757028B18d7759a4460';   // mint, chains 1 & 137
const DIAMOND = '0x214C964bBd3640971E111d3a994CbB89b296a9ad';   // unvault (V2)
const ZERO = '0x0000000000000000000000000000000000000000';
const KEY = { 'x-api-key': 'demo' };

const bn = (v) => (v == null ? 0n : typeof v === 'object' && v.hex != null ? BigInt(v.hex) : BigInt(v));
const toHexWei = (b) => '0x' + b.toString(16);
function toBytes(v) { const s = String(v == null ? '' : v); return /^0x/i.test(s) ? s : /^[0-9a-fA-F]*$/.test(s) && s.length % 2 === 0 ? '0x' + s : '0x' + Buffer.from(s, 'utf8').toString('hex'); }

// ── minimal ABI encoder (address|uint256|bytes), verified vs ethers ──
const pad = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
function abiEncode(types, values) {
  const head = [], tail = []; let off = types.length * 32;
  for (let i = 0; i < types.length; i++) {
    const t = types[i], v = values[i];
    if (t === 'address') head.push(pad(v));
    else if (t === 'uint256') head.push(BigInt(v).toString(16).padStart(64, '0'));
    else { const b = String(v).replace(/^0x/, ''); head.push(BigInt(off).toString(16).padStart(64, '0')); const padded = b + '0'.repeat((64 - (b.length % 64)) % 64); const chunk = BigInt(b.length / 2).toString(16).padStart(64, '0') + padded; tail.push(chunk); off += chunk.length / 2; }
  }
  return head.join('') + tail.join('');
}
function encodeCall(sig, types, values) {
  return '0x' + Buffer.from(keccak_256(Buffer.from(sig, 'utf8'))).toString('hex').slice(0, 8) + abiEncode(types, values);
}
const MINT_SIG = 'buyWithSignedPrice(address,address,uint256,address,uint256,uint256,bytes,bytes,uint256)';
const MINT_T = ['address', 'address', 'uint256', 'address', 'uint256', 'uint256', 'bytes', 'bytes', 'uint256'];
const UNVAULT_SIG = 'unvaultWithSignedPrice(address,uint256,uint256,address,uint256,bytes,uint256)';
const UNVAULT_T = ['address', 'uint256', 'uint256', 'address', 'uint256', 'bytes', 'uint256'];

// ── reads ──
async function getCurated() {
  const k = 'emblem:curated';
  const hit = cacheGet(k); if (hit) return hit;
  const list = await fetchJson(`${V2}/curated`, { headers: KEY });
  const out = (list || []).map((c) => ({
    id: c.id, name: c.name, contracts: c.contracts, addressChain: c.addressChain,
    collectionType: c.collectionType, collectionChain: c.collectionChain, price: c.price,
    mintable: c.mintable, image: (c.loadingImages && c.loadingImages[0]) || c.imageHandler || null,
  }));
  cacheSet(k, out, 300_000);
  return out;
}

async function getVaults(address, type = 'created') {
  const t = ['vaulted', 'unvaulted', 'created', 'unclaimed'].includes(type) ? type : 'created';
  const j = await fetchJson(`${V2}/myvaults/${address}?vaultType=${t}`, { headers: KEY });
  const arr = Array.isArray(j) ? j : j.data || [];
  return arr.map((v) => ({
    tokenId: v.tokenId, name: v.name, image: v.image,
    addresses: (v.addresses || []).map((a) => ({ coin: a.coin, address: a.address })),
    status: v.ownership?.status || null, claimedBy: v.ownership?.claimedBy || null, network: v.network,
    // Bulk mint groups unminted vaults by collection contract — surface it (chain-keyed map + name).
    targetContract: v.targetContract || null,
  }));
}

async function getBalance(tokenId) {
  try { const j = await fetchJson(`${V3}/vault/balance/${tokenId}?live=true`, { headers: KEY }); return j.balances || []; }
  catch (_) { return []; }
}

// WW-C06: the deposit address the user later sends their asset to comes from this upstream response.
// A malformed/empty/bogus BTC address must never reach the client as a "deposit target", so validate
// every returned address by its coin before handing it back (fail closed on a bad Bitcoin address).
const RE_BTC_DEP = /^((bc1|tb1)[a-z0-9]{8,87}|[123mn2][a-km-zA-HJ-NP-Z1-9]{25,39})$/;
async function createVault(template) {
  // create-curated generates deposit addresses server-side and can be slow.
  const j = await fetchJson(`${V2}/create-curated`, { method: 'POST', headers: KEY, body: template, timeout: 45000 });
  const v = j.data || j;
  if (v.err || v.error) throw new Error(v.err || v.error);
  const addresses = (v.addresses || []).map((a) => ({ coin: a.coin, address: a.address, path: a.path }));
  for (const a of addresses) {
    if (/btc|bitcoin/i.test(a.coin || '') && !RE_BTC_DEP.test(String(a.address || '').trim())) throw new Error('bad_deposit_address');
  }
  return { tokenId: v.tokenId, addresses, name: v.name, targetContract: v.targetContract };
}

// ── build on-chain calldata (client signs+broadcasts the returned tx) ──
// SECURITY (audit #3): validate the upstream signed-price response before turning it
// into calldata the user signs and PAYS for. Reject bad addresses / non-hex sigs and
// cap the ETH value (a compromised/MITM'd API can't silently drain the wallet).
const addr40 = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a));
const isHex = (s) => /^0x[0-9a-fA-F]*$/.test(String(s));
const MAX_PRICE_WEI = 10n * 10n ** 18n; // 10 ETH sanity ceiling for a vault mint/unvault
function checkPrice(p) { if (p < 0n || p > MAX_PRICE_WEI) throw new Error('price_out_of_range'); return p; }

async function buildMint(tokenId, signature, chainId = 1) {
  const r = await fetchJson(`${V2}/mint-curated`, { method: 'POST', headers: KEY, timeout: 30000, body: { method: 'buyWithSignedPrice', tokenId: String(tokenId), signature, chainId: String(chainId) } });
  if (r.error || r.err) throw new Error(r.error || r.err);
  if (!addr40(r._nftAddress) || !addr40(r._to)) throw new Error('bad_mint_address');
  if (!isHex(r._signature)) throw new Error('bad_mint_signature');
  const price = checkPrice(bn(r._price));
  const data = encodeCall(MINT_SIG, MINT_T, [r._nftAddress, ZERO, price, r._to, bn(r._tokenId), bn(r._nonce), r._signature, toBytes(r.serialNumber), 1n]);
  return { to: HANDLER, valueWei: toHexWei(price), data, priceWei: price.toString(), nftAddress: r._nftAddress, to_: r._to };
}

async function buildUnvault(tokenId, signature, chainId = 1) {
  const r = await fetchJson(`${V2}/unvault-curated`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { method: 'unvaultWithSignedPrice', tokenId: String(tokenId), signature, chainId: String(chainId) } });
  if (!r.success) throw new Error(r.msg || r.err || 'unvault_rejected');
  if (!addr40(r._nftAddress)) throw new Error('bad_unvault_address');
  if (!isHex(r._signature)) throw new Error('bad_unvault_signature');
  const price = checkPrice(bn(r._price));
  const data = encodeCall(UNVAULT_SIG, UNVAULT_T, [r._nftAddress, bn(r._tokenId), bn(r._nonce), ZERO, price, r._signature, bn(r._timestamp)]);
  return { to: DIAMOND, valueWei: toHexWei(price), data, priceWei: price.toString() };
}

// ── Bulk mint (buyWithSignedPriceBulk) ──────────────────────────────────────
// One signature + one tx mints a whole batch of vaults in the SAME curated collection.
// The single-mint encoder above only handles scalar (address|uint256|bytes) args; bulk
// needs dynamic arrays (address[], uint256[]) and a nested bytes[]. This general encoder
// was verified byte-identical to ethers v6 (Interface.encodeFunctionData) across single,
// multi, varied-length bytes[], and numeric-serial cases before shipping — do not "simplify".
const BULK_SIG = 'buyWithSignedPriceBulk(address,address,uint256,address[],uint256[],uint256,bytes,bytes[],uint256)';
const BULK_T = ['address', 'address', 'uint256', 'address[]', 'uint256[]', 'uint256', 'bytes', 'bytes[]', 'uint256'];
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const addrWord = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
function bytesEnc(v) { const b = String(toBytes(v)).replace(/^0x/, ''); const padded = b + '0'.repeat((64 - (b.length % 64)) % 64); return word(b.length / 2) + padded; }
function dynPart(type, v) {
  if (type === 'uint256[]') return word(v.length) + v.map((x) => word(x)).join('');
  if (type === 'address[]') return word(v.length) + v.map(addrWord).join('');
  if (type === 'bytes') return bytesEnc(v);
  if (type === 'bytes[]') { const k = v.length, elems = v.map(bytesEnc); let off = k * 32; const offs = []; for (let i = 0; i < k; i++) { offs.push(word(off)); off += elems[i].length / 2; } return word(k) + offs.join('') + elems.join(''); }
  throw new Error('bad_dyn_type');
}
const isDyn = (t) => t.endsWith('[]') || t === 'bytes';
function abiEncodeG(types, values) {
  let dynOff = types.length * 32; const head = [], tail = [];
  for (let i = 0; i < types.length; i++) {
    const t = types[i], v = values[i];
    if (t === 'address') head.push(addrWord(v));
    else if (t === 'uint256') head.push(word(v));
    else if (isDyn(t)) { head.push(word(dynOff)); const p = dynPart(t, v); tail.push(p); dynOff += p.length / 2; }
    else throw new Error('bad_type');
  }
  return head.join('') + tail.join('');
}
function encodeCallG(sig, types, values) {
  return '0x' + Buffer.from(keccak_256(Buffer.from(sig, 'utf8'))).toString('hex').slice(0, 8) + abiEncodeG(types, values);
}

const MAX_BULK = 25; // sane per-tx batch ceiling (gas + calldata size)
// Builds the buyWithSignedPriceBulk calldata for a batch of vaults. SECURITY: the signer
// response is fully validated before it becomes a tx the user pays for — the signer must
// return EXACTLY the vaults the user signed for (no swaps/extras), every NFT must mint TO
// the requesting user (no ownership redirect), payment must be native ETH, all addresses/
// sigs well-formed, and the summed price is capped at 10 ETH × vault-count. Fail closed.
async function buildBulkMint({ tokenIds, contractAddress, contractName, chainId = 1, message, signature, toAddress } = {}) {
  if (!Array.isArray(tokenIds) || tokenIds.length < 1) throw new Error('no_vaults');
  if (tokenIds.length > MAX_BULK) throw new Error('too_many_vaults');
  if (!addr40(contractAddress)) throw new Error('bad_contract_address');
  if (toAddress && !addr40(toAddress)) throw new Error('bad_to_address');
  if (!isHex(signature)) throw new Error('bad_user_signature');
  const ids = tokenIds.map((x) => String(x));
  if (new Set(ids).size !== ids.length) throw new Error('duplicate_vault');
  // The signer verifies the signature over this exact (sorted, order-independent) message.
  const expectMsg = `Curated Minting: ${[...ids].sort().join(',')}`;
  if (message && message !== expectMsg) throw new Error('message_mismatch');
  const req = { vaults: ids.map((tokenId) => ({ tokenId })), contractAddress, contractName: contractName || '', chainId: Number(chainId), userSignature: signature, message: expectMsg };
  const r = await fetchJson(`${V2}/mint-curated-bulk`, { method: 'POST', headers: KEY, timeout: 45000, body: req });
  if (r.error || r.err) throw new Error(r.error || r.err);
  if (r.success === false) throw new Error('bulk_sign_rejected');
  const d = r.data || {};
  if (!isHex(r.signature)) throw new Error('bad_bulk_signature');
  if (String(d.payment || ZERO).toLowerCase() !== ZERO) throw new Error('unsupported_payment_token'); // native ETH only
  const outTokenIds = (d.tokenIds || []).map(String);
  const recipients = (d.recipients || []).map(String);
  const serials = (d.serialNumbers || []).map((s) => toBytes(s));
  if (outTokenIds.length !== ids.length) throw new Error('vault_count_mismatch');
  const want = new Set(ids);
  for (const t of outTokenIds) if (!want.has(String(t))) throw new Error('unexpected_vault_in_batch');
  if (recipients.length !== outTokenIds.length || serials.length !== outTokenIds.length) throw new Error('array_length_mismatch');
  for (const rc of recipients) {
    if (!addr40(rc)) throw new Error('bad_recipient');
    if (toAddress && rc.toLowerCase() !== String(toAddress).toLowerCase()) throw new Error('recipient_not_user'); // no ownership redirect
  }
  const price = checkBulkPrice(bn(d.price), outTokenIds.length);
  const amount = bn((d.amounts && d.amounts[0]) || 1) || 1n;
  const data = encodeCallG(BULK_SIG, BULK_T, [contractAddress, ZERO, price, recipients, outTokenIds, bn(d.nonce), r.signature, serials, amount]);
  return { to: HANDLER, valueWei: toHexWei(price), data, priceWei: price.toString(), count: outTokenIds.length, tokenIds: outTokenIds };
}
function checkBulkPrice(p, count) { const cap = MAX_PRICE_WEI * BigInt(Math.max(1, count)); if (p < 0n || p > cap) throw new Error('price_out_of_range'); return p; }

module.exports = { getCurated, getVaults, getBalance, createVault, buildMint, buildUnvault, buildBulkMint, HANDLER, DIAMOND, encodeCall };
