// Shpak Browser — main process
// Owns the window, tabs (one WebContentsView per tab), internal pages, downloads and shortcuts.

const {
  app, BrowserWindow, WebContentsView, ipcMain, Menu, clipboard,
  session, dialog, shell, nativeTheme, Notification
} = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const updater = require('./updater');
const { store, SEARCH_ENGINES, syncNow, chromeProfiles, importChromeBookmarks, readJson, writeJson, debounce } = require('./store');

// ───────────────────────── config ─────────────────────────
const CONFIG = {
  toolbarHeight: 82,     // tabs row (38) + address row (44)
  compactStrip: 8,
  pageMargin: 8,
  pageRadius: 12
};
const THEMES = {
  dim:   { bg: '#1c1c1f', native: 'dark' },
  dark:  { bg: '#000000', native: 'dark' },
  light: { bg: '#efeff1', native: 'light' }
};
const theme = () => THEMES[store.settings.theme] ? store.settings.theme : 'dim';

const IS_MAC = process.platform === 'darwin';
const UI_DIR = path.join(__dirname, 'ui');
const PAGES_DIR = path.join(__dirname, 'pages');
const NEWTAB = 'shpak://newtab';
const SETTINGS = 'shpak://settings';
const PAGE_FILES = {
  newtab: path.join(PAGES_DIR, 'newtab.html'),
  settings: path.join(PAGES_DIR, 'settings.html'),
  error: path.join(PAGES_DIR, 'error.html')
};
const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0';

// Hide "Electron" from the UA — some sites refuse to work otherwise.
app.userAgentFallback = app.userAgentFallback
  .replace(/\sElectron\/\S+/, '')
  .replace(new RegExp(`\\s${app.getName()}\\/\\S+`), '');
const DEFAULT_UA = app.userAgentFallback;

// ───────────────────────── url helpers ─────────────────────────
function toUrl(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  if (/^shpak:/i.test(s)) return s.toLowerCase().replace(/^shpak:\/*/, 'shpak://');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(about|data|file|view-source):/i.test(s)) return s;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/.*)?$/i.test(s)) return 'http://' + s;
  if (!/\s/.test(s) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(s)) return 'https://' + s;
  return store.searchUrl().replace('%s', encodeURIComponent(s));
}
const pageOf = (u) => {
  if (typeof u !== 'string' || !u.startsWith('file://')) return null;
  for (const [k, f] of Object.entries(PAGE_FILES)) if (decodeURIComponent(u).replace(/\\/g, '/').includes(f.replace(/\\/g, '/').split('/').slice(-2).join('/'))) return k;
  return null;
};

// ───────────────────────── window + tabs ─────────────────────────
let win = null;
let paletteView = null;
const tabs = new Map();   // id -> tab
let order = [];
let activeId = null;
let nextId = 1;
let compact = false;
let toolbarRevealed = false;
let htmlFullscreen = false;
const closedStack = [];
const internalWcIds = new Set(); // webContents ids of settings pages (trusted IPC)

function sortOrder() {
  order = [...order.filter(id => tabs.get(id)?.pinned), ...order.filter(id => !tabs.get(id)?.pinned)];
}

function createTab(url = NEWTAB, opts = {}) {
  url = url || NEWTAB;
  // internal pages with privileges get their own preload, so they live in a dedicated view
  const internal = url.startsWith(SETTINGS);
  if (internal) {
    const existing = order.map(id => tabs.get(id)).find(t => t.internal);
    if (existing) {
      activate(existing.id);
      const hash = url.split('#')[1];
      if (hash) existing.wc.send('settings:section', hash);
      return existing;
    }
  }
  const id = nextId++;
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true,
      preload: path.join(__dirname, internal ? 'internal-preload.js' : 'page-preload.js'),
      nodeIntegrationInSubFrames: !internal // run the passkey fix inside iframes too (no Node is exposed)
    }
  });
  view.setBackgroundColor(THEMES[theme()].bg);
  if (view.setBorderRadius) view.setBorderRadius(CONFIG.pageRadius);
  if (internal) internalWcIds.add(view.webContents.id);

  const tab = {
    id, view, wc: view.webContents, internal,
    pinned: !!opts.pinned,
    title: opts.title || (internal ? 'Settings' : 'New Tab'),
    favicon: opts.favicon || null,
    url: url === NEWTAB ? '' : url,
    loading: false,
    pendingUrl: url,
    failedUrl: null,
    attached: false
  };
  tabs.set(id, tab);
  wireTab(tab);

  const idx = opts.index ?? (opts.afterActive && activeId ? order.indexOf(activeId) + 1 : order.length);
  order.splice(idx, 0, id);
  sortOrder();

  if (opts.activate !== false) activate(id);
  else if (opts.loadNow) loadPending(tab);
  pushState(); saveSession();
  return tab;
}

function loadInternal(tab, url) {
  const [base, hash] = url.split('#');
  if (base === SETTINGS) {
    tab.wc.loadFile(PAGE_FILES.settings, { query: { theme: theme() }, hash: hash || '' }).catch(() => {});
  } else {
    tab.wc.loadFile(PAGE_FILES.newtab, {
      query: {
        d: JSON.stringify({
          theme: theme(),
          clock: { style: store.settings.clockStyle, h24: store.settings.clock24, seconds: store.settings.clockSeconds, showDate: store.settings.showDate },
          background: store.settings.ntBackground,
          image: wallpaperUrl(),
          search: store.settings.ntSearch,
          searchUrl: store.searchUrl(),
          top: store.settings.showTopSites ? store.topSites() : [],
          bookmarks: store.settings.showBookmarksOnNewTab ? store.bookmarks.slice(0, 10).map(b => ({ url: b.url, title: b.title })) : []
        })
      }
    }).catch(() => {});
  }
}

function wallpaperUrl() {
  const f = store.settings.ntImage && path.join(app.getPath('userData'), store.settings.ntImage);
  return f && fs.existsSync(f) ? pathToFileURL(f).href + '?v=' + fs.statSync(f).mtimeMs : null;
}

function loadPending(tab) {
  if (!tab.pendingUrl) return;
  const u = tab.pendingUrl; tab.pendingUrl = null;
  load(tab, u);
}
function load(tab, url) {
  if (url.startsWith('shpak://')) loadInternal(tab, url);
  else tab.wc.loadURL(url).catch(() => {});
}

function wireTab(tab) {
  const wc = tab.wc;
  const upd = () => { pushState(); saveSession(); };

  wc.on('did-start-loading', () => { tab.loading = true; pushState(); });
  wc.on('did-stop-loading', () => { tab.loading = false; pushState(); });

  // Google blocks sign-in from "embedded" Chromium; presenting as Firefox on accounts.google.com usually helps.
  wc.on('did-start-navigation', (d) => {
    if (!d.isMainFrame) return;
    let host = ''; try { host = new URL(d.url).hostname; } catch {}
    const want = host === 'accounts.google.com' ? FIREFOX_UA : DEFAULT_UA;
    if (wc.getUserAgent() !== want) wc.setUserAgent(want);
  });

  wc.on('did-navigate', (_e, url) => {
    const page = pageOf(url);
    if (page === 'newtab') { tab.url = ''; tab.title = 'New Tab'; tab.favicon = null; }
    else if (page === 'settings') { tab.url = SETTINGS; tab.title = 'Settings'; tab.favicon = null; }
    else if (!page) { tab.url = url; tab.failedUrl = null; store.recordVisit(url, wc.getTitle()); }
    upd();
  });
  wc.on('did-navigate-in-page', (_e, url, isMain) => {
    if (isMain && !pageOf(url)) { tab.url = url; store.recordVisit(url, wc.getTitle()); upd(); }
  });
  wc.on('page-title-updated', (_e, title) => {
    if (pageOf(wc.getURL()) && !tab.failedUrl) return;
    tab.title = title; store.updateTitle(tab.url, title); upd();
  });
  wc.on('page-favicon-updated', (_e, favs) => { tab.favicon = favs[0] || null; upd(); });

  wc.on('did-fail-load', (_e, code, desc, validatedURL, isMain) => {
    if (!isMain || code === -3 || tab.internal) return;
    tab.failedUrl = validatedURL; tab.url = validatedURL; tab.title = 'Can’t open page';
    wc.loadFile(PAGE_FILES.error, { query: { url: validatedURL, desc, code: String(code), theme: theme() } }).catch(() => {});
    upd();
  });

  wc.setWindowOpenHandler(({ url, disposition }) => {
    createTab(url, { afterActive: true, activate: disposition !== 'background-tab', loadNow: true });
    return { action: 'deny' };
  });

  wc.on('will-navigate', (e, url) => {
    if (!tab.internal && url.startsWith('shpak://')) { e.preventDefault(); navigate(url); }
  });

  if (tab.internal) {
    // privileged page: never navigate away inside this view
    wc.on('will-navigate', (e, url) => {
      if (pageOf(url) === 'settings') return;
      e.preventDefault();
      createTab(url, { afterActive: true });
    });
    wc.on('destroyed', () => internalWcIds.delete(tab.wc.id));
  }

  wc.on('media-started-playing', () => { if (store.settings.islandMedia) { island.mediaTabId = tab.id; island.dismissed = false; pollMedia(); } });
  wc.on('media-paused', () => { if (island.mediaTabId === tab.id) pollMedia(); });
  wc.on('enter-html-full-screen', () => { htmlFullscreen = true; layout(); });
  wc.on('leave-html-full-screen', () => { htmlFullscreen = false; layout(); });
  wc.on('context-menu', (_e, p) => pageContextMenu(tab, p));
}

function attachView(tab) {
  if (tab.attached) return;
  win.contentView.addChildView(tab.view, 0); // page views stay under the island and palette
  tab.attached = true;
}
function detachView(tab) {
  if (!tab.attached) return;
  win.contentView.removeChildView(tab.view);
  tab.attached = false;
}

function activate(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  if (activeId && activeId !== id) { const prev = tabs.get(activeId); if (prev) detachView(prev); }
  activeId = id;
  attachView(tab);
  loadPending(tab);
  layout();
  if (!tab.url) focusAddress(); else focusPage(tab);
  pushState(); saveSession();
}

function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  closedStack.push({ url: tab.url || NEWTAB, pinned: tab.pinned });
  if (closedStack.length > 25) closedStack.shift();

  const idx = order.indexOf(id);
  order.splice(idx, 1);
  detachView(tab);
  tabs.delete(id);
  try { tab.wc.close(); } catch { /* already gone */ }

  if (order.length === 0) { activeId = null; createTab(NEWTAB); return; }
  if (activeId === id) { activeId = null; activate(order[Math.min(idx, order.length - 1)]); }
  pushState(); saveSession();
}

