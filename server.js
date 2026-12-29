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
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ['SIGBREAK', 149]]) {
  process.on(sig, () => { console.log(`[server] stopped by ${sig} (window closed, Ctrl+C or shutdown)`); process.exit(code); });
}

// Stay on air: an unexpected error is logged and the server keeps running.
process.on('uncaughtException', e => console.error('[error]', e && e.stack || e));
process.on('unhandledRejection', e => console.error('[error]', e && e.stack || e));

const config = loadJson(CONFIG_FILE, {});
const PORT = Number(process.env.PORT) || config.port || 5000;
const companion = Object.assign(
  { enabled: false, host: '127.0.0.1', port: 8000, variablePrefix: 'gfx_' },
  config.companion || {}
);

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

// ---------- transitions & stingers (vMix style) ----------
const STINGER_DIR = path.join(PUBLIC_DIR, 'stingers');
const STINGER_EXT = ['.webm', '.mp4'];
const MIX_TYPES = ['cut', 'fade', 'slide', 'wipe', 'zoom'];
const DEF_FX = {
  t: [{ type: 'cut', ms: 0 }, { type: 'fade', ms: 500 }, { type: 'wipe', ms: 600 }, { type: 'slide', ms: 600 }],
  s: [{ file: '', cut: 500 }, { file: '', cut: 500 }, { file: '', cut: 500 }, { file: '', cut: 500 }],
};
let fx = null;          // last transition fired; pages play it once
let cutTimer = null;
let cutScene = '';      // scene waiting for a stinger's cut point

function fxSlot(kind, i) {
  let cfg = {};
  try { cfg = JSON.parse(data.fx_config || '{}'); } catch {}
  return Object.assign({}, DEF_FX[kind][i], (cfg[kind] || [])[i]);
}
function listStingers() {
  try { return fs.readdirSync(STINGER_DIR).filter(f => STINGER_EXT.includes(path.extname(f).toLowerCase())).sort(); } catch { return []; }
}
// SHOW / HIDE / TOGGLE from the panel or Companion: a scene going on air uses the
// transition picked in its "⋮" menu (data.scene_fx), if any.
function playScene(name, action) {
  const on = action === 'show' || (action === 'toggle' && !visible[name]);
  if (!on && cutScene === name) clearTimeout(cutTimer);
  if (on && !visible[name]) {
    let slot = '';
    try { slot = JSON.parse(data.scene_fx || '{}')[name] || ''; } catch {}
    if (/^[ts][1-4]$/.test(slot) && !runTransition(slot, name)) return true;   // falls back to a plain show
  }
  return setScene(name, action);
}
// Take a scene on air with transition slot "t1".."t4" or stinger slot "s1".."s4".
function runTransition(slot, name) {
  const kind = slot[0], i = Number(slot[1]) - 1, cfg = fxSlot(kind, i);
  // a transition slot can be set to one of the stingers
  if (kind === 't' && /^s[1-4]$/.test(cfg.type)) return runTransition(cfg.type, name);
  const scenes = scanScenes(), scene = scenes.find(s => s.name === name);
  if (!scene) return 'Unknown scene';
  const from = scene.group ? scenes.filter(s => s.group === scene.group && s.name !== name && visible[s.name]).map(s => s.name) : [];
  clearTimeout(cutTimer);
  if (kind === 's') {
    if (!cfg.file || !listStingers().includes(cfg.file)) return `Stinger ${i + 1} has no video file`;
    const cut = Math.min(Math.max(Number(cfg.cut) || 0, 0), 20000);
    fx = { id: Date.now(), kind: 'stinger', file: cfg.file, scene: name, from };
    broadcast();                                   // start the video...
    cutScene = name;
    cutTimer = setTimeout(() => setScene(name, 'show'), cut);   // ...and switch underneath it at the cut point
  } else {
    const type = MIX_TYPES.includes(cfg.type) ? cfg.type : 'cut';
    const ms = type === 'cut' ? 0 : Math.min(Math.max(Number(cfg.ms) || 500, 100), 5000);
    fx = { id: Date.now(), kind: 'mix', type, ms, scene: name, from };
    setScene(name, 'show');
  }
  console.log(`[fx] ${slot} -> ${name}`);
  return null;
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
    console.error(`\n  !! ${path.basename(DATA_FILE)} could not be read (${e.message}).`);
    console.error(`  !! A copy was saved as ${path.basename(broken)}; using the last good copy.\n`);
    return loadJson(bak, {});
  }
}

