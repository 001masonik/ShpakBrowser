// Command palette (Ctrl+K): tabs, history, commands, or go to URL / search.
const api = window.shpak;
const q = document.getElementById('q');
const list = document.getElementById('list');
let items = [];
let sel = 0;
let seq = 0;

const KIND = { tab: 'Tab', history: 'History', bookmark: 'Bookmark', remote: 'Other device', cmd: 'Command', go: '' };
const GLYPH = { cmd: '⌘', go: '→', history: '↺', tab: '▢', bookmark: '★', remote: '⇄' };

async function refresh() {
  const my = ++seq;
  const res = await api.paletteQuery(q.value);
  if (my !== seq) return; // a newer query already ran
  items = res; sel = 0; draw();
}

function draw() {
  list.textContent = '';
  if (!items.length) {
    list.innerHTML = '<div class="empty">Nothing found</div>';
    return;
  }
  items.forEach((it, i) => {
    const li = document.createElement('li');
    if (i === sel) li.className = 'sel';
    const ico = document.createElement('div');
    ico.className = 'ico';
    if (it.favicon) ico.style.backgroundImage = `url("${String(it.favicon).replace(/"/g, '%22')}")`;
    else ico.textContent = GLYPH[it.kind] || '•';
    const txt = document.createElement('div');
    txt.className = 'txt';
    txt.innerHTML = '<div class="label"></div><div class="sub"></div>';
    txt.firstChild.textContent = it.label + (it.active ? '  ·  current' : '');
    txt.lastChild.textContent = it.sub || '';
    if (!it.sub) txt.lastChild.remove();
    const kind = document.createElement('div');
    kind.className = 'kind';
    kind.textContent = KIND[it.kind] || '';
    li.append(ico, txt, kind);
    li.addEventListener('mousemove', () => { if (sel !== i) { sel = i; mark(); } });
    li.addEventListener('click', (e) => api.paletteChoose(it, e.altKey || e.ctrlKey || e.metaKey));
    list.appendChild(li);
  });
}
function mark() {
  [...list.children].forEach((li, i) => li.classList.toggle('sel', i === sel));
  list.children[sel]?.scrollIntoView({ block: 'nearest' });
}

q.addEventListener('input', refresh);
q.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, items.length - 1); mark(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); mark(); }
  else if (e.key === 'Enter') { e.preventDefault(); if (items[sel]) api.paletteChoose(items[sel], e.altKey); }
});
document.getElementById('backdrop').addEventListener('mousedown', () => api.paletteClose());

const shot = document.getElementById('shot');
api.on('palette:backdrop', ({ src, rect, radius }) => {
  Object.assign(shot.style, { left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px',
    borderRadius: radius + 'px', backgroundImage: `url("${src}")` });
  shot.classList.add('on');
});
api.on('palette:open', (theme) => {
  shot.classList.remove('on');
  if (theme) document.body.dataset.theme = theme; q.value = ''; refresh(); q.focus(); });
