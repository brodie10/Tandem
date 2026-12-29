'use strict';
// Local server behind the window. No npm dependencies.
{ const [a, b] = process.versions.node.split('.').map(Number); if (a < 22 || (a === 22 && b < 2)) process.exit(3); } // zlib.crc32 came with 22.2
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { Claude, Codex, findTool, killTree } = require('./engines.js');
const { Cloud } = require('./cloud.js');
const { NAMES, CLOUD, CLI } = require('./providers.js');
const { SideChat, Projects, readPhoto } = require('./projects.js');
const { createWeb } = require('./refs.js');
const { imageInfo } = require('./files.js');
const { createUpdater } = require('./updates.js');
const { teams } = require('./teams.js');

const NAME = fs.readFileSync(path.join(__dirname, 'name.txt'), 'utf8').trim(); // the app's name, kept in that one place
const DATA_DIR = path.join(process.env.LOCALAPPDATA || os.homedir(), NAME);

const MAX_BODY = 27e6; // a message with six photos of the largest size

// Read once, so a refresh after an update never mixes a new page with an older running app.
const asset = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const PAGE = asset('window.html').replaceAll('__NAME__', NAME)
  .replace('__PROVIDER_NAMES__', () => JSON.stringify(NAMES))
  .replace('__API_PROVIDERS__', () => JSON.stringify(CLOUD))
  .replace('/*__FEATURE_STYLES__*/', () => ['workspace.css', 'shell.css', 'dashboard.css', 'onboarding.css'].map(asset).join('\n'))
  .replace('/*__FEATURE_SCRIPTS__*/', () => ['workspace.js', 'team-ui.js', 'provider-ui.js', 'dashboard.js', 'demo.js', 'onboarding.js'].map(asset).join('\n'));

