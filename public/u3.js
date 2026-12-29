// Upper third (score bug), shared by scenes/u3-score (KIC) and scenes/ku3-score (KWS).
//   U3.start({ key: 'u3_', tri: 'm_tri_', assets: '/scenes/tvc/', a: 'NS', b: 'DMT' })
// Data: <key>a <key>b team codes, <key>sa <key>sb scores, <key>acc <key>bcc flag override ("none" = no flag).  No scores yet = "VS".
// Logos, flags and TRI codes are the ones the match-ups of that tournament use.
window.U3 = {
  start(cfg) {
    const $ = id => document.getElementById(id);
    let teams = {}, last = {};
    const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };
    const setSrc = (img, src) => {
      if (!img || (img.getAttribute('src') || '') === src) return;
      img.style.visibility = 'hidden';
      if (src) img.src = src; else img.removeAttribute('src');
    };
    document.querySelectorAll('.bug img').forEach(i => { i.onload = () => { i.style.visibility = ''; }; });
    // long tags get narrower instead of running into the score
    const fit = el => { el.style.transform = ''; const w = el.firstChild.offsetWidth, max = el.clientWidth; el.firstChild.style.transform = w > max ? `scaleX(${max / w})` : ''; };
    function draw(d) {
      last = d;
      for (const side of ['a', 'b']) {
        const code = String(cfg.key + side in d ? d[cfg.key + side] : cfg[side]).trim(), team = teams[code.toUpperCase()] || {}, cc = d[cfg.key + side + 'cc'] || team.country || '';
        setText($('code-' + side).firstChild, d[cfg.tri + code] || code); fit($('code-' + side));
        setSrc($('logo-' + side), code ? cfg.assets + 'assets/teams/' + encodeURIComponent(code.toUpperCase()) + '.png' : '');
        setSrc($('flag-' + side), cc && cc !== 'none' ? cfg.assets + 'assets/flags/' + cc + '.png' : '');
      }
      const sa = String(d[cfg.key + 'sa'] || '').trim(), sb = String(d[cfg.key + 'sb'] || '').trim(), has = !!(sa || sb);
      document.querySelector('.bug').classList.toggle('scored', has);
      if (has) for (const [id, v] of [['sa', sa || '0'], ['sb', sb || '0']]) {
        const el = $(id); if (el.textContent === v) continue;
        const first = !el.textContent; el.textContent = v;
        if (!first && GFX.visible && el.animate) el.animate([{ opacity: 0, transform: 'translateY(-35%)' }, { opacity: 1, transform: 'none' }], { duration: 350, easing: 'ease-out' });
      }
    }
    fetch(cfg.assets + 'teams.json').then(r => r.json()).then(j => { (j.teams || []).forEach(t => { teams[String(t.code).toUpperCase()] = t; }); draw(last); }).catch(() => {});
    window.addEventListener('gfx:data', e => draw(e.detail || {}));
    if (document.fonts) document.fonts.ready.then(() => draw(last));
    draw({});
  },
};
