// Preload for privileged internal pages (Settings, Library). Exposes a small, fixed API,
// and only when the document really is one of our bundled pages.
const { contextBridge, ipcRenderer } = require('electron');

const isOurs = location.protocol === 'file:' && /\/pages\/(settings|library)\.html$/.test(decodeURIComponent(location.pathname).replace(/\\/g, '/'));

if (isOurs) {
  const INVOKE = new Set([
    'settings:get', 'settings:set', 'bookmark:remove', 'bookmark:open', 'bookmark:update', 'history:clear', 'history:query', 'history:remove',
    'privacy:clear-cookies', 'privacy:clear-cache', 'downloads:open', 'downloads:show', 'downloads:clear', 'downloads:action', 'downloads:open-folder',
    'downloads:choose-dir', 'sync:choose-folder', 'sync:now', 'sync:disable', 'import:chrome', 'import:file', 'open-external',
    'newtab:choose-image', 'update:check', 'update:install', 'perm:reset',
    'page:close', 'ext:load-unpacked', 'ext:remove', 'ext:update', 'ext:webstore', 'ext:options', 'adblock:set', 'adblock:unallow'
  ]);
  const EVENTS = new Set(['settings:update', 'settings:theme', 'settings:section']);
  contextBridge.exposeInMainWorld('shpakInternal', {
    platform: process.platform,
    invoke: (ch, ...a) => (INVOKE.has(ch) ? ipcRenderer.invoke(ch, ...a) : Promise.reject(new Error('blocked'))),
    on: (ch, cb) => { if (EVENTS.has(ch)) ipcRenderer.on(ch, (_e, ...a) => cb(...a)); }
  });
}