function reopenClosed() {
  const t = closedStack.pop();
  if (t) createTab(t.url, { pinned: t.pinned, afterActive: true });
}
function togglePin(id) {
  const tab = tabs.get(id); if (!tab) return;
  tab.pinned = !tab.pinned; sortOrder(); pushState(); saveSession();
}
function moveTab(id, newIndex) {
  const i = order.indexOf(id); if (i < 0) return;
  order.splice(i, 1);
  order.splice(Math.max(0, Math.min(newIndex, order.length)), 0, id);
  sortOrder(); pushState(); saveSession();
}

function navigate(input, inNewTab = false) {
  const url = toUrl(input);
  if (!url) return;
  const tab = active();
  // settings needs its own privileged view; a normal tab can't become it
  if (inNewTab || !tab || url.startsWith(SETTINGS) || (tab.internal && !url.startsWith(SETTINGS))) {
    const replaceEmpty = tab && !tab.url && !tab.internal && !inNewTab;
    createTab(url, { afterActive: true });
    if (replaceEmpty && tabs.has(tab.id) && tab.id !== activeId) closeTab(tab.id);
    return;
  }
  tab.pendingUrl = null; tab.failedUrl = null;
  tab.url = url === NEWTAB ? '' : url; pushState();
  load(tab, url);
  focusPage(tab);
}
function openSettings(section) { navigate(SETTINGS + (section ? '#' + section : '')); }

const active = () => tabs.get(activeId);

// ───────────────────────── layout ─────────────────────────
function toolbarVisibleHeight() {
  if (htmlFullscreen) return 0;
  if (compact && !toolbarRevealed) return CONFIG.compactStrip;
  return CONFIG.toolbarHeight;
}
function layout() {
  if (!win) return;
  const [w, h] = win.getContentSize();
  const tab = active();
  if (tab) {
    if (htmlFullscreen) {
      tab.view.setBounds({ x: 0, y: 0, width: w, height: h });
      if (tab.view.setBorderRadius) tab.view.setBorderRadius(0);
    } else {
      const m = CONFIG.pageMargin;
      const top = toolbarVisibleHeight();
      tab.view.setBounds({ x: m, y: top, width: Math.max(0, w - 2 * m), height: Math.max(0, h - top - m) });
      if (tab.view.setBorderRadius) tab.view.setBorderRadius(CONFIG.pageRadius);
    }
  }
  if (paletteView) paletteView.setBounds({ x: 0, y: 0, width: w, height: h });
  islandLayout();
  if (IS_MAC && win.setWindowButtonVisibility) win.setWindowButtonVisibility(toolbarVisibleHeight() === CONFIG.toolbarHeight);
}

