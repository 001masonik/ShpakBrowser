// Toolbar UI: renders tabs + address bar from state pushed by main.
const api = window.shpak;
const $ = (s) => document.querySelector(s);

document.body.classList.add(api.platform === 'darwin' ? 'mac' : api.platform === 'win32' ? 'win' : 'linux');

let state = { tabs: [], activeId: null, compact: false };
let addrFocused = false;

const ICONS = {
  lock: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>',
  warn: '<svg viewBox="0 0 24 24"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>'
};

// ───── buttons ─────
$('#btn-back').onclick = () => api.cmd('back');
$('#btn-forward').onclick = () => api.cmd('forward');
$('#btn-reload').onclick = () => api.cmd(document.body.classList.contains('loading') ? 'stop' : 'reload');
$('#btn-downloads').onclick = () => api.cmd('downloads');
$('#btn-star').onclick = () => api.cmd('bookmark');
$('#btn-menu').onclick = (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  api.cmd('app-menu', r.right - 220, r.bottom + 4);
};
$('#btn-palette').onclick = () => api.cmd('palette');
$('#btn-compact').onclick = () => api.cmd('toggle-compact');

// ───── address bar ─────
const form = $('#address'), input = $('#addr-input'), display = $('#addr-display'), icon = $('#addr-icon');

form.querySelector('.field').addEventListener('mousedown', (e) => {
  if (e.target !== input) { e.preventDefault(); focusAddress(true); }
});

// ───── window controls ─────
$('#wc-min').onclick = () => api.cmd('win-min');
$('#wc-max').onclick = () => api.cmd('win-max');
$('#wc-close').onclick = () => api.cmd('win-close');
input.addEventListener('focus', () => { addrFocused = true; form.classList.add('focused'); });
input.addEventListener('blur', () => {
  addrFocused = false; form.classList.remove('focused');
  render(); // restore pretty display
  maybeHideToolbar();
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { input.value = activeTab()?.url || ''; api.cmd('activate', state.activeId); }
});
form.addEventListener('submit', (e) => {
  e.preventDefault();
  const v = input.value.trim();
  if (!v) return;
  // Alt+Enter → open in a new tab
  api.cmd('navigate', v, !!e.submitter?.altKey || submitWithAlt);
  submitWithAlt = false;
  input.blur();
});
let submitWithAlt = false;
input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitWithAlt = e.altKey; });

function focusAddress(selectAll) {
  addrFocused = true;
  form.classList.add('focused');
  input.value = activeTab()?.url || '';
  input.focus();
  if (selectAll) input.select();
}
api.on('focus-address', (selectAll) => focusAddress(selectAll));
api.on('blur-address', () => {
  // the page took focus: drop the editing state even if the DOM still thinks the input is focused
  addrFocused = false;
  form.classList.remove('focused');
  input.blur();
  render();
  maybeHideToolbar();
});

const activeTab = () => state.tabs.find(t => t.id === state.activeId);

function prettyUrl(url) {
  if (url.startsWith('shpak://')) return { host: url.replace('shpak://', '').replace(/^./, c => c.toUpperCase()).split('#')[0], rest: '' };
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return { host: url, rest: '' };
    const host = u.host.replace(/^www\./, '');
    let rest = (u.pathname === '/' ? '' : u.pathname) + u.search;
    if (rest.length > 60) rest = rest.slice(0, 60) + '…';
    return { host, rest };
  } catch { return { host: url, rest: '' }; }
}
function searchQueryOf(url) {
  try {
    const u = new URL(url);
    if (/(^|\.)google\.[a-z.]+$/.test(u.hostname) && u.pathname === '/search') return u.searchParams.get('q');
    if (/duckduckgo\.com$/.test(u.hostname)) return u.searchParams.get('q');
  } catch {}
  return null;
}

// ───── tabs ─────
const tabsEl = $('#tabs');
let dragId = null;