function createApp({ tools = { claude: findTool('claude'), codex: findTool('codex') }, dataDir = DATA_DIR, web = createWeb(), onIdle = () => {}, find = findTool, freshPath = readPath, openLink = openInBrowser, cloudFetch, accountTools = {} } = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const clients = new Set();
  const app = { name: NAME, tools, web, finding: null, dataDir, workDir: path.join(dataDir, 'empty'), token };
  fs.mkdirSync(app.workDir, { recursive: true });
  app.emit = o => { const line = JSON.stringify(o) + '\n'; for (const c of clients) c.write(line); };
  const engines = app.engines = { claude: new Claude(app), codex: new Codex(app) };
  for (const id of CLOUD) engines[id] = new Cloud(app, id, cloudFetch, { refresh: freshPath, ...accountTools });
  const statesOf = items => Object.fromEntries(Object.entries(items).map(([id, item]) => [id, item.state]));
  const chats = app.chats = Object.fromEntries(Object.keys(NAMES).map(id => [id, new SideChat(app, id)]));
  const projects = app.projects = new Projects(app);
  const portable = process.env.TANDEM_PORTABLE === '1';
  const updates = app.updates = createUpdater({ dataDir, emit: app.emit, portable });
  let idle = null, picker = null, job = null;

  // Asks the window to draw numbered sheets of small previews, since it can read every picture format and this program cannot.
  app.sheets = (id, groups) => new Promise((res, rej) => {
    const no = () => { clearTimeout(late); job = null; rej(new Error('No previews')); }, late = setTimeout(no, app.sheetWait || 30000);
    job = { key: crypto.randomBytes(8).toString('hex'), done(list) {
      const data = Array.isArray(list) && list.length === groups.length ? list.map(x => Buffer.from(String(x), 'base64')) : [];
      if (!data.length || !data.every(b => { const i = imageInfo(b); return i?.type === 'image/jpeg' && b.length < 3e6 && i.width <= 2000 && i.height <= 2000; })) return no();
      clearTimeout(late); job = null; res(data);
    } };
    app.emit({ type: 'sheets', job: job.key, id, groups });
  });

  // How the window looks. Kept here because the window itself starts fresh every time.
  const THEMES = ['system', 'light', 'dark'], settingsFile = path.join(dataDir, 'settings.json');
  let theme = 'system', look = {};
  // Only a panel width, a closed sidebar, simple or detailed replies, and which limit notices were closed. Anything else is refused.
  const goodLook = l => l && Number.isFinite(l.panel) && l.panel >= 25 && l.panel <= 75 && typeof l.tucked === 'boolean' && typeof l.detail === 'boolean' && Array.isArray(l.closed) && l.closed.length <= 12 && l.closed.every(x => typeof x === 'string' && /^(claude|codex)\|(fiveHour|weekly)\|\d{1,3}\|\d{1,12}$/.test(x));
  const saveSettings = () => fs.writeFileSync(settingsFile, JSON.stringify({ theme, look }));
  try { const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); if (THEMES.includes(saved.theme)) theme = saved.theme; if (goodLook(saved.look)) look = saved.look; } catch { /* not set yet */ }
  function setLook(l) {
    if (!goodLook(l)) throw Object.assign(new Error('Bad request'), { code: 400 });
    look = { panel: l.panel, tucked: l.tucked, detail: l.detail, closed: l.closed };
    saveSettings();
  }
  function setTheme(want) {
    if (!THEMES.includes(want)) throw Object.assign(new Error('Bad request'), { code: 400 });
    theme = want;
    saveSettings();
  }

  // Looks again for tools that were not ready. Only looks: installing and signing in happen in each tool's own way.
  let checking = null;
  const checkTools = () => (checking ||= (async () => {
    await freshPath();
    await Promise.all(CLI.filter(n => engines[n].state.status === 'unavailable').map(async n => {
      const e = engines[n];
      tools[n] = find(n);
      e.patch({ status: 'starting', notice: '', need: '' });
      await e.init();
    }));
  })().finally(() => { checking = null; }));

  const side = b => { if (!Object.hasOwn(chats, b.side)) throw Object.assign(new Error('Bad request'), { code: 400 }); return chats[b.side]; };
  const project = b => projects.get(b.id);
  const thread = b => project(b).thread(b.tid);
  function apiProvider(id) {
    if (!CLOUD.includes(id)) throw Object.assign(new Error('Choose a provider from Setup.'), { code: 400 });
    return engines[id];
  }
  // Everything the page can ask for. Nothing a model writes can reach these.
  const actions = {
    'provider.signin': async b => {
      const engine = apiProvider(b.app);
      if (engine.state.status !== 'unavailable')
        throw Object.assign(new Error('Disconnect the current provider first.'), { code: 409, reason: 'busy' });
      await engine.signIn();
      return true;
    },
    'provider.connect': async b => {
      const engine = apiProvider(b.app);
      if (engine.state.status !== 'unavailable')
        throw Object.assign(new Error('Disconnect the current provider first.'), { code: 409, reason: 'busy' });
      const key = b.key;
      delete b.key;
      if (typeof key !== 'string' || !key.trim() || key.length > 4096)
        throw Object.assign(new Error('Enter an API key.'), { code: 400 });
      await engine.connect(key.trim());
      return true;
    },
    'provider.disconnect': async b => {
      const engine = apiProvider(b.app);
      if (engine.state.status === 'unavailable') return true;
      chats[b.app].detach();
      await engine.disconnect();
      return true;
    },
    'project.review': b => project(b).review(b),
    'agents.save': b => app.agents.save(b), 'agents.remove': b => app.agents.remove(b),
    'updates.check': () => updates.check(), 'updates.settings': b => updates.setAuto(b), 'updates.download': b => updates.download(b),
    'chat.send': b => side(b).send(b), 'chat.stop': b => side(b).stop(), 'chat.new': b => side(b).reset(),
    'project.create': b => projects.create(b), 'project.remove': b => projects.remove(b.id),
    'project.send': b => project(b).send(b), 'project.update': b => project(b).update(b), 'project.open': b => openFolder(project(b).state.folder), 'project.images': b => project(b).images(), 'project.stop': b => project(b).stop(), 'project.coordinator': b => project(b).setCoordinator(b),
    'thread.send': b => thread(b).send(b), 'thread.stop': b => thread(b).stop(), 'thread.resume': b => thread(b).resume(b),
    'thread.diff': b => thread(b).diff(b), 'thread.apply': b => thread(b).apply(b), 'thread.discard': b => thread(b).discard(), 'thread.undo': b => thread(b).undo(),
    'refs.find': b => project(b).findRefs(b), 'refs.stop': b => project(b).stopSearch(), 'refs.mark': b => project(b).markRefs(b), 'refs.to': b => project(b).sendRefsTo(b), 'refs.send': b => project(b).sendRefsNow(b), 'refs.sheets': b => { if (job && b.job === job.key) job.done(b.sheets); }, 'refs.photo': b => project(b).addPhoto(b),
    'setup.check': () => checkTools(), 'link.open': b => openLink(webAddress(b.url)), 'folder.pick': () => pickFolder(), 'window.theme': b => setTheme(b.theme), 'window.look': b => setLook(b.look), 'message.simplify': b => project(b).simplify(b), 'message.show': b => project(b).showMessage(b),
  };

  function openFolder(folder) {
    if (!folder || !fs.existsSync(folder)) throw Object.assign(new Error('That folder was not found.'), { code: 404 });
    spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [folder], { stdio: 'ignore' }).on('error', () => {});
  }

  // The normal Windows folder window. The command is fixed text; nothing is inserted into it.
  function pickFolder() {
    if (picker) throw Object.assign(new Error('The folder window is already open.'), { code: 409 });
    const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $o=New-Object System.Windows.Forms.Form -Property @{TopMost=$true;ShowInTaskbar=$false;Opacity=0;StartPosition='CenterScreen'}; $o.Show(); $o.Activate(); $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='Pick the folder for this project'; if($d.ShowDialog($o) -eq 'OK'){[Console]::Write($d.SelectedPath)}; $o.Close()";
    picker = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-STA', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    picker.stdout.setEncoding('utf8').on('data', d => { out += d; });
    return new Promise(res => { picker.on('error', () => res('')); picker.on('close', () => res(out.trim())); }).finally(() => { picker = null; });
  }

  const tokenOk = t => typeof t === 'string' && t.length === token.length && crypto.timingSafeEqual(Buffer.from(t.replace(/[^\x20-\x7e]/g, '?')), Buffer.from(token));

  const server = http.createServer((req, res) => {
    const reply = (code, body, type = 'text/plain', extra = {}) => {
      res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...extra });
      res.end(body);
    };
    // Other websites and other programs must not be able to drive the AI tools:
    // right Host, right Origin (required on anything that acts), right token, on every request.
    const host = `127.0.0.1:${server.address()?.port}`;
    const { origin } = req.headers;
    const originOk = origin === `http://${host}` || (origin === undefined && req.method === 'GET');
    const url = new URL(req.url, 'http://x');
    const isPage = req.method === 'GET' && url.pathname === '/';
    if (req.headers.host !== host || !originOk || !tokenOk(isPage ? url.searchParams.get('t') : req.headers['x-token'])) return reply(403, 'Refused');

    if (isPage) {
      const nonce = crypto.randomBytes(16).toString('base64');
      return reply(200, PAGE.replaceAll('__NONCE__', nonce).replace('__THEME__', theme), 'text/html', { 'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      const feeds = statesOf(chats);
      for (const p of projects.all.values()) { feeds[p.key] = p.state; for (const t of p.threads.values()) feeds[t.key] = t.state; }
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
      res.write(JSON.stringify({ type: 'state', engines: statesOf(engines),
        feeds, agents: app.agents.list(), teams, updates: updates.state, look, node: process.versions.node, portable }) + '\n');
      clients.add(res);
      clearTimeout(idle);
      // Window closed (a reload reconnects well within the wait).
      return res.on('close', () => { clients.delete(res); if (!clients.size) { clearTimeout(idle); idle = setTimeout(onIdle, 2500); } });
    }
    // The page fetches pictures with its token in a header, so the token is never part of a picture's address.
    if (req.method === 'GET' && url.pathname === '/image') {
      const q = Object.fromEntries(url.searchParams);
      return void (async () => (q.photo ? readPhoto(q.side ? side(q).photoDir : project(q).photoDir, q.photo) : q.ref ? project(q).refImage(q.ref) : q.tid ? thread(q).image(q.path, q.from) : project(q).image(q.path)))().then(
        p => { res.writeHead(200, { 'Content-Type': p.type, 'Content-Length': p.data.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin' }); res.end(p.data); },
        e => reply(e.code >= 400 && e.code < 500 ? e.code : 500, JSON.stringify({ error: e.message, reason: e.reason }), 'application/json'));
    }
    if (req.method !== 'POST' || url.pathname !== '/api') return reply(404, 'Not found');
    const parts = [];
    let size = 0;
    req.on('data', d => { size += d.length; if (size <= MAX_BODY) parts.push(d); });
    req.on('end', async () => {
      try {
        if (size > MAX_BODY) throw Object.assign(new Error('That message is too long.'), { code: 413 });
        let body;
        try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { /* handled next */ }
        if (!body || typeof body !== 'object' || !Object.hasOwn(actions, body.do)) throw Object.assign(new Error('Bad request'), { code: 400 });
        reply(200, JSON.stringify({ data: (await actions[body.do](body)) ?? null }), 'application/json');
      } catch (e) { reply(e.code >= 400 && e.code < 500 ? e.code : 500, JSON.stringify({ error: e.message, reason: e.reason }), 'application/json'); }
    });
  });

  app.listen = () => new Promise((res, rej) => server.once('error', rej).listen(0, '127.0.0.1', () => {
    app.port = server.address().port;
    app.url = `http://127.0.0.1:${app.port}/?t=${token}`;
    for (const e of Object.values(engines)) e.init().catch(x => e.patch({ status: 'unavailable', notice: x.message }));
    res(app);
  }));
  app.close = async () => {
    clearTimeout(idle);
    await updates.close();
    projects.close();
    await Promise.all([...Object.values(engines).map(e => e.close()), picker && killTree(picker)]);
    projects.close(); // save what the last replies left behind
    server.close();
    server.closeAllConnections();
  };
  return app;
}

// Links open in your normal browser.
function webAddress(s) {
  let u;
  try { u = new URL(String(s)); } catch { /* handled next */ }
  if (!u || !['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.href.length > 2000) throw Object.assign(new Error('That is not a web address.'), { code: 400 });
  return u.href;
}
function openInBrowser(href) { spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', href], { stdio: 'ignore' }).on('error', () => {}); }
// A program installed while the app is open adds its folder to the search path that Windows keeps. This reads that path again.
async function readPath() {
  const read = key => new Promise(res => execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), ['query', key, '/v', 'Path'], { windowsHide: true }, (e, out) => res(/REG_(?:EXPAND_)?SZ\s+(.*)/.exec(out || '')?.[1].trim() || '')));
  const now = (process.env.PATH || '').split(path.delimiter), more = (await Promise.all(['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', 'HKCU\\Environment'].map(read))).join(path.delimiter).replace(/%([^%]+)%/g, (all, n) => process.env[n] ?? all).split(path.delimiter);
  process.env.PATH = [...now, ...more.filter(d => d && !now.includes(d))].join(path.delimiter);
}

// ---------- normal start: open the window, and stop everything when it closes ----------

async function main() {
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter(Boolean).map(d => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(f => fs.existsSync(f));
  if (!edge) process.exit(4); // the launcher says what is needed
  // Two copies of the app would overwrite each other's projects, so only one may run.
  // Windows frees this name when the app ends, even after a crash.
  const taken = await new Promise(res => net.createServer().once('error', () => res(true)).listen(`\\\\.\\pipe\\${NAME}-${os.userInfo().username}`, () => res(false)));
  if (taken) process.exit(2);

  // A throwaway profile keeps this window separate from normal Edge, so closing it really ends it.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `${NAME}-`));
  let win, closing = false;
  const quit = async () => {
    if (closing) return;
    closing = true;
    await app.close();
    await killTree(win);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* temp folder; Windows clears it */ }
    process.exit(0);
  };
  const app = createApp({ onIdle: quit });
  await app.listen();
  app.updates.start();
  win = spawn(edge, [`--app=${app.url}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--disable-sync', '--disable-extensions', '--window-size=1280,880'], { stdio: 'ignore' });
  win.on('error', quit);
  win.on('exit', () => setTimeout(quit, 3000));
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, quit);
}

module.exports = { createApp };
if (require.main === module) {
  main().catch(e => {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(path.join(DATA_DIR, 'error.log'), `${new Date().toISOString()}\n${e.stack}\n`); } catch { /* nothing more we can do */ }
    process.exit(1);
  });
}
