// Slim tab rail: favicons in a column; on hover it widens (over the page) and shows titles.
const api = window.shpak;
const list = document.getElementById('list');
const glider = document.getElementById('glider');
let state = { tabs: [], activeId: null };
const rows = new Map(); // tab id -> element
let dragId = null;

const GLYPH = {
  spark: '<svg viewBox="0 0 24 24"><path d="M12 3.5c.6 4.6 3.9 7.9 8.5 8.5-4.6.6-7.9 3.9-8.5 8.5-.6-4.6-3.9-7.9-8.5-8.5 4.6-.6 7.9-3.9 8.5-8.5z"/></svg>',
  mask: '<svg viewBox="0 0 24 24"><path d="M3 10.5c3-1.6 6-2 9-2s6 .4 9 2c-.2 3.6-2.2 6-4.8 6-1.8 0-2.8-1.3-4.2-1.3S9.6 16.5 7.8 16.5C5.2 16.5 3.2 14.1 3 10.5z"/><circle cx="8.3" cy="12" r="1.4" class="eye"/><circle cx="15.7" cy="12" r="1.4" class="eye"/></svg>'
};

// ───── open on hover ─────
let openT = null, closeT = null, open = false;
function setOpen(v) {
  if (v === open) return;
  open = v;
  clearTimeout(closeT);
  if (v) { api.cmd('rail-expand', true); requestAnimationFrame(() => document.body.classList.add('open')); }
  else { document.body.classList.remove('open'); closeT = setTimeout(() => api.cmd('rail-expand', false), 270); }
}
document.getElementById('panel').addEventListener('mouseenter', () => { clearTimeout(openT); openT = setTimeout(() => setOpen(true), 220); });
document.getElementById('panel').addEventListener('mouseleave', () => { clearTimeout(openT); openT = setTimeout(() => setOpen(false), 160); });
document.getElementById('new').onclick = () => api.cmd('new-tab');

// ───── rows ─────
function row(id) {
  const el = document.createElement('div');
  el.className = 'tab entering'; el.draggable = true; el.dataset.id = id;
  el.innerHTML = `<span class="ico"><span class="fav"></span></span><span class="lbl"></span>
    <span class="audio" title="Mute / unmute"><svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path class="w" d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 1 1 0 11"/><path class="x" d="M16 9.5l5 5M21 9.5l-5 5"/></svg></span>
    <span class="close" title="Close tab (Ctrl+W)"><svg viewBox="0 0 24 24"><path d="M7.5 7.5l9 9M16.5 7.5l-9 9"/></svg></span>`;
  el.addEventListener('mousedown', (e) => {
    if (e.target.closest('.close')) { e.stopPropagation(); if (e.button === 0) api.cmd('close-tab', id); return; }
    if (e.target.closest('.audio')) { e.stopPropagation(); if (e.button === 0) api.cmd('mute', id); return; }
    if (e.button === 0) api.cmd('activate', id);
    if (e.button === 1) { e.preventDefault(); api.cmd('close-tab', id); }
  });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); api.cmd('tab-menu', id); });
  el.addEventListener('dragstart', (e) => { dragId = id; el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
  el.addEventListener('dragend', () => { dragId = null; el.classList.remove('dragging'); clearDrop(); });
  el.addEventListener('dragover', (e) => {
    if (dragId == null || dragId === id) return;
    e.preventDefault(); clearDrop();
    const r = el.getBoundingClientRect();
    el.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
  });
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    if (dragId == null || dragId === id) return;
    const after = el.classList.contains('drop-after');
    const ids = state.tabs.map(t => t.id).filter(x => x !== dragId);
    api.cmd('move-tab', dragId, ids.indexOf(id) + (after ? 1 : 0));
    clearDrop();
  });
  return el;
}
function clearDrop() { list.querySelectorAll('.drop-before,.drop-after').forEach(x => x.classList.remove('drop-before', 'drop-after')); }