// ───────────────────────── state → UI ─────────────────────────
function serialize() {
  const a = active();
  return {
    activeId, compact, revealed: toolbarRevealed, theme: theme(),
    maximized: !!win && !win.isDestroyed() && win.isMaximized(),
    bookmarked: !!a && store.isBookmarked(a.url),
    downloading: store.downloads.some(d => d.state === 'progressing'),
    hasDownloads: store.downloads.length > 0,
    tabs: order.map(id => {
      const t = tabs.get(id);
      const wc = t.wc;
      return {
        id, pinned: t.pinned, title: t.title, favicon: t.favicon, loading: t.loading, internal: t.internal,
        url: t.failedUrl || t.url || (t.pendingUrl && t.pendingUrl !== NEWTAB ? t.pendingUrl : ''),
        secure: !t.failedUrl && /^https:/.test(t.url),
        canBack: !wc.isDestroyed() && wc.navigationHistory.canGoBack(),
        canForward: !wc.isDestroyed() && wc.navigationHistory.canGoForward()
      };
    })
  };
}
function pushState() {
  if (win && !win.isDestroyed()) win.webContents.send('state', serialize());
}
function focusAddress(selectAll = true) {
  if (compact) setRevealed(true);
  win.webContents.focus();
  win.webContents.send('focus-address', selectAll);
}
function focusPage(tab) {
  win.webContents.send('blur-address');
  tab.wc.focus();
}
function setRevealed(v) {
  if (toolbarRevealed === v) return;
  toolbarRevealed = v; layout(); pushState();
}

function applyTheme() {
  const t = THEMES[theme()];
  nativeTheme.themeSource = t.native;
  if (!win) return;
  win.setBackgroundColor(t.bg);
  for (const tab of tabs.values()) {
    tab.view.setBackgroundColor(t.bg);
    const page = pageOf(tab.wc.getURL());
    if (page === 'newtab') loadInternal(tab, NEWTAB);
    if (page === 'settings') tab.wc.send('settings:theme', theme());
  }
  pushState();
}

// ───────────────────────── session ─────────────────────────
function sessionData() {
  return {
    compact,
    active: order.indexOf(activeId),
    tabs: order.map(id => {
      const t = tabs.get(id);
      return { url: t.url || t.pendingUrl || NEWTAB, pinned: t.pinned, title: t.title, favicon: t.favicon };
    }),
    bounds: win && !win.isDestroyed() ? win.getNormalBounds() : undefined,
    maximized: win && !win.isDestroyed() ? win.isMaximized() : false
  };
}
const saveSession = debounce(() => { if (tabs.size) writeJson('session.json', sessionData()); }, 800);

function restoreSession(saved) {
  compact = !!saved?.compact;
  let list = saved?.tabs?.length ? saved.tabs : [];
  if (store.settings.startup === 'newtab') list = list.filter(t => t.pinned);
  list = list.map(t => ({ ...t, url: t.url === 'shpak:newtab' ? NEWTAB : t.url })); // v0.1 sessions
  list.forEach(t => createTab(t.url || NEWTAB, { activate: false, pinned: t.pinned, title: t.title, favicon: t.favicon }));
  if (store.settings.startup === 'newtab' || !order.length) createTab(NEWTAB, { activate: false });
  const i = store.settings.startup === 'newtab' ? order.length - 1 : Math.max(0, Math.min(saved?.active ?? 0, order.length - 1));
  activate(order[i]);
}

// ───────────────────────── palette overlay ─────────────────────────
function openPalette() {
  if (!paletteView) {
    paletteView = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true }
    });
    paletteView.setBackgroundColor('#00000000');
    lockUi(paletteView.webContents);
    paletteView.webContents.loadFile(path.join(UI_DIR, 'palette.html'));
    paletteView.webContents.once('did-finish-load', () => paletteView?.webContents.send('palette:open', theme()));
  } else {
    paletteView.webContents.send('palette:open', theme());
  }
  win.contentView.addChildView(paletteView);
  layout();
  paletteView.webContents.focus();
  sendPaletteBackdrop();
}
// The palette lives in its own view, so CSS can't see the page behind it.
// Snapshot the page and hand it over — the glass panel then blurs the real content.
async function sendPaletteBackdrop() {
  const t = active();
  if (!t || !paletteView || htmlFullscreen) return;
  try {
    const b = t.view.getBounds();
    let img = await t.wc.capturePage();
    if (img.isEmpty()) return;
    const sz = img.getSize();
    if (sz.width > 1400) img = img.resize({ width: Math.round(sz.width / 2), quality: 'good' });
    paletteView?.webContents.send('palette:backdrop', { src: 'data:image/jpeg;base64,' + img.toJPEG(78).toString('base64'), rect: b, radius: CONFIG.pageRadius });
  } catch { /* page may be gone */ }
}
function closePalette() {
  if (!paletteView) return;
  win.contentView.removeChildView(paletteView);
  const t = active();
  if (t) focusPage(t);
}
const paletteOpen = () => paletteView && win.contentView.children.includes(paletteView);

function paletteQuery(q) {
  q = String(q || '').trim().toLowerCase();
  const items = [];
  const match = (s) => !q || (s || '').toLowerCase().includes(q);

  if (q) {
    const url = toUrl(q);
    const isSearch = url.startsWith(store.searchUrl().split('%s')[0]);
    items.push({ kind: 'go', label: isSearch ? `Search “${q}”` : `Open ${url}`, value: q });
  }
  for (const id of order) {
    const t = tabs.get(id);
    if (match(t.title) || match(t.url)) items.push({ kind: 'tab', id, label: t.title, sub: t.url, favicon: t.favicon, active: id === activeId });
  }
  const cmds = [
    ['new-tab', 'New tab', 'Ctrl+T'], ['reopen', 'Reopen closed tab', 'Ctrl+Shift+T'],
    ['settings', 'Settings', 'Ctrl+,'], ['bookmarks', 'Bookmarks', 'Ctrl+Shift+O'], ['downloads', 'Downloads', 'Ctrl+J'],
    ['bookmark', active() && store.isBookmarked(active().url) ? 'Remove bookmark' : 'Bookmark this page', 'Ctrl+D'],
    ['toggle-compact', compact ? 'Show toolbar (exit compact mode)' : 'Compact mode', 'Ctrl+Shift+B'],
    ['pin', active()?.pinned ? 'Unpin current tab' : 'Pin current tab', 'Ctrl+Shift+P'],
    ['theme-dim', 'Theme: Graphite', ''], ['theme-dark', 'Theme: Black', ''], ['theme-light', 'Theme: Light', ''],
    ['sync', 'Sync now', ''], ['update-check', 'Check for updates', ''], ['devtools', 'Developer tools for page', 'F12']
  ];
  for (const [cmd, label, key] of cmds) if (match(label) || (q && cmd.includes(q))) items.push({ kind: 'cmd', cmd, label, sub: key });
  const tm = q.match(/^(?:timer|таймер|t)\s*(\d{1,3})?\s*(?:m|min|хв)?$/);
  if (tm) {
    if (tm[1]) items.unshift({ kind: 'cmd', cmd: 'timer-start', arg: Number(tm[1]), label: `Start a ${tm[1]}-minute timer`, sub: 'Dynamic Island' });
    else [5, 15, 25, 50].forEach(n => items.push({ kind: 'cmd', cmd: 'timer-start', arg: n, label: `Timer · ${n} min`, sub: 'Dynamic Island' }));
  } else if (match('timer')) items.push({ kind: 'cmd', cmd: 'timer-start', arg: 25, label: 'Timer · 25 min (type “timer 10” for others)', sub: 'Dynamic Island' });
  if (island.timer && (match('timer') || match('cancel'))) items.push({ kind: 'cmd', cmd: 'timer-cancel', label: 'Cancel timer', sub: 'Dynamic Island' });

  if (q) {
    store.bookmarks.filter(b => match(b.title) || match(b.url)).slice(0, 8)
      .forEach(b => items.push({ kind: 'bookmark', label: b.title, sub: b.url, value: b.url }));
    for (const d of store.otherDevices || []) for (const t of d.tabs) {
      if (match(t.title) || match(t.url)) items.push({ kind: 'remote', label: t.title || t.url, sub: `${d.name} · ${t.url}`, value: t.url });
    }
    const seen = new Set(items.map(i => i.sub));
    store.history.filter(h => (match(h.title) || match(h.url)) && !seen.has(h.url))
      .sort((a, b) => (b.count * 2 + b.last / 1e11) - (a.count * 2 + a.last / 1e11))
      .slice(0, 10)
      .forEach(h => items.push({ kind: 'history', label: h.title, sub: h.url, value: h.url }));
  }
  return items.slice(0, 40);
}
function paletteChoose(item, alt) {
  closePalette();
  if (!item) return;
  if (item.kind === 'tab') activate(item.id);
  else if (['go', 'history', 'bookmark', 'remote'].includes(item.kind)) navigate(item.value, !!alt);
  else if (item.kind === 'cmd') runCommand(item.cmd, item.arg);
}

