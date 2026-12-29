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
  // ---- a group of name plates that can hold more than its first three ----
  // The first three always show; the others only while they have a name.  4: one row, a bit smaller.  5 and 6: two rows.
  const groups = [];
  function place(g, d) {
    const on = g.cards.filter((c, i) => i < 3 || String(d[g.key + (i + 1) + '_name'] || '').trim()), n = on.length;
    const s = n === 4 ? Math.min(1, 1780 / (3 * g.pitch + g.width)) : 1, lines = n <= 4 ? [on] : [on.slice(0, 3), on.slice(3)];
    g.cards.forEach(c => c.classList.toggle('off', !on.includes(c)));
    lines.forEach((line, r) => line.forEach((c, i) => {
      c.style.left = g.mid - ((line.length - 1) * g.pitch + g.width) * s / 2 + i * g.pitch * s + 'px';
      c.style.top = g.top - (lines.length - 1 - r) * g.step + 'px';
      c.style.transformOrigin = '0 100%'; c.style.scale = s === 1 ? '' : s;
    }));
  }
  function draw(d) {
    groups.forEach(g => place(g, d));
    tickers.forEach(t => drawTicker(t, d));
    items.forEach(i => {
      const v = (i.key in d && d[i.key] !== '') ? d[i.key] : i.def;
      if (i.el.textContent !== v) i.el.textContent = v;
      fit(i.el, i.max);
    });
  }
  window.L3 = {
    bind(list) { list.forEach(i => items.push(i)); draw(window.__l3last || {}); },
    group(g) { groups.push(g); place(g, window.__l3last || {}); },
    ticker(t) { tickers.push(t); drawTicker(t, window.__l3last || {}); },
    refit() { items.forEach(i => fit(i.el, i.max)); },
  };
  window.addEventListener('gfx:data', e => { window.__l3last = e.detail || {}; draw(window.__l3last); });
  if (document.fonts) document.fonts.ready.then(() => { window.L3.refit(); tickers.forEach(t => { t.sig = null; drawTicker(t, window.__l3last || {}); }); });
})();