function update(el, t) {
  const empty = !t.url && !t.loading;
  for (const [c, v] of [['active', t.id === state.activeId], ['pinned', t.pinned], ['loading', t.loading], ['audible', t.audible || t.muted],
    ['muted', t.muted], ['private', t.private], ['discarded', t.discarded], ['empty', empty]]) el.classList.toggle(c, !!v);
  const label = empty ? (t.private ? 'Private tab' : 'Start page') : t.title;
  const lbl = el.querySelector('.lbl'); if (lbl.textContent !== label) lbl.textContent = label;
  el.title = empty ? label : t.title + (t.url ? '\n' + t.url : '');

  const fav = el.querySelector('.fav');
  const key = [t.favicon, t.url, t.private, empty].join('|');
  if (fav.dataset.k === key) return;
  fav.dataset.k = key;
  fav.className = 'fav'; fav.style.backgroundImage = ''; fav.innerHTML = '';
  if (empty || (t.private && !t.favicon)) { fav.classList.add('glyph'); fav.innerHTML = empty && !t.private ? GLYPH.spark : GLYPH.mask; return; }
  const letter = () => {
    fav.classList.add('letter');
    let ch = '•'; try { ch = new URL(t.url).hostname.replace(/^www\./, '')[0].toUpperCase(); } catch { ch = (t.title || '•')[0].toUpperCase(); }
    fav.textContent = ch;
  };
  letter();
  if (t.favicon) {
    const img = new Image();
    img.onload = () => { if (fav.dataset.k !== key) return; fav.classList.remove('letter'); fav.textContent = ''; fav.style.backgroundImage = `url("${t.favicon.replace(/"/g, '%22')}")`; };
    img.src = t.favicon;
  }
}

function render() {
  document.body.dataset.theme = state.theme || 'light';
  const live = new Set(state.tabs.map(t => t.id));
  for (const [id, el] of rows) {
    if (live.has(id)) continue;
    rows.delete(id); el.classList.add('leaving'); el.classList.remove('active');
    setTimeout(() => { el.remove(); moveGlider(); }, 240);
  }
  let ref = glider, sawPinned = false, sep = list.querySelector('.sep');
  const seq = [];
  for (const t of state.tabs) {
    if (sawPinned && !t.pinned) { if (!sep) { sep = document.createElement('div'); sep.className = 'sep'; } seq.push(sep); sawPinned = false; }
    if (t.pinned) sawPinned = true;
    let el = rows.get(t.id);
    if (!el) { el = row(t.id); rows.set(t.id, el); }
    update(el, t); seq.push(el);
  }
  if (sep && !seq.includes(sep)) sep.remove();
  for (const node of seq) {
    if (ref.nextSibling !== node) list.insertBefore(node, ref.nextSibling);
    ref = node;
    while (ref.nextSibling && ref.nextSibling.classList?.contains('leaving')) ref = ref.nextSibling;
  }
  requestAnimationFrame(() => requestAnimationFrame(() => { list.querySelectorAll('.tab.entering').forEach(x => x.classList.remove('entering')); moveGlider(); }));
  moveGlider();
  const a = list.querySelector('.tab.active');
  if (a) { if (a.offsetTop < list.scrollTop) list.scrollTop = a.offsetTop - 4; else if (a.offsetTop + a.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = a.offsetTop + a.offsetHeight - list.clientHeight + 4; }
}

// highlight that glides between tabs (spring)
const sp = { y: 0, v: 0, h: 40, running: false, shown: false };
function moveGlider() {
  const a = list.querySelector('.tab.active:not(.leaving)');
  if (!a) { glider.style.opacity = '0'; sp.shown = false; return; }
  if (!sp.shown) { sp.y = a.offsetTop; sp.v = 0; sp.shown = true; glider.style.opacity = '1'; glider.style.transform = `translateY(${sp.y}px)`; }
  if (sp.running) return;
  sp.running = true;
  let last = performance.now(), still = 0;
  const step = (now) => {
    const dt = Math.min(0.032, (now - last) / 1000); last = now;
    const el = list.querySelector('.tab.active:not(.leaving)');
    if (!el) { sp.running = false; return; }
    const ty = el.offsetTop;
    sp.v += ((ty - sp.y) * 520 - sp.v * 30) * dt; sp.y += sp.v * dt;
    glider.style.transform = `translateY(${sp.y.toFixed(2)}px)`;
    glider.style.height = el.offsetHeight + 'px';
    still = Math.abs(ty - sp.y) < 0.3 && Math.abs(sp.v) < 2 ? still + 1 : 0;
    if (still > 6) { sp.running = false; sp.y = ty; glider.style.transform = `translateY(${ty}px)`; return; }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

api.on('state', (s) => { state = s; render(); });