// ───────────────────────── commands & shortcuts ─────────────────────────
function runCommand(cmd, ...args) {
  const t = active();
  switch (cmd) {
    case 'new-tab': createTab(NEWTAB); break;
    case 'close-tab': closeTab(args[0] ?? activeId); break;
    case 'reopen': reopenClosed(); break;
    case 'sync': syncNow().then(r => islandToast('sync', r.ok ? 'Synced' : 'Sync failed')); break;
    case 'activate': activate(args[0]); break;
    case 'navigate': navigate(args[0], args[1]); break;
    case 'back': t?.wc.navigationHistory.canGoBack() && t.wc.navigationHistory.goBack(); break;
    case 'forward': t?.wc.navigationHistory.canGoForward() && t.wc.navigationHistory.goForward(); break;
    case 'reload': if (t) { if (t.failedUrl) t.wc.loadURL(t.failedUrl); else t.wc.reload(); } break;
    case 'hard-reload': t?.wc.reloadIgnoringCache(); break;
    case 'stop': t?.wc.stop(); break;
    case 'pin': {
      const pt = tabs.get(args[0] ?? activeId); togglePin(args[0] ?? activeId);
      if (pt) islandToast('pin', pt.pinned ? 'Tab pinned' : 'Tab unpinned'); break;
    }
    case 'bookmark': if (t && /^https?:/.test(t.url)) { const on = store.toggleBookmark(t.url, t.title); pushState(); islandToast(on ? 'star' : 'star-off', on ? 'Added to bookmarks' : 'Bookmark removed'); } break;
    case 'move-tab': moveTab(args[0], args[1]); break;
    case 'tab-menu': tabContextMenu(args[0]); break;
    case 'app-menu': appMenu(args[0], args[1]); break;
    case 'focus-address': focusAddress(); break;
    case 'palette': paletteOpen() ? closePalette() : openPalette(); break;
    case 'settings': openSettings(); break;
    case 'bookmarks': openSettings('bookmarks'); break;
    case 'downloads': openSettings('downloads'); break;
    case 'theme-dim': case 'theme-dark': case 'theme-light': store.setSetting('theme', cmd.slice(6)); break;
    case 'toggle-compact': compact = !compact; toolbarRevealed = false; layout(); pushState(); saveSession(); break;
    case 'reveal': setRevealed(!!args[0]); break;
    case 'next-tab': case 'prev-tab': {
      const i = order.indexOf(activeId), d = cmd === 'next-tab' ? 1 : -1;
      activate(order[(i + d + order.length) % order.length]); break;
    }
    case 'nth-tab': { const n = args[0]; activate(n === 9 ? order[order.length - 1] : order[n - 1]); break; }
    case 'zoom-in': if (t) { t.wc.setZoomLevel(Math.min(t.wc.getZoomLevel() + 0.5, 5)); zoomToast(t); } break;
    case 'zoom-out': if (t) { t.wc.setZoomLevel(Math.max(t.wc.getZoomLevel() - 0.5, -5)); zoomToast(t); } break;
    case 'zoom-reset': if (t) { t.wc.setZoomLevel(0); zoomToast(t); } break;
    // Dynamic Island
    case 'island-size': islandSize = { w: Math.round(args[0]) || 0, h: Math.round(args[1]) || 0 }; islandLayout(); break;
    case 'media-toggle': case 'media-next': case 'media-prev': case 'media-seek': mediaControl(cmd.slice(6), args[0]); break;
    case 'media-focus': if (tabs.has(island.mediaTabId)) activate(island.mediaTabId); break;
    case 'media-dismiss': island.dismissed = true; island.media = null; pushIsland(); break;
    case 'timer-start': timerStart(Number(args[0]) || 25); break;
    case 'timer-pause': timerPause(); break;
    case 'timer-add': timerAdd(Number(args[0]) || 1); break;
    case 'timer-cancel': timerCancel(); break;
    case 'update-check': updater.check().then(u => {
      if (u.status === 'none') islandToast('sync', `You’re up to date · ${app.getVersion()}`);
      else if (u.status === 'error') islandToast('bell', 'Update check failed');
    }); break;
    case 'update-install': if (updater.install()) app.quit(); break;
    case 'perm-answer': answerPermission(Number(args[0]), args[1] === true || args[1] === 'true'); break;
    case 'open-file': if (store.downloads.some(d => d.path === args[0])) shell.openPath(args[0]); break;
    case 'devtools': t?.wc.toggleDevTools(); break;
    case 'win-min': win.minimize(); break;
    case 'win-max': win.isMaximized() ? win.unmaximize() : win.maximize(); break;
    case 'win-close': win.close(); break;
  }
}

const CODE_KEYS = {
  Comma: ',', Period: '.', Slash: '/', BracketLeft: '[', BracketRight: ']', Equal: '=', Minus: '-',
  NumpadAdd: '+', NumpadSubtract: '-', Semicolon: ';', Quote: "'", Backquote: '`', Backslash: '\\'
};
function keyOf(input) {
  const c = input.code || '';
  if (/^Key[A-Z]$/.test(c)) return c.slice(3).toLowerCase();
  if (/^Digit\d$/.test(c)) return c.slice(5);
  if (/^Numpad\d$/.test(c)) return c.slice(6);
  if (CODE_KEYS[c]) return CODE_KEYS[c];
  return String(input.key || '').toLowerCase();
}

