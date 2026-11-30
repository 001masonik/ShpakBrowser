const api = window.shpakInternal;
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
let snap = null;

document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') || 'dim';

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2200);
}
const fmtBytes = (n) => !n ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB';
const fmtTime = (t) => t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never';

// ───── navigation ─────
const sections = [...document.querySelectorAll('section')];
document.querySelectorAll('#nav a').forEach(a => a.addEventListener('click', () => go(a.dataset.s)));
function go(id) { document.getElementById(id)?.scrollIntoView(); mark(id); }
function mark(id) { document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.s === id)); }
$('#main').addEventListener('scroll', () => {
  const top = $('#main').scrollTop + 60;
  let cur = sections[0].id;
  for (const s of sections) if (s.offsetTop <= top) cur = s.id;
  mark(cur);
});

// ───── static parts ─────
const THEMES = [['dim', 'Graphite', '#1c1c1f', '#27272b', '#303035'], ['dark', 'Black', '#000', '#0c0c0c', '#1e1e1e'], ['light', 'Light', '#ececef', '#fff', '#dcdce0']];
THEMES.forEach(([id, name, bg, card, pill]) => {
  const b = el('button', 'theme'); b.dataset.tid = id;
  const pv = el('div', 'pv'); pv.style.background = bg;
  const i = el('i'); i.style.background = pill; const bb = el('b'); bb.style.background = card;
  pv.append(i, bb); b.append(pv, el('div', 'nm', name));
  b.onclick = () => api.invoke('settings:set', 'theme', id);
  $('#themes').appendChild(b);
});

const mod = api.platform === 'darwin' ? '⌘' : 'Ctrl';
[['New tab', `${mod} T`], ['Close tab', `${mod} W`], ['Reopen closed tab', `${mod} Shift T`], ['Address bar', `${mod} L`],
 ['Command palette', `${mod} K`], ['Bookmark page', `${mod} D`], ['Bookmarks', `${mod} Shift O`], ['Downloads', `${mod} J`],
 ['Settings', `${mod} ,`], ['Pin tab', `${mod} Shift P`], ['Compact mode', `${mod} Shift B`], ['Next / previous tab', 'Ctrl Tab / Ctrl Shift Tab'],
 ['Tab 1–8 / last', `${mod} 1…8 / ${mod} 9`], ['Back / forward', 'Alt ← / Alt →'], ['Reload / hard reload', `${mod} R / ${mod} Shift R`],
 ['Zoom', `${mod} + / ${mod} − / ${mod} 0`], ['Developer tools', 'F12']
].forEach(([name, keys]) => {
  $('#keys').appendChild(el('div', null, name));
  const k = el('div'); keys.split(' / ').forEach((combo, i) => {
    if (i) k.append(' / ');
    combo.split(' ').forEach((p, j) => { if (j) k.append(' '); k.appendChild(el('kbd', null, p)); });
  });
  $('#keys').appendChild(k);
});

const CLOCK_NAMES = { serif: 'Serif', thin: 'Thin', stacked: 'Stacked', mono: 'Mono', analog: 'Analog', words: 'Words' };
ShpakClock.STYLES.forEach(st => {
  const b = el('button', 'clk'); b.dataset.clock = st;
  const c = el('div'); b.append(c, el('div', 'nm', CLOCK_NAMES[st]));
  b.onclick = () => api.invoke('settings:set', 'clockStyle', st);
  $('#clocks').appendChild(b);
});
function renderClocks() {
  const s = snap.settings, key = [s.clockStyle, s.clock24, s.clockSeconds].join();
  document.querySelectorAll('.clk').forEach(b => b.classList.toggle('on', b.dataset.clock === s.clockStyle));
  if (renderClocks.k === key) return; renderClocks.k = key;
  document.querySelectorAll('.clk').forEach(b => ShpakClock.mount(b.firstChild, b.dataset.clock, { h24: s.clock24, seconds: s.clockSeconds }));
}
document.querySelectorAll('#bg-seg button').forEach(b => b.onclick = async () => {
  if (b.dataset.bg === 'image' && !snap.settings.ntImage) { await api.invoke('newtab:choose-image'); return; }
  api.invoke('settings:set', 'ntBackground', b.dataset.bg);
});
$('#bg-choose').onclick = () => api.invoke('newtab:choose-image');

