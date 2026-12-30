// GFX Control · Broadcast Server
// Zero-dependency Node server: control panel, browser-source outputs, countdown
// timer, and an HTTP API that Bitfocus Companion (Generic HTTP module) can trigger.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { pipeline } = require('stream');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const SCENES_DIR = path.join(ROOT, 'scenes');
// GFX_DATA_FILE lets a second (test) server keep its own data instead of sharing data.json
const DATA_FILE = process.env.GFX_DATA_FILE ? path.resolve(ROOT, process.env.GFX_DATA_FILE) : path.join(ROOT, 'data.json');
const CONFIG_FILE = path.join(ROOT, 'config.json');
const STATE_FILE = DATA_FILE.replace(/\.json$/, '') + '.state.json';   // what is on air + the timer

// Everything the window prints is also kept in server.log, to find out later why it stopped.
const LOG_FILE = process.env.GFX_DATA_FILE ? DATA_FILE + '.log' : path.join(ROOT, 'server.log');
try { if (fs.statSync(LOG_FILE).size > 5e6) fs.renameSync(LOG_FILE, LOG_FILE + '.old'); } catch {}
for (const k of ['log', 'error']) {
  const print = console[k].bind(console);
  console[k] = (...args) => {
    print(...args);
    try { fs.appendFileSync(LOG_FILE, `${new Date().toLocaleString()}  ${args.join(' ')}\n`); } catch {}
  };
}

const config = loadJson(CONFIG_FILE, {});
const PORT = Number(process.env.PORT) || config.port || 5000;
const companion = Object.assign(
  { enabled: false, host: '127.0.0.1', port: 8000, variablePrefix: 'gfx_' },
  config.companion || {}
);

// ---------- report log + health (monitor.js) ----------
const monitors = new Set();           // control panels listening to the report. Kept apart from the
                                      // graphics connections, so an output never receives anything but its state.
const tell = msg => { if (!monitors.size) return; const frame = wsFrame(JSON.stringify(msg)); for (const s of monitors) send(s, frame); };
const report = require('./monitor.js')({
  dir: process.env.GFX_DATA_FILE ? DATA_FILE + '.reports' : path.join(ROOT, 'reports'),
  root: ROOT, port: PORT, ips: lanIps,
  print: (text, bad) => console[bad ? 'error' : 'log'](text),
  clients: () => [...sockets].map(s => s.info).filter(Boolean).map(({ key, name, kind, tab, app, ip, since }) => ({ key, name, kind, tab, app, ip, since })),
  onEvent: event => tell({ type: 'event', event }),
  onHealth: health => tell({ type: 'health', health }),
  onWake: () => { for (const s of sockets) if (s.info) s.info.pong = Date.now(); },
});

// Stay on air: an unexpected error is logged and the server keeps running.
process.on('uncaughtException', e => report.internalError('Unexpected error', e));
process.on('unhandledRejection', e => report.internalError('Unexpected error', e));

