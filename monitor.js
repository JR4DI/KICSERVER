// Report log + health checks for the GFX server.
//
//  - Every event (on air, edits, timer, connections, problems, start/stop) is one line in
//    reports/<date>.jsonl. Files older than 30 days are deleted.
//  - Every 5 seconds the PC and the server are checked. Something wrong becomes a "problem":
//    it is logged once, shown as an alert in the control panel, and logged again when solved.
//  - reports/run.json is a sign of life. If the server dies without saying goodbye, the next
//    start finds it there and works out when it happened and the likely cause.
//
// Nothing in here may ever stop the server: every disk or system call is allowed to fail.

const fs = require('fs');
const os = require('os');
const path = require('path');
const v8 = require('v8');
const { execFile } = require('child_process');
const { AsyncLocalStorage } = require('async_hooks');
const { monitorEventLoopDelay } = require('perf_hooks');

const KEEP_DAYS = 30;
const KEEP_IN_MEMORY = 1500;
const MAX_DAY_FILE = 25e6;            // a runaway error can never fill the disk
const CHECK_MS = 5000;
const LEVELS = ['info', 'ok', 'warn', 'error', 'critical'];
const DAY_RE = /^\d{4}-\d\d-\d\d$/;

const attempt = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
const pad = n => String(n).padStart(2, '0');
const dayOf = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const clock = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const cut = (s, n) => { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`;
  return `${Math.floor(s / 86400)} d ${Math.floor(s % 86400 / 3600)} h`;
}

// "m3_score" -> "KIC match 3 score", so the log can be read by people
const PARTS = {
  on: 'on/off', title: 'name', time: 'time', tz: 'time zone', a: 'team A', b: 'team B', score: 'score', next: 'NEXT',
  acc: 'team A flag', bcc: 'team B flag', alogo: 'team A logo', blogo: 'team B logo',
};
const FIELDS = {
  tvc_stage: 'KIC stage', tvc_day: 'KIC day', tvc_label: 'KIC countdown label', kws_stage: 'KWS schedule subtitle',
  tm_title: 'Tomorrow headline', td_title: 'Today headline',
  m_rows: 'KIC number of matches', k_rows: 'KWS number of matches', tm_rows: 'Tomorrow number of matches', l3t_rows: 'Triple number of names', pz_title: 'KIC prize pool headline', pz_total: 'KIC prize pool total',
  kpz_title: 'KWS prize pool headline', kpz_total: 'KWS prize pool total',
  l3_roster: 'Saved names', l3_heads: 'Saved headlines',
  l3h_title: 'KIC headline', l3h_sub: 'KIC ticker', l3h_speed: 'KIC ticker speed',
  kl3h_title: 'KWS headline', kl3h_sub: 'KWS ticker', kl3h_speed: 'KWS ticker speed',
  ny_title: 'New Year greeting', ny_sub: 'New Year ticker', ny_speed: 'New Year ticker speed', ny_size: 'New Year character size',
  l3s_name: 'Single name', l3s_role: 'Single role',
  tp_label: 'Technical pause text', tp_ms: 'Technical pause clock', tp_at: 'Technical pause running since', tp_dir: 'Technical pause direction', tp_from: 'Technical pause start time',
};
function fieldName(key) {
  if (FIELDS[key]) return FIELDS[key];
  let m;
  if ((m = key.match(/^(m|k|tm)(\d)_(\w+)$/)) && PARTS[m[3]]) return `${{ m: 'KIC match', k: 'KWS match', tm: 'Tomorrow match' }[m[1]]} ${m[2]} ${PARTS[m[3]]}`;
  if ((m = key.match(/^(m|k)_tri_(.+)$/))) return `${m[1] === 'm' ? 'KIC' : 'KWS'} TRI code of ${m[2]}`;
  if ((m = key.match(/^(k?)u3_(s?)([ab])$/))) return `${m[1] ? 'KWS' : 'KIC'} score bug ${m[2] ? 'score' : 'team'} ${m[3].toUpperCase()}`;
  if ((m = key.match(/^(k?)u3_([ab])cc$/))) return `${m[1] ? 'KWS' : 'KIC'} score bug team ${m[2].toUpperCase()} flag`;
  if ((m = key.match(/^l3([dt])(\d)_(name|role)$/))) return `${m[1] === 'd' ? 'Double' : 'Triple'} ${m[3]} ${m[2]}`;
  if ((m = key.match(/^pz(\d)_(amt|lbl)$/))) return `KIC prize ${m[1]} ${m[2] === 'amt' ? 'amount' : 'label'}`;
  return key;
}

module.exports = function createMonitor(o) {
  // o: dir, root, port, print(text, isError), clients(), onEvent(e), onHealth(h), companion
  const actor = new AsyncLocalStorage();      // who sent the request that is being handled
  const RUN_FILE = path.join(o.dir, 'run.json');
  const events = [];
  const problems = new Map();                 // id -> { id, level, text, help, since, restart, until }
  const repeats = new Map();                  // text -> { t, n }: the same error again within 10 s is only counted
  let started = false, waiting = [], lastId = 0, writeFailed = false;
  const run = { pid: process.pid, starter: process.ppid, startedAt: Date.now(), beat: Date.now(), clean: false, reason: '', outputs: [] };
  let previous = null, autoRestart = null;

  // ---------- the log ----------
  function write(e) {
    try {
      const file = path.join(o.dir, dayOf(e.t) + '.jsonl');
      if (attempt(() => fs.statSync(file).size, 0) > MAX_DAY_FILE && e.level === 'info') return;
      fs.appendFileSync(file, JSON.stringify(e) + '\n');
      if (writeFailed) { writeFailed = false; solve('report-file'); }
    } catch (err) {
      if (writeFailed) return;
      writeFailed = true;
      problem('report-file', 'warn', 'The report log cannot be written to disk', `${err.message}. Check the free space on this drive. The graphics are not affected.`);
    }
  }
  function add(level, area, text, extra = {}) {
    try {
      if (!LEVELS.includes(level)) level = 'info';
      const now = Date.now(), key = area + text;
      if (level === 'error') {
        const r = repeats.get(key);
        if (r && now - r.t < 10000) { r.n++; return null; }
        if (r && r.n) extra = { ...extra, detail: `(happened ${r.n} more times) ${extra.detail || ''}` };
        if (repeats.size > 300) repeats.clear();
        repeats.set(key, { t: now, n: 0 });
      }
      const e = { id: lastId = Math.max(lastId + 1, now), t: now, level, area, text: cut(text, 400) };
      const by = extra.by || actor.getStore();
      if (by) e.by = cut(by, 80);
      if (extra.detail) e.detail = cut(extra.detail, 4000);
      if (extra.alert) e.alert = true;
      if (extra.help) e.help = cut(extra.help, 600);
      o.print(`[${area}] ${e.text}${e.by ? `  (${e.by})` : ''}${level === 'error' && e.detail ? '\n' + e.detail : ''}`, level === 'error' || level === 'critical');
      events.push(e);
      if (events.length > KEEP_IN_MEMORY) events.splice(0, events.length - KEEP_IN_MEMORY);
      if (started) write(e); else waiting.push(e);
      o.onEvent(e);
      return e;
    } catch { return null; }
  }

  // ---------- problems: raised once, shown until solved ----------
  function problem(id, level, text, help, opt = {}) {
    const old = problems.get(id);
    if (old && old.level === level) { old.text = text; old.help = help; if (opt.forMs) old.until = Date.now() + opt.forMs; return; }
    problems.set(id, { id, level, text, help, since: Date.now(), restart: !!opt.restart, until: opt.forMs ? Date.now() + opt.forMs : 0 });
    add(level, opt.area || 'health', text, { help, detail: opt.detail });
    pushHealth();
  }
  function solve(id, text) {
    const p = problems.get(id);
    if (!p) return;
    problems.delete(id);
    add('ok', 'health', text || `Solved: ${p.text}`, { detail: `Lasted ${span(Date.now() - p.since)}` });
    pushHealth();
  }

  // unexpected errors inside the server: it keeps running, but people must know
  const recentErrors = [];
  function internalError(where, err) {
    const text = err && err.message ? err.message : String(err);
    add('error', 'server', `${where}: ${text}`, { detail: String((err && err.stack) || err) });
    const now = Date.now();
    recentErrors.push(now);
    while (recentErrors.length && now - recentErrors[0] > 60000) recentErrors.shift();
    const many = recentErrors.length >= 5;
    problem('errors', many ? 'critical' : 'warn',
      many ? 'The server keeps running into errors' : 'The server hit an unexpected error and kept running',
      `${text}. ${many ? 'Restart the server at a quiet moment.' : 'Check that the graphics still respond. No action is needed if they do.'}`,
      { restart: true, forMs: 120000 });
  }

  // ---------- health ----------
  const loop = attempt(() => { const l = monitorEventLoopDelay({ resolution: 20 }); l.enable(); return l; }, null);
  const cpuTimes = () => os.cpus().reduce((s, c) => { const t = Object.values(c.times).reduce((a, b) => a + b, 0); return [s[0] + t - c.times.idle, s[1] + t]; }, [0, 0]);
  let cpuLast = cpuTimes(), cpuHigh = 0, beat = Date.now(), ips = o.ips().join(' '), memHigh = 0;
  const now = { cpu: 0, lag: 0, disk: null };

  function health() {
    const list = [...problems.values()];
    const heap = v8.getHeapStatistics();
    return {
      status: list.some(p => p.level === 'critical') ? 'critical' : list.length ? 'warn' : 'ok',
      now: Date.now(), startedAt: run.startedAt, autoRestart,
      cpu: now.cpu, lag: now.lag, disk: now.disk,
      pcMemory: Math.round((1 - os.freemem() / os.totalmem()) * 100), pcMemoryFree: os.freemem(),
      memory: process.memoryUsage().rss, memoryLimit: Math.round(heap.used_heap_size / heap.heap_size_limit * 100),
      problems: list, clients: o.clients(), ips: o.ips(), port: o.port, node: process.version, pc: os.hostname(),
    };
  }
  function pushHealth() { if (started) attempt(() => o.onHealth(health())); }

  function check() {
    const t = Date.now(), gap = t - beat;
    beat = t;
    const c = cpuTimes(), total = c[1] - cpuLast[1];
    if (total > 0) now.cpu = Math.round((c[0] - cpuLast[0]) / total * 100);
    cpuLast = c;
    if (loop) { now.lag = Math.max(0, Math.round(loop.max / 1e6) - 20) || 0; loop.reset(); }

    if (gap > 20000) {      // the whole PC slept, or something froze the program
      add('warn', 'server', `The computer was asleep or the server was frozen for ${span(gap)}`, { alert: true, help: 'Turn off sleep in the Windows power settings during a show.' });
      o.onWake();
    } else if (now.lag > 1000) {
      problem('slow', 'warn', `The server is responding slowly (${(now.lag / 1000).toFixed(1)} s delay)`, 'Buttons may react late. Close heavy programs on the server PC.', { restart: true, forMs: 60000 });
    }

    cpuHigh = now.cpu >= 92 ? cpuHigh + 1 : 0;
    if (cpuHigh >= 6) problem('cpu', 'warn', `The server PC is overloaded (CPU ${now.cpu}%)`, 'Graphics and vMix may stutter. Close programs you do not need.');
    else if (now.cpu < 80) solve('cpu');

    const heap = v8.getHeapStatistics(), used = heap.used_heap_size / heap.heap_size_limit;
    if (used > .9) problem('memory', 'critical', `The server is almost out of memory (${Math.round(used * 100)}%)`, 'It can crash soon. Restart it at a quiet moment.', { restart: true });
    else if (used > .75) problem('memory', 'warn', `The server is using a lot of memory (${Math.round(used * 100)}%)`, 'Restart it at the next break.', { restart: true });
    else if (used < .65) solve('memory');

    const free = os.freemem() / os.totalmem();
    memHigh = free < .05 ? memHigh + 1 : 0;
    if (memHigh >= 3) problem('pc-memory', 'warn', `The server PC is almost out of memory (${Math.round(free * 100)}% free)`, 'Close programs you do not need. Windows may start closing them by itself.');
    else if (free > .08) solve('pc-memory');

    const list = o.ips(), nowIps = list.join(' ');
    if (nowIps !== ips) {
      if (nowIps && ips) add('warn', 'network', `The server's network address changed: ${ips} -> ${nowIps}`, { alert: true, help: 'Links in vMix, OBS and Companion that use the old address no longer work.' });
      ips = nowIps;
    }
    if (!list.length) problem('network', 'critical', 'The server PC has no network connection', 'vMix, OBS and Companion on other PCs cannot reach it. Check the cable or Wi-Fi. Outputs on this PC still work.');
    else solve('network');

    for (const p of [...problems.values()]) if (p.until && p.until < t) solve(p.id);
    run.beat = t;
    run.outputs = o.clients().filter(x => x.kind === 'output' && !x.tab).map(x => ({ key: x.key, name: x.name }));
    saveRun();
    pushHealth();
  }

  function checkDisk() {
    if (!fs.promises.statfs) return;
    fs.promises.statfs(o.root).then(s => {
      const free = s.bavail * s.bsize, gb = (free / 1e9).toFixed(1);
      now.disk = { free, total: s.blocks * s.bsize };
      if (free < 3e8) problem('disk', 'critical', `The server's drive is full (${gb} GB free)`, 'Changes may not be saved. Delete files on that drive now.');
      else if (free < 2e9) problem('disk', 'warn', `The server's drive is almost full (${gb} GB free)`, 'Free up some space on that drive.');
      else solve('disk');
    }).catch(() => {});
  }

  // files every show depends on, and scene settings that cannot be read
  function checkFiles() {
    const lost = ['control.html', 'output.html', 'hub.js', 'gfx.js', 'failsafe.html'].filter(f => !fs.existsSync(path.join(o.root, 'public', f)));
    if (lost.length) problem('files', 'critical', `Important files are missing: ${lost.join(', ')}`, 'Put them back in the "public" folder. Pages that are already open keep working.');
    else solve('files');
    const scenes = path.join(o.root, 'scenes'), bad = [];
    for (const d of attempt(() => fs.readdirSync(scenes), [])) {
      const f = path.join(scenes, d, 'scene.json');
      if (!fs.existsSync(f)) continue;
      try { JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { bad.push(d); }
    }
    if (bad.length) problem('scenes', 'warn', `Scene settings cannot be read: ${bad.join(', ')}`, 'scene.json in that scene folder has a typing mistake, so the scene may show up in the wrong place.');
    else solve('scenes');
  }

  // ---------- start / stop ----------
  function saveRun() {
    attempt(() => { const tmp = RUN_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(run)); fs.renameSync(tmp, RUN_FILE); });
  }

  function whyItDied(p) {
    // Node leaves a report behind when it crashes hard (for example: out of memory)
    const crash = attempt(() => fs.readdirSync(o.dir).filter(f => /^report\..*\.json$/.test(f))
      .map(f => ({ f, t: fs.statSync(path.join(o.dir, f)).mtimeMs })).filter(x => x.t >= p.startedAt).sort((a, b) => b.t - a.t)[0], null);
    if (crash) {
      const head = attempt(() => JSON.parse(fs.readFileSync(path.join(o.dir, crash.f), 'utf8')).header, {}) || {};
      return { cause: `The server program crashed${head.event ? `: ${head.event}` : ''}`, detail: `Technical file: reports/${crash.f}` };
    }
    if (Date.now() - os.uptime() * 1000 > p.beat) return { cause: 'The server PC restarted, or lost power' };
    return { cause: 'The server program was closed by force, or the PC was shut down', detail: 'For example: ended in Task Manager, or Windows shut down while it was running.' };
  }

  function start() {
    attempt(() => fs.mkdirSync(o.dir, { recursive: true }));
    attempt(() => { process.report.excludeEnv = true; process.report.directory = o.dir; process.report.reportOnFatalError = true; });
    // earlier events, so the list is not empty after a restart
    const old = [];
    for (const day of [dayOf(Date.now() - 86400000), dayOf(Date.now())]) old.push(...readDaySync(day));
    events.unshift(...old.slice(-KEEP_IN_MEMORY + 200));
    if (old.length) lastId = Math.max(lastId, old[old.length - 1].id || 0);

    const p = attempt(() => JSON.parse(fs.readFileSync(RUN_FILE, 'utf8')), null);
    const byFile = path.join(o.dir, 'started-by.json'), who = attempt(() => JSON.parse(fs.readFileSync(byFile, 'utf8')), null);
    started = true;
    waiting.forEach(write); waiting = [];
    if (!p || !p.startedAt) {
      add('ok', 'server', 'Server started');
    } else {
      const stoppedAt = p.clean ? p.stoppedAt || p.beat : p.beat, down = Math.max(0, Date.now() - stoppedAt);
      if (p.clean) {
        previous = { clean: true, reason: p.reason, stoppedAt, down };
        add('ok', 'server', `Server started. It was off for ${span(down)}`, { detail: `Last stop: ${p.reason}` });
      } else {
        const why = who && who.frozen && Date.now() - who.t < 60000 ? { cause: 'The server program was frozen and had to be closed' } : whyItDied(p);
        previous = { clean: false, reason: why.cause, stoppedAt, down };
        add('critical', 'server', `The server stopped unexpectedly at about ${clock(stoppedAt)} and was off for about ${span(down)}. ${why.cause}`, { detail: why.detail });
      }
      // outputs that were connected before and do not come back
      if (down < 600000 && Array.isArray(p.outputs)) setTimeout(() => {
        const back = new Set(o.clients().map(x => x.key));
        for (const x of p.outputs) if (!back.has(x.key)) lostOutput(x.key, x.name, 'did not come back after the restart');
      }, 25000).unref();
    }
    if (who) {
      attempt(() => fs.unlinkSync(byFile));
      if (Date.now() - who.t < 60000) add('ok', 'server', 'Started with the "Start server" button', { by: who.by });
    }
    saveRun(); checkDisk(); checkFiles(); cleanOld(); findStarter();
    setInterval(() => attempt(check), CHECK_MS);
    setInterval(() => attempt(checkDisk), 30000);
    setInterval(() => attempt(checkFiles), 30000);
    setInterval(() => attempt(cleanOld), 6 * 3600000);
  }

  // last words, written at once because the program is about to end
  function stop(reason) {
    add('warn', 'server', `Server stopped: ${reason}`);
    run.clean = true; run.reason = reason; run.stoppedAt = run.beat = Date.now();
    saveRun();
  }

  // start.bat / start.command start the server again after it stops; "node server.js" alone does not
  function findStarter() {
    const done = (err, out) => { autoRestart = !err && /start\.(bat|command)/i.test(String(out)); pushHealth(); };
    attempt(() => {
      if (process.platform === 'win32') execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${process.ppid}').CommandLine`], { timeout: 20000, windowsHide: true }, done);
      else execFile('ps', ['-o', 'command=', '-p', String(process.ppid)], { timeout: 5000 }, done);
    });
  }

  function lostOutput(key, name, how) {
    problem('lost:' + key, 'warn', `Output disconnected: ${name}`, `It ${how || 'closed or lost its connection'}. Check that input in vMix / OBS and the network of that PC. Ignore this if you closed it yourself.`, { area: 'connection', forMs: 600000 });
  }

  // ---------- reading the log back ----------
  const parse = text => { const out = []; for (const line of text.split('\n')) { if (!line) continue; try { out.push(JSON.parse(line)); } catch {} } return out; };
  const readDaySync = day => attempt(() => parse(fs.readFileSync(path.join(o.dir, day + '.jsonl'), 'utf8')), []);
  async function readDay(day) {
    if (!DAY_RE.test(day)) return [];
    try { return parse(await fs.promises.readFile(path.join(o.dir, day + '.jsonl'), 'utf8')); } catch { return []; }
  }
  const days = () => attempt(() => fs.readdirSync(o.dir).filter(f => f.endsWith('.jsonl') && DAY_RE.test(f.slice(0, -6))).map(f => f.slice(0, -6)).sort().reverse(), []);
  function csv(list) {
    // a leading = + - @ would be run as a formula by Excel
    const cell = v => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
    return '\ufeff' + [['Date', 'Time', 'Level', 'Area', 'Event', 'By', 'Details'], ...list.map(e => [dayOf(e.t), clock(e.t), e.level, e.area, e.text, e.by, [e.help, e.detail].filter(Boolean).join(' | ')])]
      .map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
  }
  function cleanOld() {
    const limit = Date.now() - KEEP_DAYS * 86400000;
    for (const day of days()) if (day < dayOf(limit)) attempt(() => fs.unlinkSync(path.join(o.dir, day + '.jsonl')));
    for (const f of attempt(() => fs.readdirSync(o.dir), [])) {
      if (/^report\..*\.json$/.test(f)) attempt(() => { const x = path.join(o.dir, f); if (fs.statSync(x).mtimeMs < limit) fs.unlinkSync(x); });
    }
  }

  return {
    dir: o.dir, add, problem, solve, internalError, lostOutput, start, stop, health, pushHealth, readDay, days, csv, actor, fieldName, cut, span,
    recent: n => events.slice(-n),
    get run() { return { startedAt: run.startedAt, previous }; },
    get autoRestart() { return autoRestart; },
    today: () => dayOf(Date.now()),
  };
};
