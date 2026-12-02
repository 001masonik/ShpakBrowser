// Chrome extensions (Chrome Web Store + unpacked) and the built-in ad blocker ("Shield").
const { app, session, net, ipcMain, webContents: allWebContents } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { store } = require('./store');
const privacy = require('./privacy');
const sessions = () => [session.defaultSession, session.fromPartition('shpak-private')];

let ext = null;          // ElectronChromeExtensions instance
let webStore = null;     // electron-chrome-web-store module
let blocker = null;      // Ghostery ElectronBlocker
const blockedCounts = new Map(); // webContents id -> number of blocked requests
const listeners = new Set();
const emit = (what) => { for (const fn of listeners) fn(what); };

// ───────────────────────── extensions ─────────────────────────
async function initExtensions(hooks) {
  const ses = session.defaultSession;
  try {
    const { ElectronChromeExtensions } = require('electron-chrome-extensions');
    ext = new ElectronChromeExtensions({
      session: ses,
      license: 'GPL-3.0',
      createTab: async (details) => {
        const t = hooks.createTab(details.url || 'shpak://newtab', { activate: details.active !== false, loadNow: true });
        return [t.wc, hooks.getWindow()];
      },
      selectTab: (wc) => hooks.selectTab(wc),
      removeTab: (wc) => hooks.removeTab(wc),
      createWindow: async (details) => {
        const urls = [].concat(details.url || 'shpak://newtab');
        urls.forEach(u => hooks.createTab(u, { activate: true, loadNow: true }));
        return hooks.getWindow();
      },
      removeWindow: () => {}
    });
    ElectronChromeExtensions.handleCRXProtocol(ses);
    ext.on('browser-action-popup-created', () => {});
  } catch (e) { console.error('extensions api', e.message); }

  try {
    webStore = require('electron-chrome-web-store');
    await webStore.installChromeWebStore({
      session: ses,
      allowUnpackedExtensions: true,
      beforeInstall: async (details) => {
        const ok = await hooks.confirm({
          icon: 'puzzle', host: details.localizedName || details.manifest?.name || 'Extension',
          text: 'Add this extension to Shpak Browser?', yes: 'Add', no: 'Cancel'
        });
        return { action: ok ? 'allow' : 'deny' };
      }
    });
  } catch (e) { console.error('web store', e.message); }

  // unpacked extensions the user loaded from a folder
  for (const dir of store.settings.unpackedExtensions || []) {
    try { await ses.extensions.loadExtension(dir, { allowFileAccess: true }); } catch (e) { console.error('unpacked', dir, e.message); }
  }
  ses.extensions.on('extension-loaded', () => emit('extensions'));
  ses.extensions.on('extension-unloaded', () => emit('extensions'));
}

function addTab(wc, win) { try { ext?.addTab(wc, win); } catch {} }
function selectTab(wc) { try { ext?.selectTab(wc); } catch {} }
function contextMenuItems(wc, params) { try { return ext ? ext.getContextMenuItems(wc, params) : []; } catch { return []; } }

function iconUrl(e) {
  const icons = e.manifest?.icons || {};
  const best = Object.keys(icons).map(Number).sort((a, b) => b - a)[0];
  if (!best) return null;
  const f = path.join(e.path, icons[best]);
  return fs.existsSync(f) ? pathToFileURL(f).href : null;
}
function list() {
  const unpacked = new Set(store.settings.unpackedExtensions || []);
  return session.defaultSession.extensions.getAllExtensions().map(e => ({
    id: e.id, name: e.name, version: e.version,
    description: e.manifest?.description && !/^__MSG_/.test(e.manifest.description) ? e.manifest.description : '',
    icon: iconUrl(e), unpacked: unpacked.has(e.path), path: e.path,
    hasOptions: !!(e.manifest?.options_page || e.manifest?.options_ui?.page),
    options: e.manifest?.options_ui?.page || e.manifest?.options_page || null
  }));
}
async function loadUnpacked(dir) {
  const e = await session.defaultSession.extensions.loadExtension(dir, { allowFileAccess: true });
  const listU = new Set(store.settings.unpackedExtensions || []); listU.add(dir);
  store.setSetting('unpackedExtensions', [...listU]);
  emit('extensions');
  return e;
}
async function remove(id) {
  const e = session.defaultSession.extensions.getExtension(id);
  if (!e) return;
  const unpacked = (store.settings.unpackedExtensions || []).includes(e.path);
  if (unpacked) {
    session.defaultSession.extensions.removeExtension(id);
    store.setSetting('unpackedExtensions', (store.settings.unpackedExtensions || []).filter(p => p !== e.path));
  } else if (webStore) {
    await webStore.uninstallExtension(id, { session: session.defaultSession });
  } else session.defaultSession.extensions.removeExtension(id);
  emit('extensions');
}
async function updateAll() { try { if (webStore) await webStore.updateExtensions(session.defaultSession); } catch {} }

