# Remote PSBT Signing (web handshake)

An advanced Wonder Wallet tool.

A universal way for **any** web app — installed Android/iOS PWA, mobile browser, or
desktop — to have Wonder Wallet sign a Bitcoin (or eCash **ECX**) PSBT **without
broadcasting it**, and get the signed result back. No native app, no browser
extension, no SDK required: it is a redirect handshake over `https`.

> Wonder signs **only the inputs that belong to the user's wallet**, enforces the
> sighash allowlist (`DEFAULT / ALL / ALL|ANYONECANPAY / SINGLE|ANYONECANPAY` — bare
> `SINGLE` and `NONE` are rejected), shows a clear-signing approval, and **never
> broadcasts**. Your app broadcasts (or combines/finalizes) the returned result.

## Unified integration (recommended)

Wonder exposes **two delivery mechanisms for the same signing boundary**. Integrate
once with feature detection and you cover every environment:

- **Browser extension present (desktop Chrome):** Wonder injects an in-page provider
  `window.wonderWallet` (UniSat-shaped) with `signPsbt(psbtHex, opts)`. The approval
  shows in the extension's own popup, the user never leaves your page, and you get the
  signed result back inline.
- **No extension (mobile browser, installed PWA, or any desktop without it):** use the
  `#wwsign=` redirect handshake described below.

```js
// opts: { autoFinalized?, toSignInputs?, prevTxs? }
async function wonderSignPsbt(psbt, opts = {}) {
  if (window.wonderWallet && window.wonderWallet.signPsbt) {
    // Extension path — native in-page popup, returns the signed psbt/txhex directly.
    return await window.wonderWallet.signPsbt(psbt, opts);
  }
  // Web-handshake path — redirect out to Wonder; result returns in the callback fragment.
  const req = { v: 1, psbt, network: 'mainnet',
    callback: location.href.split('#')[0], origin: location.origin, ...opts };
  location.href = 'https://wonder-wallet.com/app.html#wwsign=' + b64url(req);
  // (execution resumes on the callback — read the result as in step 3 below)
}
```

Both paths run the **same** `signProvider` core (sign-only, sighash-allowlisted, our
inputs only, never broadcasts) and show the same decoded clear-signing approval. The
extension popup additionally flags asset-bearing UTXOs and blocks locked ones.

The rest of this doc covers the `#wwsign=` web-handshake (the no-extension path).

## 1. Open Wonder with the request

Base64url-encode a small JSON request and put it in the URL **fragment** of the
Wonder Terminal. The fragment never leaves the browser, so the PSBT is never sent to
Wonder's server.

```js
function b64url(obj) {
  return btoa(unescape(encodeURIComponent(JSON.stringify(obj))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const req = {
  v: 1,
  psbt: psbtBase64OrHex,                 // the unsigned (or partially-signed) PSBT
  network: 'mainnet',                    // 'mainnet' | 'testnet' | 'ecx' | 'ecx-testnet'
  callback: 'https://yourapp.example/wallet-return',  // MUST be https
  origin: location.origin,               // shown to the user in the approval
  toSignInputs: [0, 2],                  // OPTIONAL — specific input indices to sign
  autoFinalized: true,                   // OPTIONAL — true: get a broadcast-ready txhex
};

location.href = 'https://wonder-wallet.com/app.html#wwsign=' + b64url(req);
```

### Request fields
| field | required | meaning |
|---|---|---|
| `v` | yes | schema version — `1` |
| `psbt` | yes | PSBT as base64 or hex |
| `network` | no | chain for derivation/encoding. Default `mainnet`. `ecx` uses mainnet BTC derivation (coin `0'`) + the ECX backend. |
| `callback` | yes | **https** URL to return to. The signed result is appended in the fragment. |
| `origin` | no | your app's origin, displayed in the approval. Defaults to the callback host. |
| `toSignInputs` | no | array of input indices (or `{index}` objects). Omit to sign every input Wonder owns. |
| `autoFinalized` | no | `true` → Wonder finalizes and returns `txhex` + `txid`. `false`/omit → returns the partially-signed `psbt` for you to finalize/combine. |

## 2. User approves

Wonder opens, the user unlocks (if needed), and a **Signature request** card shows the
origin, the network, the decoded outputs (your-address outputs tagged **· you**), the
network fee, and whether it will finalize or partial-sign. The user taps **Approve &
sign** or **Reject**.

Watch-only and hardware (Ledger) accounts can't service a remote request — the user is
told to switch to a software account.

## 3. Read the result from the callback fragment

Wonder redirects the browser to your `callback` with the result base64url-encoded in a
`wwsign=` fragment param (fragment, so it never hits your server logs):

```
https://yourapp.example/wallet-return#wwsign=<base64url result>
```

```js
function unb64url(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
  return JSON.parse(decodeURIComponent(escape(atob(s))));
}

const m = /[#&]wwsign=([^&]+)/.exec(location.hash);
if (m) {
  const r = unb64url(m[1]);
  if (!r.ok) {
    // r.error: 'rejected' | 'invalid_psbt' | 'unsupported_account'
  } else if (r.txhex) {
    // autoFinalized: broadcast-ready. r.txhex, r.txid, r.signed (input indices), r.network
  } else {
    // r.psbt = partially-signed PSBT (base64). Combine/finalize, then broadcast.
  }
}
```

### Result fields
- `ok` — `true` on success, `false` on reject/error.
- `error` — present when `ok:false`: `rejected`, `invalid_psbt`, `unsupported_account`.
- `psbt` — partially-signed PSBT (base64) when `autoFinalized` was not set.
- `txhex` / `txid` — present when `autoFinalized:true`.
- `signed` — array of input indices Wonder signed.
- `network` — the network the request was signed for.

## eCash (ECX) note

ECX shares Bitcoin's address space, so **replay protection is the composing app's
responsibility**: an ECX PSBT must already carry the replay marker (`nLockTime
499999998` mainnet / `499999999` testnet **and** at least one non-final input
sequence). Wonder preserves the PSBT's `nLockTime`/sequences through signing — it does
**not** add the marker to a remote PSBT. The approval card flags ECX requests.

## Security model
- The PSBT travels only in the URL fragment (client-side); Wonder's server never sees it.
- Wonder signs only inputs it owns (or the ones in `toSignInputs`, still only if owned),
  and rejects any input whose sighash isn't on the allowlist.
- No blind signing: the user sees decoded outputs + fee before approving.
- The callback must be `https`. If it isn't, Wonder shows the signed result for the user
  to copy back manually rather than redirecting.
- Wonder never broadcasts a remote-signed transaction.