// ---------- going down on purpose: every control panel sees it coming ----------
let down = null;                      // { at, reason, restart, canCancel, code, timer }
const downInfo = () => down && { inMs: Math.max(0, down.at - Date.now()), reason: down.reason, restart: down.restart, canCancel: down.canCancel };
function goDown({ sec, reason, restart = false, canCancel = true, code = 0 }) {
  if (down) clearTimeout(down.timer);
  down = { at: Date.now() + sec * 1000, reason, restart, canCancel, code };
  down.timer = setTimeout(endNow, sec * 1000);
  report.add('critical', 'server', `Server goes down in ${sec} seconds: ${reason}`);
  tell({ type: 'shutdown', ...downInfo() });
}
function cancelDown() {
  if (!down || !down.canCancel) return false;
  clearTimeout(down.timer);
  down = null;
  report.add('ok', 'server', 'The stop was cancelled. The server keeps running');
  tell({ type: 'cancel' });
  return true;
}
function endNow() {
  const { reason, code } = down;
  try { saveAllNow(); } catch (e) { console.error('[save]', e.message); }
  report.stop(reason);
  process.exit(code);
}
// Windows gives a closing window about 5 seconds, so that countdown is short and can't be cancelled.
for (const [sig, code, sec, reason] of [
  ['SIGINT', 130, 10, 'Ctrl+C was pressed in the server window'],
  ['SIGBREAK', 149, 10, 'Ctrl+Break was pressed in the server window'],
  ['SIGTERM', 143, 5, 'The computer asked the server to stop'],
  ['SIGHUP', 129, 4, 'The server window was closed'],
]) process.on(sig, () => {
  if (!server.listening) process.exit(code);
  if (sig === 'SIGHUP') { if (!down || down.canCancel) goDown({ sec, reason, code, canCancel: false }); return; }
  if (down && down.code === code) return endNow();        // pressed twice: stop at once
  goDown({ sec, reason, code });
  console.log(`\n  Stopping in ${sec} seconds. Press Ctrl+C again to stop now.\n`);
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};
const MEDIA_EXT = ['.webm', '.mp4', '.mov', '.png', '.jpg', '.jpeg', '.webp', '.gif'];

// ---------- state ----------

const visible = {};                   // sceneName -> boolean
const data = loadData();              // shared text/image fields for all scenes
const sockets = new Set();            // WebSocket clients

// ---------- KIC / KWS versions ----------
// Graphics that exist for both tournaments are paired in scene.json ("twin"), so ONE button
// works for both: SHOW plays the version of the current mode, HIDE takes off either one.
const gfxMode = () => (data.gfx_mode === 'kws' ? 'kws' : 'kic');
function twinOf(name, scenes = scanScenes()) {
  const s = scenes.find(x => x.name === name);
  return (s && s.twin && scenes.find(x => x.name === s.twin)) || null;
}
function forMode(name) {
  const twin = twinOf(name);
  return twin && twin.set === gfxMode() ? twin.name : name;
}
function playScene(name, action) {
  const twin = twinOf(name);
  if (twin) {
    if (action === 'toggle') action = visible[name] || visible[twin.name] ? 'hide' : 'show';
    if (action === 'show') name = forMode(name);
    else if (visible[twin.name]) setScene(twin.name, 'hide');
  }
  return setScene(name, action);
}
// Switching KIC <-> KWS swaps whatever is on air for the other tournament's version.
// Graphics without a pair (countdown, end slate) stay as they are.
function swapForMode() {
  const scenes = scanScenes(), mode = gfxMode();
  for (const s of scenes) {
    const twin = visible[s.name] && s.set && s.set !== mode && twinOf(s.name, scenes);
    if (!twin) continue;
    visible[s.name] = false;
    visible[twin.name] = true;
    report.add('info', 'on air', `${twin.label} replaced ${s.label} (mode switched to ${mode.toUpperCase()})`);
  }
}
function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// A damaged data file is kept (copied aside) and the last good copy is used instead.
function loadData() {
  const bak = DATA_FILE + '.bak';
  if (!fs.existsSync(DATA_FILE)) return loadJson(bak, {});
  try {
    const good = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    try { fs.copyFileSync(DATA_FILE, bak); } catch {}
    return good;
  } catch (e) {
    const broken = `${DATA_FILE}.broken-${Date.now()}`;
    try { fs.copyFileSync(DATA_FILE, broken); } catch {}
    report.add('error', 'server', `The saved data (${path.basename(DATA_FILE)}) was damaged. The last good copy is used`, { alert: true, detail: `${e.message}. The damaged file was kept as ${path.basename(broken)}`, help: 'Check the match-ups and names before going on air: the very last changes may be missing.' });
    return loadJson(bak, {});
  }
}

// Scenes are folders in /scenes containing index.html. Optional scene.json:
// { "label": "Waiting Screen", "group": "main", "layer": 20, "color": "#e11d48", "type": "fullscreen" | "lowerthird" | "ingame", "hidden": false }
// Scenes sharing a group are mutually exclusive (showing one hides the others).
function scanScenes() {
  let dirs = [];
  try { dirs = fs.readdirSync(SCENES_DIR, { withFileTypes: true }); } catch {}
  return dirs
    .filter(d => d.isDirectory() && fs.existsSync(path.join(SCENES_DIR, d.name, 'index.html')))
    .map(d => ({ d, meta: loadJson(path.join(SCENES_DIR, d.name, 'scene.json'), {}) }))
    .filter(({ meta }) => !meta.hidden)   // scene.json { "hidden": true } removes a scene from the panel/output
    .map(({ d, meta }) => {
      return {
        name: d.name,
        label: meta.label || d.name,
        group: meta.group || '',
        type: ['lowerthird', 'ingame'].includes(meta.type) ? meta.type : 'fullscreen',   // panel section and output layer
        layer: Number(meta.layer) || 0,
        order: Number(meta.order) || 0,
        color: meta.color || '#3b82f6',
        set: meta.set === 'kic' || meta.set === 'kws' ? meta.set : '',   // tournament mode; '' = both
        twin: typeof meta.twin === 'string' ? meta.twin : '',             // same graphic for the other tournament
        visible: !!visible[d.name],
      };
    })
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

const SERVER_ID = `${os.hostname().replace(/[^\w-]/g, '')}-${PORT}`;      // the vMix files only accept the server they were made by
function lanIps() {
  return Object.values(os.networkInterfaces()).flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
}

// ---------- countdown timer ----------
// Clients render the countdown themselves from endsAt/remaining, so the server
// only broadcasts when the timer is started, paused or changed.

const timer = { duration: 5 * 60000, remaining: 5 * 60000, endsAt: 0, running: false };

function timerRemaining() {
  return timer.running ? Math.max(0, timer.endsAt - Date.now()) : timer.remaining;
}

function timerSnapshot() {
  const remaining = timerRemaining();
  return { running: timer.running && remaining > 0, endsAt: timer.endsAt, remaining, duration: timer.duration, now: Date.now() };
}

function formatMs(ms) {
  const t = Math.ceil(ms / 1000);
  const m = Math.floor(t / 60), s = t % 60;   // always MM:SS (minutes keep counting past 59)
  const pad = n => String(n).padStart(2, '0');
  return `${pad(m)}:${pad(s)}`;
}

// ?min=5  ?sec=90  ?min=1&sec=30  (negative allowed for "add")
function parseMs(params) {
  const keys = ['min', 'minutes', 'sec', 'seconds'];
  if (!keys.some(k => params.has(k))) return null;
  const min = Number(params.get('min') || params.get('minutes') || 0);
  const sec = Number(params.get('sec') || params.get('seconds') || 0);
  const ms = Math.round((min * 60 + sec) * 1000);
  return Number.isFinite(ms) ? ms : null;
}

function timerAction(action, ms) {
  const now = Date.now();
  switch (action) {
    case 'start': {
      const left = timerRemaining();
      const from = ms != null ? ms : left > 0 ? left : timer.duration;
      if (ms != null) timer.duration = ms;
      timer.endsAt = now + from;
      timer.running = true;
      break;
    }
    case 'pause':
      timer.remaining = timerRemaining();
      timer.running = false;
      break;
    case 'toggle':
      return timerAction(timer.running && timerRemaining() > 0 ? 'pause' : 'start', null);
    case 'reset':
      timer.running = false;
      timer.remaining = timer.duration;
      break;
    case 'set':
      if (ms == null) return false;
      timer.duration = timer.remaining = Math.max(0, ms);
      timer.running = false;
      break;
    case 'add':
      if (ms == null) return false;
      if (timer.running) timer.endsAt = Math.max(now, timer.endsAt + ms);
      else timer.remaining = Math.max(0, timer.remaining + ms);
      break;
    default:
      return false;
  }
  report.add('info', 'timer', `Countdown ${{ start: 'started', pause: 'paused', reset: 'reset', set: 'set', add: 'changed' }[action]}: ${formatMs(timerRemaining())}${timer.running ? ' and running' : ''}`);
  broadcast();
  return true;
}

// ---------- broadcast ----------

function snapshot() {
  return { scenes: scanScenes(), data, timer: timerSnapshot(), server: { port: PORT, ips: lanIps(), id: SERVER_ID } };
}

function send(socket, frame) {
  // a client that stopped reading (sleeping laptop) is dropped instead of filling memory
  if (socket.destroyed || socket.writableLength > 8e6) { sockets.delete(socket); monitors.delete(socket); return socket.destroy(); }
  socket.write(frame);
}

function broadcast() {
  const frame = wsFrame(JSON.stringify(snapshot()));
  for (const s of sockets) send(s, frame);
  saveState();
  pushToCompanion();
}

function setScene(name, action) {
  const scenes = scanScenes();
  const scene = scenes.find(s => s.name === name);
  if (!scene) return false;
  const next = action === 'toggle' ? !visible[name] : action === 'show';
  const replaced = [], was = !!visible[name];
  if (next && scene.group) {
    for (const s of scenes) if (s.group === scene.group && s.name !== name) { if (visible[s.name]) replaced.push(s.label); visible[s.name] = false; }
  }
  visible[name] = next;
  report.add('info', 'on air', `${next ? 'SHOW' : 'HIDE'} ${scene.label}${replaced.length ? ` (replaced ${replaced.join(', ')})` : was === next ? ` (it was already ${next ? 'on' : 'off'} air)` : ''}`);
  broadcast();
  return true;
}

function hideAll() {
  const on = scanScenes().filter(s => s.visible).map(s => s.label);
  for (const k of Object.keys(visible)) visible[k] = false;
  report.add('info', 'on air', `CLEAR ALL (${on.length ? 'took off: ' + on.join(', ') : 'nothing was on air'})`);
  broadcast();
}

function logEdit(changes) {
  if (!changes.length) return;
  const show = v => v === null ? 'default' : v === '' ? 'empty' : '"' + report.cut(v, 60) + '"';
  const lines = changes.map(([k, a, b]) => `${report.fieldName(k)}` + (/^l3_(roster|heads)$/.test(k) ? ' list updated' : `: ${show(a)} -> ${show(b)}`));
  if (lines.length <= 2) report.add('info', 'edit', lines.join('; '));
  else report.add('info', 'edit', `${lines.length} fields changed: ${changes.slice(0, 3).map(x => report.fieldName(x[0])).join(', ')}${lines.length > 3 ? ', ...' : ''}`, { detail: lines.join('\n') });
}

function setData(fields) {
  const mode = gfxMode(), changes = [];
  for (const [k, v] of Object.entries(fields)) {
    const before = k in data ? data[k] : null, after = v === null ? null : String(v);
    if (before !== after && k !== 'gfx_mode') changes.push([k, before, after]);
    if (v === null) delete data[k];
    else data[k] = after;
  }
  logEdit(changes);
  if (gfxMode() !== mode) {
    report.add('info', 'mode', `Switched to ${gfxMode().toUpperCase()} mode`);
    swapForMode();
  }
  saveData();
  broadcast();
}

// One write at a time per file, via temp file + rename, so overlapping saves can never
// leave a half-written file behind.
function fileSaver(file, content) {
  let saving = false, queued = false;
  return function save() {
    if (saving) { queued = true; return; }
    saving = true;
    const tmp = `${file}.${process.pid}.tmp`;
    const done = e => {
      if (e) report.problem('save:' + path.basename(file), 'critical', `Changes cannot be saved (${path.basename(file)})`, `${e.message}. The graphics keep working, but the latest changes are lost if the server stops. Check the free space on the drive and that no other program has the file open.`);
      else report.solve('save:' + path.basename(file), 'Saving works again');
      saving = false;
      if (queued) { queued = false; save(); }
    };
    fs.writeFile(tmp, content(), err => (err ? done(err) : fs.rename(tmp, file, done)));
  };
}
const saveData = fileSaver(DATA_FILE, () => JSON.stringify(data, null, 2));
const writeState = fileSaver(STATE_FILE, () => JSON.stringify({ savedAt: Date.now(), visible, timer }));
// only the instance that owns the port may write, so a second copy cannot wipe the state
const saveState = () => { if (server.listening) writeState(); };

// used right before the program ends, when there is no time for a normal save
function saveAllNow() {
  if (!server.listening) return;
  for (const [file, text] of [[DATA_FILE, JSON.stringify(data, null, 2)], [STATE_FILE, JSON.stringify({ savedAt: Date.now(), visible, timer })]]) {
    const tmp = `${file}.${process.pid}.end.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  }
}

// After a crash or restart, put back what was on air. Ignored if it is older than
// 4 hours, so yesterday's graphics never reappear by themselves.
function restoreState() {
  const s = loadJson(STATE_FILE, null);
  if (!s || !(Date.now() - s.savedAt < 4 * 3600000)) return;
  Object.assign(visible, s.visible);
  Object.assign(timer, s.timer);
  const on = Object.keys(visible).filter(n => visible[n]);
  zeroLogged = timerRemaining() ? 0 : timer.endsAt;
  report.add('ok', 'server', `Put back after the restart: ${on.length ? on.map(n => (scanScenes().find(x => x.name === n) || { label: n }).label).join(', ') + ' on air' : 'nothing on air'}, countdown ${formatMs(timerRemaining())}`);
}

// Optional: mirror state into Companion custom variables so buttons can light up
// (gfx_<scene> = 1/0) and show the countdown (gfx_timer = "04:59").
function companionSet(name, value) {
  const req = http.request({
    host: companion.host,
    port: companion.port,
    method: 'POST',
    path: `/api/custom-variable/${encodeURIComponent(companion.variablePrefix + name)}/value?value=${encodeURIComponent(value)}`,
    timeout: 1500,
  });
  req.on('response', res => { res.resume(); report.solve('companion', 'Companion answers again'); });
  req.on('error', e => report.problem('companion', 'warn', 'Companion does not answer', `Button lights and the countdown on the Stream Deck may be out of date (${e.code || e.message} at ${companion.host}:${companion.port}). The buttons themselves may still work.`));
  req.on('timeout', () => req.destroy(new Error('no answer')));
  req.end();
}

function pushToCompanion() {
  if (!companion.enabled) return;
  for (const s of scanScenes()) companionSet(s.name, s.visible || (s.twin && visible[s.twin]) ? 1 : 0);   // one button lights for both
  companionSet('timer', formatMs(timerRemaining()));
}

let lastTimerText = '';
setInterval(() => {
  if (!companion.enabled) return;
  const text = formatMs(timerRemaining());
  if (text !== lastTimerText) companionSet('timer', (lastTimerText = text));
}, 250);

let zeroLogged = 0;                   // endsAt of the countdown whose end is already in the log
setInterval(() => {
  if (!timer.running || timerRemaining() > 0 || zeroLogged === timer.endsAt) return;
  zeroLogged = timer.endsAt;
  report.add('info', 'timer', 'Countdown reached 00:00');
}, 500);

// ---------- who is connected ----------
const ipOf = req => { const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, ''); return ip === '::1' || ip === '127.0.0.1' || lanIps().includes(ip) ? 'server PC' : ip; };
function appOf(ua = '') {
  for (const [re, name] of [[/vmix/i, 'vMix'], [/OBS\//, 'OBS'], [/companion/i, 'Companion'], [/Edg\//, 'Edge'], [/OPR\//, 'Opera'], [/Firefox\//, 'Firefox'], [/Chrome\//, 'Chrome'], [/Safari\//, 'Safari']]) if (re.test(ua)) return name;
  return '';
}
const whoIs = req => `${/Mozilla/.test(req.headers['user-agent'] || '') ? 'Control panel' : 'Companion / API'}, ${ipOf(req)}`;

// which page a connection belongs to; hub.js sends it along
function describe(req) {
  const ip = ipOf(req), app = appOf(req.headers['user-agent']);
  const page = String(new URL(req.url, 'http://localhost').searchParams.get('page') || '').slice(0, 200);
  let url = null; try { url = new URL(page, 'http://localhost'); } catch {}
  let name = 'Unnamed page (reload it to see its name)', kind = 'other';
  if (page && url) {
    const scene = url.pathname.match(/^\/scenes\/([^/]+)/), q = url.searchParams;
    if (url.pathname === '/' || url.pathname === '/control') { name = 'Control panel'; kind = 'panel'; }
    else if (url.pathname === '/output') { name = { fullscreen: 'Fullscreen output', l3: 'L3 output', ingame: 'Ingame output' }[q.get('layer')] || 'All-in-one output'; kind = q.has('bg') ? 'other' : 'output'; }
    else if (scene) { const s = scanScenes().find(x => x.name === decodeSafe(scene[1])); name = `Scene: ${s ? s.label : scene[1]}`; kind = q.has('preview') ? 'other' : 'output'; }
    else name = report.cut(url.pathname, 60);
    if (kind === 'other' && page) name += ' (preview)';
  }
  return { key: ip + '|' + page, page, name, kind, tab: false, app, ip, since: Date.now(), pong: Date.now() };
}
const decodeSafe = s => { try { return decodeURIComponent(s); } catch { return s; } };
const clientName = i => `${i.name} (${[i.app, i.ip].filter(Boolean).join(', ')})`;

// hub.js says so when the page is open in a normal browser window
function isTab(info) {
  if (info.tab || info.kind !== 'output' || info.app === 'OBS' || info.app === 'vMix') return;
  info.tab = true; info.app = `${info.app || 'browser'} tab`;
}
// is something on air that this page shows right now?
function showsNow(info) {
  const u = new URL(info.page || '/', 'http://localhost'), scene = u.pathname.match(/^\/scenes\/([^/]+)/);
  if (scene) return !!visible[decodeSafe(scene[1])];
  const type = { fullscreen: 'fullscreen', l3: 'lowerthird', ingame: 'ingame' }[u.searchParams.get('layer')];
  return scanScenes().some(s => s.visible && (!type || s.type === type));
}
// A vMix / OBS input that goes away always raises an alert.  A browser tab only when it vanishes without being closed
// (crash, network) while it shows something that is on air: people open and close tabs all the time.
const matters = info => info.kind === 'output' && (!info.tab || (!info.bye && showsNow(info)));

// A page that reloads is gone for a moment: only call it lost when it stays away for 6 seconds.
const leaving = new Map();            // key -> timers
function clientJoined(info) {
  report.solve('lost:' + info.key, `Output is back: ${clientName(info)}`);
  const gone = leaving.get(info.key);
  if (gone && gone.length) { clearTimeout(gone.pop()); return; }
  report.add('info', 'connection', `Connected: ${clientName(info)}`);
}
function clientLeft(info) {
  report.solve('silent:' + info.key);
  const list = leaving.get(info.key) || [];
  leaving.set(info.key, list);
  const t = setTimeout(() => {
    list.splice(list.indexOf(t), 1);
    if (!list.length) leaving.delete(info.key);
    if (matters(info)) report.lostOutput(info.key, clientName(info));
    else report.add('info', 'connection', `${info.tab ? 'Closed' : 'Disconnected'}: ${clientName(info)}`);
  }, 6000);
  list.push(t);
}
setInterval(() => {
  for (const { info } of sockets) {
    if (!info || info.kind !== 'output') continue;
    if (info.tab && !showsNow(info)) { report.solve('silent:' + info.key); continue; }
    const quiet = Date.now() - info.pong;
    if (quiet > 50000) report.problem('silent:' + info.key, 'warn', `Output does not answer: ${clientName(info)}`, 'It may be frozen, asleep or cut off from the network. Look at that input in vMix / OBS.', { area: 'connection' });
    else if (quiet < 20000) report.solve('silent:' + info.key, `Output answers again: ${clientName(info)}`);
  }
}, 5000);

// ---------- minimal WebSocket (server -> client push) ----------
// WebSocket instead of SSE: browsers cap SSE at ~6 connections per host, which
// several OBS browser sources + the control panel would exhaust.

function wsFrame(payload, opcode = 1) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = body.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, body]);
}

function handleUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  socket.on('error', () => { sockets.delete(socket); monitors.delete(socket); socket.destroy(); });
  if (!req.url.startsWith('/ws') || !key) return socket.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  if (/[?&]monitor=1/.test(req.url)) {
    monitors.add(socket);
    socket.write(wsFrame(JSON.stringify({ type: 'hello', run: report.run, health: report.health(), events: report.recent(400), shutdown: downInfo(), onAir: scanScenes().filter(s => s.visible).map(s => s.label) })));
  } else {
    socket.info = describe(req);
    sockets.add(socket);
    socket.write(wsFrame(JSON.stringify(snapshot())));
    clientJoined(socket.info);
  }

  let buf = Buffer.alloc(0);
  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length > 1e6) return socket.destroy();   // clients never send anything large
    while (buf.length >= 2) {
      const op = buf[0] & 0x0f;
      const masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const total = off + (masked ? 4 : 0) + len;
      if (buf.length < total) return;
      let payload = buf.subarray(off + (masked ? 4 : 0), total);
      if (masked) {
        const mask = buf.subarray(off, off + 4);
        payload = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]));
      }
      buf = buf.subarray(total);
      if (op === 8 && socket.info) socket.info.bye = true;
      if (op === 1 && socket.info && payload.toString() === 'tab') isTab(socket.info);
      if (op === 8) socket.end(wsFrame(Buffer.alloc(0), 8));
      else if (op === 9) socket.write(wsFrame(payload, 10));
      else if (op === 10 && socket.info) socket.info.pong = Date.now();
    }
  });
  socket.on('close', () => {
    sockets.delete(socket); monitors.delete(socket);
    if (socket.info) clientLeft(socket.info);
  });
}

// ping keeps idle connections alive and flushes out dead ones
setInterval(() => { for (const s of [...sockets, ...monitors]) send(s, wsFrame(Buffer.alloc(0), 9)); }, 15000);
setInterval(saveState, 30000);   // keeps the saved state "fresh" while nothing changes

// ---------- http ----------

function sendJson(res, status, body) {
  res.writeHead(status, {
    'Content-Type': MIME['.json'],
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

// Static files, with Range support so videos can seek/restart.
function serveFile(req, res, baseDir, relPath) {
  const file = path.normalize(path.join(baseDir, relPath));
  if (!file.startsWith(baseDir)) return notFound(res);
  fs.stat(file, (err, st) => {
    if (res.destroyed || !res.socket) return;      // the page was closed meanwhile: nobody to answer
    if (err) { missingFile(req); return notFound(res); }
    if (st.isDirectory()) return serveFile(req, res, baseDir, path.join(relPath, 'index.html'));
    const ext = path.extname(file).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // pages/scripts/styles never cached, so vMix/OBS browser inputs always load the latest edit
      'Cache-Control': ['.html', '.js', '.css', '.json'].includes(ext) ? 'no-store' : 'no-cache',
      'Accept-Ranges': 'bytes',
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && st.size > 0) {
      let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
      start = Math.max(0, start); end = Math.min(end, st.size - 1);
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      return pipeline(fs.createReadStream(file, { start, end }), res, e => readFailed(file, e));
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    pipeline(fs.createReadStream(file), res, e => readFailed(file, e));
  });
}

// a picture, video or font that a page asked for but isn't there (each one logged once per 10 minutes)
const missed = new Map();
function missingFile(req) {
  const p = decodeSafe(req.url.split('?')[0]), t = Date.now();
  if (!/^\/(scenes|brand|fonts)\//.test(p) || t - (missed.get(p) || 0) < 600000) return;
  if (missed.size > 500) missed.clear();
  missed.set(p, t);
  report.add('warn', 'files', `File not found: ${p}`, { by: whoIs(req).replace('Control panel', 'Browser page'), help: 'A graphic asked for this file. If something is missing on screen, put the file back.' });
}
function readFailed(file, e) {
  if (e && e.code !== 'ERR_STREAM_PREMATURE_CLOSE' && e.code !== 'ECONNRESET' && e.code !== 'EPIPE') report.add('error', 'files', `Could not read ${path.relative(ROOT, file)}`, { detail: e.message, alert: true });
}

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
}

function readBody(req) {
  return new Promise(resolve => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => resolve(body));
    req.on('error', () => resolve(''));
  });
}

const server = http.createServer((req, res) => {
  // one bad request answers with an error and nothing else is affected
  report.actor.run(whoIs(req), () => handleRequest(req, res)).catch(e => {
    report.internalError(`Error while answering ${req.method} ${req.url.slice(0, 200)}`, e);
    if (res.headersSent) res.destroy();
    else { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('Server error'); }
  });
});

let clientErrors = 0, panelActions = 0;   // per minute: at most 30 page errors and 200 panel clicks get into the log
setInterval(() => { clientErrors = panelActions = 0; }, 60000);

async function handleRequest(req, res) {
  let url, p;
  try { url = new URL(req.url, 'http://localhost'); } catch { return notFound(res); }
  try { p = decodeURIComponent(url.pathname); } catch { return notFound(res); }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  // ----- API (GET or POST, so any Companion action type works) -----
  if (p === '/api' || p === '/api/state') return sendJson(res, 200, snapshot());

  let m = p.match(/^\/api\/scenes?\/([^/]+)\/(show|hide|toggle|on|off)$/);
  if (m) {
    const action = { on: 'show', off: 'hide' }[m[2]] || m[2];
    if (!playScene(m[1], action)) return sendJson(res, 404, { ok: false, error: `Unknown scene "${m[1]}"` });
    const shown = forMode(m[1]);
    return sendJson(res, 200, { ok: true, scene: shown, visible: !!visible[shown] });
  }

  // /api/mode/kic   /api/mode/kws   /api/mode/toggle
  m = p.match(/^\/api\/mode\/(kic|kws|toggle)$/);
  if (m) {
    setData({ gfx_mode: m[1] === 'toggle' ? (gfxMode() === 'kws' ? 'kic' : 'kws') : m[1] });
    return sendJson(res, 200, { ok: true, mode: gfxMode() });
  }

  if (p === '/api/hide-all' || p === '/api/clear') {
    hideAll();
    return sendJson(res, 200, { ok: true });
  }

  // /api/timer/start?min=5  /pause  /toggle  /reset  /set?min=10  /add?sec=-30
  m = p.match(/^\/api\/timer\/(start|pause|toggle|reset|set|add)$/);
  if (m) {
    if (!timerAction(m[1], parseMs(url.searchParams))) {
      return sendJson(res, 400, { ok: false, error: `timer/${m[1]} needs ?min= and/or ?sec=` });
    }
    return sendJson(res, 200, { ok: true, timer: timerSnapshot(), display: formatMs(timerRemaining()) });
  }
  if (p === '/api/timer') return sendJson(res, 200, { ...timerSnapshot(), display: formatMs(timerRemaining()) });

  // /api/data/set?teamA=ONIC&scoreA=2   or POST /api/data  {"teamA":"ONIC"}
  if (p === '/api/data/set' || p === '/api/data') {
    const fields = Object.fromEntries(url.searchParams);
    if (req.method === 'POST') {
      const body = await readBody(req);
      try { Object.assign(fields, JSON.parse(body || '{}')); } catch {
        return sendJson(res, 400, { ok: false, error: 'Body must be JSON' });
      }
    }
    setData(fields);
    return sendJson(res, 200, { ok: true, data });
  }

  // /api/data/increment/scoreA  (optional ?by=-1)
  m = p.match(/^\/api\/data\/increment\/([^/]+)$/);
  if (m) {
    const by = Number(url.searchParams.get('by') || 1);
    setData({ [m[1]]: (Number(data[m[1]]) || 0) + by });
    return sendJson(res, 200, { ok: true, [m[1]]: data[m[1]] });
  }

  // /api/media/waiting-tvc?dir=tvc  -> playlist of files in scenes/waiting-tvc/assets/tvc
  m = p.match(/^\/api\/media\/([^/]+)$/);
  if (m) {
    const sub = url.searchParams.get('dir') || 'tvc';
    const dir = path.normalize(path.join(SCENES_DIR, m[1], 'assets', sub));
    if (!dir.startsWith(SCENES_DIR)) return notFound(res);
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => MEDIA_EXT.includes(path.extname(f).toLowerCase())).sort(); } catch {}
    const base = `/scenes/${encodeURIComponent(m[1])}/assets/${sub.split('/').map(encodeURIComponent).join('/')}/`;
    return sendJson(res, 200, { files: files.map(f => base + encodeURIComponent(f)) });
  }

  // ----- report log -----
  if (p === '/api/report') {
    const day = url.searchParams.get('day');
    return sendJson(res, 200, { days: report.days(), day: day || report.today(), events: day ? await report.readDay(day) : report.recent(1500), health: report.health(), run: report.run });
  }
  if (p === '/api/report/export') {
    const day = url.searchParams.get('day') || report.today();
    if (!/^\d{4}-\d\d-\d\d$/.test(day)) return notFound(res);
    const text = report.csv(await report.readDay(day));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="GFX-report-${day}.csv"`, 'Cache-Control': 'no-store' });
    return res.end(text);
  }
  // things done in a control panel that never reach the server otherwise: previews and copied links
  if (p === '/api/report/action' && req.method === 'POST') {
    let b = {}; try { b = JSON.parse(await readBody(req)) || {}; } catch {}
    if (!req.headers['x-gfx-panel'] || !['preview', 'link'].includes(b.area) || !b.text) return sendJson(res, 400, { ok: false });
    if (panelActions++ < 200) report.add('info', b.area, report.cut(String(b.text).replace(/\s+/g, ' '), 200));
    return sendJson(res, 200, { ok: true });
  }
  // a page tells us about its own script errors
  if (p === '/api/report/client' && req.method === 'POST') {
    let b = {}; try { b = JSON.parse(await readBody(req)) || {}; } catch {}
    if (clientErrors++ < 30 && b.text) report.add('error', 'page', `Error on page ${report.cut(b.page || '?', 80)}: ${report.cut(b.text, 250)}`, { detail: b.detail ? report.cut(b.detail, 1500) : '', by: `${appOf(req.headers['user-agent']) || 'Browser'}, ${ipOf(req)}` });
    return sendJson(res, 200, { ok: true });
  }

  // ----- restart (only from the control panel: other websites can't send this header) -----
  if (p === '/api/server/restart' || p === '/api/server/cancel') {
    if (req.method !== 'POST' || !req.headers['x-gfx-panel']) return sendJson(res, 403, { ok: false, error: 'Use the control panel' });
    if (p.endsWith('cancel')) return sendJson(res, 200, { ok: cancelDown() });
    if (down) return sendJson(res, 409, { ok: false, error: 'The server is already going down' });
    if (!report.autoRestart) return sendJson(res, 409, { ok: false, error: 'This server was not started with start.bat, so it would not come back by itself. Restart it on the server PC.' });
    goDown({ sec: 10, reason: `Restart requested from the control panel (${ipOf(req)})`, restart: true });
    return sendJson(res, 200, { ok: true });
  }

  if (p.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: 'Unknown endpoint' });

  // ----- pages -----
  // /failsafe/output.html or /failsafe/<scene>.html: a file to save on the vMix PC
  m = p.match(/^\/failsafe\/([\w-]+)\.html$/);
  if (m) {
    const name = m[1];
    const layer = (name.match(/^output-(fullscreen|l3|ingame)$/) || [])[1];
    if (name !== 'output' && !layer && !scanScenes().some(s => s.name === name)) return notFound(res);
    const hosts = [(req.headers.host || '').replace(/[^\w.:-]/g, ''), ...lanIps().map(ip => `${ip}:${PORT}`), `localhost:${PORT}`];
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'failsafe.html'), 'utf8')
      .replace('__SERVERS__', JSON.stringify([...new Set(hosts.filter(Boolean))].map(h => 'http://' + h)))
      .replace("'__ID__'", () => JSON.stringify(SERVER_ID))
      .replace('__PAGE__', JSON.stringify(layer ? `/output?layer=${layer}` : name === 'output' ? '/output' : `/scenes/${name}/`));
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Content-Disposition': `attachment; filename="gfx-${name}.html"`, 'Cache-Control': 'no-store' });
    return res.end(html);
  }
  if (p === '/' || p === '/control') return serveFile(req, res, PUBLIC_DIR, 'control.html');
  if (p === '/output') return serveFile(req, res, PUBLIC_DIR, 'output.html');
  if (p.startsWith('/scenes/')) return serveFile(req, res, SCENES_DIR, p.slice('/scenes/'.length));
  return serveFile(req, res, PUBLIC_DIR, p);
}

