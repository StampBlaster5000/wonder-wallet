/* Wonder Wallet extension — read shim.
   The 13 UI modules call relative `api/…`. In the extension there's no local server, so we
   route those READS to the stateless proxy (no user data ever touches it; keys/signing/vault
   are 100% local). v2 will port these reads fully client-side (direct to the chains). */
(function () {
  // The stateless reader — project-controlled infra (audit #3). wonder-wallet.com's Cloudflare Worker
  // proxies /api → the stateless server.js. A user can override it (Advanced → Reader endpoint) to point
  // at their own server.js; the custom origin is stored in localStorage and granted via
  // optional_host_permissions. reader() is read per-request so a change takes effect with no reload.
  var DEFAULT_READER = 'https://wonder-wallet.com';
  function reader() { try { var c = localStorage.getItem('ww:reader'); return (c && /^https:\/\/[^\s"'<>]+$/.test(c)) ? c.replace(/\/+$/, '') : DEFAULT_READER; } catch (e) { return DEFAULT_READER; } }
  // WW_PROXY is a LIVE getter (not a snapshot) so code that builds absolute image URLs via it —
  // proxied() in popup.js — tracks a reader change with no reload, same as the fetch/abs() path.
  try { Object.defineProperty(window, 'WW_PROXY', { get: reader, configurable: true }); }
  catch (e) { window.WW_PROXY = reader(); }
  window.WW_DEFAULT_READER = DEFAULT_READER;
  // Testnet Mode (global toggle). Persisted per-profile in localStorage. Reads carry the network
  // as a QUERY PARAM (?network=testnet), NOT a custom header — the extension calls the proxy
  // cross-origin, and a custom header would trip a CORS preflight the platform proxy rejects
  // (allow-headers is only Authorization/Content-Type). A query param is a "simple" request, so it
  // sails through CORS AND gives testnet its own cache-distinct URL (no mainnet/testnet collision).
  function netMode() { try { var v = localStorage.getItem('ww:netmode'); return (v === 'testnet' || v === 'ecx') ? v : 'mainnet'; } catch (e) { return 'mainnet'; } }
  function netParam(url) { var m = netMode(); return m !== 'mainnet' ? (url + (url.indexOf('?') >= 0 ? '&' : '?') + 'network=' + m) : url; }
  function abs(u) { return netParam(reader() + '/' + String(u).replace(/^\.?\//, '')); }
  function isApi(u) { return typeof u === 'string' && /^api\//.test(u); }
  window.WWNetMode = {
    get: netMode,
    isTestnet: function () { return netMode() === 'testnet'; },
    isEcx: function () { return netMode() === 'ecx'; }, // eCash (ECX) — Bitcoin-fork mainnet (coin 0')
    evm: function () { return netMode() === 'testnet' ? 'sepolia' : 'ethereum'; },
    set: function (m) { try { localStorage.setItem('ww:netmode', (m === 'testnet' || m === 'ecx') ? m : 'mainnet'); } catch (e) {} return netMode(); },
  };

  var _fetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      if (isApi(input)) input = abs(input);
      else if (input && typeof input === 'object' && isApi(input.url)) input = new Request(abs(input.url), input);
    } catch (e) {}
    return _fetch(input, init);
  };

  // <img>/<iframe src="api/…"> can't be caught by the fetch shim — rewrite them to the proxy.
  function fix(el) {
    if (!el || !el.getAttribute) return;
    var s = el.getAttribute('src');
    if (s && /^api\//.test(s)) el.setAttribute('src', abs(s));
  }
  function scan(root) { if (root && root.querySelectorAll) root.querySelectorAll('img[src^="api/"],iframe[src^="api/"]').forEach(fix); }
  try {
    new MutationObserver(function (muts) {
      muts.forEach(function (m) {
        if (m.type === 'attributes') { fix(m.target); return; }
        m.addedNodes && m.addedNodes.forEach(function (n) { if (n.nodeType === 1) { fix(n); scan(n); } });
      });
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  } catch (e) {}
  document.addEventListener('DOMContentLoaded', function () { scan(document); });
})();
