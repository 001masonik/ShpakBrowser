// Persistent data: settings, bookmarks, history, downloads, folder sync, Chrome import.
const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const SEARCH_ENGINES = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' }
};

const SYNCED_SETTINGS = ['theme', 'searchEngine', 'startup', 'showTopSites', 'showBookmarksOnNewTab',
  'clockStyle', 'clock24', 'clockSeconds', 'showDate', 'ntSearch',
  'islandEnabled', 'islandMedia', 'islandDownloads', 'islandToasts', 'tabLayout', 'adblock',
  'blockThirdPartyCookies', 'stripTracking', 'httpsOnly', 'doNotTrack', 'webrtcProtect', 'secureDns', 'memorySaver', 'movingWallpaper'];

const DEFAULT_SETTINGS = {
  theme: 'light',            // dim | dark | light
  searchEngine: 'google',
  startup: 'restore',        // restore | newtab
  askDownload: false,
  downloadsDir: null,        // null → system Downloads
  showTopSites: true,
  showBookmarksOnNewTab: true,
  clockStyle: 'serif',       // serif | thin | stacked | mono | analog | words
  clock24: true,
  clockSeconds: false,
  showDate: true,
  ntBackground: 'aurora',    // aurora | plain | image
  ntImage: null,             // file name inside userData
  ntSearch: true,
  autoUpdate: true,
  layoutV09: false,
  // privacy
  blockThirdPartyCookies: true,
  stripTracking: true,
  httpsOnly: true,
  doNotTrack: true,
  webrtcProtect: true,
  secureDns: 'cloudflare',   // off | cloudflare | quad9 | google | adguard | mullvad
  clearOnExit: false,
  // performance
  memorySaver: true,
  memorySaverMinutes: 30,
  movingWallpaper: true,
  tabLayout: 'rail',         // rail (slim sidebar) | side (wide sidebar) | top
  adblock: true,
  adblockAllow: [],          // hostnames where the blocker is off
  sitePermissions: {},       // "origin|kind" -> true (allowed) / false (blocked)
  islandEnabled: true,
  islandMedia: true,
  islandDownloads: true,
  islandToasts: true,
  syncFolder: null,
  lastSync: null,
  updatedAt: 0
};

const file = (name) => path.join(app.getPath('userData'), name);
function readJson(name, fallback) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return fallback; }
}
function writeJson(name, value) {
  try {
    const tmp = file(name + '.tmp');
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, file(name));
  } catch (e) { console.error('save failed', name, e.message); }
}
function debounce(fn, ms) {
  let t; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.now = (...a) => { clearTimeout(t); fn(...a); };
  return d;
}