function handleShortcut(input) {
  if (input.type !== 'keyDown') return false;
  const mod = IS_MAC ? input.meta : input.control;
  // Use the physical key so shortcuts work on any keyboard layout (Ukrainian «е» is still T).
  const k = keyOf(input);
  const S = input.shift;
  const map = [
    [mod && !S && k === 't', () => runCommand('new-tab')],
    [mod && S && k === 't', () => runCommand('reopen')],
    [mod && k === 'w', () => runCommand('close-tab')],
    [mod && k === 'l', () => runCommand('focus-address')],
    [input.alt && !mod && k === 'd', () => runCommand('focus-address')],
    [(mod && !S && k === 'r') || (k === 'f5' && !input.control), () => runCommand('reload')],
    [(mod && S && k === 'r') || (k === 'f5' && input.control), () => runCommand('hard-reload')],
    [mod && k === 'k', () => runCommand('palette')],
    [mod && !S && k === 'd', () => runCommand('bookmark')],
    [mod && S && k === 'p', () => runCommand('pin')],
    [mod && S && k === 'b', () => runCommand('toggle-compact')],
    [mod && S && k === 'o', () => runCommand('bookmarks')],
    [mod && !S && k === 'j', () => runCommand('downloads')],
    [mod && k === ',', () => runCommand('settings')],
    [input.control && k === 'tab', () => runCommand(S ? 'prev-tab' : 'next-tab')],
    [mod && input.alt && k === 'arrowright', () => runCommand('next-tab')],
    [mod && input.alt && k === 'arrowleft', () => runCommand('prev-tab')],
    [(input.alt && !mod && k === 'arrowleft') || (mod && k === '['), () => runCommand('back')],
    [(input.alt && !mod && k === 'arrowright') || (mod && k === ']'), () => runCommand('forward')],
    [mod && (k === '=' || k === '+'), () => runCommand('zoom-in')],
    [mod && k === '-', () => runCommand('zoom-out')],
    [mod && k === '0', () => runCommand('zoom-reset')],
    [k === 'f12' || (mod && S && k === 'i'), () => runCommand('devtools')],
    [mod && /^[1-9]$/.test(k), () => runCommand('nth-tab', Number(k))]
  ];
  for (const [cond, fn] of map) if (cond) { fn(); return true; }
  return false;
}

// ───────────────────────── menus ─────────────────────────
function appMenu(x, y) {
  const t = active();
  const bms = store.bookmarks.slice(0, 15).map(b => ({ label: (b.title || b.url).slice(0, 60), click: () => navigate(b.url, !!t?.url) }));
  Menu.buildFromTemplate([
    { label: 'New tab', accelerator: 'CmdOrCtrl+T', click: () => runCommand('new-tab') },
    { label: 'Reopen closed tab', accelerator: 'CmdOrCtrl+Shift+T', enabled: closedStack.length > 0, click: reopenClosed },
    { type: 'separator' },
    { label: 'Bookmarks', submenu: [
      { label: t && store.isBookmarked(t.url) ? 'Remove bookmark' : 'Bookmark this page', accelerator: 'CmdOrCtrl+D', enabled: !!t && /^https?:/.test(t.url), click: () => runCommand('bookmark') },
      { label: 'Manage bookmarks', accelerator: 'CmdOrCtrl+Shift+O', click: () => runCommand('bookmarks') },
      ...(bms.length ? [{ type: 'separator' }, ...bms] : [])
    ] },
    { label: 'Downloads', accelerator: 'CmdOrCtrl+J', click: () => runCommand('downloads') },
    { type: 'separator' },
    { label: 'Theme', submenu: [['dim', 'Graphite'], ['dark', 'Black'], ['light', 'Light']].map(([id, label]) => ({
      label, type: 'radio', checked: theme() === id, click: () => store.setSetting('theme', id)
    })) },
    { label: 'Compact mode', type: 'checkbox', checked: compact, accelerator: 'CmdOrCtrl+Shift+B', click: () => runCommand('toggle-compact') },
    { label: 'Zoom', submenu: [
      { label: 'Zoom in', accelerator: 'CmdOrCtrl+=', click: () => runCommand('zoom-in') },
      { label: 'Zoom out', accelerator: 'CmdOrCtrl+-', click: () => runCommand('zoom-out') },
      { label: 'Reset', accelerator: 'CmdOrCtrl+0', click: () => runCommand('zoom-reset') }
    ] },
    { label: 'Developer tools', accelerator: 'F12', click: () => runCommand('devtools') },
    { type: 'separator' },
    { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => runCommand('settings') }
  ]).popup({ window: win, x: Math.round(x ?? 0), y: Math.round(y ?? 0) });
}

function tabContextMenu(id) {
  const t = tabs.get(id); if (!t) return;
  Menu.buildFromTemplate([
    { label: 'New tab', click: () => createTab(NEWTAB) },
    { type: 'separator' },
    { label: t.pinned ? 'Unpin tab' : 'Pin tab', click: () => togglePin(id) },
    { label: 'Duplicate', click: () => createTab(t.url || NEWTAB, { afterActive: true }) },
    { label: 'Reload', click: () => t.wc.reload() },
    { label: 'Bookmark', enabled: /^https?:/.test(t.url), click: () => { store.toggleBookmark(t.url, t.title); pushState(); } },
    { label: 'Copy link', enabled: !!t.url, click: () => { clipboard.writeText(t.url); islandToast('link', 'Link copied'); } },
    { type: 'separator' },
    { label: 'Close tab', click: () => closeTab(id) },
    { label: 'Close other tabs', click: () => order.filter(x => x !== id && !tabs.get(x).pinned).forEach(closeTab) }
  ]).popup({ window: win });
}

function pageContextMenu(tab, p) {
  const wc = tab.wc;
  const items = [];
  if (p.linkURL) {
    items.push(
      { label: 'Open link in new tab', click: () => createTab(p.linkURL, { afterActive: true, activate: false, loadNow: true }) },
      { label: 'Copy link', click: () => clipboard.writeText(p.linkURL) },
      { label: 'Save link as…', click: () => wc.downloadURL(p.linkURL) },
      { type: 'separator' });
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push(
      { label: 'Open image in new tab', click: () => createTab(p.srcURL, { afterActive: true }) },
      { label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) },
      { label: 'Save image as…', click: () => wc.downloadURL(p.srcURL) },
      { type: 'separator' });
  }
  if (p.isEditable) {
    if (p.misspelledWord && p.dictionarySuggestions.length) {
      p.dictionarySuggestions.slice(0, 4).forEach(s => items.push({ label: s, click: () => wc.replaceMisspelling(s) }));
      items.push({ type: 'separator' });
    }
    items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
  } else if (p.selectionText) {
    const sel = p.selectionText.trim().slice(0, 60);
    items.push({ role: 'copy' }, { label: `Search “${sel}${p.selectionText.length > 60 ? '…' : ''}”`, click: () => createTab(toUrl(p.selectionText), { afterActive: true }) });
  } else {
    items.push(
      { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', click: () => wc.reload() },
      { label: store.isBookmarked(tab.url) ? 'Remove bookmark' : 'Bookmark this page', enabled: /^https?:/.test(tab.url), click: () => { store.toggleBookmark(tab.url, tab.title); pushState(); } });
  }
  items.push({ type: 'separator' }, { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) });
  Menu.buildFromTemplate(items).popup({ window: win });
}

