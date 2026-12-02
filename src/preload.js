// Bridge between the browser UI (toolbar + palette) and the main process.
// Web pages never get this preload.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shpak', {
  platform: process.platform,
  cmd: (name, ...args) => ipcRenderer.send('cmd', name, ...args),
  on: (channel, cb) => {
    const allowed = ['state', 'focus-address', 'blur-address', 'palette:open', 'palette:backdrop', 'island:state', 'island:align'];
    if (!allowed.includes(channel)) return;
    ipcRenderer.on(channel, (_e, ...args) => cb(...args));
  },
  paletteQuery: (q) => ipcRenderer.invoke('palette:query', q),
  paletteChoose: (item, alt) => ipcRenderer.send('palette:choose', item, alt),
  paletteClose: () => ipcRenderer.send('palette:close')
});

// The toolbar (the only unsandboxed UI page) also hosts Chrome extension buttons.
if (!process.sandboxed && /\/ui\/index\.html$/.test(location.pathname.replace(/\\/g, '/'))) {
  try { require('electron-chrome-extensions/browser-action').injectBrowserAction(); } catch (e) { console.warn('browser actions', e.message); }
}