// Scenes are folders in /scenes containing index.html. Optional scene.json:
// { "label": "Waiting Screen", "group": "main", "layer": 20, "color": "#e11d48", "type": "fullscreen" | "lowerthird", "hidden": false }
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
        type: meta.type === 'lowerthird' ? 'lowerthird' : 'fullscreen',   // control-panel section
        layer: Number(meta.layer) || 0,
        order: Number(meta.order) || 0,
        color: meta.color || '#3b82f6',
        set: meta.set === 'kic' || meta.set === 'kws' ? meta.set : '',   // tournament mode; '' = both
        visible: !!visible[d.name],
      };
    })
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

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
  console.log(`[timer] ${action} -> ${formatMs(timerRemaining())}${timer.running ? ' running' : ''}`);
  broadcast();
  return true;
}

// ---------- broadcast ----------

function snapshot() {
  return { scenes: scanScenes(), data, timer: timerSnapshot(), fx: fx && Date.now() - fx.id < 8000 ? fx : null, server: { port: PORT, ips: lanIps() } };
}

function send(socket, frame) {
  // a client that stopped reading (sleeping laptop) is dropped instead of filling memory
  if (socket.destroyed || socket.writableLength > 8e6) { sockets.delete(socket); return socket.destroy(); }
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
  if (next && scene.group) {
    for (const s of scenes) if (s.group === scene.group && s.name !== name) visible[s.name] = false;
  }
  visible[name] = next;
  console.log(`[scene] ${name} -> ${next ? 'SHOW' : 'HIDE'}`);
  broadcast();
  return true;
}

function hideAll() {
  for (const k of Object.keys(visible)) visible[k] = false;
  console.log('[scene] HIDE ALL');
  broadcast();
}

function setData(fields) {
  for (const [k, v] of Object.entries(fields)) {
    if (v === null) delete data[k];
    else data[k] = String(v);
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
      if (e) console.error(`[save] ${path.basename(file)} failed:`, e.message);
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

// After a crash or restart, put back what was on air. Ignored if it is older than
// 4 hours, so yesterday's graphics never reappear by themselves.
function restoreState() {
  const s = loadJson(STATE_FILE, null);
  if (!s || !(Date.now() - s.savedAt < 4 * 3600000)) return;
  Object.assign(visible, s.visible);
  Object.assign(timer, s.timer);
  const on = Object.keys(visible).filter(n => visible[n]);
  console.log(`  Restored after restart: ${on.length ? on.join(', ') + ' on air' : 'nothing on air'}, timer ${formatMs(timerRemaining())}`);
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
  req.on('error', () => {});
  req.on('timeout', () => req.destroy());
  req.end();
}

function pushToCompanion() {
  if (!companion.enabled) return;
  for (const s of scanScenes()) companionSet(s.name, s.visible ? 1 : 0);
  companionSet('timer', formatMs(timerRemaining()));
}

let lastTimerText = '';
setInterval(() => {
  if (!companion.enabled) return;
  const text = formatMs(timerRemaining());
  if (text !== lastTimerText) companionSet('timer', (lastTimerText = text));
}, 250);

// note sleeps/freezes and network address changes: both cut vMix off
let beat = Date.now(), lastIps = lanIps().join(' ');
setInterval(() => {
  const gap = Date.now() - beat, ips = lanIps().join(' ');
  beat = Date.now();
  if (gap > 20000) console.log(`[server] computer was asleep or frozen for ${Math.round(gap / 1000)} s`);
  if (ips !== lastIps) console.log(`[server] network address changed: ${lastIps || 'none'} -> ${(lastIps = ips) || 'none'}`);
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
  socket.on('error', () => { sockets.delete(socket); socket.destroy(); });
  if (!req.url.startsWith('/ws') || !key) return socket.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  sockets.add(socket);
  socket.write(wsFrame(JSON.stringify(snapshot())));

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
      if (op === 8) socket.end(wsFrame(Buffer.alloc(0), 8));
      else if (op === 9) socket.write(wsFrame(payload, 10));
    }
  });
  const drop = () => sockets.delete(socket);
  socket.on('close', drop);
}

