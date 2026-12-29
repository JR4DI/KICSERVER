// Server report + alerts for the control panel (any PC that has the panel open).
//
//  - Alerts: "server is going down" with a countdown, "server is down", "server is back",
//    and one card per problem the server finds. They sit in the bottom left corner.
//  - Report window: health, problems, connected devices and the event log.
//
// Uses its own connection (/ws?monitor=1). The graphics connection is hub.js.
(function () {
  const E = (tag, props, ...kids) => { const el = document.createElement(tag); Object.assign(el, props || {}); el.append(...kids.filter(k => k != null && k !== '')); return el; };
  const pad = n => String(n).padStart(2, '0');
  const clock = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
  const span = ms => {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + ' s';
    if (s < 3600) return Math.floor(s / 60) + ' min ' + s % 60 + ' s';
    if (s < 86400) return Math.floor(s / 3600) + ' h ' + Math.floor(s % 3600 / 60) + ' min';
    return Math.floor(s / 86400) + ' d ' + Math.floor(s % 86400 / 3600) + ' h';
  };
  const size = b => b >= 1e12 ? (b / 1e12).toFixed(1) + ' TB' : b >= 1e9 ? (b / 1e9).toFixed(b >= 1e11 ? 0 : 1) + ' GB' : Math.round(b / 1e6) + ' MB';
  const post = url => fetch(url, { method: 'POST', headers: { 'X-GFX-Panel': '1' } }).then(r => r.json());

  let health = null, healthAt = 0, run = null, events = [], old = false;   // old = the server runs a version without the report
  let going = null;        // { at, reason, restart, canCancel }  planned stop
  let gone = null;         // { at, planned }                      connection lost
  const muted = new Set(); // problems this person has closed

  // ---------- alert cards ----------
  const stack = E('div', { id: 'gfxAlerts' });
  stack.setAttribute('role', 'alert');
  document.body.append(stack);
  const cards = new Map();
  function card(id, kind, build) {
    const prev = cards.get(id), el = E('div', { className: 'gcard ' + kind });
    build(el);
    if (prev) { el.classList.add('still'); prev.replaceWith(el); } else if (kind === 'down' || kind === 'count' || kind === 'bad' || id === 'ask') stack.prepend(el); else stack.append(el);
    cards.set(id, el); title(); if (!prev) ringNew(id, kind); ringCheck();
    return el;
  }
  function drop(id) { const el = cards.get(id); if (el) { el.remove(); cards.delete(id); title(); ringCheck(); } }
  const btn = (text, onclick, cls) => E('button', { type: 'button', textContent: text, onclick, className: cls || '' });
  const head = (el, icon, label, close) => el.append(E('div', { className: 'gh' }, E('i', { textContent: icon }), E('b', { textContent: label }), close ? E('button', { type: 'button', className: 'gx', title: 'Close', ariaLabel: 'Close', textContent: '✕', onclick: close }) : null));
  const say = (el, text, cls) => el.append(E('p', { textContent: text, className: cls || '' }));

  // ---------- ring ----------
  // Going down / down: a warning chime every 6 seconds until it is over or someone presses Silence. Every other
  // alert chimes once (serious ones twice). Browsers only allow sound after the first click on the page.
  const SOUND = 'gfx-alert-sound';
  let soundOn = true; try { soundOn = localStorage.getItem(SOUND) !== 'off'; } catch (e) {}
  let audio = null, ringTimer = 0, playing = [];
  const LOUD = ['going', 'gone'], hushed = new Set();
  const isRinging = () => soundOn && LOUD.some(id => cards.has(id) && !hushed.has(id));
  function context() {
    try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); if (audio.state === 'suspended') audio.resume().catch(() => {}); } catch (e) { audio = null; }
    return audio;
  }
  ['pointerdown', 'keydown'].forEach(t => addEventListener(t, () => { if (soundOn) context(); soundHint(); }, true));
  // a soft note that fades out by itself, like a small bell
  function tone(at, freq, len, level) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(level, at + .02); g.gain.exponentialRampToValueAtTime(.0008, at + len);
    o.connect(g).connect(audio.destination); o.start(at); o.stop(at + len);
    playing.push(o); o.onended = () => { playing = playing.filter(x => x !== o); };
  }
  // the warning: two calm notes, high then low
  function ring(times) {
    if (!soundOn || !context() || audio.state !== 'running') return false;
    for (let n = 0; n < (times || 1); n++) [[0, 587], [.24, 440]].forEach(([t, f]) => tone(audio.currentTime + .02 + n * 1.1 + t, f, .6, .2));
    return true;
  }
  function good() { if (soundOn && context() && audio.state === 'running') [[0, 440], [.2, 587]].forEach(([t, f]) => tone(audio.currentTime + .02 + t, f, .5, .15)); }
  function stopSound() { playing.forEach(o => { try { o.stop(); } catch (e) {} }); playing = []; }
  function ringNew(id, kind) {
    if (LOUD.includes(id)) { hushed.delete(id); return; }
    if (id === 'ask' || isRinging()) return;
    if (kind === 'ok') good(); else ring(kind === 'bad' ? 2 : 1);
  }
  function ringCheck() {
    if (isRinging() && !ringTimer) { ring(); ringTimer = setInterval(() => ring(), 6000); }
    else if (!isRinging() && ringTimer) { clearInterval(ringTimer); ringTimer = 0; stopSound(); }
    soundHint();
  }
  function hush() { LOUD.forEach(id => { if (cards.has(id)) hushed.add(id); }); ringCheck(); }
  const hint = E('div', { id: 'gfxSoundHint', textContent: '🔇 Click anywhere to allow the alert sound', hidden: true });
  document.body.append(hint);
  function soundHint() { setTimeout(() => { hint.hidden = !(cards.size && soundOn && (!audio || audio.state !== 'running')); }, 150); }

  const plainTitle = document.title;
  function title() {
    const t = gone ? '⚠ SERVER DOWN' : going ? '⚠ GOING DOWN' : health && health.status === 'critical' ? '⚠ PROBLEM' : '';
    document.title = t ? t + ' · ' + plainTitle : plainTitle;
  }
  let airList = null;      // what the server said when we connected; used until the panel has its own state
  const onAir = () => { const s = window.GFXHub && GFXHub.state; return s && s.scenes ? s.scenes.filter(x => x.visible).map(x => x.label) : airList || []; };
  const airKnown = () => !!((window.GFXHub && GFXHub.state && GFXHub.state.scenes) || airList);

  function showGoing() {
    if (!going) return drop('going');
    let num, bar; const total = Math.max(1, going.at - Date.now());
    card('going', 'count', el => {
      head(el, '⏻', going.restart ? 'THE SERVER IS RESTARTING' : 'THE SERVER IS GOING DOWN');
      num = E('strong', { className: 'gnum' });
      el.append(E('div', { className: 'gcount' }, num, E('div', null, E('p', { textContent: going.reason }),
        E('p', { className: 'dim', textContent: going.restart ? 'It comes back by itself after a few seconds.' : 'It stays off until someone starts it again.' }))));
      const air = onAir();
      say(el, air.length ? 'On air now: ' + air.join(', ') + '. This stays on screen, but you can\'t change it while the server is off. Hide it first if it must not stay.' : 'Nothing is on air.', 'note');
      bar = E('span'); el.append(E('div', { className: 'gbar' }, bar));
      el.append(E('div', { className: 'gb' }, going.canCancel ? btn('Cancel, keep it running', () => post('/api/server/cancel').catch(() => {}), 'main') : null, soundOn ? btn('Silence', e => { hush(); e.target.remove(); }) : null));
    });
    const mine = going;
    (function tick() {
      if (going !== mine) return;
      const left = Math.max(0, mine.at - Date.now());
      num.textContent = Math.ceil(left / 1000); bar.style.width = left / total * 100 + '%';
      if (left > 0) setTimeout(tick, 100);
    })();
  }

  const here = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const helper = 'http://' + location.hostname + ':' + (Number(location.port || 80) + 1);   // starter.js on the server PC
  function findHelper() {
    const mine = gone;
    fetch(helper + '/ping', { cache: 'no-store' }).then(r => r.json()).then(j => { if (gone === mine) { mine.helper = j.app === 'gfx-starter'; showGone(); } })
      .catch(() => { if (gone === mine) { mine.helper = false; showGone(); setTimeout(() => { if (gone === mine) findHelper(); }, 5000); } });
  }
  function startServer() {
    const mine = gone;
    if (!mine || mine.starting) return;
    mine.starting = true; mine.note = ''; hush(); showGone();
    fetch(helper + '/start', { method: 'POST', headers: { 'X-GFX-Panel': '1' } }).then(r => r.json())
      .then(j => { if (j.ok) return; mine.note = j.text || 'The server could not be started.'; mine.starting = false; if (gone === mine) showGone(); })
      .catch(() => { mine.note = 'The server PC did not answer. Open start.bat on that PC.'; mine.starting = false; if (gone === mine) showGone(); });
    setTimeout(() => { if (gone === mine && mine.starting) { mine.starting = false; mine.note = 'It is taking long. Look at the "GFX Server" window on the server PC.'; showGone(); } }, 40000);
  }
  // The card is rebuilt only when something in it changes, so a click on a button is never lost.
  function showGone() {
    if (!gone) return drop('gone');
    const g = gone, wait = Date.now() - g.at, back = !!(g.planned && g.planned.restart) && wait < 15000;
    const canStart = g.helper && !back && (g.planned || wait > 5000), steps = !canStart && !g.starting && wait > 15000;
    const sig = [back, canStart, steps, g.starting, g.note, isRinging(), navigator.onLine].join('|');
    let el = cards.get('gone');
    if (!el || el.sig !== sig) {
      el = card('gone', 'down', c => {
        head(c, '⚠', back ? 'SERVER RESTARTING' : 'THE SERVER IS DOWN');
        c.num = E('strong', { className: 'gnum small' });
        c.append(E('div', { className: 'gcount' }, c.num,
          E('div', null, E('p', { textContent: g.planned ? g.planned.reason : navigator.onLine === false ? 'This PC has no network connection.' : here ? 'The server program stopped answering.' : 'This PC lost the server at ' + location.host + '.' }),
            E('p', { className: 'dim', textContent: g.starting ? 'Starting the server…' : 'Trying to reconnect every second…' }))));
        say(c, g.air.length ? 'Was on air: ' + g.air.join(', ') + '. Outputs that are open keep showing it. Do not reload the vMix / OBS inputs. To take it off, turn that input off in vMix / OBS.' : (g.known ? 'Nothing was on air. ' : 'Outputs that are open keep showing what was on air. ') + 'SHOW, HIDE and edits don\'t work until it is back.', 'note');
        if (g.note) say(c, g.note, 'gerr');
        if (steps) c.append(E('ol', null, ...(g.planned ? ['On the server PC, open start.bat to start it again.'] : [
          here ? 'Look for the "GFX Server" window. If it is gone, open start.bat.' : 'Check that the server PC is on and awake.',
          here ? 'If it is open, press Enter in it once: it may be waiting for you.' : 'On that PC, look for the "GFX Server" window. If it is gone, open start.bat.',
          here ? 'Still down? Close that window and open start.bat again.' : 'Check the network cable or Wi-Fi of both PCs.',
        ]).map(t => E('li', { textContent: t }))));
        const go = canStart || g.starting ? btn(g.starting ? 'Starting…' : 'Start server', startServer, 'main') : null;
        if (go) go.disabled = !!g.starting;
        const quiet = isRinging() ? btn('Silence', () => { hush(); showGone(); }) : null;
        if (go || quiet) c.append(E('div', { className: 'gb' }, go, quiet));
      });
      el.sig = sig;
    }
    el.num.textContent = pad(Math.floor(wait / 60000)) + ':' + pad(Math.floor(wait / 1000) % 60);
  }

  function showBack(before) {
    const same = run && before.run && run.startedAt === before.run.startedAt, p = run && run.previous;
    const bad = !same && p && !p.clean;
    drop('gone');
    const el = card('back', bad ? 'warn' : 'ok', c => {
      head(c, '✓', 'THE SERVER IS BACK', () => drop('back'));
      say(c, 'It was away for ' + span(Date.now() - before.at) + '.');
      if (same) say(c, 'The server itself kept running. The connection between it and this PC was lost for a moment.', 'note');
      else if (p) say(c, 'What came up: ' + p.reason + '.', 'note');
      const air = airList || onAir(); say(c, air.length ? 'On air now: ' + air.join(', ') : 'Nothing is on air.', 'dim');
      c.append(E('div', { className: 'gb' }, btn('Open report', () => { drop('back'); openReport(); })));
    });
    setTimeout(() => { if (cards.get('back') === el) drop('back'); }, bad ? 60000 : 15000);
  }

  // one card per problem; it goes away when the server says it is solved
  const problemKey = p => p.id + p.level + p.since;
  function showProblems() {
    const list = gone || !health ? [] : health.problems.filter(p => !muted.has(problemKey(p)));
    for (const id of [...cards.keys()]) if (id.startsWith('p:') && !list.some(p => 'p:' + p.id === id)) drop(id);
    for (const p of list) {
      const id = 'p:' + p.id, el = cards.get(id), sig = p.level + p.text + p.help + (p.restart && health.autoRestart);
      if (el && el.sig === sig) continue;
      card(id, p.level === 'critical' ? 'bad' : 'warn', c => {
        const close = () => { muted.add(problemKey(p)); drop(id); };
        head(c, '!', p.level === 'critical' ? 'PROBLEM WITH THE SERVER' : p.id.startsWith('lost:') || p.id.startsWith('silent:') ? 'CHECK AN OUTPUT' : 'SOMETHING CAME UP', close);
        say(c, p.text, 'big'); say(c, p.help, 'note');
        c.append(E('div', { className: 'gb' }, btn('OK', close, 'main'), btn('Open report', openReport), p.restart && health.autoRestart ? btn('Restart server…', askRestart) : null));
      }).sig = sig;
    }
  }
  // single events worth a popup, e.g. "network address changed"
  const SEEN = 'gfx-seen-alerts';
  function showEvent(e) {
    if (!e.alert) return;
    try {
      const seen = JSON.parse(localStorage.getItem(SEEN) || '[]');
      if (seen.includes(e.id)) return;
      localStorage.setItem(SEEN, JSON.stringify([...seen, e.id].slice(-50)));
    } catch (err) { /* private window: just show it */ }
    const id = 'e:' + e.id, el = card(id, e.level === 'critical' || e.level === 'error' ? 'bad' : 'warn', c => {
      head(c, '!', 'SOMETHING CAME UP', () => drop(id));
      say(c, e.text, 'big'); if (e.help) say(c, e.help, 'note');
      c.append(E('div', { className: 'gb' }, btn('OK', () => drop(id), 'main'), btn('Open report', openReport)));
    });
    setTimeout(() => { if (cards.get(id) === el) drop(id); }, 60000);
  }
  function askRestart() {
    card('ask', 'warn', c => {
      head(c, '⏻', 'RESTART THE SERVER?', () => drop('ask'));
      const air = onAir();
      say(c, air.length ? 'On air now: ' + air.join(', ') + '. It stays on screen and is put back after the restart.' : 'Nothing is on air. Good moment.', 'big');
      say(c, 'Everyone with the control panel open sees a 10 second countdown and can cancel it. The buttons don\'t work for about 5 seconds.', 'note');
      const msg = E('p', { className: 'note' });
      c.append(msg, E('div', { className: 'gb' }, btn('Restart in 10 seconds', () => post('/api/server/restart').then(r => { if (r.ok) drop('ask'); else msg.textContent = r.error; }).catch(() => { msg.textContent = 'The server did not answer.'; }), 'main'), btn('Not now', () => drop('ask'))));
    });
  }

  // ---------- report window ----------
  const AREAS = { server: 'Server', health: 'Health', 'on air': 'On air', edit: 'Edit', timer: 'Countdown', mode: 'Mode', connection: 'Connection', network: 'Network', files: 'Files', page: 'Page', preview: 'Preview', link: 'Link' };
  const FILTERS = [
    ['All', () => true], ['Problems', e => ['warn', 'error', 'critical'].includes(e.level)], ['On air', e => e.area === 'on air' || e.area === 'mode' || e.area === 'timer'],
    ['Edits', e => e.area === 'edit'], ['Previews & links', e => e.area === 'preview' || e.area === 'link'], ['Connections', e => e.area === 'connection' || e.area === 'network'], ['Server', e => ['server', 'health', 'files', 'page'].includes(e.area)],
  ];
  let filter = 0, day = '', dayEvents = null, limit = 200;
  const tiles = E('div', { className: 'rtiles' }), probs = E('div', { className: 'rprobs' }), devices = E('div', { className: 'rdev' }), rows = E('div', { className: 'rrows' });
  const find = E('input', { type: 'search', placeholder: 'Search the log', spellcheck: false, oninput: () => { limit = 200; drawLog(); } });
  const daySel = E('select', { title: 'Day', onchange: () => pickDay(daySel.value) });
  const chips = E('div', { className: 'rchips' }, ...FILTERS.map(([name], i) => btn(name, () => { filter = i; limit = 200; drawLog(); })));
  const more = btn('Show older events', () => { limit += 300; drawLog(); }, 'rmore');
  const restart = btn('Restart server', askRestart, 'rrestart');
  const sound = btn('', () => { soundOn = !soundOn; try { localStorage.setItem(SOUND, soundOn ? 'on' : 'off'); } catch (e) {} soundLabel(); if (soundOn) { context(); setTimeout(() => ring(), 100); } else stopSound(); ringCheck(); }, 'rrestart');
  function soundLabel() { sound.textContent = soundOn ? '🔔 Sound on' : '🔕 Sound off'; sound.title = soundOn ? 'Alerts ring on this PC. Click to turn off' : 'Alerts are silent on this PC. Click to turn on'; }
  soundLabel();
  const save = E('a', { className: 'rsave', textContent: 'Save as Excel (CSV)' });
  const body = E('div', { className: 'rbody' }, E('div', { className: 'rside' }, tiles, probs, E('h4', { textContent: 'Connected now' }), devices),
    E('div', { className: 'rlog' }, E('div', { className: 'rbar' }, chips, find, daySel), rows));
  const win = E('div', { className: 'modal', id: 'reportModal', hidden: true, onclick: e => { if (e.target === win) closeReport(); } },
    E('div', { className: 'dialog rdialog' }, E('div', { className: 'dhead' }, E('h3', { textContent: 'Server report' }), sound, save, restart, E('button', { type: 'button', className: 'x', ariaLabel: 'Close', textContent: '✕', onclick: () => closeReport() })), body));
  win.firstChild.setAttribute('role', 'dialog'); win.firstChild.setAttribute('aria-label', 'Server report');
  document.body.append(win);

  const pill = E('button', { type: 'button', id: 'reportBtn', title: 'Server report', onclick: openReport }, E('i'), E('span', { textContent: 'Report' }), E('small'));
  document.getElementById('gearBtn').before(pill);

  function openReport() { win.hidden = false; day = ''; dayEvents = null; limit = 200; draw(); loadDays(); }
  function closeReport() { win.hidden = true; }
  addEventListener('keydown', e => { if (e.key === 'Escape' && !win.hidden) closeReport(); });

  function loadDays() {
    if (old || gone) return;
    fetch('/api/report?day=0').then(r => r.json()).then(j => {
      const today = health ? dayKey(health.now) : '';
      daySel.replaceChildren(E('option', { value: '', textContent: 'Latest' }), ...(j.days || []).map(d => E('option', { value: d, textContent: d === today ? 'Today' : new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) })));
      daySel.value = day;
    }).catch(() => {});
  }
  const dayKey = t => { const d = new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  function pickDay(d) {
    day = d; limit = 200; dayEvents = null;
    if (!d) return draw();
    rows.replaceChildren(E('p', { className: 'rnone', textContent: 'Loading…' }));
    fetch('/api/report?day=' + d).then(r => r.json()).then(j => { if (day === d) { dayEvents = j.events || []; drawLog(); } }).catch(() => { rows.replaceChildren(E('p', { className: 'rnone', textContent: 'Could not load that day.' })); });
  }

  function draw() { drawPill(); drawActivity(); if (win.hidden) return; drawHealth(); drawLog(); }
  function drawPill() {
    const n = health && !gone ? health.problems.length : 0, st = gone ? 'critical' : !health ? 'off' : health.status;
    pill.dataset.status = st;
    pill.lastChild.textContent = gone ? '!' : n || '';
    pill.title = gone ? 'The server is down' : old ? 'Restart the server once to turn on the report' : n ? n + (n === 1 ? ' problem' : ' problems') + ' - open the report' : 'Server report: everything is fine';
  }
  const tile = (name, value, note, level) => E('div', { className: 'rtile ' + (level || '') }, E('span', { textContent: name }), E('b', { textContent: value }), E('small', { textContent: note || '' }));
  function drawHealth() {
    restart.hidden = !health || !health.autoRestart || !!gone;
    save.hidden = old || !!gone; save.href = '/api/report/export' + (day ? '?day=' + day : '');
    if (old) { tiles.replaceChildren(E('p', { className: 'rnone', textContent: 'The report is installed but not running yet. Restart the server once (close its window and open start.bat) to turn it on.' })); probs.replaceChildren(); devices.replaceChildren(); return; }
    if (!health) return;
    const h = health, age = Date.now() - healthAt, up = h.now - h.startedAt + (gone ? 0 : age);
    const lv = (v, warn, bad) => v >= bad ? 'bad' : v >= warn ? 'warn' : '';
    const st = gone ? ['Down', 'since ' + clock(gone.at), 'bad'] : h.status === 'ok' ? ['All good', 'no problems', 'good'] : [h.problems.length + (h.problems.length === 1 ? ' problem' : ' problems'), 'see below', h.status === 'critical' ? 'bad' : 'warn'];
    tiles.replaceChildren(
      tile('Status', ...st), tile('Running for', span(up), 'since ' + clock(h.startedAt)),
      tile('PC processor', h.cpu + '%', 'whole PC', lv(h.cpu, 80, 92)), tile('PC memory', h.pcMemory + '%', size(h.pcMemoryFree) + ' free', lv(h.pcMemory, 92, 96)),
      tile('Server memory', size(h.memory), h.memoryLimit + '% of its limit', lv(h.memoryLimit, 75, 90)), tile('Response', h.lag < 100 ? 'Fast' : h.lag + ' ms', h.lag + ' ms delay', lv(h.lag, 300, 1000)),
      tile('Free disk', h.disk ? size(h.disk.free) : '…', h.disk ? 'of ' + size(h.disk.total) : '', h.disk && h.disk.free < 3e8 ? 'bad' : h.disk && h.disk.free < 2e9 ? 'warn' : ''),
      tile('Address', h.ips[0] || 'No network', 'port ' + h.port, h.ips.length ? '' : 'bad'));
    tiles.title = 'Computer: ' + h.pc + ' · Node ' + h.node + (h.ips.length > 1 ? ' · all addresses: ' + h.ips.join(', ') : '');
    probs.replaceChildren(...(gone ? [] : h.problems).map(p => E('div', { className: 'rprob ' + p.level }, E('b', { textContent: p.text }), E('p', { textContent: p.help }), E('small', { textContent: 'since ' + clock(p.since) }))));
    const list = gone ? [] : h.clients.slice().sort((a, b) => (a.kind === 'output' ? 0 : 1) - (b.kind === 'output' ? 0 : 1) || a.since - b.since);
    devices.replaceChildren(...(list.length ? list.map(c => E('div', { className: 'rd ' + c.kind }, E('i'), E('b', { textContent: c.name }), E('small', { textContent: [c.app, c.ip].filter(Boolean).join(' · ') }), E('time', { textContent: span(h.now - c.since) }))) : [E('p', { className: 'rnone', textContent: gone ? 'The server is down.' : 'Nothing is connected.' })]));
  }
  function drawLog() {
    [...chips.children].forEach((b, i) => b.classList.toggle('on', i === filter));
    if (old) return rows.replaceChildren(E('p', { className: 'rnone', textContent: 'No report yet.' }));
    if (day && !dayEvents) return;
    const q = find.value.trim().toLowerCase(), src = day ? dayEvents : events, out = [];
    let left = 0, last = '';
    for (let i = src.length - 1; i >= 0; i--) {
      const e = src[i];
      if (!FILTERS[filter][1](e) || (q && ![e.text, e.by, e.detail, AREAS[e.area]].join(' ').toLowerCase().includes(q))) continue;
      if (out.length >= limit) { left++; continue; }
      const d = dayKey(e.t);
      if (d !== last) { last = d; out.push(E('h5', { textContent: new Date(e.t).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) })); }
      const extra = [e.help, e.detail].filter(Boolean).join('\n\n');
      const line = [E('time', { textContent: clock(e.t) }), E('em', { textContent: AREAS[e.area] || e.area }), E('span', { textContent: e.text }), E('small', { textContent: e.by || '' })];
      const row = extra ? E('details', { className: 'rrow ' + e.level }, E('summary', null, ...line), E('pre', { textContent: extra })) : E('div', { className: 'rrow ' + e.level }, ...line);
      row.dataset.id = e.id; if (extra && openRows.has(e.id)) row.open = true;
      if (extra) row.ontoggle = () => { row.open ? openRows.add(e.id) : openRows.delete(e.id); };
      out.push(row);
    }
    const top = rows.scrollTop, height = rows.scrollHeight;
    rows.replaceChildren(...(out.length ? out : [E('p', { className: 'rnone', textContent: q || filter ? 'Nothing found.' : 'Nothing logged yet.' })]));
    if (left) { more.textContent = 'Show older events (' + left + ')'; rows.append(more); }
    if (top > 4) rows.scrollTop = top + rows.scrollHeight - height;   // keep the place while new lines come in
  }
  const openRows = new Set();

  // ---------- activity: the newest events, live, under the scene list ----------
  const PATHS = {
    show: '<circle cx="12" cy="12" r="5" fill="currentColor"/><circle cx="12" cy="12" r="9.5"/>', hide: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
    edit: '<path d="M4 20l1-4L16.5 4.5l3 3L8 19z"/>', timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6"/>', mode: '<path d="M4 8h15l-4-4M20 16H5l4 4"/>',
    connection: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>', preview: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    link: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>', server: '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    warn: '<path d="M12 3L2 20h20zM12 10v4M12 17h.01"/>',
  };
  const actBox = document.getElementById('activity');
  const actRows = E('div', { className: 'arows', tabIndex: 0 }), actFold = E('button', { type: 'button', className: 'afold', onclick: () => foldActivity(!actBox.classList.contains('shut')) }, E('span', { className: 'arr' }), E('b', { textContent: 'Activity' }));
  let actTimer = 0, actSeen = 0;
  if (actBox) {
    actRows.setAttribute('aria-label', 'Latest activity');
    actBox.append(E('div', { className: 'ahead' }, actFold, E('button', { type: 'button', className: 'afull', textContent: 'Full report', title: 'Open the full report with search, filters and days', onclick: () => openReport() })), actRows);
    let shut = false; try { shut = localStorage.getItem('gfx-activity') === 'shut'; } catch (e) {}
    foldActivity(shut);
  }
  function foldActivity(shut) {
    actBox.classList.toggle('shut', shut); actFold.setAttribute('aria-expanded', String(!shut)); actFold.title = shut ? 'Show the activity' : 'Hide the activity: more room for the scenes';
    try { localStorage.setItem('gfx-activity', shut ? 'shut' : 'open'); } catch (e) {}
  }
  function drawActivity() {
    if (!actBox || actTimer) return;
    actTimer = setTimeout(() => {      // many events at once are drawn together
      actTimer = 0;
      // the same thing several times in a row is one line with a count
      const list = [];
      for (let i = events.length - 1; i >= 0 && list.length < 80; i--) {
        const e = events[i], top = list[list.length - 1];
        if (top && top.e.text === e.text && top.e.by === e.by) top.n++; else list.push({ e, n: 1 });
      }
      const top = actRows.scrollTop, height = actRows.scrollHeight, seen = actSeen;
      actRows.replaceChildren(...(list.length ? list.map(({ e, n }) => activityRow(e, n, seen)) : [E('p', { className: 'rnone', textContent: old ? 'Restart the server once to turn this on.' : 'Nothing yet. Every click, edit and Companion button shows up here.' })]));
      if (events.length) actSeen = Math.max(actSeen, events[events.length - 1].id);
      if (top > 4) actRows.scrollTop = top + actRows.scrollHeight - height;     // keep the place while reading back
    }, 40);
  }
  function activityRow(e, n, seen) {
    const bad = ['warn', 'error', 'critical'].includes(e.level), hide = /^(HIDE|CLEAR)/.test(e.text);
    const icon = bad ? 'warn' : e.area === 'on air' ? (hide ? 'hide' : 'show') : PATHS[e.area] ? e.area : 'server';
    const from = /^Companion/.test(e.by || '') ? 'Companion' : /^Control panel/.test(e.by || '') ? 'Panel' : '', place = (e.by || '').replace(/^[^,]*,\s*/, '');
    const i = E('i', { innerHTML: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + PATHS[icon] + '</svg>' });
    const text = e.text.replace(/ -> /g, ' → ');
    const row = E('div', { className: 'arow k-' + icon + (e.level === 'critical' || e.level === 'error' ? ' bad' : '') + (seen && e.id > seen ? ' new' : ''), title: text + (e.by ? '\n' + e.by : '') + (e.help ? '\n' + e.help : '') }, i,
      E('div', null, E('p', { textContent: text }), E('small', null, E('time', { textContent: clock(e.t) }), from ? E('em', { className: from.toLowerCase(), textContent: from }) : null, E('span', { textContent: place }))),
      n > 1 ? E('u', { textContent: '×' + n }) : null);
    return row;
  }
  // called by the panel for clicks the server doesn't see
  window.gfxNote = (area, text) => {
    const alone = () => { const now = Date.now(); events.push({ id: now, t: now, level: 'info', area, text, by: 'Control panel, this PC' }); drawActivity(); };
    if (gone) return alone();
    fetch('/api/report/action', { method: 'POST', headers: { 'X-GFX-Panel': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ area, text }) }).then(r => { if (!r.ok) alone(); }).catch(alone);
  };

  // ---------- connection ----------
  let ws = null, heard = 0;
  function connect() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?monitor=1');
    const mine = ws;
    heard = Date.now();
    ws.onmessage = e => {
      if (ws !== mine) return;
      heard = Date.now();
      let m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (!m.type) {                      // a server from before the report: it answers with the normal state
        old = true; recovered(); draw(); return;
      }
      if (m.type === 'hello') {
        old = false; label(true); airList = m.onAir || null; const newRun = m.run;
        const before = gone && { ...gone, run };
        run = newRun; health = m.health; healthAt = Date.now(); events = m.events || [];
        going = m.shutdown ? { ...m.shutdown, at: Date.now() + m.shutdown.inMs } : null; showGoing();
        if (before) { gone = null; before.shown ? showBack(before) : drop('gone'); }
        else if (run.previous && !run.previous.clean && health.now - run.startedAt < 600000) firstLook();
        events.filter(e => e.alert && e.t >= run.startedAt && health.now - e.t < 600000).forEach(showEvent);   // raised while the server was starting
        showProblems(); title();
        if (!win.hidden) loadDays();
        draw();
      } else if (m.type === 'event') {
        events.push(m.event); if (events.length > 1500) events.splice(0, 300);
        showEvent(m.event); drawActivity(); if (!win.hidden && !day) drawLog();
      } else if (m.type === 'health') { health = m.health; healthAt = Date.now(); showProblems(); title(); drawPill(); if (!win.hidden) drawHealth(); }
      else if (m.type === 'shutdown') { going = { ...m, at: Date.now() + m.inMs }; drop('ask'); showGoing(); title(); }
      else if (m.type === 'cancel') { going = null; drop('going'); title(); }
    };
    ws.onclose = () => {
      if (ws !== mine) return;
      if (!gone) lost();
      setTimeout(retry, 1000);
    };
  }
  // Ask with a normal request first: Chrome slows down a page's connections after many failed
  // WebSockets, and that would also delay the panel's own (graphics) connection.
  function retry() {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 4000);
    fetch('/api/state', { cache: 'no-store', signal: stop.signal }).then(connect, () => setTimeout(retry, 1000)).finally(() => clearTimeout(t));
  }
  // A frozen server keeps its connections open but goes silent; normally it reports every 5 seconds.
  setInterval(() => {
    if (!ws || gone || old || Date.now() - heard < 16000) return;
    const quiet = ws; ws = null;
    try { quiet.close(); } catch (e) {}
    label(false); lost(); retry();
  }, 1000);
  // the panel's own label next to the logo doesn't notice a freeze
  let relabel = false;
  function label(on) {
    if (on && !relabel) return;
    relabel = !on;
    document.getElementById('conn').textContent = on ? 'connected' : 'not answering';
    document.getElementById('dot').classList.toggle('on', on);
  }
  function lost() {
    gone = { at: Date.now(), planned: going, shown: false, air: onAir(), known: airKnown() };
    findHelper();
    going = null; ['going', 'ask', 'first', 'back'].forEach(drop); showProblems(); draw();
    const mine = gone;
    (function tick() {
      if (gone !== mine) return;
      if (mine.planned || Date.now() - mine.at > 1500) { mine.shown = true; showGone(); }   // a blip of a second is not worth an alarm
      setTimeout(tick, 500);
    })();
  }
  function recovered() { if (gone) { gone = null; drop('gone'); title(); } }
  // the panel was opened just after a crash: say so
  function firstLook() {
    const p = run.previous, id = 'first', key = 'gfx-seen-crash';
    try { if (localStorage.getItem(key) === String(run.startedAt)) return; localStorage.setItem(key, String(run.startedAt)); } catch (e) {}
    card(id, 'warn', c => {
      head(c, '!', 'THE SERVER STOPPED UNEXPECTEDLY EARLIER', () => drop(id));
      say(c, 'It stopped at about ' + clock(p.stoppedAt) + ' and was off for ' + span(p.down) + '. It is running again.', 'big');
      say(c, p.reason + '.', 'note');
      c.append(E('div', { className: 'gb' }, btn('OK', () => drop(id), 'main'), btn('Open report', () => { drop(id); openReport(); })));
    });
  }
  setInterval(() => { if (!win.hidden) drawHealth(); }, 1000);
  drawPill(); connect();
})();