const store = {
  settings: { ...DEFAULT_SETTINGS },
  bookmarks: [],   // [{url,title,folder,added}]
  bookmarksUpdatedAt: 0,
  history: [],     // [{url,title,count,last}]  — aggregated, for suggestions / top sites
  visits: [],      // [{url,title,t}]           — every visit, newest last, for the History page
  downloads: [],   // [{id,url,filename,path,state,received,total,started}]
  listeners: new Set(),

  load() {
    this.settings = { ...DEFAULT_SETTINGS, ...readJson('settings.json', {}) };
    // 0.9: the slim sidebar became the default tab layout
    if (!this.settings.layoutV09) { this.settings.tabLayout = 'rail'; this.settings.layoutV09 = true; this.saveSettings(); }
    const b = readJson('bookmarks.json', { items: [], updatedAt: 0 });
    this.bookmarks = Array.isArray(b) ? b : b.items || [];
    this.bookmarksUpdatedAt = b.updatedAt || 0;
    this.history = readJson('history.json', []);
    this.visits = readJson('visits.json', []);
    this.downloads = readJson('downloads.json', []).map(d => d.state === 'progressing' ? { ...d, state: 'interrupted' } : d);
  },
  onChange(fn) { this.listeners.add(fn); },
  emit(what, key) { for (const fn of this.listeners) fn(what, key); },

  // ── settings
  saveSettings: debounce(function () { writeJson('settings.json', store.settings); }, 300),
  setSetting(key, value) {
    if (!(key in DEFAULT_SETTINGS)) return;
    this.settings[key] = value;
    if (SYNCED_SETTINGS.includes(key)) {
      this.settings.updatedAt = Date.now();
      scheduleSync();
    }
    this.saveSettings(); this.emit('settings', key);
  },
  searchUrl() { return (SEARCH_ENGINES[this.settings.searchEngine] || SEARCH_ENGINES.google).url; },
  downloadsDir() { return this.settings.downloadsDir || app.getPath('downloads'); },

  // ── bookmarks
  saveBookmarks: debounce(function () {
    writeJson('bookmarks.json', { items: store.bookmarks, updatedAt: store.bookmarksUpdatedAt });
  }, 300),
  touchBookmarks() { this.bookmarksUpdatedAt = Date.now(); this.saveBookmarks(); this.emit('bookmarks'); scheduleSync(); },
  isBookmarked(url) { return !!url && this.bookmarks.some(b => b.url === url); },
  toggleBookmark(url, title) {
    if (!/^https?:/.test(url || '')) return false;
    const i = this.bookmarks.findIndex(b => b.url === url);
    if (i >= 0) this.bookmarks.splice(i, 1);
    else this.bookmarks.unshift({ url, title: title || url, folder: '', added: Date.now() });
    this.touchBookmarks();
    return i < 0;
  },
  removeBookmark(url) {
    this.bookmarks = this.bookmarks.filter(b => b.url !== url); this.touchBookmarks();
  },
  addBookmarks(list) {
    let added = 0;
    const have = new Set(this.bookmarks.map(b => b.url));
    for (const b of list) if (b.url && !have.has(b.url)) { this.bookmarks.push(b); have.add(b.url); added++; }
    if (added) this.touchBookmarks();
    return added;
  },

  // ── history
  saveHistory: debounce(function () { writeJson('history.json', store.history); writeJson('visits.json', store.visits); }, 1500),
  recordVisit(url, title) {
    if (!/^https?:/.test(url)) return;
    let h = this.history.find(x => x.url === url);
    if (!h) { h = { url, title: title || url, count: 0, last: 0 }; this.history.push(h); }
    h.count++; h.last = Date.now();
    if (title) h.title = title;
    const lastV = this.visits[this.visits.length - 1];
    if (!lastV || lastV.url !== url || Date.now() - lastV.t > 30_000) this.visits.push({ url, title: title || url, t: Date.now() });
    if (this.visits.length > 25_000) this.visits.splice(0, this.visits.length - 20_000);
    if (this.history.length > 3000) { this.history.sort((a, b) => b.last - a.last); this.history.length = 3000; }
    this.saveHistory();
  },
  updateTitle(url, title) {
    const h = this.history.find(x => x.url === url);
    if (h && title) { h.title = title; this.saveHistory(); }
    for (let i = this.visits.length - 1, n = 0; i >= 0 && n < 5; i--, n++) if (this.visits[i].url === url && title) { this.visits[i].title = title; break; }
  },
  clearHistory() { this.history = []; this.visits = []; this.saveHistory.now(); this.emit('history'); },
  queryVisits({ q = '', before = Infinity, limit = 200 } = {}) {
    q = String(q).trim().toLowerCase();
    const out = [];
    for (let i = this.visits.length - 1; i >= 0 && out.length < limit; i--) {
      const v = this.visits[i];
      if (v.t >= before) continue;
      if (q && !(v.title || '').toLowerCase().includes(q) && !v.url.toLowerCase().includes(q)) continue;
      out.push(v);
    }
    return out;
  },
  removeVisit(url, t) {
    this.visits = this.visits.filter(v => !(v.url === url && (t == null || v.t === t)));
    if (!this.visits.some(v => v.url === url)) this.history = this.history.filter(h => h.url !== url);
    this.saveHistory(); this.emit('history');
  },
  topSites(n = 8) {
    const byHost = new Map();
    for (const h of this.history) {
      let host; try { host = new URL(h.url).host; } catch { continue; }
      byHost.set(host, (byHost.get(host) || 0) + h.count);
    }
    return [...byHost.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
      .map(([host]) => ({ url: 'https://' + host, title: host.replace(/^www\./, '') }));
  },

  // ── downloads
  saveDownloads: debounce(function () { writeJson('downloads.json', store.downloads.slice(0, 100)); }, 500),
  upsertDownload(d) {
    const i = this.downloads.findIndex(x => x.id === d.id);
    if (i >= 0) this.downloads[i] = { ...this.downloads[i], ...d }; else this.downloads.unshift(d);
    this.saveDownloads(); this.emit('downloads');
  },
  clearDownloads() { this.downloads = this.downloads.filter(d => d.state === 'progressing'); this.saveDownloads(); this.emit('downloads'); }
};

// ───────────────────────── folder sync ─────────────────────────
// Payload: { settings, bookmarks, history, devices }.
// settings & bookmarks: last-writer-wins by updatedAt. history: union. devices: each device owns its entry.
const DEVICE = os.hostname();
const syncProviders = new Map(); // name -> async fn
let syncTimer = null;
store.getOpenTabs = () => [];
store.registerSync = (name, fn) => syncProviders.set(name, fn);
function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { for (const fn of syncProviders.values()) fn().catch(() => {}); }, 1500);
}
store.scheduleSync = scheduleSync;