// ───────────────────────── ad blocker ─────────────────────────
function siteOf(wcId) {
  try { const wc = allWebContents.fromId(wcId); return wc ? new URL(wc.getURL()).hostname.replace(/^www\./, '') : ''; } catch { return ''; }
}
const allowed = (host) => !!host && (store.settings.adblockAllow || []).some(h => host === h || host.endsWith('.' + h));

async function initAdblock() {
  if (!store.settings.adblock) return;
  try {
    const { ElectronBlocker } = require('@ghostery/adblocker-electron');
    const cache = path.join(app.getPath('userData'), 'adblock-engine.bin');
    // the engine is cached on disk; refresh it at most once a week
    let stale = true;
    try { stale = Date.now() - fs.statSync(cache).mtimeMs > 7 * 86400_000; } catch {}
    if (stale) try { fs.rmSync(cache, { force: true }); } catch {}
    blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking((url, init) => net.fetch(url, init), {
      path: cache, read: fs.promises.readFile, write: fs.promises.writeFile
    });
    enableBlocking();
    blocker.on('request-blocked', (req) => {
      if (!req.tabId) return;
      blockedCounts.set(req.tabId, (blockedCounts.get(req.tabId) || 0) + 1);
      emit('blocked');
    });
  } catch (e) { console.error('adblock', e.message); blocker = null; }
}
function enableBlocking() {
  if (!blocker) return;
  for (const ses of sessions()) {
    if (!blocker.isBlockingEnabled(ses)) {
      // the blocker registers one global IPC handler per session; only one may exist
      ipcMain.removeHandler('@ghostery/adblocker/inject-cosmetic-filters');
      ipcMain.removeHandler('@ghostery/adblocker/is-mutation-observer-enabled');
      blocker.enableBlockingInSession(ses);
    }
    privacy.attach(ses); // take the webRequest hooks back; privacy delegates to the blocker
  }
  privacy.setBlocker({
    onBeforeRequest: (d, cb) => (allowed(siteOf(d.webContentsId)) ? cb({}) : blocker.onBeforeRequest(d, cb)),
    onHeadersReceived: (d, cb) => (allowed(siteOf(d.webContentsId)) ? cb({}) : blocker.onHeadersReceived(d, cb))
  });
  ipcMain.removeHandler('@ghostery/adblocker/inject-cosmetic-filters');
  ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event, url, msg) => {
    let host = ''; try { host = new URL(event.sender.getURL()).hostname.replace(/^www\./, ''); } catch {}
    if (allowed(host)) return undefined;
    return blocker.onInjectCosmeticFilters(event, url, msg);
  });
}
function disableBlocking() {
  privacy.setBlocker(null);
  if (!blocker) return;
  for (const ses of sessions()) {
    if (blocker.isBlockingEnabled(ses)) blocker.disableBlockingInSession(ses);
    privacy.attach(ses);
  }
}
async function setAdblock(on) {
  store.setSetting('adblock', !!on);
  if (on) { if (!blocker) await initAdblock(); else enableBlocking(); }
  else disableBlocking();
  emit('blocked');
}
function toggleSite(host) {
  if (!host) return false;
  const set = new Set(store.settings.adblockAllow || []);
  const nowAllowed = !set.has(host);
  if (nowAllowed) set.add(host); else set.delete(host);
  store.setSetting('adblockAllow', [...set]);
  emit('blocked');
  return !nowAllowed; // true = blocking is on for the site now
}
function shieldState(wcId, url) {
  let host = ''; try { host = new URL(url).hostname.replace(/^www\./, ''); } catch {}
  return {
    available: !!blocker && store.settings.adblock && /^https?:/.test(url || ''),
    host, on: !allowed(host), count: blockedCounts.get(wcId) || 0
  };
}
function resetCount(wcId) { if (blockedCounts.delete(wcId)) emit('blocked'); }

module.exports = {
  initExtensions, addTab, selectTab, contextMenuItems, list, loadUnpacked, remove, updateAll,
  initAdblock, setAdblock, toggleSite, shieldState, resetCount,
  onChange: (fn) => listeners.add(fn)
};