// ───────────────────────── downloads ─────────────────────────
function uniquePath(dir, name) {
  const ext = path.extname(name), base = path.basename(name, ext);
  let p = path.join(dir, name), i = 1;
  while (fs.existsSync(p)) p = path.join(dir, `${base} (${i++})${ext}`);
  return p;
}
function setupDownloads(ses) {
  ses.on('will-download', (_e, item) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (!store.settings.askDownload) {
      try { fs.mkdirSync(store.downloadsDir(), { recursive: true }); } catch {}
      item.setSavePath(uniquePath(store.downloadsDir(), item.getFilename()));
    }
    const snap = (state) => ({
      id, url: item.getURL(), filename: path.basename(item.getSavePath() || item.getFilename()),
      path: item.getSavePath(), state, received: item.getReceivedBytes(), total: item.getTotalBytes(), started: Date.now()
    });
    store.upsertDownload(snap('progressing'));
    let last = 0;
    item.on('updated', (_ev, state) => {
      const now = Date.now(); if (now - last < 400) return; last = now;
      store.upsertDownload({ ...snap(state === 'interrupted' ? 'interrupted' : 'progressing'), started: undefined });
    });
    item.once('done', (_ev, state) => {
      if (state === 'completed') islandToast('download', 'Downloaded · ' + path.basename(item.getSavePath()), { file: item.getSavePath() });
      store.upsertDownload({ ...snap(state), started: undefined });
      if (state === 'completed' && win) win.flashFrame(!win.isFocused());
    });
    pushState();
  });
}

// ───────────────────────── permissions ─────────────────────────
function setupPermissions(ses) {
  const alwaysAllow = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
  const ask = new Set(['media', 'geolocation', 'notifications', 'midi', 'clipboard-read', 'display-capture']);

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (alwaysAllow.has(permission)) return callback(true);
    if (!ask.has(permission) || !win) return callback(false);
    let origin = '';
    try { origin = new URL(details.requestingUrl).origin; } catch { return callback(false); }
    const kind = permission === 'media'
      ? ((details.mediaTypes || []).includes('video') ? ((details.mediaTypes || []).includes('audio') ? 'camera-mic' : 'camera') : 'mic')
      : permission;
    const key = `${origin}|${kind}`;
    const saved = store.settings.sitePermissions?.[key];
    if (typeof saved === 'boolean') return callback(saved);
    askPermission(wc, origin, kind, key, callback);
  });

  // Google sign-in: also send the Firefox UA in headers for accounts.google.com
  ses.webRequest.onBeforeSendHeaders({ urls: ['https://accounts.google.com/*'] }, (details, cb) => {
    details.requestHeaders['User-Agent'] = FIREFOX_UA;
    delete details.requestHeaders['sec-ch-ua']; delete details.requestHeaders['sec-ch-ua-full-version-list'];
    cb({ requestHeaders: details.requestHeaders });
  });
}

// ───────────────────────── settings page IPC ─────────────────────────
function settingsSnapshot() {
  return {
    settings: store.settings,
    engines: Object.fromEntries(Object.entries(SEARCH_ENGINES).map(([k, v]) => [k, v.name])),
    bookmarks: store.bookmarks,
    downloads: store.downloads.slice(0, 100),
    downloadsDir: store.downloadsDir(),
    profiles: chromeProfiles().map(p => ({ id: p.id, label: p.label })),
    historyCount: store.history.length,
    update: updater.getState(),
    versions: { app: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }
  };
}
function trusted(e) { return internalWcIds.has(e.sender.id); }
function broadcastSettings() {
  for (const t of tabs.values()) if (t.internal && !t.wc.isDestroyed()) t.wc.send('settings:update', settingsSnapshot());
}
const broadcastSoon = debounce(broadcastSettings, 150);

const H = (name, fn) => ipcMain.handle(name, async (e, ...a) => (trusted(e) ? fn(...a) : null));
H('settings:get', () => settingsSnapshot());
H('settings:set', (k, v) => { store.setSetting(k, v); return true; });
H('bookmark:remove', (url) => { store.removeBookmark(url); return true; });
H('bookmark:open', (url) => { navigate(url, true); return true; });
H('history:clear', () => { store.clearHistory(); broadcastSoon(); return true; });
H('privacy:clear-cookies', async () => { await session.defaultSession.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'] }); return true; });
H('privacy:clear-cache', async () => { await session.defaultSession.clearCache(); return true; });
H('downloads:open', (p) => { if (store.downloads.some(d => d.path === p)) shell.openPath(p); return true; });
H('downloads:show', (p) => { if (store.downloads.some(d => d.path === p)) shell.showItemInFolder(p); return true; });
H('downloads:clear', () => { store.clearDownloads(); return true; });
H('downloads:choose-dir', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: store.downloadsDir() });
  if (!r.canceled && r.filePaths[0]) store.setSetting('downloadsDir', r.filePaths[0]);
  return true;
});
H('sync:choose-folder', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a folder for sync (e.g. inside OneDrive / Google Drive)',
    properties: ['openDirectory', 'createDirectory']
  });
  if (r.canceled || !r.filePaths[0]) return null;
  store.setSetting('syncFolder', r.filePaths[0]);
  return syncNow();
});
H('sync:now', () => syncNow());
H('sync:disable', () => { store.setSetting('syncFolder', null); return true; });
H('import:chrome', (id) => {
  const p = chromeProfiles().find(x => x.id === id);
  if (!p) return { ok: false, error: 'Profile not found' };
  try { return { ok: true, added: importChromeBookmarks(p.file) }; } catch (e) { return { ok: false, error: e.message }; }
});
H('import:file', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Chrome “Bookmarks” file', properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  try { return { ok: true, added: importChromeBookmarks(r.filePaths[0]) }; } catch (e) { return { ok: false, error: 'Not a Chrome Bookmarks file' }; }
});
H('newtab:choose-image', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose a wallpaper', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const ext = path.extname(r.filePaths[0]).toLowerCase();
  const name = 'wallpaper' + ext;
  for (const f of fs.readdirSync(app.getPath('userData'))) if (/^wallpaper\./.test(f)) try { fs.unlinkSync(path.join(app.getPath('userData'), f)); } catch {}
  fs.copyFileSync(r.filePaths[0], path.join(app.getPath('userData'), name));
  store.settings.ntImage = name;
  store.setSetting('ntBackground', 'image');
  return true;
});
H('perm:reset', (key) => {
  const sp = { ...(store.settings.sitePermissions || {}) };
  if (key) delete sp[key]; else for (const k of Object.keys(sp)) delete sp[k];
  store.setSetting('sitePermissions', sp); return true;
});
H('newtab:wallpaper-url', () => wallpaperUrl());
H('update:check', () => updater.check());
H('update:install', () => { if (updater.install()) setTimeout(() => app.quit(), 100); return true; });
let lastUpdateToast = null;
updater.onChange((u) => {
  broadcastSoon();
  if (u.status === 'ready' && lastUpdateToast !== u.version) {
    lastUpdateToast = u.version;
    island.toast = null;
    islandToast('download', `Update ${u.version} ready · click to restart`, { action: 'update-install' });
  }
});
H('open-external', (url) => { if (/^https:\/\//.test(url)) navigate(url, true); return true; });

store.onChange((what) => {
  if (what === 'settings') { applyTheme(); pushIsland(); }
  if (what === 'downloads') pushIsland();
  if (what === 'bookmarks' || what === 'downloads') pushState();
  broadcastSoon();
});


// ───────────────────────── Dynamic Island ─────────────────────────
// A transparent view at the top-centre of the page. Its renderer tells us how big it
// currently is (island-size) so it never blocks clicks outside the pill.
let islandView = null;
let islandSize = { w: 0, h: 0 };
const island = { media: null, mediaTabId: null, dismissed: false, toast: null, timer: null, timerHandle: null, prompts: [] };

function createIsland() {
  islandView = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true }
  });
  islandView.setBackgroundColor('#00000000');
  lockUi(islandView.webContents);
  islandView.webContents.loadFile(path.join(UI_DIR, 'island.html'));
  islandView.webContents.on('did-finish-load', pushIsland);
  win.contentView.addChildView(islandView);
  islandLayout();
}
function islandLayout() {
  if (!islandView || !win) return;
  const show = (store.settings.islandEnabled || island.prompts.length > 0) && !htmlFullscreen && islandSize.w > 0;
  islandView.setVisible(show);
  if (!show) return;
  const [w] = win.getContentSize();
  islandView.setBounds({ x: Math.round(w / 2 - islandSize.w / 2), y: toolbarVisibleHeight(), width: islandSize.w, height: islandSize.h });
}
function pushIsland() {
  if (!islandView || islandView.webContents.isDestroyed()) return;
  const dl = store.settings.islandDownloads ? store.downloads.find(d => d.state === 'progressing') : null;
  islandView.webContents.send('island:state', {
    enabled: store.settings.islandEnabled,
    media: store.settings.islandMedia && !island.dismissed ? island.media : null,
    download: dl ? { filename: dl.filename, received: dl.received, total: dl.total } : null,
    toast: store.settings.islandToasts ? island.toast : null,
    prompt: island.prompts[0] ? (({ id, host, icon, text }) => ({ id, host, icon, text, more: island.prompts.length - 1 }))(island.prompts[0]) : null,
    timer: island.timer ? { end: island.timer.end, duration: island.timer.duration, left: island.timer.left } : null
  });
}

