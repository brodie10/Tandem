'use strict';
// Runs the official `claude` and `codex` programs. Never touches their sign-in files.
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn, execFile } = require('child_process');

const EFFORT_WORD = /^[a-z][a-z0-9_-]*$/i;

function findTool(name) {
  const dirs = [...(process.env.PATH || '').split(path.delimiter), path.join(process.env.APPDATA || '', 'npm'), path.join(os.homedir(), '.local', 'bin')];
  for (const dir of dirs.filter(d => path.isAbsolute(d))) {
    const exe = path.join(dir, `${name}.exe`);
    if (fs.existsSync(exe)) return [exe];
    const pkg = path.join(dir, 'node_modules', ...(name === 'codex' ? ['@openai', 'codex', 'bin', 'codex.js'] : ['@anthropic-ai', 'claude-code', 'bin', 'claude.exe']));
    if (fs.existsSync(pkg)) return pkg.endsWith('.js') ? [process.execPath, pkg] : [pkg];
  }
  return null;
}

// Always without a shell.
function run([cmd, ...pre], args, cwd) {
  const p = spawn(cmd, [...pre, ...args], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  p.errText = '';
  p.stderr.setEncoding('utf8').on('data', d => { p.errText = (p.errText + d).slice(-2000); });
  p.stdin.on('error', () => {}); // the tool may exit while we are writing
  p.done = new Promise(res => { p.on('error', e => { p.errText ||= e.message; res(-1); }); p.on('close', res); });
  p.sendLine = o => p.stdin.writable && p.stdin.write(JSON.stringify(o) + '\n');
  p.onLine = fn => readline.createInterface({ input: p.stdout }).on('line', l => { let m; try { m = JSON.parse(l); } catch { return; } fn(m); });
  return p;
}

const alive = p => p && p.pid && p.exitCode === null && p.signalCode === null;

// Kills only a process this app started, plus that process's own children.
const killTree = p => new Promise(res => {
  if (!alive(p)) return res();
  if (process.platform !== 'win32') { p.kill('SIGKILL'); return res(); }
  execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, timeout: 1000 }, err => {
    if (err && alive(p)) p.kill('SIGKILL');
    res();
  });
});

const within = (promise, ms) => { let t; return Promise.race([promise, new Promise(r => { t = setTimeout(r, ms); })]).finally(() => clearTimeout(t)); };
const now = () => Math.floor(Date.now() / 1000);

class Engine {
  constructor(app, name) {
    this.app = app;
    this.name = name;
    this.state = { status: 'starting', notice: '', plan: '', models: [], limits: {}, keyWarning: '' };
  }
  patch(fields) { Object.assign(this.state, fields); this.app.emit({ key: `engine:${this.name}`, type: 'patch', fields }); }
  // '' when this model and effort can be used, otherwise what to tell the user.
  check(model, effort) {
    const s = this.state;
    if (s.status !== 'ready') return s.notice || 'Still starting. Try again in a moment.';
    const m = s.models.find(x => x.id === model);
    if (!m) return 'Pick a model from the list.';
    return effort && !m.efforts.includes(effort) ? 'That model does not support that effort level.' : '';
  }
}

// turn({ text, images, model, effort, session, cwd, files, schema, once, web }, hooks) returns { done, stop, kill }.
// images: [{ path, type }]. web: Codex only, for the reference finder; every other chat has web search off.
// `done` resolves to { error, stopped, text, output }: text is the final message, output the structured answer.
// hooks: delta(text), paragraph(), note(text), session(id)

// ---------- Claude: one print-mode process per message, continued with --resume ----------