function chipFor(t) {
  const el = document.createElement('div');
  el.className = 'chip' + (t.id === state.activeId ? ' active' : '') + (t.pinned ? ' pinned' : '') + (t.loading ? ' loading' : '');
  el.title = t.title + (t.url ? '\n' + t.url : '');
  el.draggable = true;
  el.dataset.id = t.id;

  const fav = document.createElement('div');
  fav.className = 'fav';
  const letter = () => {
    fav.classList.add('letter');
    let ch = '•';
    try { ch = new URL(t.url).hostname.replace(/^www\./, '')[0].toUpperCase(); } catch { ch = (t.title || '+')[0].toUpperCase(); }
    fav.textContent = t.url ? ch : '+';
  };
  if (t.favicon) {
    const img = new Image();
    img.onload = () => { fav.style.backgroundImage = `url("${t.favicon.replace(/"/g, '%22')}")`; };
    img.onerror = letter;
    img.src = t.favicon;
  } else letter();
  el.appendChild(fav);

  const title = document.createElement('span');
  title.className = 'title';
  title.textContent = t.title;
  el.appendChild(title);

  el.addEventListener('mousedown', (e) => {
    if (e.button === 0) api.cmd('activate', t.id);
    if (e.button === 1) { e.preventDefault(); api.cmd('close-tab', t.id); }
  });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); api.cmd('tab-menu', t.id); });

  // drag to reorder
  el.addEventListener('dragstart', (e) => { dragId = t.id; el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
  el.addEventListener('dragend', () => { dragId = null; clearDrop(); el.classList.remove('dragging'); });
  el.addEventListener('dragover', (e) => {
    if (dragId == null || dragId === t.id) return;
    e.preventDefault();
    clearDrop();
    const r = el.getBoundingClientRect();
    el.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-before' : 'drop-after');
  });
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    if (dragId == null || dragId === t.id) return;
    const after = el.classList.contains('drop-after');
    const ids = state.tabs.map(x => x.id).filter(id => id !== dragId);
    let idx = ids.indexOf(t.id) + (after ? 1 : 0);
    api.cmd('move-tab', dragId, idx);
    clearDrop();
  });
  return el;
}
function clearDrop() { tabsEl.querySelectorAll('.drop-before,.drop-after').forEach(c => c.classList.remove('drop-before', 'drop-after')); }

// mouse wheel over tabs scrolls horizontally
tabsEl.addEventListener('wheel', (e) => { tabsEl.scrollLeft += e.deltaY + e.deltaX; }, { passive: true });
// double-click on empty strip → new tab
tabsEl.addEventListener('dblclick', (e) => { if (e.target === tabsEl) api.cmd('new-tab'); });

// ───── render ─────
function render() {
  const t = activeTab();
  document.body.classList.toggle('loading', !!t?.loading);
  document.body.classList.toggle('compact', !!state.compact);
  document.body.classList.toggle('revealed', !!state.revealed);
  document.body.classList.toggle('maximized', !!state.maximized);
  document.body.classList.toggle('downloading', !!state.downloading);
  document.body.dataset.theme = state.theme || 'dim';
  $('#btn-downloads').hidden = !state.hasDownloads;
  const star = $('#btn-star');
  star.hidden = !/^https?:/.test(t?.url || '');
  star.classList.toggle('on', !!state.bookmarked);
  star.title = state.bookmarked ? 'Remove bookmark (Ctrl+D)' : 'Bookmark (Ctrl+D)';
  $('#btn-back').disabled = !t?.canBack;
  $('#btn-forward').disabled = !t?.canForward;

  // tabs
  tabsEl.textContent = '';
  let sawPinned = false;
  state.tabs.forEach(tab => {
    if (sawPinned && !tab.pinned) { tabsEl.appendChild(Object.assign(document.createElement('div'), { className: 'tabs-sep' })); sawPinned = false; }
    if (tab.pinned) sawPinned = true;
    tabsEl.appendChild(chipFor(tab));
  });
  const add = document.createElement('button');
  add.className = 'tab-add'; add.title = 'New tab (Ctrl+T)';
  add.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg>';
  add.onclick = () => api.cmd('new-tab');
  tabsEl.appendChild(add);
  tabsEl.querySelector('.chip.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });

  // address
  const url = t?.url || '';
  form.classList.toggle('empty', !url);
  if (!addrFocused) {
    input.value = url;
    const q = searchQueryOf(url);
    display.textContent = '';
    if (q) {
      display.append(Object.assign(document.createElement('span'), { className: 'host', textContent: q }));
      icon.innerHTML = ICONS.search; icon.className = 'addr-icon';
    } else {
      const p = prettyUrl(url);
      display.append(
        Object.assign(document.createElement('span'), { className: 'host', textContent: p.host }),
        Object.assign(document.createElement('span'), { className: 'rest', textContent: p.rest })
      );
      const secure = url.startsWith('https:');
      icon.innerHTML = !url ? ICONS.search : url.startsWith('shpak://') ? ICONS.gear : secure ? ICONS.lock : (url.startsWith('http:') ? ICONS.warn : ICONS.globe);
      icon.className = 'addr-icon' + (secure ? ' secure' : '');
    }
  }
  document.title = t ? `${t.title} — Shpak Browser` : 'Shpak Browser';
}

api.on('state', (s) => { state = s; render(); });

// ───── compact mode: reveal on hover at the top edge ─────
let hideTimer = null;
$('#reveal-strip').addEventListener('mouseenter', () => api.cmd('reveal', true));
$('#toolbar').addEventListener('mouseenter', () => clearTimeout(hideTimer));
$('#toolbar').addEventListener('mouseleave', maybeHideToolbar);
function maybeHideToolbar() {
  if (!state.compact) return;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if (!addrFocused) api.cmd('reveal', false); }, 450);
}
