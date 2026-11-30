// Renders the new-tab clock in one of several designs. Also used for previews in Settings.
(function () {
  const STYLES = ['serif', 'thin', 'stacked', 'mono', 'analog', 'words'];
  const pad = (n) => String(n).padStart(2, '0');
  const NUM = ['twelve', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

  function words(d) {
    let h = d.getHours() % 12, m = d.getMinutes();
    const r = Math.round(m / 5) * 5;
    let next = (h + 1) % 12;
    const H = (x) => NUM[x === 0 ? 12 : x];
    const map = {
      0: `${H(h)} <b>o’clock</b>`, 5: `five past ${H(h)}`, 10: `ten past ${H(h)}`, 15: `quarter past ${H(h)}`,
      20: `twenty past ${H(h)}`, 25: `twenty-five past ${H(h)}`, 30: `half past ${H(h)}`, 35: `twenty-five to ${H(next)}`,
      40: `twenty to ${H(next)}`, 45: `quarter to ${H(next)}`, 50: `ten to ${H(next)}`, 55: `five to ${H(next)}`, 60: `${H(next)} <b>o’clock</b>`
    };
    const exact = m === r || r === 60 && m === 0;
    return `${exact ? 'it’s' : 'about'} ${map[r]}`;
  }

  function analogSvg() {
    let ticks = '';
    for (let i = 0; i < 60; i++) {
      const major = i % 5 === 0, a = i * 6 * Math.PI / 180;
      const r1 = major ? 84 : 89, r2 = 94;
      ticks += `<line class="tick${major ? ' major' : ''}" x1="${100 + r1 * Math.sin(a)}" y1="${100 - r1 * Math.cos(a)}" x2="${100 + r2 * Math.sin(a)}" y2="${100 - r2 * Math.cos(a)}"/>`;
    }
    return `<svg viewBox="0 0 200 200"><circle class="face" cx="100" cy="100" r="98"/>${ticks}
      <line class="h" x1="100" y1="100" x2="100" y2="52"/><line class="mn" x1="100" y1="100" x2="100" y2="26"/>
      <line class="s" x1="100" y1="116" x2="100" y2="18"/><circle class="hub" cx="100" cy="100" r="4"/></svg>`;
  }

  function mount(el, style, opts = {}) {
    style = STYLES.includes(style) ? style : 'serif';
    el.className = 'clock ' + style;
    const o = { h24: opts.h24 !== false, seconds: !!opts.seconds, fixed: opts.fixed || null };
    if (style === 'analog') el.innerHTML = analogSvg();

    function tick() {
      const d = o.fixed ? new Date(o.fixed) : new Date();
      let h = d.getHours(); const m = d.getMinutes(), s = d.getSeconds();
      let ampm = '';
      if (!o.h24) { ampm = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; }
      const hh = o.h24 ? pad(h) : String(h);
      const sec = o.seconds ? `<span class="dim">:${pad(s)}</span>` : '';
      const ap = ampm ? `<span class="ampm">${ampm}</span>` : '';
      switch (style) {
        case 'serif': case 'thin': el.innerHTML = `${hh}:${pad(m)}${sec}${ap}`; break;
        case 'stacked': el.innerHTML = `<span>${hh}</span><span class="m">${pad(m)}</span>`; break;
        case 'mono': el.innerHTML = `${hh}<span class="colon">:</span>${pad(m)}<span class="dim"><span class="colon">:</span>${pad(s)}</span>${ap}`; break;
        case 'words': el.innerHTML = words(d); break;
        case 'analog': {
          const rot = (sel, deg) => el.querySelector(sel).setAttribute('transform', `rotate(${deg} 100 100)`);
          rot('.h', (d.getHours() % 12 + m / 60) * 30);
          rot('.mn', (m + s / 60) * 6);
          const sh = el.querySelector('.s'); sh.style.display = o.seconds ? '' : 'none'; rot('.s', s * 6);
          break;
        }
      }
    }
    tick();
    if (!o.fixed) { clearInterval(el._t); el._t = setInterval(tick, 1000); }
  }

  window.ShpakClock = { mount, STYLES };
})();