function mergePayload(remote) {
  let pulled = false;
  remote = remote || {};
  if (remote.settings && (remote.settings.updatedAt || 0) > (store.settings.updatedAt || 0)) {
    for (const k of SYNCED_SETTINGS) if (k in remote.settings) store.settings[k] = remote.settings[k];
    store.settings.updatedAt = remote.settings.updatedAt;
    store.saveSettings(); store.emit('settings'); pulled = true;
  }
  if (remote.bookmarks && (remote.bookmarks.updatedAt || 0) > store.bookmarksUpdatedAt) {
    store.bookmarks = remote.bookmarks.items || [];
    store.bookmarksUpdatedAt = remote.bookmarks.updatedAt;
    store.saveBookmarks(); store.emit('bookmarks'); pulled = true;
  }
  // history: union by url
  const byUrl = new Map(store.history.map(h => [h.url, h]));
  let histChanged = false;
  for (const r of remote.history || []) {
    const h = byUrl.get(r.url);
    if (!h) { byUrl.set(r.url, { ...r }); histChanged = true; }
    else if ((r.last || 0) > (h.last || 0)) { h.last = r.last; h.title = r.title || h.title; h.count = Math.max(h.count, r.count || 0); histChanged = true; }
  }
  if (histChanged) { store.history = [...byUrl.values()]; store.saveHistory(); }

  const history = [...store.history].sort((a, b) => b.last - a.last).slice(0, 1000)
    .map(({ url, title, count, last }) => ({ url, title, count, last }));
  const myTabs = store.getOpenTabs();
  const devices = { ...(remote.devices || {}) };
  devices[DEVICE] = { tabs: myTabs, updatedAt: Date.now(), platform: process.platform };
  const local = {
    app: 'Shpak Browser', version: 2, writtenBy: DEVICE, writtenAt: Date.now(),
    settings: Object.fromEntries([...SYNCED_SETTINGS, 'updatedAt'].map(k => [k, store.settings[k]])),
    bookmarks: { items: store.bookmarks, updatedAt: store.bookmarksUpdatedAt },
    history, devices
  };
  const remoteHist = new Map((remote.history || []).map(h => [h.url, h.last || 0]));
  const needPush = !remote.settings ||
    (remote.settings.updatedAt || 0) < local.settings.updatedAt ||
    (remote.bookmarks?.updatedAt || 0) < local.bookmarks.updatedAt ||
    history.some(h => (remoteHist.get(h.url) ?? -1) < h.last) ||
    JSON.stringify(remote.devices?.[DEVICE]?.tabs || []) !== JSON.stringify(myTabs);
  store.otherDevices = Object.entries(devices).filter(([d]) => d !== DEVICE)
    .map(([name, v]) => ({ name, tabs: v.tabs || [], updatedAt: v.updatedAt }));
  return { local, pulled, needPush };
}
store.otherDevices = [];

