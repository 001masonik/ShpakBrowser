let data = {};
try { data = JSON.parse(new URLSearchParams(location.search).get('d') || '{}'); } catch {}
const c = data.clock || {};
document.documentElement.dataset.theme = data.theme || 'dim';

// clock + date
ShpakClock.mount(document.getElementById('clock'), c.style, { h24: c.h24 !== false, seconds: !!c.seconds });
const date = document.getElementById('date');
if (c.showDate === false) date.remove();
else {
  const upd = () => { date.textContent = new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }); };
  upd(); setInterval(upd, 30000);
}

// background
const bg = document.getElementById('bg');
if (data.background === 'image' && data.image) { bg.className = 'image'; bg.style.backgroundImage = `url("${data.image}")`; bg.textContent = ''; }
else if (data.background === 'plain') { bg.className = ''; bg.textContent = ''; }
else bg.className = 'aurora';
if (data.moving === false) bg.classList.add('still');

// liquid glass search
const form = document.getElementById('search'), q = document.getElementById('q');
if (data.search === false) form.remove();
else {
  q.addEventListener('input', () => form.classList.toggle('has', !!q.value.trim()));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const s = q.value.trim(); if (!s) return;
    let url;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) url = s;
    else if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(s)) url = 'http://' + s;
    else if (!/\s/.test(s) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(s)) url = 'https://' + s;
    else url = (data.searchUrl || 'https://www.google.com/search?q=%s').replace('%s', encodeURIComponent(s));
    location.href = url;
  });
  // typing anywhere on the page goes to the search box
  addEventListener('keydown', (e) => {
    if (document.activeElement !== q && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) q.focus();
  });
}

// bookmarks + top sites
function fill(listId, groupId, items) {
  if (!items || !items.length) return;
  document.getElementById(groupId).hidden = false;
  const box = document.getElementById(listId);
  items.forEach(s => {
    const a = document.createElement('a');
    a.className = 'site glass'; a.href = s.url;
    const img = document.createElement('img');
    try { img.src = new URL(s.url).origin + '/favicon.ico'; } catch {}
    img.onerror = () => img.remove();
    const span = document.createElement('span');
    span.textContent = s.title || s.url;
    a.append(img, span);
    box.appendChild(a);
  });
}
fill('bookmarks', 'bm-group', data.bookmarks);
fill('sites', 'top-group', data.top);

if (/Mac/.test(navigator.platform)) document.querySelectorAll('.m').forEach(k => { k.textContent = '⌘'; });