// Animated plates.  <div class="card" data-anim="kic-name" [data-scale=".867"]> gets its background from
//   /brand/l3/anim/<name>-in.webm    plays on SHOW and rests on its last frame for as long as needed
//   /brand/l3/anim/<name>-out.webm   plays on HIDE
//   /brand/l3/anim/<name>.png        used instead whenever the video cannot play, so the plate always shows
(function () {
  // x, y: where the clip sits relative to the card.  text / sub: when the texts wipe in (s).  off: how fast they leave (s).
  const CLIPS = {
    'kic-name': { x: -37, y: -16, w: 660, h: 190, text: .5, sub: .62, off: .22 },
    'kws-name': { x: -35, y: -18, w: 660, h: 160, text: .35, sub: .5, off: .1 },
    'kic-head': { x: -120, y: -30, w: 1920, h: 260, text: .32, sub: .45, off: .2 },
    'kws-head': { x: -100, y: -18, w: 1920, h: 260, text: .5, sub: .8, off: .14 },
    'kic-bug': { x: 0, y: 0, w: 480, h: 96, text: 0, sub: 0, off: .2 },     // upper thirds: their texts are animated by the scene
    'kws-bug': { x: 0, y: 0, w: 704, h: 112, text: 0, sub: 0, off: .2 },
  };
  const root = document.documentElement;
  const css = document.createElement('style');
  css.textContent = `
    .card.off { visibility: hidden !important; }
    .card.anim .skin { position: absolute; z-index: 0; pointer-events: none; }
    .card.anim .skin > * { position: absolute; left: 0; top: 0; width: 100%; height: 100%; display: block; visibility: hidden; }
    .card.anim .skin > .on { visibility: inherit; }
    .card.anim .nm, .card.anim .rl, .card.anim .tk { z-index: 1; }
    .card.anim:not(.still) { animation: none !important; }
    .card.anim:not(.still) .nm, .card.anim:not(.still) .rl, .card.anim:not(.still) .tk, .card.anim:not(.still) .bug { opacity: 0; }
    .gfx-in .card.anim.go:not(.still) .nm { animation: l3wipe .45s cubic-bezier(.2,.8,.2,1) var(--t1) both; }
    .gfx-in .card.anim.go:not(.still) .rl, .gfx-in .card.anim.go:not(.still) .tk { animation: l3wipe .45s cubic-bezier(.2,.8,.2,1) var(--t2) both; }
    .gfx-out .card.anim:not(.still) .nm, .gfx-out .card.anim:not(.still) .rl, .gfx-out .card.anim:not(.still) .tk { animation: l3textout var(--off) linear both; }
    @keyframes l3wipe { from { opacity: 0; clip-path: inset(-30% 100% -30% -10%); } to { opacity: 1; clip-path: inset(-30% -10% -30% -10%); } }
    @keyframes l3textout { from { opacity: 1; } to { opacity: 0; } }`;
  document.head.append(css);

  const cards = [...document.querySelectorAll('.card[data-anim]')].map(card => {
    const name = card.dataset.anim, c = CLIPS[name], k = Number(card.dataset.scale) || 1;
    const skin = document.createElement('div'); skin.className = 'skin';
    Object.assign(skin.style, { left: c.x * k + 'px', top: c.y * k + 'px', width: c.w * k + 'px', height: c.h * k + 'px' });
    const video = part => Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto', src: '/brand/l3/anim/' + name + '-' + part + '.webm' });
    const png = Object.assign(new Image(), { src: '/brand/l3/anim/' + name + '.png', alt: '' });
    const a = { card, png, vin: video('in'), vout: video('out'), wait: parseFloat(card.style.getPropertyValue('--d')) || 0, timers: [], run: 0 };
    skin.append(png, a.vin, a.vout); card.prepend(skin); card.classList.add('anim');
    card.style.setProperty('--t1', c.text + 's'); card.style.setProperty('--t2', c.sub + 's'); card.style.setProperty('--off', c.off + 's');
    return a;
  });
  if (!cards.length) return;

  const only = (a, el) => [a.png, a.vin, a.vout].forEach(x => x.classList.toggle('on', x === el));
  const still = a => { a.card.classList.add('still'); only(a, a.png); };
  const later = (a, ms, fn) => { const run = a.run; a.timers.push(setTimeout(() => { if (run === a.run) fn(); }, ms)); };
  const rewind = v => { v.pause(); if (v.currentTime) v.currentTime = 0; };
  const begin = a => { a.timers.forEach(clearTimeout); a.timers = []; a.run++; };

  function show(a) {
    begin(a); if (a.card.classList.contains('off')) return still(a);      // a name added later on air comes with its resting plate
    a.card.classList.remove('go', 'still'); only(a, null); rewind(a.vin); rewind(a.vout);
    later(a, a.wait * 1000, () => {
      const run = a.run;
      const play = () => {
        if (run !== a.run || a.card.classList.contains('still')) return;
        only(a, a.vin); a.card.classList.add('go');
        a.vin.play().catch(() => { if (run === a.run) still(a); });
      };
      if (a.vin.error) return still(a);
      if (a.vin.seeking) a.vin.addEventListener('seeked', play, { once: true }); else play();
      later(a, 900, () => { if (!a.vin.currentTime) still(a); });      // never started
      later(a, 3000, () => { if (!a.vin.ended) still(a); });           // got stuck on the way
    });
  }
  function hide(a) {
    begin(a);
    const done = () => { only(a, null); a.card.classList.remove('go', 'still'); rewind(a.vin); rewind(a.vout); };
    if (!root.classList.contains('gfx-out')) return done();             // replaced by another scene: straight cut
    if (a.card.classList.contains('still') || !a.card.classList.contains('go') || a.vout.error) return;   // plain fade
    const run = a.run, swap = () => { if (run === a.run) only(a, a.vout); };   // its first frame equals the resting plate
    a.vout.addEventListener('playing', swap, { once: true });
    a.vout.play().catch(() => {});
    later(a, 1200, done);                                               // rewound and ready for the next SHOW
  }
  window.addEventListener('gfx:show', () => cards.forEach(show));
  window.addEventListener('gfx:hide', () => cards.forEach(hide));
})();