// Folder sync: shpak-sync.json in a user-chosen folder (OneDrive, Google Drive, Dropbox…).
const SYNC_FILE = 'shpak-sync.json';
async function syncNow() {
  const dir = store.settings.syncFolder;
  if (!dir) return { ok: false, error: 'No sync folder selected' };
  const target = path.join(dir, SYNC_FILE);
  let remote = null;
  try { remote = JSON.parse(await fs.promises.readFile(target, 'utf8')); } catch { /* first sync */ }
  const { local, pulled, needPush } = mergePayload(remote);
  try {
    if (needPush) {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(target + '.tmp', JSON.stringify(local));
      await fs.promises.rename(target + '.tmp', target);
    }
    store.settings.lastSync = Date.now(); store.saveSettings(); store.emit('sync');
    return { ok: true, pulled, pushed: needPush };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
store.registerSync('folder', () => store.settings.syncFolder ? syncNow() : Promise.resolve());
setInterval(() => { if (store.settings.syncFolder) syncNow().catch(() => {}); }, 60_000);

// ───────────────────────── import from Chrome / Edge ─────────────────────────
function chromeProfiles() {
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const roots = process.platform === 'win32' ? [
    ['Chrome', path.join(local, 'Google', 'Chrome', 'User Data')],
    ['Edge', path.join(local, 'Microsoft', 'Edge', 'User Data')],
    ['Brave', path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data')]
  ] : process.platform === 'darwin' ? [
    ['Chrome', path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')],
    ['Edge', path.join(home, 'Library', 'Application Support', 'Microsoft Edge')],
    ['Brave', path.join(home, 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser')]
  ] : [
    ['Chrome', path.join(home, '.config', 'google-chrome')],
    ['Chromium', path.join(home, '.config', 'chromium')],
    ['Brave', path.join(home, '.config', 'BraveSoftware', 'Brave-Browser')]
  ];
  const found = [];
  for (const [browser, root] of roots) {
    let dirs = [];
    try { dirs = fs.readdirSync(root).filter(d => d === 'Default' || /^Profile \d+$/.test(d)); } catch { continue; }
    let names = {};
    try { names = JSON.parse(fs.readFileSync(path.join(root, 'Local State'), 'utf8')).profile.info_cache || {}; } catch {}
    for (const d of dirs) {
      const bm = path.join(root, d, 'Bookmarks');
      if (fs.existsSync(bm)) found.push({ id: `${browser}|${bm}`, label: `${browser} — ${names[d]?.name || d}`, file: bm });
    }
  }
  return found;
}

function importChromeBookmarks(fileOrId) {
  const f = fileOrId.includes('|') ? fileOrId.split('|').slice(1).join('|') : fileOrId;
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  const out = [];
  const walk = (node, folder) => {
    if (!node) return;
    if (node.type === 'url' && /^https?:/.test(node.url)) out.push({ url: node.url, title: node.name || node.url, folder, added: Date.now() });
    for (const c of node.children || []) walk(c, node.type === 'folder' && node.name ? (folder ? folder + ' / ' : '') + node.name : folder);
  };
  const roots = data.roots || {};
  for (const r of [roots.bookmark_bar, roots.other, roots.synced]) (r?.children || []).forEach(c => walk(c, ''));
  return store.addBookmarks(out);
}

module.exports = { store, SEARCH_ENGINES, syncNow, mergePayload, DEVICE, chromeProfiles, importChromeBookmarks, readJson, writeJson, debounce };