// ping keeps idle connections alive and flushes out dead ones
setInterval(() => { for (const s of sockets) send(s, wsFrame(Buffer.alloc(0), 9)); }, 15000);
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
    if (err) return notFound(res);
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
      return pipeline(fs.createReadStream(file, { start, end }), res, () => {});
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    pipeline(fs.createReadStream(file), res, () => {});
  });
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
  handleRequest(req, res).catch(e => {
    console.error('[error]', req.method, req.url, e && e.stack || e);
    if (res.headersSent) res.destroy();
    else { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('Server error'); }
  });
});

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let p;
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
    return sendJson(res, 200, { ok: true, scene: m[1], visible: !!visible[m[1]] });
  }

  // /api/transition/t1?scene=tvc   /api/transition/s2?scene=tvc
  m = p.match(/^\/api\/transition\/([ts][1-4])$/);
  if (m) {
    const err = runTransition(m[1], url.searchParams.get('scene') || '');
    return err ? sendJson(res, 400, { ok: false, error: err }) : sendJson(res, 200, { ok: true });
  }
  if (p === '/api/stingers') return sendJson(res, 200, { files: listStingers() });
  if (p === '/api/stingers/upload' && req.method === 'POST') {
    const name = path.basename(url.searchParams.get('name') || '').replace(/[^\w .()-]/g, '_');
    if (!STINGER_EXT.includes(path.extname(name).toLowerCase())) return sendJson(res, 400, { ok: false, error: 'Use a .webm or .mp4 file' });
    if (Number(req.headers['content-length']) > 300e6) return sendJson(res, 413, { ok: false, error: 'File is over 300 MB' });
    fs.mkdirSync(STINGER_DIR, { recursive: true });
    const tmp = path.join(STINGER_DIR, name + '.part');
    const out = fs.createWriteStream(tmp);
    req.pipe(out);
    req.on('aborted', () => { out.destroy(); fs.rm(tmp, { force: true }, () => {}); });
    out.on('error', () => sendJson(res, 500, { ok: false, error: 'Could not save file' }));
    out.on('finish', () => fs.rename(tmp, path.join(STINGER_DIR, name), e => sendJson(res, e ? 500 : 200, e ? { ok: false, error: 'Could not save file' } : { ok: true, file: name })));
    return;
  }

  if (p === '/api/hide-all' || p === '/api/clear') {
    clearTimeout(cutTimer);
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

  if (p.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: 'Unknown endpoint' });

  // ----- pages -----
  // /failsafe/output.html or /failsafe/<scene>.html: a file to save on the vMix PC
  m = p.match(/^\/failsafe\/([\w-]+)\.html$/);
  if (m) {
    const name = m[1];
    if (name !== 'output' && !scanScenes().some(s => s.name === name)) return notFound(res);
    const hosts = [(req.headers.host || '').replace(/[^\w.:-]/g, ''), ...lanIps().map(ip => `${ip}:${PORT}`), `localhost:${PORT}`];
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'failsafe.html'), 'utf8')
      .replace('__SERVERS__', JSON.stringify([...new Set(hosts.filter(Boolean))].map(h => 'http://' + h)))
      .replace('__PAGE__', JSON.stringify(name === 'output' ? '/output' : `/scenes/${name}/`));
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
  if (err.code !== 'EADDRINUSE') { console.error('[server]', err.message); return process.exit(1); }
  console.log('\n  Port ' + PORT + ' is already in use: the server is probably running in another window.');
  console.log('  Use that one, or close it and start this again.\n');
  setTimeout(() => process.exit(1), 15000);   // leave the message readable
});

server.listen(PORT, '0.0.0.0', () => {
  disableQuickEdit();
  restoreState();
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
