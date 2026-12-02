// Dynamic Island renderer. Main sends state; we pick what to show, animate the pill,
// and report our size back so the transparent view never covers more than the pill.
const api = window.shpak;
const pill = document.getElementById('pill');
const content = document.getElementById('content');
const bubble = document.getElementById('bubble');

let S = {};
let expanded = false;
let viewKey = '';
let bubbleKey = '';
let lastSize = { w: 0, h: 0 };
let shrinkTimer = null;

const I = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M5 6v12l8.5-6zM13.5 6v12L22 12z"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M19 6v12l-8.5-6zM10.5 6v12L2 12z"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 5h5v5M19 5l-8 8M17 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 4.5l2.3 4.7 5.2.8-3.75 3.65.9 5.15L12 16.4l-4.65 2.4.9-5.15L4.5 10l5.2-.8z"/></svg>',
  'star-off': '<svg viewBox="0 0 24 24"><path d="M12 4.5l2.3 4.7 5.2.8-3.75 3.65.9 5.15L12 16.4l-4.65 2.4.9-5.15L4.5 10l5.2-.8z"/><path d="M4 4l16 16"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M9 4h6l-1 5 3 3H7l3-3zM12 12v8"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  zoom: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2M11 8.5v5M8.5 11h5"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"/></svg>',
  sync: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9"/><path d="M18.5 3v4.2h-4.2M5.5 21v-4.2h4.2"/></svg>',
  mask: '<svg viewBox="0 0 24 24"><path d="M3 10.5c3-1.6 6-2 9-2s6 .4 9 2c-.2 3.6-2.2 6-4.8 6-1.8 0-2.8-1.3-4.2-1.3S9.6 16.5 7.8 16.5C5.2 16.5 3.2 14.1 3 10.5z"/></svg>',
  timer: '<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 2M10 2.5h4"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="13" height="10" rx="2.5"/><path d="M16 10.5l5-3v9l-5-3z"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"/></svg>',
  clipboard: '<svg viewBox="0 0 24 24"><rect x="5.5" y="5" width="13" height="16" rx="2"/><path d="M9 5V3.5h6V5"/></svg>',
  midi: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M8 6v7M12 6v7M16 6v7"/></svg>',
  screen: '<svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M9 20h6M12 16.5V20"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M6.5 14.5l5.5-5.5 5.5 5.5"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M6.5 9.5l5.5 5.5 5.5-5.5"/></svg>',
  shield: '<svg viewBox="0 0 24 24"><path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6z"/></svg>',
  puzzle: '<svg viewBox="0 0 24 24"><path d="M9 4.5a2 2 0 0 1 4 0V6h4v4h-1.5a2 2 0 0 0 0 4H17v4H6v-4.5h1.5a2 2 0 0 0 0-4H6V6h3z"/></svg>',
  bell: '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0"/></svg>'
};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const css = (u) => `url("${String(u).replace(/["\\\n]/g, '')}")`;
const fmt = (sec) => {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const timerLeft = (t) => (t.left != null ? t.left : t.end - Date.now()) / 1000;
const mediaNow = (m) => Math.min(m.duration || Infinity, m.time + (m.paused ? 0 : (Date.now() - m.at) / 1000));
const ring = (p) => {
  const r = 8, c = 2 * Math.PI * r;
  return `<svg class="ring" viewBox="0 0 22 22"><circle class="bg" cx="11" cy="11" r="${r}"/><circle class="fg" cx="11" cy="11" r="${r}" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - Math.max(0, Math.min(1, p)))}"/></svg>`;
};

// ───── pick what to show ─────
function primary() {
  if (S.prompt) return 'prompt';
  if (S.find) return 'find';
  if (!S.enabled) return null;
  if (S.toast) return 'toast';
  if (S.media) return 'media';
  if (S.download) return 'download';
  if (S.timer) return 'timer';
  return null;
}
function secondary(p) {
  if (!S.enabled) return null;
  if (p === 'prompt' || p === 'find') return null;
  if (p === 'media' || p === 'toast') return S.download ? 'download' : S.timer ? 'timer' : null;
  if (p === 'download' && S.timer) return 'timer';
  return null;
}

function sizeFor(mode, exp) {
  if (mode === 'prompt') return [380, 122];
  if (mode === 'find') return [400, 44];
  if (mode === 'media') return exp ? [384, 172] : [220, 36];
  if (mode === 'timer') return exp ? [330, 84] : [150, 36];
  if (mode === 'download') return [250, 36];
  if (mode === 'toast') {
    const m = document.createElement('span');
    m.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:13px "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif';
    m.textContent = S.toast.text; document.body.appendChild(m);
    const w = m.offsetWidth; m.remove();
    return [Math.max(150, Math.min(document.body.classList.contains('left') ? 250 : 380, w + 62)), 36];
  }
  return [0, 36];
}

// ───── build content ─────
function build(mode, exp) {
  if (mode === 'find') {
    return `<div class="find">
      <div class="ico">${I.search}</div>
      <input id="find-q" spellcheck="false" placeholder="Find on page" value="${esc(S.find.query)}">
      <span class="fcount" data-f="fcount"></span>
      <div class="btn sm" data-a="find-prev" title="Previous (Shift+Enter)">${I.up}</div>
      <div class="btn sm" data-a="find-next" title="Next (Enter)">${I.down}</div>
      <div class="btn sm" data-a="find-close" title="Close (Esc)">${I.close}</div>
    </div>`;
  }
  if (mode === 'prompt') {
    const p = S.prompt;
    return `<div class="prompt">
      <div class="phead"><div class="pico">${I[p.icon] || I.bell}</div>
        <div class="ptext"><div class="ph">${esc(p.host)}</div><div class="ps">${esc(p.text)}</div></div>
        ${p.more ? `<div class="pmore">+${p.more}</div>` : ''}</div>
      <div class="pbtns"><div class="pbtn" data-a="perm-answer" data-arg="${p.id}" data-arg2="false">${esc(p.no || 'Block')}</div>
        <div class="pbtn primary" data-a="perm-answer" data-arg="${p.id}" data-arg2="true">${esc(p.yes || 'Allow')}</div></div>
    </div>`;
  }
  if (mode === 'media') {
    const m = S.media, art = m.art || m.favicon;
    if (!exp) return `<div class="compact"><div class="art" style="background-image:${art ? css(art) : 'none'}"></div>
      <div class="grow" data-f="title">${esc(m.title)}</div><div class="eq ${m.paused ? '' : 'play'}" data-f="eq"><i></i><i></i><i></i><i></i></div></div>`;
    return `<div class="media">
      <div class="corner"><div class="btn sm" data-a="media-focus" title="Go to tab">${I.open}</div><div class="btn sm" data-a="media-dismiss" title="Hide">${I.close}</div></div>
      <div class="top"><div class="cover" style="background-image:${art ? css(art) : 'none'}"></div>
        <div class="meta"><div class="t" data-f="title">${esc(m.title)}</div><div class="a" data-f="artist">${esc(m.artist || m.site)}</div><div class="s">${esc(m.site)}</div></div></div>
      <div class="bar"><span data-f="cur">0:00</span><div class="track" data-f="track"><i data-f="fill"></i></div><span data-f="dur">${m.duration ? fmt(m.duration) : 'LIVE'}</span></div>
      <div class="ctrls"><div class="btn fill" data-a="media-prev">${I.prev}</div><div class="btn main" data-a="media-toggle" data-f="pp">${m.paused ? I.play : I.pause}</div><div class="btn fill" data-a="media-next">${I.next}</div></div>
    </div>`;
  }
  if (mode === 'timer') {
    const t = S.timer;
    if (!exp) return `<div class="compact"><div class="ico">${I.timer}</div><div class="grow muted" data-f="tleft" style="color:#fff">${fmt(timerLeft(t))}</div><div data-f="tring">${ring(1 - timerLeft(t) * 1000 / t.duration)}</div></div>`;
    return `<div class="timer"><div class="big" data-f="tleft">${fmt(timerLeft(t))}</div>
      <div class="chip" data-a="timer-add" data-arg="1">+1 min</div><div class="chip" data-a="timer-pause" data-f="tpause">${t.left != null ? 'Resume' : 'Pause'}</div><div class="chip red" data-a="timer-cancel">Stop</div></div>`;
  }
  if (mode === 'download') {
    const d = S.download, p = d.total ? d.received / d.total : 0;
    return `<div class="compact"><div data-f="dring">${ring(p)}</div><div class="grow">${esc(d.filename)}</div><div class="muted" data-f="dpct">${d.total ? Math.round(p * 100) + '%' : '…'}</div></div>`;
  }
  if (mode === 'toast') {
    const t = S.toast;
    const act = t.action ? `data-a="${esc(t.action)}" style="cursor:pointer"` : t.file ? `data-a="open-file" data-arg="${esc(t.file)}" style="cursor:pointer"` : '';
    return `<div class="compact" ${act}><div class="ico ${t.icon === 'star' ? 'fill' : ''}">${I[t.icon] || I.bell}</div><div class="grow">${esc(t.text)}</div></div>`;
  }
  return '';
}

let lastFindFocus = -1;
function focusFind() { const i = document.getElementById('find-q'); if (i) { i.focus(); i.select(); } }
content.addEventListener('input', (e) => { if (e.target.id === 'find-q') api.cmd('find-query', e.target.value); });
content.addEventListener('keydown', (e) => {
  if (e.target.id !== 'find-q') return;
  if (e.key === 'Enter') { e.preventDefault(); api.cmd(e.shiftKey ? 'find-prev' : 'find-next'); }
  if (e.key === 'Escape') { e.preventDefault(); api.cmd('find-close'); }
});

// update the live bits without rebuilding (keeps animations smooth)
function tick() {
  const q = (f) => content.querySelector(`[data-f="${f}"]`);
  if (S.find && viewKey.startsWith('find')) {
    const fc = q('fcount');
    if (fc) fc.textContent = S.find.query ? `${S.find.active || 0}/${S.find.matches || 0}` : '';
  }
  if (S.media && viewKey.startsWith('media')) {
    const m = S.media, now = mediaNow(m);
    const eq = q('eq'); if (eq) eq.classList.toggle('play', !m.paused);
    const cur = q('cur'); if (cur) cur.textContent = fmt(now);
    const fill = q('fill'); if (fill) fill.style.width = m.duration ? (100 * now / m.duration).toFixed(2) + '%' : '100%';
    const pp = q('pp'); if (pp) { const want = m.paused ? 'play' : 'pause'; if (pp.dataset.s !== want) { pp.dataset.s = want; pp.innerHTML = I[want]; } }
    const t = q('title'); if (t && t.textContent !== m.title) t.textContent = m.title;
    const a = q('artist'); if (a) a.textContent = m.artist || m.site;
    const dur = q('dur'); if (dur) dur.textContent = m.duration ? fmt(m.duration) : 'LIVE';
  }
  if (S.timer && viewKey.startsWith('timer')) {
    const left = timerLeft(S.timer);
    const tl = q('tleft'); if (tl) tl.textContent = fmt(left);
    const tr = q('tring'); if (tr) tr.innerHTML = ring(1 - left * 1000 / S.timer.duration);
    const tp = q('tpause'); if (tp) tp.textContent = S.timer.left != null ? 'Resume' : 'Pause';
  }
  if (S.download && viewKey.startsWith('download')) {
    const d = S.download, p = d.total ? d.received / d.total : 0;
    const r = q('dring'); if (r) r.innerHTML = ring(p);
    const pc = q('dpct'); if (pc) pc.textContent = d.total ? Math.round(p * 100) + '%' : '…';
  }
  // bubble
  if (bubbleKey === 'timer' && S.timer) bubble.innerHTML = ring(1 - timerLeft(S.timer) * 1000 / S.timer.duration);
  if (bubbleKey === 'download' && S.download) bubble.innerHTML = ring(S.download.total ? S.download.received / S.download.total : 0);
}

// ───── layout / size reporting ─────
function report(w, h) {
  const W = w ? w + 48 : 0, H = w ? h + 6 + 26 : 0;
  const grow = W > lastSize.w || H > lastSize.h;
  clearTimeout(shrinkTimer);
  if (grow) { lastSize = { w: Math.max(W, lastSize.w), h: Math.max(H, lastSize.h) }; api.cmd('island-size', lastSize.w, lastSize.h); }
  // shrink only after the pill finished animating
  shrinkTimer = setTimeout(() => { lastSize = { w: W, h: H }; api.cmd('island-size', W, H); }, 560);
}

function render() {
  const mode = primary();
  if (!['media', 'timer'].includes(mode)) expanded = false;
  const key = mode ? `${mode}:${expanded ? 1 : 0}:${mode === 'toast' ? S.toast.id : mode === 'prompt' ? S.prompt.id : ''}` : '';
  if (mode === 'find' && S.find.focus !== lastFindFocus) { lastFindFocus = S.find.focus; setTimeout(focusFind, viewKey === key ? 0 : 200); }
  const sec = secondary(mode);

  if (key !== viewKey) {
    const first = !viewKey;
    viewKey = key;
    if (!mode) {
      pill.classList.remove('on'); pill.style.width = '0px';
    } else {
      const [w, h] = sizeFor(mode, expanded);
      pill.classList.add('on'); pill.classList.toggle('big', h > 40);
      pill.style.width = w + 'px'; pill.style.height = h + 'px';
      if (first) content.innerHTML = build(mode, expanded);
      else {
        content.classList.add('swap');
        setTimeout(() => { content.innerHTML = build(mode, expanded); content.classList.remove('swap'); tick(); }, 140);
      }
    }
  }
  if ((sec || '') !== bubbleKey) {
    bubbleKey = sec || '';
    bubble.classList.toggle('on', !!sec);
    bubble.style.width = sec ? '36px' : '0px';
  }
  const [w, h] = mode ? sizeFor(mode, expanded) : [0, 0];
  report(mode ? w + (sec ? 44 : 0) : 0, h);
  tick();
}

// ───── input ─────
let hoverT = null;
pill.addEventListener('mouseenter', () => {
  clearTimeout(hoverT);
  hoverT = setTimeout(() => { if (['media', 'timer'].includes(primary()) && !expanded) { expanded = true; render(); } }, 160);
});
pill.addEventListener('mouseleave', () => {
  clearTimeout(hoverT);
  hoverT = setTimeout(() => { if (expanded) { expanded = false; render(); } }, 380);
});
pill.addEventListener('click', (e) => {
  const a = e.target.closest('[data-a]');
  if (a) { api.cmd(a.dataset.a, a.dataset.arg, a.dataset.arg2); return; }
  const track = e.target.closest('[data-f="track"]');
  if (track && S.media?.duration) {
    const r = track.getBoundingClientRect();
    api.cmd('media-seek', S.media.duration * Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
    return;
  }
  if (!expanded && ['media', 'timer'].includes(primary())) { expanded = true; render(); }
});
bubble.addEventListener('click', () => api.cmd(bubbleKey === 'download' ? 'downloads' : 'timer-pause'));

api.on('island:state', (s) => { S = s; render(); });
api.on('island:align', (a) => { document.body.classList.toggle('left', a === 'left'); });
setInterval(tick, 500);
