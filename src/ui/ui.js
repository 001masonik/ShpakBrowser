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

const chips = new Map(); // tab id -> chip element (kept between renders so CSS can animate)

function createChip(id) {
  const el = document.createElement('div');
  el.className = 'chip entering';
  el.draggable = true;
  el.dataset.id = id;
  const fav = document.createElement('div'); fav.className = 'fav';
  const title = document.createElement('span'); title.className = 'title';
  const audio = document.createElement('span'); audio.className = 'audio'; audio.title = 'Mute / unmute';
  audio.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path class="w" d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/><path class="x" d="M16 9.5l5 5M21 9.5l-5 5"/></svg>';
  const close = document.createElement('span'); close.className = 'close'; close.title = 'Close tab (Ctrl+W)';
  close.innerHTML = '<svg viewBox="0 0 24 24"><path d="M7.5 7.5l9 9M16.5 7.5l-9 9"/></svg>';
  el.append(fav, title, audio, close);
  close.addEventListener('mousedown', (e) => { e.stopPropagation(); if (e.button === 0) api.cmd('close-tab', id); });
  audio.addEventListener('mousedown', (e) => { e.stopPropagation(); if (e.button === 0) api.cmd('mute', id); });

  el.addEventListener('mousedown', (e) => {
    if (e.button === 0) api.cmd('activate', id);
    if (e.button === 1) { e.preventDefault(); api.cmd('close-tab', id); }
  });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); api.cmd('tab-menu', id); });

  // drag to reorder
  el.addEventListener('dragstart', (e) => { dragId = id; el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
  el.addEventListener('dragend', () => { dragId = null; clearDrop(); el.classList.remove('dragging'); });
  el.addEventListener('dragover', (e) => {
    if (dragId == null || dragId === id) return;
    e.preventDefault();
    clearDrop();
    const r = el.getBoundingClientRect();
    el.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-before' : 'drop-after');
  });
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    if (dragId == null || dragId === id) return;
    const after = el.classList.contains('drop-after');
    const ids = state.tabs.map(x => x.id).filter(x => x !== dragId);
    api.cmd('move-tab', dragId, ids.indexOf(id) + (after ? 1 : 0));
    clearDrop();
  });
  return el;
}

const GLYPH = {
  spark: '<svg viewBox="0 0 24 24"><path d="M12 3.5c.6 4.6 3.9 7.9 8.5 8.5-4.6.6-7.9 3.9-8.5 8.5-.6-4.6-3.9-7.9-8.5-8.5 4.6-.6 7.9-3.9 8.5-8.5z"/></svg>',
  mask: '<svg viewBox="0 0 24 24"><path d="M3 10.5c3-1.6 6-2 9-2s6 .4 9 2c-.2 3.6-2.2 6-4.8 6-1.8 0-2.8-1.3-4.2-1.3S9.6 16.5 7.8 16.5C5.2 16.5 3.2 14.1 3 10.5z"/><circle cx="8.3" cy="12" r="1.4" class="eye"/><circle cx="15.7" cy="12" r="1.4" class="eye"/></svg>'
};

function updateChip(el, t) {
  el.classList.toggle('active', t.id === state.activeId);
  el.classList.toggle('pinned', !!t.pinned);
  el.classList.toggle('loading', !!t.loading);
  el.classList.toggle('audible', !!t.audible || !!t.muted);
  el.classList.toggle('muted', !!t.muted);
  el.classList.toggle('private', !!t.private);
  el.classList.toggle('discarded', !!t.discarded);
  // an empty tab is just a small glyph, not a "New Tab" label
  const empty = !t.url && !t.loading;
  el.classList.toggle('empty', empty);
  const label = empty ? (t.private ? 'Private' : 'Start') : t.title;
  el.title = empty ? (t.private ? 'Private tab' : 'Start page') : t.title + (t.url ? '\n' + t.url : '');
  const title = el.querySelector('.title');
  if (title.textContent !== label) title.textContent = label;

  const fav = el.querySelector('.fav');
  const favKey = (t.favicon || '') + '|' + (t.url || '') + '|' + (t.private ? 'p' : '');
  if (fav.dataset.k === favKey) return;
  fav.dataset.k = favKey;
  if (empty) {
    fav.classList.remove('letter'); fav.style.backgroundImage = '';
    fav.innerHTML = t.private ? GLYPH.mask : GLYPH.spark;
    fav.classList.add('glyph');
    return;
  }
  fav.classList.remove('glyph');
  if (t.private && !t.favicon) { fav.classList.remove('letter'); fav.style.backgroundImage = ''; fav.innerHTML = GLYPH.mask; fav.classList.add('glyph'); return; }
  fav.innerHTML = '';
  const letter = () => {
    fav.style.backgroundImage = '';
    fav.classList.add('letter');
    let ch = '•';
    try { ch = new URL(t.url).hostname.replace(/^www\./, '')[0].toUpperCase(); } catch { ch = (t.title || '+')[0].toUpperCase(); }
    fav.textContent = t.url ? ch : '+';
  };
  if (t.favicon) {
    const img = new Image();
    letter(); // show the letter until the icon has loaded
    img.onload = () => { if (fav.dataset.k !== favKey) return; fav.classList.remove('letter'); fav.textContent = ''; fav.style.backgroundImage = `url("${t.favicon.replace(/"/g, '%22')}")`; };
    img.onerror = () => { if (fav.dataset.k === favKey) letter(); };
    img.src = t.favicon;
  } else letter();
}