class Claude extends Engine {
  constructor(app) {
    super(app, 'claude');
    this.procs = new Set();
    this.limitsFile = path.join(app.dataDir, 'claude-limits.json');
    try { this.state.limits = JSON.parse(fs.readFileSync(this.limitsFile, 'utf8')); } catch { /* none saved yet: shown as unknown */ }
    if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) this.state.keyWarning = 'An Anthropic API key is set on this PC, so Claude messages could be billed to it instead of your plan.';
  }
  run(args, cwd = this.app.workDir) {
    const p = run(this.app.tools.claude, args, cwd);
    this.procs.add(p);
    p.done.then(() => this.procs.delete(p));
    return p;
  }
  // Plugins, hooks, MCP servers and settings files are off. --restricted keeps any file tools inside the
  // working folder and removes command tools; it also refuses the bypass-permissions mode.
  static BASE = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--safe-mode', '--restricted', '--strict-mcp-config', '--disable-slash-commands'];
  static NO_TOOLS = ['--tools', ''];
  static FILE_TOOLS = ['--tools', 'Read,Glob,Grep,Edit,Write', '--permission-mode', 'acceptEdits'];

  explain(e) { return /not logged in|\/login|authenticat|oauth token/i.test(e) ? `${e}\nTo sign in, run this in a terminal, then reopen the app: claude auth login` : e; }

  async init() {
    if (!this.app.tools.claude) return this.patch({ status: 'unavailable', need: 'install', notice: 'Claude Code is not installed on this PC. Open Setup in the sidebar to see how to add it.' });
    const auth = this.run(['auth', 'status']);
    let out = '';
    auth.stdout.setEncoding('utf8').on('data', d => { out += d; });
    auth.stdin.end();
    await within(auth.done, 20000);
    let info = null;
    try { info = JSON.parse(out); } catch { /* reported below */ }
    if (!info) return this.patch({ status: 'unavailable', notice: 'Could not check the Claude sign-in. Run this in a terminal to see why: claude auth status' });
    const own = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some(k => process.env[k]);
    if (!this.state.keyWarning && (info.apiKeySource || /api.?key|console/i.test(info.authMethod || ''))) this.patch({ keyWarning: 'Claude Code is signed in with an API key, so messages may be billed separately from a Claude plan.' });
    if (!info.loggedIn && !own) return this.patch({ status: 'unavailable', need: 'login', notice: 'Claude Code is signed out. Open Setup in the sidebar to see how to sign in.' });

    const p = this.run([...Claude.BASE, ...Claude.NO_TOOLS, '--no-session-persistence']);
    const models = await within(new Promise(res => {
      p.onLine(m => { if (m.type === 'control_response') res(m.response?.response?.models); });
      p.done.then(() => res());
      p.sendLine({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } });
    }), 30000);
    p.stdin.end();
    within(p.done, 5000).then(() => killTree(p));
    if (!models?.length) return this.patch({ status: 'unavailable', notice: `Claude Code did not return its model list. ${p.errText}`.trim() });
    this.patch({
      status: 'ready', plan: String(info.subscriptionType || ''),
      models: models.map(m => ({ id: m.value, name: m.displayName || m.value, about: m.description || '', efforts: (m.supportsEffort && m.supportedEffortLevels || []).filter(e => EFFORT_WORD.test(e)), defaultEffort: '', auto: m.value !== 'default' && !m.overflow, sees: true })),
    });
  }

  turn(o, h) {
    const args = [...Claude.BASE, ...(o.files ? Claude.FILE_TOOLS : Claude.NO_TOOLS), '--include-partial-messages', '--model', o.model];
    if (o.effort) args.push('--effort', o.effort);
    if (o.schema) args.push('--json-schema', JSON.stringify(o.schema));
    if (o.schema || o.once) args.push('--no-session-persistence');
    if (o.session) args.push('--resume', o.session);
    const p = this.run(args, o.cwd);
    let streamed = false, produced = false, result = null, stopped = false, timer;
    const say = t => { if (t) { produced = true; h.delta?.(t); } };
    p.onLine(m => {
      if (m.type === 'rate_limit_event') this.saveLimits(m.rate_limit_info);
      else if (m.type === 'system' && m.subtype === 'init') h.session?.(m.session_id);
      else if (m.type === 'stream_event') {
        const e = m.event;
        if (e.type === 'message_start') streamed = false;
        if (e.type === 'content_block_start' && e.content_block?.type === 'text' && produced) h.paragraph?.();
        if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') { streamed = true; say(e.delta.text); }
      } else if (m.type === 'assistant') {
        for (const b of m.message.content) {
          if (b.type === 'tool_use' && Claude.FILE_TOOLS[1].split(',').includes(b.name)) h.note?.(`${b.name}: ${String(b.input?.file_path || b.input?.pattern || '').replace(o.cwd + path.sep, '')}`);
          else if (b.type === 'text' && !streamed && m.message.model !== '<synthetic>') say(b.text);
        }
      } else if (m.type === 'result') { result = m; p.stdin.end(); }
    });
    // The prompt goes in through stdin, never on the command line.
    const pictures = (o.images || []).map(i => ({ type: 'image', source: { type: 'base64', media_type: i.type, data: fs.readFileSync(i.path, 'base64') } }));
    p.sendLine({ type: 'user', message: { role: 'user', content: pictures.length ? [...pictures, { type: 'text', text: o.text }] : o.text } });
    const done = p.done.then(code => {
      clearTimeout(timer);
      if (stopped) return { stopped };
      if (result && !result.is_error) {
        if (!produced) say(result.result);
        for (const d of result.permission_denials || []) h.note?.(`Blocked: ${d.tool_name} ${d.tool_input?.file_path || d.tool_input?.path || ''}`);
        return { text: result.result || '', output: result.structured_output };
      }
      return { error: this.explain(result?.result || result?.errors?.join('\n') || p.errText.trim() || `Claude Code stopped unexpectedly (exit code ${code}).`) };
    });
    const kill = () => { stopped = true; return killTree(p); };
    return { done, kill, stop: () => {
      if (stopped) return;
      stopped = true;
      p.sendLine({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } });
      timer = setTimeout(kill, 4000);
    } };
  }

  async readLimits() { /* Claude only reports limits with a reply */ }
  saveLimits(info) {
    if (!info) return;
    const windows = info.unifiedWindows || (info.rateLimitType ? { [info.rateLimitType]: info } : {});
    const limits = { ...this.state.limits };
    for (const [from, to] of [['five_hour', 'fiveHour'], ['seven_day', 'weekly']]) {
      const w = windows[from];
      if (typeof w?.utilization === 'number') limits[to] = { percent: Math.round(w.utilization * 100), resetsAt: w.resetsAt ?? null, readAt: now() };
    }
    this.patch({ limits });
    try { fs.writeFileSync(this.limitsFile, JSON.stringify(limits, null, 2)); } catch { /* the meter still works, it just is not remembered */ }
  }
  async close() { await Promise.all([...this.procs].map(killTree)); }
}

