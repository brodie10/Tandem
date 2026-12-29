'use strict';
// Only official local tools handle logins. Each account turn starts in a new,
// empty directory. No provider secrets, shell commands or project paths in argv.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { killTree } = require('./engines.js');
const adapters = {
  gemini: require('./account-gemini.js'),
  grok: require('./account-grok.js'),
  deepseek: require('./account-deepseek.js'),
};
const errors = {
  install: [400, 'Install the provider’s command-line tool and try again in Setup.'],
  unsupported: [400, 'Update the account tool and check model access in Setup.'],
  login: [401, 'Finish signing in to the official tool and reconnect in Setup.'],
  launch: [500, 'The account tool could not start. Check its installation.'],
  timeout: [408, 'The account tool took too long to respond.'],
  cancelled: [409, 'Connection cancelled.'],
  agent: [502, 'The account tool could not finish the task. Check its version, sign-in, model access and usage limits.'],
};
function accountError(reason) {
  if (!Object.hasOwn(errors, reason)) reason = 'agent';
  const [code, message] = errors[reason];
  return Object.assign(new Error(message), { code, reason });
}
function findAccountTool(binary) {
  if (!['agy', 'grok', 'dsh'].includes(binary)) return null;
  const defaults = {
    agy: path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin'),
    grok: path.join(os.homedir(), '.grok', 'bin'),
    dsh: path.join(process.env.APPDATA || '', 'npm'),
  };
  const dirs = [defaults[binary], path.join(os.homedir(), '.local', 'bin'),
    ...(process.env.PATH || '').split(path.delimiter)];
  for (const dir of new Set(dirs.filter(d => path.isAbsolute(d)))) {
    const exe = path.join(dir, binary + '.exe');
    if (fs.existsSync(exe)) return [exe];
    if (binary === 'dsh') {
      // The npm shim is a shell script. Launch its fixed JS entrypoint directly.
      const bin = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
      if (fs.existsSync(bin)) return [process.execPath, bin];
    }
  }
  return null;
}
function accountEnv(id) {
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PATH', 'USERPROFILE', 'HOME',
    'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ProgramFiles', 'ProgramFiles(x86)',
    'TEMP', 'TMP', 'TMPDIR', 'LANG', 'USERNAME', 'USERDOMAIN', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  env.NO_COLOR = '1';
  if (id === 'grok') Object.assign(env, { GROK_DISABLE_AUTOUPDATER: '1', GROK_MEMORY: '0',
    GROK_WRITE_FILE: '0', GROK_SUBAGENTS: '0', GROK_GOAL: '0', GROK_WEB_FETCH: '0', GROK_LSP_TOOLS: '0' });
  if (id === 'deepseek') env.DEEPSEEK_BASE_URL = 'https://api.deepseek.com/anthropic';
  return env;
}

