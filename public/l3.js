// Shared helper for the lower-third scenes.
//   L3.bind([{ el, key, def, max }])   fills text from data field `key` (falls back to `def`)
//   and shrinks the font so the text never exceeds `max` px wide.
(function () {
  const items = [];
  function fit(el, max) {
    if (!el.dataset.fs) el.dataset.fs = parseFloat(getComputedStyle(el).fontSize);
    el.style.fontSize = el.dataset.fs + 'px';
    if (max && el.scrollWidth > max) el.style.fontSize = Math.floor(el.dataset.fs * max / el.scrollWidth * 100) / 100 + 'px';
  }
  // ---- running-text ticker ----
  const tickers = [];
  function drawTicker(t, d) {
    const text = ((t.key in d && d[t.key] !== '') ? d[t.key] : t.def).trim();
    const sp = Number(d[t.speedKey]) || t.speed || 90;
    const sig = text + '|' + sp;
    if (t.sig === sig) return; t.sig = sig;
    const el = t.el; el.textContent = '';
    const track = document.createElement('div'); track.className = 'tk-track';
    const mkUnit = () => { const u = document.createElement('span'); u.className = 'tk-unit'; u.textContent = text; const s = document.createElement('span'); s.className = 'tk-sep'; s.textContent = '\u25C6'; u.append(s); return u; };
    track.append(mkUnit()); el.append(track);
    const uw = track.firstChild.offsetWidth || 1;
    const W = el.clientWidth || 1000;
    const n = Math.max(1, Math.ceil(W / uw));          // copies so one half always fills the bar
    track.textContent = '';
    for (let i = 0; i < n * 2; i++) track.append(mkUnit());
    const half = uw * n;
    track.style.setProperty('--tk-dist', '-' + half + 'px');
    track.style.animationDuration = (half / sp) + 's';
  }
  function draw(d) {
    tickers.forEach(t => drawTicker(t, d));
    items.forEach(i => {
      const v = (i.key in d && d[i.key] !== '') ? d[i.key] : i.def;
      if (i.el.textContent !== v) i.el.textContent = v;
      fit(i.el, i.max);
    });
  }
  window.L3 = {
    bind(list) { list.forEach(i => items.push(i)); draw(window.__l3last || {}); },
    ticker(t) { tickers.push(t); drawTicker(t, window.__l3last || {}); },
    refit() { items.forEach(i => fit(i.el, i.max)); },
  };
  window.addEventListener('gfx:data', e => { window.__l3last = e.detail || {}; draw(window.__l3last); });
  if (document.fonts) document.fonts.ready.then(() => { window.L3.refit(); tickers.forEach(t => { t.sig = null; drawTicker(t, window.__l3last || {}); }); });
})();
