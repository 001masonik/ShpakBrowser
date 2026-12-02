// Privacy layer shared by every session (normal + private tabs).
// Owns the session's webRequest hooks and delegates to the ad blocker when it is active,
// because Electron allows only one listener per webRequest event.
const { app, webContents: allWebContents } = require('electron');
const { store } = require('./store');

const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0';
const DNS_SERVERS = {
  cloudflare: 'https://cloudflare-dns.com/dns-query',
  quad9: 'https://dns.quad9.net/dns-query',
  google: 'https://dns.google/dns-query',
  adguard: 'https://dns.adguard-dns.com/dns-query',
  mullvad: 'https://dns.mullvad.net/dns-query'
};

let blocker = null; // set by extensions.js: { onBeforeRequest, onHeadersReceived } while ad blocking is on
const upgraded = new Set();     // hosts we switched to https in this run
const httpOnly = new Set();     // hosts that failed over https → leave them on http

// ───── helpers ─────
const MULTI_TLD = /\.(co|com|net|org|gov|edu|ac|in|or|ne|go)\.[a-z]{2}$|\.com\.ua$|\.org\.ua$|\.kiev\.ua$|\.in\.ua$/i;
function site(host) {
  host = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || /^\d+(\.\d+){3}$/.test(host) || host.includes(':')) return host;
  const parts = host.split('.');
  return parts.slice(MULTI_TLD.test(host) ? -3 : -2).join('.');
}
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
function topUrlOf(d) {
  try { return allWebContents.fromId(d.webContentsId)?.getURL() || ''; } catch { return ''; }
}
const isLocal = (h) => !h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') ||
  /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[?::1\]?$)/.test(h) || !h.includes('.');

// sign-in services that only work with their cookies in an iframe / popup
const SSO = /(^|\.)(accounts\.google\.com|accounts\.youtube\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|challenges\.cloudflare\.com|hcaptcha\.com|recaptcha\.net|google\.com\/recaptcha)$/;
function thirdParty(d) {
  if (d.resourceType === 'mainFrame') return false;
  const top = hostOf(topUrlOf(d)), req = hostOf(d.url);
  if (!top || !req || top.startsWith('chrome-extension') || !/^https?:/.test(topUrlOf(d))) return false;
  if (site(top) === site(req)) return false;
  if (SSO.test(req)) return false;
  // sites where the user turned the shield off keep all their cookies
  const allow = store.settings.adblockAllow || [];
  if (allow.some(h => top === h || top.endsWith('.' + h) || top.replace(/^www\./, '') === h)) return false;
  return true;
}

// Tracking parameters people add to links (utm_*, fbclid, gclid…)
const TRACK = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|gbraid|wbraid|gclsrc|yclid|msclkid|mc_eid|mc_cid|igshid|igsh|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|vero_conv|rb_clickid|s_cid|twclid|ttclid|li_fat_id|epik|__hssc|__hstc|__hsfp|hsctatracking|wickedid|_openstat|ref_src|ref_url|cmpid|spm|scm)$/i;
const TRACK_BY_HOST = { 'youtube.com': /^(si|pp|feature)$/i, 'youtu.be': /^(si|feature)$/i, 'open.spotify.com': /^(si|context)$/i, 'instagram.com': /^(igsh|igshid)$/i, 'x.com': /^(s|t)$/i, 'twitter.com': /^(s|t)$/i };
function cleanUrl(raw) {
  let u; try { u = new URL(raw); } catch { return raw; }
  if (!u.search) return raw;
  const extra = Object.entries(TRACK_BY_HOST).find(([h]) => u.hostname === h || u.hostname.endsWith('.' + h))?.[1];
  let changed = false;
  for (const k of [...u.searchParams.keys()]) {
    if (TRACK.test(k) || (extra && extra.test(k))) { u.searchParams.delete(k); changed = true; }
  }
  return changed ? u.toString() : raw;
}

// ───── session hooks ─────
function attach(ses) {
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => {
    if (d.resourceType === 'mainFrame' && /^https?:/.test(d.url)) {
      const s = store.settings;
      let url = d.url;
      if (s.stripTracking) url = cleanUrl(url);
      const h = hostOf(url);
      if (s.httpsOnly && url.startsWith('http:') && !isLocal(h) && !httpOnly.has(h)) {
        url = 'https:' + url.slice(5); upgraded.add(h);
      }
      if (url !== d.url) return cb({ redirectURL: url });
      return cb({});
    }
    if (blocker) return blocker.onBeforeRequest(d, cb);
    cb({});
  });

  ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (d, cb) => {
    const h = d.requestHeaders;
    const s = store.settings;
    if (hostOf(d.url) === 'accounts.google.com') {
      // Google refuses sign-in from "embedded" Chromium; presenting as Firefox there usually helps
      h['User-Agent'] = FIREFOX_UA;
      delete h['sec-ch-ua']; delete h['sec-ch-ua-full-version-list']; delete h['sec-ch-ua-platform']; delete h['sec-ch-ua-mobile'];
    }
    if (s.doNotTrack) { h['Sec-GPC'] = '1'; h['DNT'] = '1'; }
    if (s.blockThirdPartyCookies && thirdParty(d)) { delete h.Cookie; delete h.cookie; }
    cb({ requestHeaders: h });
  });

  ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (d, cb) => {
    const finish = (res = {}) => {
      if (store.settings.blockThirdPartyCookies && thirdParty(d)) {
        const headers = { ...(res.responseHeaders || d.responseHeaders || {}) };
        let stripped = false;
        for (const k of Object.keys(headers)) if (k.toLowerCase() === 'set-cookie') { delete headers[k]; stripped = true; }
        if (stripped) return cb({ ...res, responseHeaders: headers });
      }
      cb(res);
    };
    if (blocker) return blocker.onHeadersReceived(d, finish);
    finish({});
  });
}

// If an upgraded https page can't load, fall back to http once for that host.
function httpsFallback(failedUrl, code) {
  const h = hostOf(failedUrl);
  if (!failedUrl.startsWith('https:') || !upgraded.has(h) || httpOnly.has(h)) return null;
  // connection / TLS / certificate errors only
  if (!(code <= -100 && code >= -399)) return null;
  httpOnly.add(h);
  return 'http:' + failedUrl.slice(6);
}

function applyDns() {
  const p = store.settings.secureDns || 'off';
  try {
    if (p === 'off' || !DNS_SERVERS[p]) app.configureHostResolver({ secureDnsMode: 'off' });
    else app.configureHostResolver({ secureDnsMode: 'automatic', secureDnsServers: [DNS_SERVERS[p]] }); // falls back to normal DNS if the provider is unreachable
  } catch (e) { console.error('dns', e.message); }
}

function protectWebContents(wc) {
  try { wc.setWebRTCIPHandlingPolicy(store.settings.webrtcProtect ? 'default_public_interface_only' : 'default'); } catch {}
}

module.exports = {
  attach, httpsFallback, applyDns, protectWebContents, cleanUrl,
  setBlocker: (b) => { blocker = b; },
  DNS_SERVERS
};
