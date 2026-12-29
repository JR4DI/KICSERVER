// Starts the GFX server again when someone presses "Start server" in the control panel's
// "server is down" alert. A web page can't start a program and the server itself is off by then,
// so this small helper keeps waiting in the background after the server window is closed.
//
// - server.js launches it (hidden) and replaces it on every start.
// - It listens on the server's port + 1 and can do exactly one thing: open start.bat / start.command.
// - It ends by itself when the server has been off for 12 hours. "starter": false in config.json
//   turns it off completely.

const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFile, spawn } = require('child_process');

const ROOT = __dirname;
const PORT = Number(process.argv[2]);          // the GFX server's port
const DIR = process.argv[3];                   // the reports folder
const WIN = process.platform === 'win32';
const GIVE_UP = 12 * 3600000;
if (!PORT || !DIR) process.exit(1);
process.on('uncaughtException', () => {});

const wait = ms => new Promise(r => setTimeout(r, ms));
const run = (file, args) => new Promise(r => execFile(file, args, { timeout: 15000, windowsHide: true }, (e, out) => r(e ? '' : String(out))));

function serverAnswers() {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/state', timeout: 2500 }, res => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}
async function answersWithin(ms) {
  const end = Date.now() + ms;
  do { if (await serverAnswers()) return true; await wait(500); } while (Date.now() < end);
  return false;
}
const commandOf = pid => !pid ? '' : WIN
  ? run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}').CommandLine`])
  : run('ps', ['-o', 'command=', '-p', String(Number(pid))]);
const kill = pid => { try { process.kill(Number(pid), 'SIGKILL'); } catch {} };

const ownAddress = ip => Object.values(require('os').networkInterfaces()).some(list => (list || []).some(a => a.address === ip));

let busy = false;
async function start(by) {
  if (busy) return { ok: true, text: 'It is already being started.' };
  busy = true;
  try {
    if (await serverAnswers()) return { ok: true, text: 'The server is already running.' };
    // Window still open? Then it normally restarts by itself within 3 seconds. If it doesn't, it is
    // stuck: close that window and the frozen server, but only after checking that they are ours.
    const last = (() => { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'run.json'), 'utf8')); } catch { return {}; } })();
    const [windowCmd, serverCmd] = await Promise.all([commandOf(last.starter), commandOf(last.pid)]);
    const windowOpen = /start\.(bat|command)/i.test(windowCmd), serverStuck = /node.*server\.js/i.test(serverCmd);
    if (windowOpen || serverStuck) {
      if (await answersWithin(6000)) return { ok: true, text: 'The server is running again.' };
      if (windowOpen) kill(last.starter);
      if (serverStuck) kill(last.pid);
      await wait(700);
    }
    try { fs.writeFileSync(path.join(DIR, 'started-by.json'), JSON.stringify({ by, t: Date.now(), frozen: serverStuck })); } catch {}
    const opts = { cwd: ROOT, detached: true, stdio: 'ignore' };
    const child = WIN
      ? spawn('cmd.exe', ['/d', '/c', `start "GFX Server" "${path.join(ROOT, 'start.bat')}"`], { ...opts, windowsVerbatimArguments: true, windowsHide: true })
      : process.platform === 'darwin' ? spawn('open', [path.join(ROOT, 'start.command')], opts) : spawn('bash', [path.join(ROOT, 'start.command')], opts);
    child.on('error', () => {});
    child.unref();
    return await answersWithin(15000)
      ? { ok: true, text: 'The server is running again.' }
      : { ok: false, text: 'The server was opened but does not answer. Look at the "GFX Server" window on the server PC.' };
  } finally { busy = false; }
}

const server = http.createServer(async (req, res) => {
  const reply = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  try {
    const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, ''), local = ip === '127.0.0.1' || ip === '::1';
    // only our own control panel may talk to it: same computer name or address, on the server's port
    let origin = null; try { origin = new URL(req.headers.origin); } catch {}
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    const ours = !!origin && origin.hostname === host && Number(origin.port || 80) === PORT;
    if (ours) {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      res.setHeader('Access-Control-Allow-Headers', 'X-GFX-Panel');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') return reply(ours ? 200 : 403, {});
    if (req.method === 'GET' && req.url === '/ping') return reply(200, { app: 'gfx-starter' });
    if (req.method === 'POST' && req.url === '/quit' && local && !origin && req.headers['x-gfx-panel']) {
      // a new server brings its own helper; first finish answering the panel that asked for the start
      reply(200, { ok: true }); server.close();
      const end = Date.now() + 4000;
      return setInterval(() => { if (!busy || Date.now() > end) setTimeout(() => process.exit(0), 150); }, 100);
    }
    if (req.method === 'POST' && req.url === '/start' && ours && req.headers['x-gfx-panel']) return reply(200, await start(`Control panel, ${local || ownAddress(ip) ? 'server PC' : ip}`));
    reply(403, { ok: false });
  } catch { try { reply(500, { ok: false, text: 'Could not start the server.' }); } catch {} }
});
let tries = 0;
server.on('error', () => { if (++tries > 8) process.exit(1); setTimeout(() => server.listen(PORT + 1, '0.0.0.0'), 700); });
server.listen(PORT + 1, '0.0.0.0');

let seen = Date.now();
setInterval(async () => {
  if (await serverAnswers()) seen = Date.now();
  else if (Date.now() - seen > GIVE_UP) process.exit(0);
}, 60000);