// ───── controls ─────
document.querySelectorAll('[data-set]').forEach(inp => inp.addEventListener('change', () => api.invoke('settings:set', inp.dataset.set, inp.checked)));
$('#engine').addEventListener('change', (e) => api.invoke('settings:set', 'searchEngine', e.target.value));
$('#startup-sel').addEventListener('change', (e) => api.invoke('settings:set', 'startup', e.target.value));
$('#dl-change').onclick = () => api.invoke('downloads:choose-dir');
$('#dl-clear').onclick = () => api.invoke('downloads:clear');
$('#bm-search').addEventListener('input', renderBookmarks);
document.querySelectorAll('[data-clear]').forEach(b => b.onclick = async () => {
  if (!confirm('Clear ' + b.closest('.row').querySelector('.title').textContent.toLowerCase() + '? This cannot be undone.')) return;
  await api.invoke(b.dataset.clear); toast('Cleared');
});
$('#import-btn').onclick = async () => {
  const id = $('#profiles').value; if (!id) return;
  const r = await api.invoke('import:chrome', id);
  toast(r?.ok ? `Imported ${r.added} new bookmark${r.added === 1 ? '' : 's'}` : (r?.error || 'Import failed'));
};
$('#import-file').onclick = async () => {
  const r = await api.invoke('import:file');
  if (r) toast(r.ok ? `Imported ${r.added} new bookmark${r.added === 1 ? '' : 's'}` : r.error);
};

