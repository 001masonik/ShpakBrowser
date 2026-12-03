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
const exts = require('./extensions');
const privacy = require('./privacy');
const { store, SEARCH_ENGINES, syncNow, chromeProfiles, importChromeBookmarks, readJson, writeJson, debounce } = require('./store');

// ───────────────────────── config ─────────────────────────
const CONFIG = {
  toolbarHeight: 82,     // tabs row (38) + address row (44)
  toolbarHeightSide: 48, // vertical tabs: one row with the address bar
  sidebarWidth: 248,
  railWidth: 56,         // slim tab rail; expands over the page on hover
  railExpandedWidth: 264,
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
  library: path.join(PAGES_DIR, 'library.html'),
  error: path.join(PAGES_DIR, 'error.html')
};
const LIBRARY_SECTIONS = ['history', 'downloads', 'bookmarks', 'extensions'];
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
  if (/^chrome:\/\/(history|downloads|bookmarks|extensions|settings)/i.test(s)) return s.toLowerCase().replace(/^chrome:/, 'shpak:');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(about|data|file|view-source):/i.test(s)) return s;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/.*)?$/i.test(s)) return 'http://' + s;
  if (!/\s/.test(s) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(s)) return 'https://' + s;
  return store.searchUrl().replace('%s', encodeURIComponent(s));
}
const pageOf = (u) => {
  if (typeof u !== 'string' || !u.startsWith('file://')) return null;
  const clean = decodeURIComponent(u.split(/[?#]/)[0]).replace(/\\/g, '/');
  for (const [k, f] of Object.entries(PAGE_FILES)) if (clean.endsWith(f.replace(/\\/g, '/').split('/').slice(-2).join('/'))) return k;
  return null;
};
// shpak://history → { page: 'library', section: 'history' }
function internalTarget(url) {
  const m = String(url || '').match(/^shpak:\/\/([a-z]+)\/?(?:#(.*))?$/);
  if (!m) return null;
  if (m[1] === 'settings') return { page: 'settings', section: m[2] || '' };
  if (LIBRARY_SECTIONS.includes(m[1])) return { page: 'library', section: m[1] };
  if (m[1] === 'newtab') return { page: 'newtab' };
  return null;
}
const isPrivileged = (url) => ['settings', 'library'].includes(internalTarget(url)?.page);
const SECTION_TITLES = { history: 'History', downloads: 'Downloads', bookmarks: 'Bookmarks', extensions: 'Extensions' };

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
const internalWcIds = new Set(); // webContents ids of our privileged pages (trusted IPC)

function sortOrder() {
  order = [...order.filter(id => tabs.get(id)?.pinned), ...order.filter(id => !tabs.get(id)?.pinned)];
}

// Private tabs share one in-memory session: nothing is written to disk and it is wiped
// when the last private tab closes. They're never saved to history or the restored session.
const PRIVATE_PARTITION = 'shpak-private';
const privateSession = () => session.fromPartition(PRIVATE_PARTITION);
function wipePrivate() {
  const ses = privateSession();
  ses.clearStorageData().catch(() => {}); ses.clearCache().catch(() => {}); ses.clearAuthCache?.().catch?.(() => {});
}

function createTab(url = NEWTAB, opts = {}) {
  url = url || NEWTAB;
  if (opts.private && isPrivileged(url)) opts = { ...opts, private: false };
  // privileged internal pages get their own preload, so they live in a dedicated view; one tab per page
  const target = internalTarget(url);
  const internal = isPrivileged(url);
  if (internal) {
    const existing = order.map(id => tabs.get(id)).find(t => t.internal && t.page === target.page);
    if (existing) {
      activate(existing.id);
      if (target.section) existing.wc.send('settings:section', target.section);
      return existing;
    }
  }
  const id = nextId++;
  const view = makeView(internal, !!opts.private);

  const tab = {
    id, view, wc: view.webContents, internal, page: target?.page || null, private: !!opts.private,
    pinned: !!opts.pinned,
    title: opts.title || (internal ? (target.page === 'settings' ? 'Settings' : SECTION_TITLES[target.section]) : 'New Tab'),
    favicon: opts.favicon || null,
    url: url === NEWTAB ? '' : url,
    loading: false,
    pendingUrl: url,
    failedUrl: null,
    attached: false,
    lastActive: Date.now()
  };
  tabs.set(id, tab);
  wireTab(tab);
  if (!tab.private) extensionsAddTab(tab);

  const idx = opts.index ?? (opts.afterActive && activeId ? order.indexOf(activeId) + 1 : order.length);
  order.splice(idx, 0, id);
  sortOrder();

  if (opts.activate !== false) activate(id);
  else if (opts.loadNow) { attachView(tab); loadPending(tab); }
  pushState(); saveSession();
  return tab;
}

function makeView(internal, isPrivate) {
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true,
      plugins: true, // built-in PDF viewer
      preload: path.join(__dirname, internal ? 'internal-preload.js' : 'page-preload.js'),
      nodeIntegrationInSubFrames: !internal, // run the passkey fix inside iframes too (no Node is exposed)
      additionalArguments: store.settings.doNotTrack ? ['--shpak-gpc'] : [],
      ...(isPrivate ? { partition: PRIVATE_PARTITION } : {})
    }
  });
  privacy.protectWebContents(view.webContents);
  view.setBackgroundColor(THEMES[theme()].bg);
  if (view.setBorderRadius) view.setBorderRadius(CONFIG.pageRadius);
  view.setVisible(false);
  if (internal) internalWcIds.add(view.webContents.id);
  return view;
}

// ── Memory saver: tabs you haven't looked at for a while are unloaded (like Chrome's Memory Saver).
// The tab keeps its title and icon; the page reloads when you click it.
function discardTab(tab) {
  if (!tab || tab.id === activeId || tab.discarded || tab.internal || !/^https?:/.test(tab.url || '')) return false;
  const wc = tab.wc;
  if (!wc.isDestroyed() && (wc.isCurrentlyAudible() || wc.isDevToolsOpened())) return false;
  if (island.mediaTabId === tab.id) return false;
  if ([...downloadItems.values()].some(it => { try { return it.getState() === 'progressing'; } catch { return false; } })) return false;
  detachView(tab);
  tab.pendingUrl = tab.url;
  tab.discarded = true;
  tab.view = makeView(false, tab.private);
  tab.wc = tab.view.webContents;
  wireTab(tab);
  if (!tab.private) extensionsAddTab(tab);
  try { wc.close(); } catch {}
  pushState();
  return true;
}
setInterval(() => {
  if (!store.settings.memorySaver) return;
  const limit = Math.max(5, store.settings.memorySaverMinutes || 30) * 60_000;
  for (const t of tabs.values()) if (Date.now() - (t.lastActive || 0) > limit) discardTab(t);
}, 60_000);

function loadInternal(tab, url) {
  const t = internalTarget(url) || { page: 'newtab' };
  if (t.page === 'settings' || t.page === 'library') {
    tab.wc.loadFile(PAGE_FILES[t.page], { query: { theme: theme() }, hash: t.section || '' }).catch(() => {});
  } else {
    tab.wc.loadFile(PAGE_FILES.newtab, {
      query: {
        d: JSON.stringify({
          theme: theme(),
          clock: { style: store.settings.clockStyle, h24: store.settings.clock24, seconds: store.settings.clockSeconds, showDate: store.settings.showDate },
          background: store.settings.ntBackground,
          moving: store.settings.movingWallpaper,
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

function internalUrlFor(tab, url) {
  const page = pageOf(url);
  if (page === 'settings') return { url: SETTINGS, title: 'Settings' };
  if (page === 'library') {
    let sec = 'history'; try { sec = new URL(url).hash.slice(1) || 'history'; } catch {}
    if (!LIBRARY_SECTIONS.includes(sec)) sec = 'history';
    return { url: 'shpak://' + sec, title: SECTION_TITLES[sec] };
  }
  return null;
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
    if (!d.isSameDocument) {
      adblockReset(wc.id);
      // web pages without their own background expect white; our pages paint the theme color themselves
      tab.view.setBackgroundColor(pageOf(d.url) ? THEMES[theme()].bg : '#ffffff');
    }
  });

  wc.on('did-navigate', (_e, url) => {
    const page = pageOf(url);
    const internalInfo = internalUrlFor(tab, url);
    if (page === 'newtab') { tab.url = ''; tab.title = 'New Tab'; tab.favicon = null; }
    else if (internalInfo) { tab.url = internalInfo.url; tab.title = internalInfo.title; tab.favicon = null; }
    else if (!page) { tab.url = url; tab.failedUrl = null; if (!tab.private) store.recordVisit(url, wc.getTitle()); }
    upd();
  });
  wc.on('did-navigate-in-page', (_e, url, isMain) => {
    if (!isMain) return;
    const internalInfo = internalUrlFor(tab, url);
    if (internalInfo) { tab.url = internalInfo.url; tab.title = internalInfo.title; upd(); return; }
    if (!pageOf(url)) { tab.url = url; if (!tab.private) store.recordVisit(url, wc.getTitle()); upd(); }
  });
  wc.on('page-title-updated', (_e, title) => {
    if (pageOf(wc.getURL()) && !tab.failedUrl) return;
    tab.title = title; store.updateTitle(tab.url, title); upd();
  });
  wc.on('page-favicon-updated', (_e, favs) => { tab.favicon = favs[0] || null; upd(); });

  wc.on('did-fail-load', (_e, code, desc, validatedURL, isMain) => {
    if (!isMain || code === -3 || tab.internal) return;
    const fallback = privacy.httpsFallback(validatedURL, code);
    if (fallback) { wc.loadURL(fallback).catch(() => {}); return; }
    tab.failedUrl = validatedURL; tab.url = validatedURL; tab.title = 'Can’t open page';
    wc.loadFile(PAGE_FILES.error, { query: { url: validatedURL, desc, code: String(code), theme: theme() } }).catch(() => {});
    upd();
  });

  wc.setWindowOpenHandler(({ url, disposition }) => {
    createTab(url, { afterActive: true, activate: disposition !== 'background-tab', loadNow: true, private: tab.private });
    return { action: 'deny' };
  });

  wc.on('will-navigate', (e, url) => {
    if (!tab.internal && (url.startsWith('shpak://') || /^chrome:\/\//.test(url))) { e.preventDefault(); navigate(url); }
  });

  if (tab.internal) {
    // privileged page: never navigate away inside this view
    wc.on('will-navigate', (e, url) => {
      if (pageOf(url) === tab.page) return;
      e.preventDefault();
      navigate(url, true);
    });
    wc.on('destroyed', () => internalWcIds.delete(tab.wc.id));
  }

  wc.on('found-in-page', (_e, r) => { if (tab.id === activeId && island.find) { island.find.matches = r.matches; island.find.active = r.activeMatchOrdinal; pushIsland(); } });
  wc.on('media-started-playing', () => { if (store.settings.islandMedia) { island.mediaTabId = tab.id; island.dismissed = false; pollMedia(); } });
  wc.on('media-paused', () => { if (island.mediaTabId === tab.id) pollMedia(); });
  wc.on('enter-html-full-screen', () => { htmlFullscreen = true; layout(); });
  wc.on('leave-html-full-screen', () => { htmlFullscreen = false; layout(); });
  wc.on('context-menu', (_e, p) => pageContextMenu(tab, p));
}

// Views stay attached once loaded; switching only flips visibility (instant, no re-layout).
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
  const prev = activeId && activeId !== id ? tabs.get(activeId) : null;
  activeId = id;
  if (prev) prev.lastActive = Date.now();
  tab.lastActive = Date.now();
  tab.discarded = false;
  attachView(tab);
  layout();                       // sizes the new view before it becomes visible
  tab.view.setVisible(true);
  if (prev) prev.view.setVisible(false);
  loadPending(tab);
  if (island.find) closeFind();
  extensionsSelectTab(tab);
  if (!tab.url) focusAddress(); else focusPage(tab);
  pushState(); saveSession();
}

function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  if (!tab.private) closedStack.push({ url: tab.url || NEWTAB, pinned: tab.pinned });
  if (closedStack.length > 25) closedStack.shift();

  const idx = order.indexOf(id);
  order.splice(idx, 1);
  detachView(tab);
  tabs.delete(id);
  try { tab.wc.close(); } catch { /* already gone */ }
  if (tab.private && ![...tabs.values()].some(t => t.private)) wipePrivate();

  if (order.length === 0) { activeId = null; if (!quitting) createTab(NEWTAB); return; }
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
  if (url === 'shpak://private') { runCommand('new-private-tab'); return; }
  const tab = active();
  // our privileged pages need their own view; a normal tab can't become one (and vice versa)
  if (inNewTab || !tab || isPrivileged(url) || tab.internal) {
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
function openLibrary(section) { navigate('shpak://' + section); }

const active = () => tabs.get(activeId);

// ───────────────────────── layout ─────────────────────────
const railMode = () => store.settings.tabLayout === 'rail';
const sideTabs = () => store.settings.tabLayout === 'side' || railMode();
function toolbarFullHeight() { return sideTabs() ? CONFIG.toolbarHeightSide : CONFIG.toolbarHeight; }
function toolbarVisibleHeight() {
  if (htmlFullscreen) return 0;
  if (compact && !toolbarRevealed) return CONFIG.compactStrip;
  return toolbarFullHeight();
}
function pageRect() {
  const [w, h] = win.getContentSize();
  if (htmlFullscreen) return { x: 0, y: 0, width: w, height: h };
  const m = CONFIG.pageMargin;
  const top = toolbarVisibleHeight();
  const hidden = compact && !toolbarRevealed;
  const left = hidden || !sideTabs() ? m : railMode() ? CONFIG.railWidth : CONFIG.sidebarWidth;
  return { x: left, y: top, width: Math.max(0, w - left - m), height: Math.max(0, h - top - m) };
}
function layout() {
  if (!win) return;
  const [w, h] = win.getContentSize();
  const tab = active();
  if (tab) {
    tab.view.setBounds(pageRect());
    if (tab.view.setBorderRadius) tab.view.setBorderRadius(htmlFullscreen ? 0 : CONFIG.pageRadius);
  }
  if (paletteView) paletteView.setBounds({ x: 0, y: 0, width: w, height: h });
  ensureRail();
  railLayout();
  islandLayout();
  if (IS_MAC && win.setWindowButtonVisibility) win.setWindowButtonVisibility(toolbarVisibleHeight() === toolbarFullHeight());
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
    tabLayout: store.settings.tabLayout || 'rail',
    shield: a ? exts.shieldState(a.wc.id, a.url) : null,
    hasExtensions: session.defaultSession.extensions.getAllExtensions().length > 0,
    tabs: order.map(id => {
      const t = tabs.get(id);
      const wc = t.wc;
      return {
        id, pinned: t.pinned, title: t.title, favicon: t.favicon, loading: t.loading, internal: t.internal, private: t.private, discarded: !!t.discarded,
        audible: !t.wc.isDestroyed() && t.wc.isCurrentlyAudible(), muted: !t.wc.isDestroyed() && t.wc.isAudioMuted(),
        url: t.failedUrl || t.url || (t.pendingUrl && t.pendingUrl !== NEWTAB ? t.pendingUrl : ''),
        secure: !t.failedUrl && /^https:/.test(t.url),
        canBack: !wc.isDestroyed() && wc.navigationHistory.canGoBack(),
        canForward: !wc.isDestroyed() && wc.navigationHistory.canGoForward()
      };
    })
  };
}
function pushState() {
  if (!win || win.isDestroyed()) return;
  const st = serialize();
  win.webContents.send('state', st);
  if (railView && !railView.webContents.isDestroyed()) railView.webContents.send('state', st);
}

// ── Slim tab rail (tabs on the left as icons; widens over the page when you hover it).
// It is its own transparent view so the expanded panel can float above the web page.
let railView = null;
let railExpanded = false;
function ensureRail() {
  if (!win) return;
  if (railMode() && !railView) {
    railView = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true } });
    railView.setBackgroundColor('#00000000');
    lockUi(railView.webContents);
    railView.webContents.loadFile(path.join(UI_DIR, 'rail.html'));
    railView.webContents.on('did-finish-load', pushState);
    win.contentView.addChildView(railView);
    // keep the island and an open palette above the rail
    if (islandView) win.contentView.addChildView(islandView);
    if (paletteView && win.contentView.children.includes(paletteView)) win.contentView.addChildView(paletteView);
  } else if (!railMode() && railView) {
    win.contentView.removeChildView(railView);
    try { railView.webContents.close(); } catch {}
    railView = null; railExpanded = false;
  }
}
function railLayout() {
  if (!railView || !win) return;
  const visible = !htmlFullscreen && !(compact && !toolbarRevealed);
  railView.setVisible(visible);
  if (!visible) return;
  const [, h] = win.getContentSize();
  const top = toolbarVisibleHeight();
  railView.setBounds({ x: 0, y: top, width: railExpanded ? CONFIG.railExpandedWidth : CONFIG.railWidth, height: Math.max(0, h - top) });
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
    if (pageOf(tab.wc.getURL()) || !tab.wc.getURL()) tab.view.setBackgroundColor(t.bg);
    const page = pageOf(tab.wc.getURL());
    if (page === 'newtab') loadInternal(tab, NEWTAB);
    if (page === 'settings' || page === 'library') tab.wc.send('settings:theme', theme());
  }
  pushState();
}

// ───────────────────────── session ─────────────────────────
function sessionData() {
  return {
    compact,
    active: order.indexOf(activeId),
    tabs: order.map(id => tabs.get(id)).filter(t => !t.private).map(t =>
      ({ url: t.url || t.pendingUrl || NEWTAB, pinned: t.pinned, title: t.title, favicon: t.favicon })),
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

// While we tell the extension system about our own tab changes, ignore its "select this tab" callbacks
// (otherwise registering a tab could switch to it).
let extCalling = false;
function extensionsAddTab(tab) { if (!win) return; extCalling = true; try { exts.addTab(tab.wc, win); } finally { extCalling = false; } }
function extensionsSelectTab(tab) { if (tab.private) return; extCalling = true; try { exts.selectTab(tab.wc); } finally { extCalling = false; } }
function adblockReset(wcId) { exts.resetCount(wcId); }
const tabByWc = (wc) => [...tabs.values()].find(t => t.wc === wc);

// ───────────────────────── palette overlay ─────────────────────────
function prewarmPalette() {
  if (paletteView) return;
  paletteView = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true }
  });
  paletteView.setBackgroundColor('#00000000');
  lockUi(paletteView.webContents);
  paletteView.webContents.loadFile(path.join(UI_DIR, 'palette.html'));
}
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
    ['new-tab', 'New tab', 'Ctrl+T'], ['new-private-tab', 'New private tab', 'Ctrl+Shift+N'], ['reopen', 'Reopen closed tab', 'Ctrl+Shift+T'],
    ['settings', 'Settings', 'Ctrl+,'], ['bookmarks', 'Bookmarks', 'Ctrl+Shift+O'], ['downloads', 'Downloads', 'Ctrl+J'],
    ['history', 'History', 'Ctrl+H'], ['extensions', 'Extensions', ''], ['find', 'Find on page', 'Ctrl+F'], ['print', 'Print…', 'Ctrl+P'],
    ['tab-layout', 'Switch tab layout (slim sidebar / wide sidebar / top)', 'Ctrl+Shift+V'], ['fullscreen', 'Full screen', 'F11'],
    ['view-source', 'View page source', 'Ctrl+U'], ['webstore', 'Chrome Web Store', ''], ['mute', 'Mute / unmute tab', ''],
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
    case 'new-private-tab': createTab(NEWTAB, { private: true }); islandToast('mask', 'Private tab · nothing is saved'); break;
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
    case 'bookmarks': openLibrary('bookmarks'); break;
    case 'downloads': openLibrary('downloads'); break;
    case 'history': openLibrary('history'); break;
    case 'extensions': openLibrary('extensions'); break;
    case 'clear-data': openSettings('privacy'); break;
    case 'webstore': navigate('https://chromewebstore.google.com/', true); break;
    case 'find': openFind(); break;
    case 'find-query': findQuery(String(args[0] || '')); break;
    case 'find-next': findStep(true); break;
    case 'find-prev': findStep(false); break;
    case 'find-close': closeFind(true); break;
    case 'print': t?.wc.print({}); break;
    case 'save-page': if (t && /^https?:/.test(t.url)) savePage(t); break;
    case 'view-source': if (t && /^https?:/.test(t.url)) createTab('view-source:' + t.url, { afterActive: true }); break;
    case 'fullscreen': win.setFullScreen(!win.isFullScreen()); break;
    case 'mute': { const mt = tabs.get(args[0] ?? activeId); if (mt) { mt.wc.setAudioMuted(!mt.wc.isAudioMuted()); pushState(); } break; }
    case 'tab-layout': { const L = ['rail', 'side', 'top']; store.setSetting('tabLayout', L[(L.indexOf(store.settings.tabLayout) + 1) % L.length]); break; }
    case 'shield-toggle': if (t) { const on = exts.toggleSite(exts.shieldState(t.wc.id, t.url).host); islandToast('shield', on ? 'Ad blocking on for this site' : 'Ads allowed on this site'); t.wc.reload(); } break;
    case 'close-others': order.filter(x => x !== (args[0] ?? activeId) && !tabs.get(x).pinned).forEach(closeTab); break;
    case 'close-right': { const i = order.indexOf(args[0] ?? activeId); order.slice(i + 1).filter(x => !tabs.get(x).pinned).forEach(closeTab); break; }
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
    case 'rail-expand': railExpanded = !!args[0]; railLayout(); break;
    case 'ui-geometry': uiGeo = { x: +args[0], y: +args[1], w: +args[2], h: +args[3] }; islandLayout(); break;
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
    [mod && S && k === 'n', () => runCommand('new-private-tab')],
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
    [mod && !S && k === 'h', () => runCommand('history')],
    [mod && !S && k === 'f', () => runCommand('find')],
    [(mod && !S && k === 'g') || (k === 'f3' && !S), () => runCommand('find-next')],
    [(mod && S && k === 'g') || (k === 'f3' && S), () => runCommand('find-prev')],
    [mod && !S && k === 'p', () => runCommand('print')],
    [mod && !S && k === 's', () => runCommand('save-page')],
    [mod && !S && k === 'u', () => runCommand('view-source')],
    [mod && S && k === 'a', () => runCommand('palette')],
    [mod && S && k === 'delete', () => runCommand('clear-data')],
    [k === 'f11', () => runCommand('fullscreen')],
    [mod && S && k === 'v', () => runCommand('tab-layout')],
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
  const web = !!t && /^https?:/.test(t.url);
  const bms = store.bookmarks.slice(0, 15).map(b => ({ label: (b.title || b.url).slice(0, 60), click: () => navigate(b.url, !!t?.url) }));
  Menu.buildFromTemplate([
    { label: 'New tab', accelerator: 'CmdOrCtrl+T', click: () => runCommand('new-tab') },
    { label: 'New private tab', accelerator: 'CmdOrCtrl+Shift+N', click: () => runCommand('new-private-tab') },
    { label: 'Reopen closed tab', accelerator: 'CmdOrCtrl+Shift+T', enabled: closedStack.length > 0, click: reopenClosed },
    { type: 'separator' },
    { label: 'History', accelerator: 'CmdOrCtrl+H', click: () => runCommand('history') },
    { label: 'Downloads', accelerator: 'CmdOrCtrl+J', click: () => runCommand('downloads') },
    { label: 'Bookmarks', submenu: [
      { label: t && store.isBookmarked(t.url) ? 'Remove bookmark' : 'Bookmark this page', accelerator: 'CmdOrCtrl+D', enabled: web, click: () => runCommand('bookmark') },
      { label: 'Bookmark manager', accelerator: 'CmdOrCtrl+Shift+O', click: () => runCommand('bookmarks') },
      ...(bms.length ? [{ type: 'separator' }, ...bms] : [])
    ] },
    { label: 'Extensions', submenu: [
      { label: 'Manage extensions', click: () => runCommand('extensions') },
      { label: 'Chrome Web Store', click: () => runCommand('webstore') }
    ] },
    { type: 'separator' },
    { label: 'Find…', accelerator: 'CmdOrCtrl+F', enabled: !!t?.url, click: () => runCommand('find') },
    { label: 'Print…', accelerator: 'CmdOrCtrl+P', enabled: web, click: () => runCommand('print') },
    { label: 'Save page as…', accelerator: 'CmdOrCtrl+S', enabled: web, click: () => runCommand('save-page') },
    { label: 'Zoom', submenu: [
      { label: 'Zoom in', accelerator: 'CmdOrCtrl+=', click: () => runCommand('zoom-in') },
      { label: 'Zoom out', accelerator: 'CmdOrCtrl+-', click: () => runCommand('zoom-out') },
      { label: 'Reset', accelerator: 'CmdOrCtrl+0', click: () => runCommand('zoom-reset') },
      { type: 'separator' },
      { label: 'Full screen', accelerator: 'F11', click: () => runCommand('fullscreen') }
    ] },
    { type: 'separator' },
    { label: 'Theme', submenu: [['dim', 'Graphite'], ['dark', 'Black'], ['light', 'Light']].map(([id, label]) => ({
      label, type: 'radio', checked: theme() === id, click: () => store.setSetting('theme', id)
    })) },
    { label: 'Tabs', submenu: [
      { label: 'Slim sidebar', type: 'radio', checked: railMode(), click: () => store.setSetting('tabLayout', 'rail') },
      { label: 'Wide sidebar', type: 'radio', checked: store.settings.tabLayout === 'side', click: () => store.setSetting('tabLayout', 'side') },
      { label: 'On top', type: 'radio', checked: !sideTabs(), click: () => store.setSetting('tabLayout', 'top') }
    ] },
    { label: 'Compact mode', type: 'checkbox', checked: compact, accelerator: 'CmdOrCtrl+Shift+B', click: () => runCommand('toggle-compact') },
    { type: 'separator' },
    { label: 'More tools', submenu: [
      { label: 'View page source', accelerator: 'CmdOrCtrl+U', enabled: web, click: () => runCommand('view-source') },
      { label: 'Developer tools', accelerator: 'F12', click: () => runCommand('devtools') },
      { label: 'Clear browsing data…', accelerator: 'CmdOrCtrl+Shift+Delete', click: () => runCommand('clear-data') },
      { label: 'Task: check for updates', click: () => runCommand('update-check') }
    ] },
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
    { label: t.wc.isAudioMuted() ? 'Unmute site' : 'Mute site', click: () => runCommand('mute', id) },
    { type: 'separator' },
    { label: 'Close tab', accelerator: 'CmdOrCtrl+W', click: () => closeTab(id) },
    { label: 'Close other tabs', click: () => runCommand('close-others', id) },
    { label: 'Close tabs to the right', click: () => runCommand('close-right', id) }
  ]).popup({ window: win });
}

function pageContextMenu(tab, p) {
  const wc = tab.wc;
  const items = [];
  if (p.linkURL) {
    items.push(
      { label: 'Open link in new tab', click: () => createTab(p.linkURL, { afterActive: true, activate: false, loadNow: true, private: tab.private }) },
      { label: 'Open link in private tab', visible: !tab.private, click: () => createTab(p.linkURL, { afterActive: true, loadNow: true, private: true }) },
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
  const extItems = exts.contextMenuItems(wc, p);
  if (extItems.length) items.push({ type: 'separator' }, ...extItems);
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
const downloadItems = new Map(); // id -> DownloadItem (only for this run)
function setupDownloads(ses) {
  ses.on('will-download', (_e, item) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    downloadItems.set(id, item);
    if (!store.settings.askDownload) {
      try { fs.mkdirSync(store.downloadsDir(), { recursive: true }); } catch {}
      item.setSavePath(uniquePath(store.downloadsDir(), item.getFilename()));
    }
    const started = Date.now();
    const snap = (state) => ({
      id, url: item.getURL(), filename: path.basename(item.getSavePath() || item.getFilename()),
      path: item.getSavePath(), state, paused: item.isPaused(), received: item.getReceivedBytes(), total: item.getTotalBytes(),
      started, speed: item.getCurrentBytesPerSecond ? item.getCurrentBytesPerSecond() : 0
    });
    store.upsertDownload(snap('progressing'));
    let last = 0;
    item.on('updated', (_ev, state) => {
      const now = Date.now(); if (now - last < 400 && !item.isPaused()) return; last = now;
      store.upsertDownload(snap(state === 'interrupted' ? 'interrupted' : 'progressing'));
    });
    item.once('done', (_ev, state) => {
      downloadItems.delete(id);
      if (state === 'completed') islandToast('download', 'Downloaded · ' + path.basename(item.getSavePath()), { file: item.getSavePath() });
      store.upsertDownload(snap(state));
      if (state === 'completed' && win) win.flashFrame(!win.isFocused());
    });
    pushState();
  });
}
function downloadAction(id, action) {
  const item = downloadItems.get(id);
  const d = store.downloads.find(x => x.id === id);
  if (action === 'pause' && item && !item.isPaused()) { item.pause(); store.upsertDownload({ id, paused: true }); }
  else if (action === 'resume' && item && item.canResume()) { item.resume(); store.upsertDownload({ id, paused: false }); }
  else if (action === 'cancel' && item) item.cancel();
  else if (action === 'retry' && d) session.defaultSession.downloadURL(d.url);
  else if (action === 'remove') { if (item) item.cancel(); store.downloads = store.downloads.filter(x => x.id !== id); store.saveDownloads(); store.emit('downloads'); }
  return true;
}

function savePage(t) {
  const name = (t.title || 'page').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'page';
  dialog.showSaveDialog(win, { defaultPath: path.join(store.downloadsDir(), name + '.html'), filters: [{ name: 'Web page, complete', extensions: ['html'] }] })
    .then(r => { if (!r.canceled && r.filePath) t.wc.savePage(r.filePath, 'HTMLComplete').then(() => islandToast('download', 'Page saved')).catch(() => islandToast('bell', 'Couldn’t save the page')); });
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
    historyVersion: store.visits.length + ':' + (store.visits[store.visits.length - 1]?.t || 0),
    extensions: exts.list(),
    adblockReady: !!store.settings.adblock,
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
H('downloads:open-folder', () => { shell.openPath(store.downloadsDir()); return true; });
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
// the × in the corner of Settings / Library closes that tab
ipcMain.handle('page:close', (e) => { if (!trusted(e)) return false; const t = tabByWc(e.sender); if (t) closeTab(t.id); return true; });
H('history:query', (opts) => store.queryVisits(opts || {}));
H('history:remove', (url, t) => { store.removeVisit(url, t); return true; });
H('downloads:action', (id, action) => downloadAction(id, action));
H('bookmark:update', (url, title) => {
  const b = store.bookmarks.find(x => x.url === url);
  if (b && typeof title === 'string' && title.trim()) { b.title = title.trim().slice(0, 300); store.touchBookmarks(); }
  return true;
});
H('ext:load-unpacked', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Select the extension folder (with manifest.json)', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  try { const e = await exts.loadUnpacked(r.filePaths[0]); return { ok: true, name: e.name }; } catch (e) { return { ok: false, error: e.message }; }
});
H('ext:remove', async (id) => { await exts.remove(id); return true; });
H('ext:update', async () => { await exts.updateAll(); return true; });
H('ext:webstore', () => { runCommand('webstore'); return true; });
H('ext:options', (id, page) => { if (/^[a-p]{32}$/.test(id) && page) navigate(`chrome-extension://${id}/${String(page).replace(/^\/+/, '')}`, true); return true; });
H('adblock:set', async (on) => { await exts.setAdblock(on); return true; });
H('adblock:unallow', (host) => { store.setSetting('adblockAllow', (store.settings.adblockAllow || []).filter(h => h !== host)); return true; });
exts.onChange((what) => { pushState(); if (what === 'extensions') broadcastSoon(); });
H('open-external', (url) => { if (/^https:\/\//.test(url)) navigate(url, true); return true; });

const VISUAL_KEYS = new Set(['theme', 'clockStyle', 'clock24', 'clockSeconds', 'showDate', 'ntBackground', 'ntImage', 'ntSearch',
  'showTopSites', 'showBookmarksOnNewTab', 'searchEngine', 'movingWallpaper']);
store.onChange((what, key) => {
  if (what === 'settings') {
    if (!key || VISUAL_KEYS.has(key)) applyTheme(); else pushState();
    layout(); pushIsland(); privacy.applyDns();
    for (const t of tabs.values()) privacy.protectWebContents(t.wc);
  }
  if (what === 'downloads') pushIsland();
  if (what === 'bookmarks' || what === 'downloads') pushState();
  broadcastSoon();
});


// ───────────────────────── Dynamic Island ─────────────────────────
// A transparent view at the top-centre of the page. Its renderer tells us how big it
// currently is (island-size) so it never blocks clicks outside the pill.
let islandView = null;
let islandSize = { w: 0, h: 0 };
const island = { media: null, mediaTabId: null, dismissed: false, toast: null, timer: null, timerHandle: null, prompts: [], find: null };

function createIsland() {
  islandView = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true }
  });
  islandView.setBackgroundColor('#00000000');
  lockUi(islandView.webContents);
  islandView.webContents.loadFile(path.join(UI_DIR, 'island.html'));
  islandView.webContents.on('did-finish-load', () => { islandAlign = null; islandLayout(); pushIsland(); });
  win.contentView.addChildView(islandView);
  islandLayout();
}
// The island sits in the toolbar, left of the address bar, so it never covers the page
// (e.g. a YouTube video). If the window is too narrow for that, it falls back to the top of the page.
let uiGeo = null;          // address bar rectangle reported by the toolbar
let islandAlign = null;
const ISLAND_COMPACT_MAX = 250;
function islandPlacement() {
  if (uiGeo && !htmlFullscreen && !(compact && !toolbarRevealed) && uiGeo.x >= ISLAND_COMPACT_MAX + 30) return 'toolbar';
  return 'page';
}
function islandLayout() {
  if (!islandView || !win) return;
  const show = (store.settings.islandEnabled || island.prompts.length > 0 || !!island.find) && !htmlFullscreen && islandSize.w > 0;
  islandView.setVisible(show);
  if (!show) return;
  const place = islandPlacement();
  const align = place === 'toolbar' ? 'left' : 'center';
  if (align !== islandAlign) { islandAlign = align; islandView.webContents.send('island:align', align); }
  if (place === 'toolbar') {
    // pill is 36px tall and starts 6px below the view's top → center it on the address bar
    islandView.setBounds({ x: 0, y: Math.max(0, Math.round(uiGeo.y + uiGeo.h / 2 - 18 - 6)), width: islandSize.w, height: islandSize.h });
  } else {
    const r = pageRect();
    islandView.setBounds({ x: Math.round(r.x + r.width / 2 - islandSize.w / 2), y: r.y, width: islandSize.w, height: islandSize.h });
  }
}
function pushIsland() {
  if (!islandView || islandView.webContents.isDestroyed()) return;
  const dl = store.settings.islandDownloads ? store.downloads.find(d => d.state === 'progressing') : null;
  islandView.webContents.send('island:state', {
    enabled: store.settings.islandEnabled,
    media: store.settings.islandMedia && !island.dismissed ? island.media : null,
    download: dl ? { filename: dl.filename, received: dl.received, total: dl.total } : null,
    toast: store.settings.islandToasts ? island.toast : null,
    prompt: island.prompts[0] ? (({ id, host, icon, text, yes, no }) => ({ id, host, icon, text, yes, no, more: island.prompts.length - 1 }))(island.prompts[0]) : null,
    find: island.find ? { ...island.find } : null,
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
// A yes/no card in the island (used for extension installs etc.)
function islandConfirm({ icon = 'bell', host = '', text = '', yes = 'Allow', no = 'Cancel' }) {
  return new Promise((resolve) => {
    island.prompts.push({ id: ++promptSeq, key: null, icon, host, text, yes, no, callbacks: [resolve], cleanup: null });
    pushIsland();
  });
}
function askPermission(wc, origin, kind, key, callback) {
  const pending = island.prompts.find(p => p.key === key && p.wcId === wc.id);
  if (pending) { pending.callbacks.push(callback); return; }
  const [icon, text] = PERM_TEXT[kind] || ['bell', `wants to use: ${kind}`];
  const p = { id: ++promptSeq, key, origin, host: origin.replace(/^https?:\/\//, '').replace(/^www\./, ''), icon, text, yes: 'Allow', no: 'Block', wcId: wc.id, callbacks: [callback] };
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
  if (remember && p.key) {
    store.settings.sitePermissions = { ...(store.settings.sitePermissions || {}), [p.key]: !!allow };
    store.saveSettings(); broadcastSoon();
  }
  for (const cb of p.callbacks) try { cb(!!allow); } catch {}
  pushIsland();
}

// ── find in page (shown in the island)
function openFind() {
  const t = active(); if (!t || !t.url) return;
  if (!island.find) island.find = { query: '', matches: 0, active: 0, focus: 0 };
  island.find.focus++;
  pushIsland();
  islandView?.webContents.focus();
}
function findQuery(q) {
  const t = active(); if (!t || !island.find) return;
  island.find.query = q;
  if (!q) { t.wc.stopFindInPage('clearSelection'); island.find.matches = 0; island.find.active = 0; pushIsland(); return; }
  t.wc.findInPage(q, { findNext: true });
}
function findStep(forward) {
  const t = active();
  if (!island.find) { openFind(); return; }
  if (!t || !island.find.query) return;
  t.wc.findInPage(island.find.query, { forward, findNext: false });
}
function closeFind(focusPageAfter) {
  const t = active();
  island.find = null;
  for (const x of tabs.values()) try { x.wc.stopFindInPage('keepSelection'); } catch {}
  pushIsland();
  if (focusPageAfter && t) focusPage(t);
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
    // the toolbar is our own local page; its preload is unsandboxed only so it can host extension buttons
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: false, contextIsolation: true, nodeIntegration: false }
  });
  if (saved?.maximized) win.maximize();
  win.loadFile(path.join(UI_DIR, 'index.html'));
  lockUi(win.webContents);
  win.on('resize', layout);
  win.on('maximize', pushState);
  win.on('unmaximize', pushState);
  win.on('closed', destroyViews);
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
  if (![win?.webContents, paletteView?.webContents, islandView?.webContents, railView?.webContents].includes(e.sender)) return;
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

app.whenReady().then(async () => {
  const t0 = Date.now();
  store.load();
  store.getOpenTabs = () => order.map(id => tabs.get(id)).filter(t => /^https?:/.test(t?.url || ''))
    .slice(0, 50).map(t => ({ url: t.url, title: t.title }));
  nativeTheme.themeSource = THEMES[theme()].native;
  const saved = readJson('session.json', null);
  for (const ses of [session.defaultSession, privateSession()]) {
    setupPermissions(ses);
    setupDownloads(ses);
    privacy.attach(ses);
  }
  privacy.applyDns();
  Menu.setApplicationMenu(IS_MAC ? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }
  ]) : null);
  // Window and toolbar start loading right away; extensions load in parallel.
  createWindow(saved);
  const extReady = exts.initExtensions({
    createTab: (url, o) => createTab(url, o),
    selectTab: (wc) => { if (extCalling) return; const t = tabByWc(wc); if (t && t.id !== activeId) activate(t.id); },
    removeTab: (wc) => { if (quitting) return; const t = tabByWc(wc); if (t && !wc.isDestroyed()) closeTab(t.id); },
    getWindow: () => win,
    confirm: (o) => islandConfirm(o)
  }).catch(() => {});
  // give extensions a short head start so their content scripts apply to restored tabs
  await Promise.race([extReady, new Promise(r => setTimeout(r, 700))]);
  createIsland();
  restoreSession(saved);
  const urlArg = process.argv.find(a => /^https?:\/\//.test(a));
  if (urlArg) createTab(urlArg);
  if (process.env.SHPAK_TIMING) console.log('startup ms', Date.now() - t0);

  // everything below is not needed for the first paint
  setTimeout(() => {
    exts.initAdblock().then(pushState);
    if (store.settings.syncFolder) syncNow().catch(() => {});
    updater.start();
    prewarmPalette();
  }, 1200);
});

let exitCleared = false;
app.on('before-quit', (e) => {
  // "Clear cookies and history when I close the browser"
  if (store.settings.clearOnExit && !exitCleared) {
    e.preventDefault(); exitCleared = true;
    if (tabs.size) writeJson('session.json', sessionData());
    const ses = session.defaultSession;
    Promise.allSettled([
      ses.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'websql', 'filesystem'] }),
      ses.clearCache()
    ]).finally(() => { store.clearHistory(); app.quit(); });
    return;
  }
  // a downloaded update installs quietly when the browser is closed
  if (store.settings.autoUpdate && updater.getState().status === 'ready') updater.install({ relaunch: false });
  if (tabs.size) writeJson('session.json', sessionData());
  store.saveHistory.now(); store.saveBookmarks.now(); store.saveSettings.now(); store.saveDownloads.now();
  destroyViews();
});
// WebContentsViews are not destroyed with their window; close them so the app can exit cleanly.
let quitting = false;
function destroyViews() {
  quitting = true;
  for (const t of tabs.values()) try { if (!t.wc.isDestroyed()) t.wc.close(); } catch {}
  for (const v of [paletteView, islandView, railView]) try { if (v && !v.webContents.isDestroyed()) v.webContents.close(); } catch {}
}
app.on('window-all-closed', () => app.quit());

module.exports = { discardTab: (id) => discardTab(tabs.get(id)), handleShortcut, runCommand, serialize, getWin: () => win, store };