server.on('upgrade', handleUpgrade);

// Windows: clicking inside the server window ("QuickEdit") pauses its output, and the server
// freezes on its next log line until Esc is pressed. Switch that off for this window.
function disableQuickEdit() {
  if (process.platform !== 'win32' || !process.stdin.isTTY) return;
  const script = [
    "$k = Add-Type -Name Con -Namespace Gfx -PassThru -MemberDefinition '" +
      '[DllImport("kernel32.dll")] public static extern System.IntPtr GetStdHandle(int h);' +
      '[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(System.IntPtr h, out uint m);' +
      '[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(System.IntPtr h, uint m);' + "'",
    '$h = $k::GetStdHandle(-10); $m = 0',
    'if ($k::GetConsoleMode($h, [ref]$m)) { [void]$k::SetConsoleMode($h, ($m -bor 0x80) -band (-bnot 0x40)) }',
  ].join('; ');
  require('child_process')
    .spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: ['inherit', 'ignore', 'ignore'] })
    .on('error', () => {});
}

server.on('error', err => {
  if (server.listening) return report.internalError('Network error', err);
  if (err.code !== 'EADDRINUSE') { console.error('[server]', err.message); return process.exit(1); }
  console.log('\n  Port ' + PORT + ' is already in use: the server is probably running in another window.');
  console.log('  Use that one, or close it and start this again.\n');
  setTimeout(() => process.exit(1), 15000);   // leave the message readable
});