// ───── render ─────
function render() {
  renderClocks();
  document.querySelectorAll('#bg-seg button').forEach(b => b.classList.toggle('on', b.dataset.bg === snap.settings.ntBackground));
  $('#bg-desc').textContent = snap.settings.ntBackground === 'image' ? 'Your own picture' : snap.settings.ntBackground === 'aurora' ? 'Soft moving light' : 'Solid color';
  const s = snap.settings;
  document.querySelectorAll('.theme').forEach(b => b.classList.toggle('on', b.dataset.tid === s.theme));
  document.querySelectorAll('[data-set]').forEach(inp => { inp.checked = !!s[inp.dataset.set]; });

  const eng = $('#engine');
  if (!eng.options.length) Object.entries(snap.engines).forEach(([k, n]) => eng.appendChild(Object.assign(el('option', null, n), { value: k })));
  eng.value = s.searchEngine;
  $('#startup-sel').value = s.startup;

  // sync
  const acts = $('#sync-actions'); acts.textContent = '';
  if (s.syncFolder) {
    $('#sync-desc').textContent = `${s.syncFolder} · last sync ${fmtTime(s.lastSync)}`;
    const now = el('button', 'primary', 'Sync now');
    now.onclick = async () => { const r = await api.invoke('sync:now'); toast(r?.ok ? 'Synced' : (r?.error || 'Sync failed')); };
    const off = el('button', 'link', 'Turn off');
    off.onclick = () => api.invoke('sync:disable');
    acts.append(now, off);
  } else {
    $('#sync-desc').textContent = 'Pick a folder inside OneDrive, Google Drive or Dropbox. Bookmarks and settings sync between every computer that uses the same folder.';
    const on = el('button', 'primary', 'Choose folder…');
    on.onclick = async () => { const r = await api.invoke('sync:choose-folder'); if (r) toast(r.ok ? 'Sync is on' : (r.error || 'Sync failed')); };
    acts.append(on);
  }

  // import profiles
  const pr = $('#profiles'); const prev = pr.value; pr.textContent = '';
  if (!snap.profiles.length) { pr.appendChild(Object.assign(el('option', null, 'No browsers found'), { value: '' })); pr.disabled = true; $('#import-btn').disabled = true; }
  else { snap.profiles.forEach(p => pr.appendChild(Object.assign(el('option', null, p.label), { value: p.id }))); if (prev) pr.value = prev; }

  renderBookmarks();

  // downloads
  $('#dl-dir').textContent = snap.downloadsDir;
  const dl = $('#dl-list'); dl.textContent = '';
  if (!snap.downloads.length) dl.appendChild(el('div', 'empty', 'No downloads yet'));
  snap.downloads.forEach(d => {
    const it = el('div', 'item');
    const tx = el('div', 'text');
    tx.appendChild(el('div', 't', d.filename));
    const status = d.state === 'progressing' ? `${fmtBytes(d.received)} of ${fmtBytes(d.total) || '?'}` :
      d.state === 'completed' ? fmtBytes(d.total || d.received) : d.state === 'cancelled' ? 'Cancelled' : 'Failed';
    tx.appendChild(el('div', 'u', status));
    if (d.state === 'progressing' && d.total) { const bar = el('div', 'bar'); const i = el('i'); i.style.width = (100 * d.received / d.total).toFixed(1) + '%'; bar.appendChild(i); tx.appendChild(bar); }
    it.append(el('div', 'ph'), tx);
    if (d.state === 'completed') {
      const o = el('button', 'link', 'Open'); o.onclick = () => api.invoke('downloads:open', d.path);
      const f = el('button', 'link', 'Show in folder'); f.onclick = () => api.invoke('downloads:show', d.path);
      it.append(o, f);
    }
    dl.appendChild(it);
  });

  const PK = { geolocation: 'Location', notifications: 'Notifications', camera: 'Camera', mic: 'Microphone', 'camera-mic': 'Camera & microphone',
    'clipboard-read': 'Clipboard', midi: 'MIDI devices', 'display-capture': 'Screen sharing' };
  const pl = $('#perm-list'); pl.textContent = '';
  const perms = Object.entries(snap.settings.sitePermissions || {});
  if (!perms.length) pl.appendChild(el('div', 'empty', 'No sites have asked yet'));
  perms.forEach(([key, allowed]) => {
    const [origin, kind] = key.split('|');
    const it = el('div', 'item'); const tx = el('div', 'text');
    tx.append(el('div', 't', origin.replace(/^https?:\/\//, '')), el('div', 'u', `${PK[kind] || kind} · ${allowed ? 'Allowed' : 'Blocked'}`));
    const r = el('button', 'link', 'Reset'); r.onclick = () => api.invoke('perm:reset', key);
    it.append(tx, r); pl.appendChild(it);
  });
  $('#perm-reset').onclick = () => api.invoke('perm:reset');
  $('#hist-desc').textContent = `${snap.historyCount} page${snap.historyCount === 1 ? '' : 's'} in history`;
  $('#v-app').textContent = snap.versions.app;
  const u = snap.update || {}, btn = $('#up-btn'), bar = $('#up-bar');
  const desc = {
    idle: 'Updates are checked automatically',
    checking: 'Checking…',
    none: `You’re up to date${u.checkedAt ? ' · checked ' + fmtTime(u.checkedAt) : ''}`,
    downloading: `Downloading version ${u.version}… ${Math.round((u.progress || 0) * 100)}%`,
    ready: `Version ${u.version} is ready to install`,
    available: `Version ${u.version} is available`,
    installing: 'Installing…',
    error: `Couldn’t check: ${u.error || 'unknown error'}`
  }[u.status] || '';
  $('#up-desc').textContent = u.status === 'none' && u.error ? u.error : desc;
  bar.hidden = u.status !== 'downloading';
  if (u.status === 'downloading') bar.firstChild.style.width = Math.round((u.progress || 0) * 100) + '%';
  btn.textContent = u.status === 'ready' ? 'Restart to update' : u.status === 'available' ? 'Open download page' : 'Check for updates';
  btn.className = u.status === 'ready' || u.status === 'available' ? 'primary' : '';
  btn.disabled = ['checking', 'downloading', 'installing'].includes(u.status);
  btn.onclick = () => api.invoke(['ready', 'available'].includes(u.status) ? 'update:install' : 'update:check');
  $('#v-engine').textContent = `Chromium ${snap.versions.chrome} · Electron ${snap.versions.electron} · Node ${snap.versions.node}`;
}

function renderBookmarks() {
  const q = $('#bm-search').value.trim().toLowerCase();
  const list = $('#bm-list'); list.textContent = '';
  const items = snap.bookmarks.filter(b => !q || (b.title + ' ' + b.url + ' ' + (b.folder || '')).toLowerCase().includes(q));
  if (!items.length) list.appendChild(el('div', 'empty', snap.bookmarks.length ? 'Nothing found' : 'No bookmarks yet — press Ctrl+D on any page, or import them from Chrome'));
  items.slice(0, 500).forEach(b => {
    const it = el('div', 'item');
    const img = el('img'); try { img.src = new URL(b.url).origin + '/favicon.ico'; } catch {}
    img.onerror = () => img.replaceWith(el('div', 'ph'));
    const tx = el('div', 'text');
    tx.append(el('div', 't', b.title || b.url), el('div', 'u', (b.folder ? b.folder + ' · ' : '') + b.url));
    tx.style.cursor = 'pointer';
    tx.onclick = () => api.invoke('bookmark:open', b.url);
    const del = el('button', 'link', 'Remove'); del.onclick = () => api.invoke('bookmark:remove', b.url);
    it.append(img, tx, del);
    list.appendChild(it);
  });
}

api.on('settings:update', (s) => { snap = s; render(); });
api.on('settings:theme', (t) => { document.documentElement.dataset.theme = t; });
api.on('settings:section', (id) => go(id));

api.invoke('settings:get').then(s => {
  snap = s; render();
  const hash = location.hash.slice(1);
  if (hash) setTimeout(() => go(hash), 50); else mark('appearance');
});
