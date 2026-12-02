const api = window.shpakInternal;
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const ICON = {
  x: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M9 6v12M15 6v12"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>'
};
let snap = null;
document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') || 'dim';

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2200);
}
const favicon = (url) => { try { return `url("${new URL(url).origin}/favicon.ico")`; } catch { return 'none'; } };
const host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
const fmtBytes = (n) => !n ? '0 B' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB';
function iconBtn(svg, title, fn, show) { const b = el('button', 'btn' + (show ? ' show' : '')); b.innerHTML = svg; b.title = title; b.onclick = (e) => { e.stopPropagation(); fn(); }; return b; }
function iconBox(url, big) {
  const d = el('div', 'ic' + (big ? ' big' : ''));
  const img = new Image();
  img.onload = () => { d.style.backgroundImage = `url("${img.src}")`; };
  try { img.src = new URL(url).origin + '/favicon.ico'; } catch {}
  return d;
}

// ───── navigation between sections ─────
const SECTIONS = ['history', 'downloads', 'bookmarks', 'extensions'];
function show(id) {
  if (!SECTIONS.includes(id)) id = 'history';
  document.querySelectorAll('section').forEach(s => s.classList.toggle('on', s.id === id));
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.s === id));
  document.title = id[0].toUpperCase() + id.slice(1);
  // tell the browser chrome which section is open (address bar shows shpak://<section>)
  location.hash = id;
  if (id === 'history') loadHistory(true);
  setTimeout(() => $(`#${id} .search`)?.focus(), 30);
}
document.querySelectorAll('#nav a').forEach(a => a.onclick = () => show(a.dataset.s));

// ───── history ─────
let hItems = [], hBefore = Infinity, hVersion = '';
async function loadHistory(reset) {
  if (reset) { hItems = []; hBefore = Infinity; }
  const page = await api.invoke('history:query', { q: $('#h-q').value, before: hBefore, limit: 150 });
  hItems = hItems.concat(page);
  if (page.length) hBefore = page[page.length - 1].t;
  $('#h-more').hidden = page.length < 150;
  renderHistory();
}
function dayLabel(t) {
  const d = new Date(t), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
  const date = d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() !== today.getFullYear() ? 'numeric' : undefined });
  return diff === 0 ? 'Today — ' + date : diff === 1 ? 'Yesterday — ' + date : date;
}
function renderHistory() {
  const box = $('#h-list'); box.textContent = '';
  if (!hItems.length) { box.appendChild(el('div', 'card')).appendChild(el('div', 'empty', $('#h-q').value ? 'Nothing found' : 'Pages you visit will show up here')); return; }
  let card = null, day = '';
  for (const v of hItems) {
    const dl = dayLabel(v.t);
    if (dl !== day) { day = dl; card = el('div', 'card'); card.appendChild(el('div', 'day', dl)); box.appendChild(card); }
    const it = el('div', 'item');
    it.appendChild(el('div', 'time', new Date(v.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })));
    it.appendChild(iconBox(v.url));
    const tx = el('div', 'text');
    const t = el('div', 't link', v.title || v.url); t.onclick = () => api.invoke('bookmark:open', v.url);
    tx.append(t, el('div', 'u', host(v.url)));
    it.appendChild(tx);
    it.appendChild(iconBtn(ICON.x, 'Remove from history', async () => { await api.invoke('history:remove', v.url, v.t); hItems = hItems.filter(x => x !== v); renderHistory(); }));
    card.appendChild(it);
  }
}
let hTimer; $('#h-q').addEventListener('input', () => { clearTimeout(hTimer); hTimer = setTimeout(() => loadHistory(true), 150); });
$('#h-more').onclick = () => loadHistory(false);
$('#h-clear').onclick = () => api.invoke('bookmark:open', 'shpak://settings#privacy');

// ───── downloads ─────
function renderDownloads() {
  const box = $('#d-list'); box.textContent = '';
  const q = $('#d-q').value.trim().toLowerCase();
  const list = snap.downloads.filter(d => !q || (d.filename + ' ' + d.url).toLowerCase().includes(q));
  if (!list.length) { box.appendChild(el('div', 'empty', q ? 'Nothing found' : 'Files you download will show up here')); return; }
  for (const d of list) {
    const it = el('div', 'item');
    it.appendChild(iconBox(d.url, true));
    const tx = el('div', 'text');
    const name = el('div', 't' + (d.state === 'completed' ? ' link' : ''), d.filename);
    if (d.state === 'completed') name.onclick = () => api.invoke('downloads:open', d.path);
    let status;
    if (d.state === 'progressing') {
      const pct = d.total ? Math.round(100 * d.received / d.total) : null;
      status = d.paused ? `Paused · ${fmtBytes(d.received)}${d.total ? ' of ' + fmtBytes(d.total) : ''}`
        : `${fmtBytes(d.received)}${d.total ? ' of ' + fmtBytes(d.total) : ''}${d.speed ? ' · ' + fmtBytes(d.speed) + '/s' : ''}${pct != null ? ' · ' + pct + '%' : ''}`;
    } else status = d.state === 'completed' ? `${fmtBytes(d.total || d.received)} · ${host(d.url)}` : d.state === 'cancelled' ? 'Cancelled' : 'Failed';
    tx.append(name, el('div', 'u', status));
    if (d.state === 'progressing') { const bar = el('div', 'bar'); const i = el('i'); i.style.width = d.total ? (100 * d.received / d.total).toFixed(1) + '%' : '30%'; bar.appendChild(i); tx.appendChild(bar); }
    it.appendChild(tx);
    if (d.state === 'progressing') {
      it.appendChild(d.paused ? iconBtn(ICON.play, 'Resume', () => api.invoke('downloads:action', d.id, 'resume'), true) : iconBtn(ICON.pause, 'Pause', () => api.invoke('downloads:action', d.id, 'pause'), true));
      it.appendChild(iconBtn(ICON.x, 'Cancel', () => api.invoke('downloads:action', d.id, 'cancel'), true));
    } else {
      if (d.state === 'completed') it.appendChild(iconBtn(ICON.folder, 'Show in folder', () => api.invoke('downloads:show', d.path)));
      else it.appendChild(iconBtn(ICON.retry, 'Retry', () => api.invoke('downloads:action', d.id, 'retry'), true));
      it.appendChild(iconBtn(ICON.x, 'Remove from list', () => api.invoke('downloads:action', d.id, 'remove')));
    }
    box.appendChild(it);
  }
}
$('#d-q').addEventListener('input', renderDownloads);
$('#d-clear').onclick = () => api.invoke('downloads:clear');
$('#d-folder').onclick = () => api.invoke('downloads:open-folder');