// ── permission prompts (shown in the island instead of a system dialog)
const PERM_TEXT = {
  geolocation: ['pin', 'wants to know your location'],
  notifications: ['bell', 'wants to show notifications'],
  camera: ['camera', 'wants to use your camera'],
  mic: ['mic', 'wants to use your microphone'],
  'camera-mic': ['camera', 'wants to use your camera and microphone'],
  'clipboard-read': ['clipboard', 'wants to see text you copied'],
  midi: ['midi', 'wants to use your MIDI devices'],
  'display-capture': ['screen', 'wants to share your screen']
};
let promptSeq = 0;
function askPermission(wc, origin, kind, key, callback) {
  const pending = island.prompts.find(p => p.key === key && p.wcId === wc.id);
  if (pending) { pending.callbacks.push(callback); return; }
  const [icon, text] = PERM_TEXT[kind] || ['bell', `wants to use: ${kind}`];
  const p = { id: ++promptSeq, key, origin, host: origin.replace(/^https?:\/\//, '').replace(/^www\./, ''), icon, text, wcId: wc.id, callbacks: [callback] };
  island.prompts.push(p);
  // a page that goes away (closed / navigated) gets an automatic "no"
  const cancel = () => answerPermission(p.id, false, { remember: false });
  const onNav = (d) => { if (d.isMainFrame && !d.isSameDocument) cancel(); };
  wc.once('destroyed', cancel);
  wc.on('did-start-navigation', onNav);
  p.cleanup = () => { if (!wc.isDestroyed()) { wc.off('did-start-navigation', onNav); wc.off('destroyed', cancel); } };
  const t = [...tabs.values()].find(x => x.wc === wc);
  if (t && t.id !== activeId) islandToast('bell', `${p.host} is asking for permission`);
  pushIsland();
}
function answerPermission(id, allow, { remember = true } = {}) {
  const i = island.prompts.findIndex(p => p.id === id);
  if (i < 0) return;
  const [p] = island.prompts.splice(i, 1);
  p.cleanup?.();
  if (remember) {
    store.settings.sitePermissions = { ...(store.settings.sitePermissions || {}), [p.key]: !!allow };
    store.saveSettings(); broadcastSoon();
  }
  for (const cb of p.callbacks) try { cb(!!allow); } catch {}
  pushIsland();
}

let toastTimer = null;
function islandToast(icon, text, extra = {}) {
  island.toast = { id: Date.now(), icon, text, ...extra };
  pushIsland();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { island.toast = null; pushIsland(); }, 2400);
}
function zoomToast(t) { islandToast('zoom', `Zoom ${Math.round(Math.pow(1.2, t.wc.getZoomLevel()) * 100)}%`); }

// ── media: read Media Session + <video>/<audio> state from the playing tab (isolated world, page can't interfere)
const MEDIA_WORLD = 1001;
const MEDIA_READ = `(() => {
  const ms = navigator.mediaSession, md = ms && ms.metadata;
  const els = [...document.querySelectorAll('video, audio')].filter(e => e.duration > 0 || !e.paused);
  const el = els.find(e => !e.paused) || els.sort((a, b) => (b.duration || 0) - (a.duration || 0))[0];
  const art = md && md.artwork && md.artwork.length ? md.artwork[md.artwork.length - 1].src : null;
  if (!md && !el) return null;
  return {
    title: (md && md.title) || document.title, artist: (md && md.artist) || '', album: (md && md.album) || '', art,
    paused: el ? el.paused : (ms && ms.playbackState === 'paused'),
    time: el ? el.currentTime : 0, duration: el && isFinite(el.duration) ? el.duration : 0
  };
})()`;
const MEDIA_ACT = (action, arg) => `(() => {
  const q = (s) => s.map(x => document.querySelector(x)).find(Boolean);
  const els = [...document.querySelectorAll('video, audio')].filter(e => e.duration > 0 || !e.paused);
  const el = els.find(e => !e.paused) || els.sort((a, b) => (b.duration || 0) - (a.duration || 0))[0];
  const a = ${JSON.stringify(action)}, arg = ${JSON.stringify(arg ?? null)};
  if (a === 'toggle') {
    const b = q(['[data-testid="control-button-playpause"]', 'ytmusic-player-bar #play-pause-button', '.playControl']);
    if (b) return b.click();
    if (el) return el.paused ? el.play() : el.pause();
  }
  if (a === 'next') {
    const b = q(['[data-testid="control-button-skip-forward"]', 'ytmusic-player-bar .next-button', '.ytp-next-button', '.skipControl__next']);
    if (b) return b.click();
    if (el) el.currentTime = Math.min(el.duration || 1e9, el.currentTime + 10);
  }
  if (a === 'prev') {
    const b = q(['[data-testid="control-button-skip-back"]', 'ytmusic-player-bar .previous-button', '.ytp-prev-button', '.skipControl__previous']);
    if (b && getComputedStyle(b).display !== 'none') return b.click();
    if (el) el.currentTime = el.currentTime > 5 ? 0 : Math.max(0, el.currentTime - 10);
  }
  if (a === 'seek' && el && isFinite(arg)) el.currentTime = arg;
})()`;

let mediaPolling = null;
async function pollMedia() {
  const t = tabs.get(island.mediaTabId);
  if (!t || t.wc.isDestroyed()) { island.mediaTabId = null; island.media = null; stopMediaPoll(); pushIsland(); return; }
  try {
    const [r] = await Promise.all([t.wc.executeJavaScriptInIsolatedWorld(MEDIA_WORLD, [{ code: MEDIA_READ }])]);
    if (!r) { island.media = null; }
    else {
      let site = ''; try { site = new URL(t.url).hostname.replace(/^www\./, ''); } catch {}
      island.media = { ...r, title: String(r.title || '').slice(0, 200), artist: String(r.artist || '').slice(0, 200), tabId: t.id, favicon: t.favicon, site, at: Date.now() };
      if (!r.paused) island.lastPlaying = Date.now();
      // forget media that has been paused for a long time
      if (r.paused && Date.now() - (island.lastPlaying || 0) > 10 * 60_000) { island.media = null; island.mediaTabId = null; }
    }
  } catch { island.media = null; }
  pushIsland();
  if (island.mediaTabId && !mediaPolling) mediaPolling = setInterval(pollMedia, 1000);
  if (!island.mediaTabId) stopMediaPoll();
}
function stopMediaPoll() { clearInterval(mediaPolling); mediaPolling = null; }
async function mediaControl(action, arg) {
  const t = tabs.get(island.mediaTabId); if (!t) return;
  try { await t.wc.executeJavaScriptInIsolatedWorld(MEDIA_WORLD, [{ code: MEDIA_ACT(action, arg) }], true); } catch {}
  setTimeout(pollMedia, 150);
}

// ── timer
function timerStart(min) {
  timerCancel(true);
  const ms = Math.max(1, Math.min(min, 600)) * 60_000;
  island.timer = { end: Date.now() + ms, duration: ms, left: null };
  island.timerHandle = setTimeout(timerDone, ms);
  islandToast('timer', `Timer · ${min} min`);
}
function timerPause() {
  const tm = island.timer; if (!tm) return;
  if (tm.left == null) { tm.left = Math.max(0, tm.end - Date.now()); clearTimeout(island.timerHandle); }
  else { tm.end = Date.now() + tm.left; tm.left = null; island.timerHandle = setTimeout(timerDone, tm.end - Date.now()); }
  pushIsland();
}
function timerAdd(min) {
  const tm = island.timer; if (!tm) return;
  tm.duration += min * 60_000;
  if (tm.left != null) tm.left += min * 60_000;
  else { tm.end += min * 60_000; clearTimeout(island.timerHandle); island.timerHandle = setTimeout(timerDone, tm.end - Date.now()); }
  pushIsland();
}
function timerCancel(silent) {
  clearTimeout(island.timerHandle);
  const had = !!island.timer; island.timer = null;
  if (had && !silent) islandToast('timer', 'Timer cancelled'); else pushIsland();
}
function timerDone() {
  island.timer = null;
  islandToast('bell', 'Time’s up!');
  if (win) win.flashFrame(true);
  try { if (Notification.isSupported()) new Notification({ title: 'Shpak Browser', body: 'Time’s up!', silent: false }).show(); } catch {}
}

// Our own UI pages (toolbar, palette, island) must never navigate anywhere.
// Note: page tabs are WebContentsViews too and report getType() === 'window', so we lock by identity.
function lockUi(wc) {
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
}

// ───────────────────────── window ─────────────────────────
function createWindow(saved) {
  const b = saved?.bounds || {};
  win = new BrowserWindow({
    width: b.width || 1360, height: b.height || 860, x: b.x, y: b.y,
    minWidth: 560, minHeight: 380,
    backgroundColor: THEMES[theme()].bg,
    title: 'Shpak Browser',
    ...(IS_MAC
      ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 16, y: 13 } }
      : { frame: false }),
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true }
  });
  if (saved?.maximized) win.maximize();
  win.loadFile(path.join(UI_DIR, 'index.html'));
  lockUi(win.webContents);
  win.on('resize', layout);
  win.on('maximize', pushState);
  win.on('unmaximize', pushState);
  win.on('enter-full-screen', layout);
  win.on('leave-full-screen', layout);
  win.webContents.once('did-finish-load', pushState);
  return win;
}