// ---------- Codex: one long-lived `codex app-server` shared by every Codex chat ----------

class Codex extends Engine {
  constructor(app) {
    super(app, 'codex');
    this.turns = new Map(); // Codex thread id -> the turn running in it
    if (process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY) this.state.keyWarning = 'An OpenAI API key is set on this PC, so Codex messages could be billed to it instead of your plan.';
  }
  // Switched off for this process only. Codex cannot confine commands on a PC where its Windows sandbox
  // is not set up, so it gets no command tool here at all, and nothing else that acts outside the chat.
  // An unknown name makes Codex exit, so a future version that renames one fails visibly here
  // instead of quietly turning it back on.
  static OFF = ['shell_tool', 'unified_exec', 'multi_agent', 'apps', 'plugins', 'remote_plugin', 'hooks', 'computer_use', 'browser_use', 'browser_use_external', 'in_app_browser', 'image_generation', 'view_image', 'goals'].flatMap(f => ['--disable', f]);

  explain(e) { return /unauthorized|not logged in|sign in|log in/i.test(e) ? `${e}\nTo sign in, run this in a terminal, then reopen the app: codex login` : e; }

  // Starts the app-server if it is not running, and shares one start between callers.
  connect() {
    return this.ready ||= this.open().catch(e => { this.ready = null; throw e; });
  }
  async open() {
    const p = this.proc = run(this.app.tools.codex, ['app-server', ...Codex.OFF], this.app.workDir);
    this.pending = new Map();
    this.nextId = 0;
    this.loaded = new Set(); // Codex threads this process knows about
    p.onLine(m => this.receive(p, m));
    p.done.then(() => {
      if (this.proc !== p) return;
      this.proc = this.ready = null;
      const why = p.errText.trim() || 'Codex stopped unexpectedly.';
      for (const r of [...this.pending.values()]) r({ error: { message: why } });
      for (const t of [...this.turns.values()]) t.finish({ error: why });
    });
    await this.call('initialize', { clientInfo: { name: this.app.name.toLowerCase(), title: this.app.name, version: '0.2.0' } });
    p.sendLine({ method: 'initialized' });
    const { config } = await this.call('config/read', {});
    this.threadOptions = {
      cwd: this.app.workDir, sandbox: 'read-only', approvalPolicy: 'never',
      config: { web_search: 'disabled', agents: { enabled: false }, mcp_servers: Object.fromEntries(Object.keys(config?.mcp_servers || {}).map(n => [n, { enabled: false }])) },
    };
  }
  call(method, params, ms = 60000) {
    const id = ++this.nextId, pending = this.pending;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { pending.delete(id); rej(new Error(`Codex did not answer (${method}).`)); }, ms);
      pending.set(id, m => { clearTimeout(t); pending.delete(id); m.error ? rej(new Error(m.error.message)) : res(m.result); });
      this.proc?.sendLine({ id, method, params });
    });
  }

  async init() {
    if (!this.app.tools.codex) return this.patch({ status: 'unavailable', need: 'install', notice: 'Codex is not installed on this PC. Open Setup in the sidebar to see how to add it.' });
    try {
      if (this.proc) { const old = this.proc; this.proc = this.ready = null; await killTree(old); } // checked again: start fresh, so a new sign-in is seen
      await this.connect();
      const { account } = await this.call('account/read', { refreshToken: false });
      if (!account) return this.patch({ status: 'unavailable', need: 'login', notice: 'Codex is signed out. Open Setup in the sidebar to see how to sign in.' });
      if (account.type !== 'chatgpt') this.patch({ keyWarning: 'Codex is signed in with an API key, so messages are billed to that key and not to a ChatGPT plan.' });
      const list = [];
      let cursor = null;
      do { const r = await this.call('model/list', { cursor }); list.push(...r.data); cursor = r.nextCursor; } while (cursor);
      this.patch({
        status: 'ready', plan: String(account.planType || ''),
        models: list.filter(m => !m.hidden).sort((a, b) => b.isDefault - a.isDefault)
          .map(m => ({ id: m.id, name: m.displayName || m.id, about: m.description || '', efforts: m.supportedReasoningEfforts.map(e => e.reasoningEffort), defaultEffort: m.defaultReasoningEffort, auto: true, sees: !m.inputModalities || m.inputModalities.includes('image') })),
      });
      await this.readLimits();
      clearInterval(this.timer);
      this.timer = setInterval(() => this.readLimits(), 5 * 60000).unref(); // costs no messages
    } catch (e) { this.patch({ status: 'unavailable', notice: `Codex could not start. ${this.explain(e.message)}` }); }
  }

  async readLimits() {
    if (!alive(this.proc)) return;
    const limits = {};
    try {
      const { rateLimits: r } = await this.call('account/rateLimits/read', undefined, 15000);
      for (const w of [r.primary, r.secondary]) {
        const key = { 300: 'fiveHour', 10080: 'weekly' }[w?.windowDurationMins];
        if (key) limits[key] = { percent: w.usedPercent, resetsAt: w.resetsAt ?? null, readAt: now() };
      }
    } catch { return; } // keep the last values, which are labelled with their time
    this.patch({ limits });
  }

  turn(o, h) {
    let finish, timer;
    const t = { h, items: new Set(), text: '', stopped: false, searches: 0 };
    const done = new Promise(res => { finish = r => { clearTimeout(timer); if (this.turns.get(t.thread) === t) this.turns.delete(t.thread); res(t.stopped ? { stopped: true } : r); }; });
    t.finish = finish;
    const interrupt = () => { if (t.id) this.call('turn/interrupt', { threadId: t.thread, turnId: t.id }).catch(() => {}); };
    (async () => {
      await this.connect();
      let id = o.session;
      if (!id) id = (await this.call('thread/start', { ...this.threadOptions, ...(o.web && { config: { ...this.threadOptions.config, web_search: 'live' } }), model: o.model, ephemeral: !!o.once })).thread.id;
      else if (!this.loaded.has(id)) await this.call('thread/resume', { ...this.threadOptions, threadId: id, excludeTurns: true });
      this.loaded.add(id);
      h.session?.(id);
      if (t.stopped) return finish();
      t.thread = id;
      this.turns.set(id, t);
      const r = await this.call('turn/start', { threadId: id, model: o.model, effort: o.effort || null, outputSchema: o.schema, input: [{ type: 'text', text: o.text }, ...(o.images || []).map(i => ({ type: 'localImage', path: i.path }))] });
      t.id = r.turn.id;
      if (t.stopped) interrupt();
    })().catch(e => finish({ error: this.explain(e.message) }));
    return { done, kill: async () => { t.stopped = true; interrupt(); finish(); }, stop: () => {
      if (t.stopped) return;
      t.stopped = true;
      interrupt();
      // If Codex will not stop, stop waiting for it. Restarting it would cut off other Codex chats.
      timer = setTimeout(async () => { if (this.turns.size <= 1) await killTree(this.proc); finish(); }, 4000);
    } };
  }

  receive(p, m) {
    if (this.proc !== p) return;
    if (m.id !== undefined && !m.method) return this.pending.get(m.id)?.(m);
    // Codex asking us for something (an approval, for example): this app always refuses.
    if (m.id !== undefined) return p.sendLine({ id: m.id, error: { code: -32601, message: 'Not supported by this app' } });
    const d = m.params, t = this.turns.get(d?.threadId);
    if (!t) return;
    const text = (id, s) => { if (!t.items.has(id)) { t.items.add(id); t.h.paragraph?.(); } t.h.delta?.(s); };
    if (m.method === 'item/agentMessage/delta') text(d.itemId, d.delta);
    else if (m.method === 'item/completed' && d.item.type === 'agentMessage') { if (!t.items.has(d.item.id)) text(d.item.id, d.item.text); t.text = d.item.text; }
    else if (m.method === 'item/completed' && d.item.type === 'webSearch') t.searches++;
    else if (m.method === 'turn/completed') {
      if (d.turn.status === 'failed') t.finish({ error: this.explain(d.turn.error?.message || 'Codex could not finish this reply.') });
      else if (d.turn.status === 'interrupted' && !t.stopped) t.finish({ error: 'Codex stopped before finishing.' });
      else {
        let output;
        try { output = JSON.parse(t.text); } catch { /* only used with a schema */ }
        t.finish({ text: t.text, output, searches: t.searches });
      }
      this.readLimits();
    }
  }
  async close() {
    const p = this.proc;
    if (!alive(p)) return;
    p.stdin.end(); // the app-server's own way to exit
    await within(p.done, 2500);
    await killTree(p);
  }
}

module.exports = { Claude, Codex, findTool, killTree };