// A line handler receives a null startup event, then one complete line per call.
// Handlers send through stdin and can end a persistent protocol after its reply.
function runProcess({ id, exe, args, input = '', cwd, signal, timeout, login = false }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(accountError('cancelled'));
    const [cmd, ...prefix] = Array.isArray(exe) ? exe : [exe];
    const statusCheck = id === 'grok' && args[0] === 'status' && !login;
    const proc = spawn(cmd, [...prefix, ...args], { cwd, windowsHide: true, shell: false, env: accountEnv(id),
      stdio: login ? 'ignore' : ['pipe', 'pipe', statusCheck ? 'pipe' : 'ignore'] });
    let output = '', size = 0, stopped = false, problem = '', settled = false;
    const interactive = typeof input === 'function';
    const stop = (why = '') => {
      if (stopped || settled) return;
      stopped = true;
      problem = why;
      // A newly opened browser must not be included in a login cancellation.
      if (login) proc.kill();
      else {
        // A detached helper may inherit the pipe. Do not wait for its handles
        // after cancellation or once a persistent protocol has replied.
        proc.stdin.destroy();
        proc.stdout.destroy();
        proc.stderr?.destroy();
        void killTree(proc);
      }
    };
    const abort = () => stop('cancelled');
    const timer = setTimeout(() => stop('timeout'), timeout);
    signal.addEventListener('abort', abort, { once: true });
    const write = line => {
      if (!stopped && proc.stdin.writable) proc.stdin.write(line + '\n');
    };
    const receive = line => {
      if (stopped) return;
      try { input(line, write, () => stop()); }
      catch { stop('agent'); }
    };
    proc.on('error', () => { problem ||= 'launch'; });
    proc.on('close', code => {
      if (interactive && output && !stopped && !problem) receive(output);
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      settled = true;
      if (signal.aborted) problem = 'cancelled';
      if (problem) reject(accountError(problem));
      else resolve({ code, stdout: interactive ? '' : output });
    });
    if (login) return;
    proc.stdin.on('error', () => {}); // May exit before consuming input.
    // Grok versions can print their signed-out status to either stream.
    // The adapter examines it only in memory and never returns account details.
    if (statusCheck) proc.stderr.setEncoding('utf8').on('error', () => stop('agent')).on('data', chunk => {
      if (!stopped && (size += Buffer.byteLength(chunk)) < 65536) output += chunk;
      else stop('agent');
    });
    proc.stdout.on('error', () => stop('agent'));
    proc.stdout.setEncoding('utf8').on('data', chunk => {
      if (stopped) return;
      if ((size += Buffer.byteLength(chunk)) > 8 * 1024 * 1024) return stop('agent');
      output += chunk;
      if (!interactive) return;
      const lines = output.split(/\r?\n/);
      output = lines.pop();
      for (const line of lines) {
        if (stopped) break;
        receive(line);
      }
    });
    if (interactive) receive(null);
    else proc.stdin.end(input);
  });
}

async function openAccount(id, signal, { find = findAccountTool, refresh, invoke = runProcess } = {}) {
  if (!Object.hasOwn(adapters, id)) throw accountError('unsupported');
  const adapter = adapters[id];
  let exe;
  async function isolatedTask(task, signal, timeout, login = false) {
    if (signal.aborted) throw accountError('cancelled');
    const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tandem-account-'));
    try {
      const run = async (args, input = '') => {
        if (signal.aborted) throw accountError('cancelled');
        const result = await invoke({ id, exe, args, input, cwd, signal, timeout, login });
        if (signal.aborted) throw accountError('cancelled');
        return result;
      };
      run.cwd = cwd;
      return await task(run);
    } finally {
      await fs.promises.rm(cwd, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  try {
    exe = find(adapter.binary);
    if (!exe && refresh) { await refresh(); exe = find(adapter.binary); }
    if (!exe) throw accountError('install');
    let models = await isolatedTask(adapter.probe, signal, 30000);
    if (models === false && adapter.loginArgs) {
      const result = await isolatedTask(run => run(adapter.loginArgs), signal, 180000, true);
      if (result.code !== 0) throw accountError('login');
      models = await isolatedTask(adapter.probe, signal, 30000);
    }
    if (signal.aborted) throw accountError('cancelled');
    if (!models) throw accountError('login');
    if (!models.length) throw accountError('unsupported');
    return { models, async ask({ model, text, schema }, history, signal) {
      try {
        if (!models.some(m => m.id === model)) throw accountError('unsupported');
        const instruction = 'Answer from the supplied text alone. Do not use tools or read files.\n'
          + (schema ? 'Return just a JSON object matching this schema, without Markdown.\n' + JSON.stringify(schema) + '\n' : '')
          + (history.length ? 'Earlier messages (JSON):\n' + JSON.stringify(history) + '\n' : '');
        const task = { model, schema, text: instruction + 'Current request:\n' + text };
        return await isolatedTask(run => adapter.ask(run, task), signal, 180000);
      } catch (e) { throw accountError(signal.aborted ? 'cancelled' : e?.reason); }
    } };
  } catch (e) { throw accountError(signal.aborted ? 'cancelled' : e?.reason); }
}

module.exports = { openAccount, runProcess, findAccountTool, accountEnv };