// the helper behind "Start server" in the control panel's alert (starter.js). It outlives this window.
function launchStarter() {
  if (config.starter === false) return;
  const open = () => {
    try {
      const child = require('child_process').spawn(process.execPath, [path.join(ROOT, 'starter.js'), String(PORT), report.dir], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
    } catch (e) { console.error('[starter]', e.message); }
  };
  // an older one may still be waiting: ask it to leave first
  const req = http.request({ host: '127.0.0.1', port: PORT + 1, path: '/quit', method: 'POST', headers: { 'X-GFX-Panel': '1' }, timeout: 2000 }, res => { res.resume(); setTimeout(open, 300); });
  let once = false;
  const none = () => { if (!once) { once = true; open(); } };
  req.on('error', none);
  req.on('timeout', () => req.destroy(new Error('no answer')));
  req.end();
}

server.listen(PORT, '0.0.0.0', () => {
  disableQuickEdit();
  report.start();
  restoreState();
  launchStarter();
  const ips = lanIps();
  console.log('\n  GFX Control · Broadcast Server');
  console.log('  -------------------------');
  console.log(`  Control panel : http://localhost:${PORT}/`);
  console.log(`  All-in-one out: http://localhost:${PORT}/output`);
  for (const s of scanScenes()) console.log(`  Scene output  : http://localhost:${PORT}/scenes/${s.name}/`);
  console.log(`\n  Companion base URL (Generic HTTP): ${ips.map(ip => `http://${ip}:${PORT}`).join('  ') || `http://localhost:${PORT}`}`);
  console.log(`  Companion feedback push: ${companion.enabled ? `ON -> ${companion.host}:${companion.port}` : 'off (see config.json)'}\n`);
  pushToCompanion();
});