// ───── bookmarks ─────
function renderBookmarks() {
  const box = $('#b-list'); box.textContent = '';
  const q = $('#b-q').value.trim().toLowerCase();
  const list = snap.bookmarks.filter(b => !q || (b.title + ' ' + b.url + ' ' + (b.folder || '')).toLowerCase().includes(q));
  if (!list.length) { box.appendChild(el('div', 'card')).appendChild(el('div', 'empty', snap.bookmarks.length ? 'Nothing found' : 'No bookmarks yet — press Ctrl+D on any page, or import them from Chrome')); return; }
  const groups = new Map();
  for (const b of list) { const f = b.folder || ''; if (!groups.has(f)) groups.set(f, []); groups.get(f).push(b); }
  for (const [folder, items] of groups) {
    const card = el('div', 'card');
    card.appendChild(el('div', 'day', folder || 'Bookmarks'));
    for (const b of items.slice(0, 1000)) {
      const it = el('div', 'item');
      it.appendChild(iconBox(b.url));
      const tx = el('div', 'text');
      const t = el('div', 't link', b.title || b.url); t.onclick = () => api.invoke('bookmark:open', b.url);
      tx.append(t, el('div', 'u', b.url));
      it.appendChild(tx);
      it.appendChild(iconBtn(ICON.edit, 'Rename', () => {
        const inp = el('input', 'edit'); inp.value = b.title || '';
        t.replaceWith(inp); inp.focus(); inp.select();
        const done = (save) => { if (save) api.invoke('bookmark:update', b.url, inp.value); else inp.replaceWith(t); };
        inp.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
        inp.onblur = () => done(true);
      }));
      it.appendChild(iconBtn(ICON.x, 'Delete', () => api.invoke('bookmark:remove', b.url)));
      card.appendChild(it);
    }
    box.appendChild(card);
  }
}
$('#b-q').addEventListener('input', renderBookmarks);
$('#b-import').onclick = () => api.invoke('bookmark:open', 'shpak://settings#sync');

// ───── extensions ─────
function renderExtensions() {
  $('#e-adblock').checked = !!snap.settings.adblock;
  const allow = $('#e-allow'); allow.textContent = '';
  for (const h of snap.settings.adblockAllow || []) {
    const r = el('div', 'row');
    const tx = el('div', 'text'); tx.append(el('div', 't', h), el('div', 'desc', 'Ads allowed on this site'));
    const b = el('button', 'link', 'Block again'); b.onclick = () => api.invoke('adblock:unallow', h);
    r.append(el('div', 'ic'), tx, b); allow.appendChild(r);
  }
  const box = $('#e-list'); box.textContent = '';
  if (!snap.extensions.length) { box.appendChild(el('div', 'empty', 'No extensions yet — open the Chrome Web Store to add some')); return; }
  for (const e of snap.extensions) {
    const it = el('div', 'item');
    const ic = el('div', 'ic big'); if (e.icon) ic.style.backgroundImage = `url("${e.icon}")`;
    const tx = el('div', 'text');
    const t = el('div', 't', e.name); t.appendChild(el('span', 'tag', 'v' + e.version)); if (e.unpacked) t.appendChild(el('span', 'tag', 'unpacked'));
    tx.append(t, el('div', 'u', e.description || e.id));
    it.append(ic, tx);
    if (e.options) it.appendChild(iconBtn(ICON.gear, 'Options', () => api.invoke('ext:options', e.id, e.options), true));
    it.appendChild(iconBtn(ICON.x, 'Remove', async () => { if (confirm(`Remove “${e.name}”?`)) { await api.invoke('ext:remove', e.id); toast('Removed'); } }, true));
    box.appendChild(it);
  }
}
$('#e-adblock').onchange = (e) => api.invoke('adblock:set', e.target.checked);
$('#e-store').onclick = () => api.invoke('ext:webstore');
$('#e-update').onclick = async () => { await api.invoke('ext:update'); toast('Extensions are up to date'); };
$('#e-unpacked').onclick = async () => {
  const r = await api.invoke('ext:load-unpacked');
  if (r) toast(r.ok ? `Loaded ${r.name}` : r.error);
};

// ───── wiring ─────
function render() {
  renderDownloads(); renderBookmarks(); renderExtensions();
  if (snap.historyVersion !== hVersion) { const first = !hVersion; hVersion = snap.historyVersion; if (!first && $('#history').classList.contains('on') && !$('#h-q').value) loadHistory(true); }
}
api.on('settings:update', (s) => { snap = s; render(); });
api.on('settings:theme', (t) => { document.documentElement.dataset.theme = t; });
api.on('settings:section', (id) => show(id));
api.invoke('settings:get').then(s => { snap = s; hVersion = s.historyVersion; render(); show(location.hash.slice(1)); });

document.getElementById('page-close').onclick = () => api.invoke('page:close');
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) api.invoke('page:close'); });
