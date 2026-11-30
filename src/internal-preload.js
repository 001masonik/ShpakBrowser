// Preload for privileged internal pages (Settings). Exposes a small, fixed API,
// and only when the document really is our bundled settings page.
const { contextBridge, ipcRenderer } = require('electron');

const isSettings = location.protocol === 'file:' && /\/pages\/settings\.html$/.test(decodeURIComponent(location.pathname).replace(/\\/g, '/'));

if (isSettings) {
  const INVOKE = new Set([
    'settings:get', 'settings:set', 'bookmark:remove', 'bookmark:open', 'history:clear',
    'privacy:clear-cookies', 'privacy:clear-cache', 'downloads:open', 'downloads:show', 'downloads:clear',
    'downloads:choose-dir', 'sync:choose-folder', 'sync:now', 'sync:disable', 'import:chrome', 'import:file', 'open-external',
    'newtab:choose-image', 'update:check', 'update:install', 'perm:reset'
  ]);
  const EVENTS = new Set(['settings:update', 'settings:theme', 'settings:section']);
  contextBridge.exposeInMainWorld('shpakInternal', {
    platform: process.platform,
    invoke: (ch, ...a) => (INVOKE.has(ch) ? ipcRenderer.invoke(ch, ...a) : Promise.reject(new Error('blocked'))),
    on: (ch, cb) => { if (EVENTS.has(ch)) ipcRenderer.on(ch, (_e, ...a) => cb(...a)); }
  });
}