app.on('web-contents-created', (_e, wc) => {
  wc.on('before-input-event', (event, input) => {
    if (wc === paletteView?.webContents && input.key === 'Escape' && input.type === 'keyDown') {
      closePalette(); event.preventDefault(); return;
    }
    if (handleShortcut(input)) event.preventDefault();
  });
  wc.on('will-navigate', (e, url) => {
    if (/^(mailto|tel|sms|magnet|zoommtg|slack|spotify|steam|discord|tg):/i.test(url)) { e.preventDefault(); shell.openExternal(url); }
  });
});

ipcMain.on('cmd', (e, cmd, ...args) => {
  // only the toolbar and palette may send commands
  if (e.sender !== win?.webContents && e.sender !== paletteView?.webContents && e.sender !== islandView?.webContents) return;
  runCommand(cmd, ...args);
});
ipcMain.handle('palette:query', (_e, q) => paletteQuery(q));
ipcMain.on('palette:choose', (_e, item, alt) => paletteChoose(item, alt));
ipcMain.on('palette:close', () => closePalette());

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_e, argv) => {
  const url = argv.find(a => /^https?:\/\//.test(a));
  if (url) createTab(url);
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(() => {
  store.load();
  store.getOpenTabs = () => order.map(id => tabs.get(id)).filter(t => /^https?:/.test(t?.url || ''))
    .slice(0, 50).map(t => ({ url: t.url, title: t.title }));
  nativeTheme.themeSource = THEMES[theme()].native;
  const saved = readJson('session.json', null);
  setupPermissions(session.defaultSession);
  setupDownloads(session.defaultSession);
  Menu.setApplicationMenu(IS_MAC ? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }
  ]) : null);
  createWindow(saved);
  win.webContents.once('did-finish-load', () => {
    createIsland();
    restoreSession(saved);
    const urlArg = process.argv.find(a => /^https?:\/\//.test(a));
    if (urlArg) createTab(urlArg);
    if (store.settings.syncFolder) syncNow().catch(() => {});
    updater.start();
  });
});

app.on('before-quit', () => {
  // a downloaded update installs quietly when the browser is closed
  if (store.settings.autoUpdate && updater.getState().status === 'ready') updater.install({ relaunch: false });
  if (tabs.size) writeJson('session.json', sessionData());
  store.saveHistory.now(); store.saveBookmarks.now(); store.saveSettings.now(); store.saveDownloads.now();
});
app.on('window-all-closed', () => app.quit());

module.exports = { handleShortcut, runCommand, serialize, getWin: () => win, store };