// The highlight behind the active tab is one element that flies between tabs (spring animation).
const glider = document.createElement('div');
glider.className = 'tab-glider';
const spring = { x: 0, y: 0, w: 0, h: 0, vx: 0, vy: 0, vw: 0, vh: 0, running: false, shown: false };
function paintGlider() {
  glider.style.transform = `translate(${spring.x.toFixed(2)}px, ${spring.y.toFixed(2)}px)`;
  glider.style.width = Math.max(0, spring.w).toFixed(2) + 'px';
  glider.style.height = Math.max(0, spring.h).toFixed(2) + 'px';
}
function moveGlider(instant) {
  const a = tabsEl.querySelector('.chip.active:not(.leaving)');
  if (!a) { glider.style.opacity = '0'; spring.shown = false; return; }
  if (!spring.shown || instant) {
    Object.assign(spring, { x: a.offsetLeft, y: a.offsetTop, w: a.offsetWidth, h: a.offsetHeight, vx: 0, vy: 0, vw: 0, vh: 0, shown: true });
    glider.style.opacity = '1'; paintGlider();
  }
  if (spring.running) return;
  spring.running = true;
  let last = performance.now(), still = 0;
  const step = (now) => {
    const dt = Math.min(0.032, (now - last) / 1000); last = now;
    const el = tabsEl.querySelector('.chip.active:not(.leaving)');
    if (!el) { spring.running = false; return; }
    const T = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }; // follow the chip while it animates
    const k = 520, d = 30;                                                                  // stiffness / damping → slight overshoot
    let done = true;
    for (const p of ['x', 'y', 'w', 'h']) {
      const v = 'v' + p;
      spring[v] += ((T[p] - spring[p]) * k - spring[v] * d) * dt;
      spring[p] += spring[v] * dt;
      if (Math.abs(T[p] - spring[p]) > 0.3 || Math.abs(spring[v]) > 2) done = false;
    }
    paintGlider();
    still = done ? still + 1 : 0;
    if (still > 6) { spring.running = false; Object.assign(spring, T); paintGlider(); return; }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function renderTabs() {
  // FLIP: remember where existing chips were
  const before = new Map();
  for (const [id, el] of chips) before.set(id, el.getBoundingClientRect().left);

  const live = new Set(state.tabs.map(t => t.id));
  // closing tabs shrink away
  for (const [id, el] of chips) {
    if (live.has(id)) continue;
    chips.delete(id);
    el.classList.add('leaving'); el.classList.remove('active');
    el.style.pointerEvents = 'none';
    setTimeout(() => { el.remove(); moveGlider(); }, 260);
  }

  const seq = [];
  let sawPinned = false, sep = tabsEl.querySelector('.tabs-sep');
  state.tabs.forEach(t => {
    if (sawPinned && !t.pinned) {
      if (!sep) { sep = document.createElement('div'); sep.className = 'tabs-sep'; }
      seq.push(sep); sawPinned = false;
    }
    if (t.pinned) sawPinned = true;
    let el = chips.get(t.id);
    if (!el) { el = createChip(t.id); chips.set(t.id, el); }
    updateChip(el, t);
    seq.push(el);
  });
  if (sep && !seq.includes(sep)) { sep.remove(); sep = null; }
  let add = tabsEl.querySelector('.tab-add');
  if (!add) {
    add = document.createElement('button');
    add.className = 'tab-add'; add.title = 'New tab (Ctrl+T)';
    add.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg>';
    add.onclick = () => api.cmd('new-tab');
  }
  seq.push(add);
  if (!glider.parentNode) tabsEl.prepend(glider);

  // put elements in order (leaving chips stay where they are until removed)
  let ref = glider;
  for (const node of seq) {
    if (ref.nextSibling !== node) tabsEl.insertBefore(node, ref.nextSibling);
    ref = node;
    while (ref.nextSibling && ref.nextSibling.classList?.contains('leaving')) ref = ref.nextSibling;
  }

  // FLIP: slide moved chips from old to new position
  for (const [id, el] of chips) {
    const old = before.get(id);
    if (old == null) continue;
    const dx = old - el.getBoundingClientRect().left;
    if (Math.abs(dx) < 1) continue;
    el.style.transition = 'none';
    el.style.transform = `translateX(${dx}px)`;
    requestAnimationFrame(() => { el.style.transition = ''; el.style.transform = ''; });
  }
  // new chips grow in
  requestAnimationFrame(() => requestAnimationFrame(() => {
    tabsEl.querySelectorAll('.chip.entering').forEach(c => c.classList.remove('entering'));
    moveGlider();
  }));
  moveGlider();
  revealActiveTab();
}

// keep the active tab in view by scrolling only the tab strip (scrollIntoView would also scroll the page)
function revealActiveTab() {
  const a = tabsEl.querySelector('.chip.active'); if (!a) return;
  if (currentLayout !== 'top') {
    if (a.offsetTop < tabsEl.scrollTop) tabsEl.scrollTop = a.offsetTop - 4;
    else if (a.offsetTop + a.offsetHeight > tabsEl.scrollTop + tabsEl.clientHeight) tabsEl.scrollTop = a.offsetTop + a.offsetHeight - tabsEl.clientHeight + 4;
  } else {
    if (a.offsetLeft < tabsEl.scrollLeft) tabsEl.scrollLeft = a.offsetLeft - 4;
    else if (a.offsetLeft + a.offsetWidth > tabsEl.scrollLeft + tabsEl.clientWidth) tabsEl.scrollLeft = a.offsetLeft + a.offsetWidth - tabsEl.clientWidth + 4;
  }
}

// ───── tab layout: on top or in a sidebar ─────
let currentLayout = 'top';
function applyLayout(layout) {
  if (layout === currentLayout) return;
  const wasVertical = currentLayout !== 'top';
  currentLayout = layout;
  const vertical = layout !== 'top';
  document.body.classList.toggle('vtabs', vertical);
  document.body.classList.toggle('rail', layout === 'rail');
  if (vertical === wasVertical) { requestAnimationFrame(() => moveGlider(true)); reportGeometry(); return; }
  if (vertical) {
    $('#side-tabs-slot').replaceWith(tabsEl);
    $('.row-top').insertBefore(form, $('.side.right'));
  } else {
    const slot = document.createElement('div'); slot.id = 'side-tabs-slot';
    tabsEl.replaceWith(slot);
    $('.row-top').insertBefore(tabsEl, $('.side.right'));
    $('.row-address').appendChild(form);
  }
  requestAnimationFrame(() => moveGlider(true));
  reportGeometry();
}
$('#side-new').onclick = () => api.cmd('new-tab');
$('#btn-tabsearch').onclick = () => api.cmd('palette');
$('#btn-shield').onclick = () => api.cmd('shield-toggle');
function clearDrop() { tabsEl.querySelectorAll('.drop-before,.drop-after').forEach(c => c.classList.remove('drop-before', 'drop-after')); }

// mouse wheel over tabs scrolls horizontally
tabsEl.addEventListener('wheel', (e) => { if (currentLayout === 'top') tabsEl.scrollLeft += e.deltaY + e.deltaX; }, { passive: true });
// double-click on empty strip → new tab
tabsEl.addEventListener('dblclick', (e) => { if (e.target === tabsEl) api.cmd('new-tab'); });

// ───── render ─────
function render() {
  const t = activeTab();
  document.body.classList.toggle('loading', !!t?.loading);
  document.body.classList.toggle('private-active', !!t?.private);
  document.body.classList.toggle('compact', !!state.compact);
  document.body.classList.toggle('revealed', !!state.revealed);
  document.body.classList.toggle('maximized', !!state.maximized);
  document.body.classList.toggle('downloading', !!state.downloading);
  document.body.dataset.theme = state.theme || 'dim';
  applyLayout(state.tabLayout || 'top');
  const sh = state.shield, shb = $('#btn-shield');
  shb.hidden = !sh || !sh.available;
  if (sh) {
    shb.classList.toggle('off', !sh.on);
    $('#shield-count').textContent = sh.on && sh.count ? (sh.count > 99 ? '99+' : sh.count) : '';
    shb.title = sh.on ? `Shield: ${sh.count} ads & trackers blocked on ${sh.host}. Click to allow ads on this site.` : `Shield is off for ${sh.host}. Click to turn it on.`;
  }
  $('#ext-actions').hidden = !state.hasExtensions;
  $('#btn-downloads').hidden = !state.hasDownloads;
  const star = $('#btn-star');
  star.hidden = !/^https?:/.test(t?.url || '');
  star.classList.toggle('on', !!state.bookmarked);
  star.title = state.bookmarked ? 'Remove bookmark (Ctrl+D)' : 'Bookmark (Ctrl+D)';
  $('#btn-back').disabled = !t?.canBack;
  $('#btn-forward').disabled = !t?.canForward;

  renderTabs();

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

addEventListener('resize', () => moveGlider(true));
tabsEl.addEventListener('scroll', () => {}, { passive: true });

// tell the main process where the address bar is (the Dynamic Island docks next to it)
let geoT = null;
function reportGeometry() {
  clearTimeout(geoT);
  geoT = setTimeout(() => {
    const r = form.getBoundingClientRect();
    api.cmd('ui-geometry', r.left, r.top, r.width, r.height);
  }, 60);
}
new ResizeObserver(reportGeometry).observe(form);
addEventListener('resize', reportGeometry);
reportGeometry();
