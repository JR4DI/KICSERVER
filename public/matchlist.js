// Match list of the KIC fullscreen scenes (scenes/tomorrow, scenes/today).
//   MatchList({ prefix, titleKey, title, tz, defs: [[time, teamA, teamB], ...], scores })
// Fields: <prefix>_rows = how many matches (default 4, up to 8), and for each match n:
//   <prefix><n>_on (0 hides it), _time, _tz, _a, _b, _acc, _bcc (flag override), _score (only with scores: true)
// Teams, logos, flags and TRI codes are the ones of scenes/tvc.
window.MatchList = function (o) {
  const MAX = 8, TVC = '/scenes/tvc/', $ = id => document.getElementById(id);
  let teams = {}, last = {};
  const rows = Array.from({ length: MAX }, (_, i) => {
    const el = document.createElement('div'); el.className = 'row a'; el.style.setProperty('--d', .3 + i * .1);
    el.innerHTML = '<img class="flag l" alt=""><img class="lg l" alt=""><div class="tag l"><span></span></div><div class="time"></div><div class="vs">VS</div><div class="tag r"><span></span></div><img class="lg r" alt=""><img class="flag r" alt="">';
    $('rows').append(el);
    el.querySelectorAll('img').forEach(im => { im.style.visibility = 'hidden'; im.onload = () => { im.style.visibility = ''; }; });
    return el;
  });
  const setSrc = (im, src) => {
    if ((im.getAttribute('src') || '') === src) return;
    im.style.visibility = 'hidden';
    if (src) im.src = src; else im.removeAttribute('src');
  };
  function draw(d) {
    last = d;
    Full.text($('title'), (d[o.titleKey] || o.title).replace(/'/g, '\u2019'));
    const count = Math.max(1, Math.min(MAX, Number(d[o.prefix + '_rows']) || 4));
    const on = rows.filter((r, i) => i < count && d[o.prefix + (i + 1) + '_on'] !== '0');
    const step = [0, 0, 195, 195, 159.5, 130, 103, 87, 76][on.length], scale = Math.min(1, step / 103);      // up to 6 at full size, 7 and 8 a little smaller; clear of the gold lines
    rows.forEach((r, i) => {
      const at = on.indexOf(r);
      r.style.display = at < 0 ? 'none' : '';
      if (at < 0) return;
      const p = o.prefix + (i + 1) + '_', def = o.defs[i] || ['TBC', 'TBC', 'TBC'], get = (k, v) => p + k in d ? String(d[p + k]).trim() : v;
      r.style.top = 624 + (at - (on.length - 1) / 2) * step + 'px';      // always centred in the panel, only the shown matches take space
      r.style.scale = scale;
      const time = get('time', def[0]), score = o.scores ? get('score', '') : '';
      r.querySelector('.time').textContent = [time, /\d/.test(time) ? get('tz', o.tz) : ''].filter(Boolean).join(' ');
      r.querySelector('.vs').textContent = score || 'VS';
      for (const [s, side, code] of [['l', 'a', get('a', def[1])], ['r', 'b', get('b', def[2])]]) {
        const tag = r.querySelector('.tag.' + s), sp = tag.firstChild, cc = get(side + 'cc', '') || (teams[code.toUpperCase()] || {}).country || '';
        sp.textContent = d['m_tri_' + code] || code;
        sp.style.transform = '';
        if (sp.offsetWidth > tag.clientWidth) sp.style.transform = 'translateY(3px) scaleX(' + tag.clientWidth / sp.offsetWidth + ')';
        setSrc(r.querySelector('.lg.' + s), code && code !== 'TBC' ? TVC + 'assets/teams/' + encodeURIComponent(code.toUpperCase()) + '.png' : '');
        setSrc(r.querySelector('.flag.' + s), cc && cc !== 'none' ? TVC + 'assets/flags/' + cc + '.png' : '');
      }
    });
  }
  fetch(TVC + 'teams.json').then(r => r.json()).then(j => { (j.teams || []).forEach(t => teams[String(t.code).toUpperCase()] = t); draw(last); }).catch(() => {});
  addEventListener('gfx:data', e => draw(e.detail || {}));
  document.fonts.ready.then(() => draw(last));
  draw({});
};
