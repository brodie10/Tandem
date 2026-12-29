'use strict';
// Grok Build's ACP interface owns the browser sign-in and credentials.
// https://docs.grok.com/build/cli/headless-scripting
const MODEL = 'grok-4.7';
const DENY = ['Bash', 'Read', 'Grep', 'Edit', 'MCPTool', 'WebFetch', 'WebSearch'];
const args = [
  '--no-auto-update', '--model', MODEL, '--no-memory', '--no-subagents',
  '--no-plan', '--disable-web-search', '--tools', '',
  ...DENY.flatMap(name => ['--deny', name + '(*)']),
  '--deny', 'Read(**)', '--deny', 'Edit(**)', 'agent', 'stdio',
];
const failure = () => new Error('Grok Build could not complete the text request.');
const signedOut = () => Object.assign(new Error('Sign in to Grok Build again in Setup.'), { reason: 'login' });

async function exchange(run, task) {
  let step = 0, done = false, sessionId, text = '', finishing = false, timer;
  let problem = failure();
  function onLine(line, write, end) {
    if (done) return;
    const send = message => write(JSON.stringify({ jsonrpc: '2.0', ...message }));
    const request = (method, params) => send({ id: ++step, method, params });
    const finish = error => {
      if (done) return;
      done = true;
      problem = error;
      clearTimeout(timer);
      end();
    };
    // Some builds send final chunks just after the stop metadata.
    const settle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(text.trim() ? null : failure()), 300);
    };
    if (!step && line === null) return request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    if (typeof line !== 'string') return finish(failure());
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return finish(failure()); }
    if (msg?.jsonrpc !== '2.0') return finish(failure());
    if ('method' in msg) {
      if ('id' in msg) {
        if (typeof msg.id !== 'string' && !Number.isSafeInteger(msg.id)) return finish(failure());
        if (msg.method === 'session/request_permission')
          send({ id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
        else send({ id: msg.id, error: { code: -32601, message: 'Method unavailable' } });
        return finish(failure());
      }
      if (msg.method !== 'session/update') return;
      const update = msg.params?.update;
      if (!update || (sessionId && msg.params.sessionId !== sessionId)) return finish(failure());
      if (['tool_call', 'tool_call_update'].includes(update.sessionUpdate)) return finish(failure());
      if (update.sessionUpdate !== 'agent_message_chunk') return;
      if (step !== 4 || update.content?.type !== 'text' || typeof update.content.text !== 'string')
        return finish(failure());
      text += update.content.text;
      if (text.length > 4 * 1024 * 1024) return finish(failure());
      if (finishing) settle();
      return;
    }
    if (finishing || !step || msg.id !== step) return finish(failure());
    if ('error' in msg) return finish(step === 2 ? signedOut() : failure());
    if (!Object.hasOwn(msg, 'result')) return finish(failure());
    const result = msg.result;
    if (step === 1) {
      if (result?.protocolVersion !== 1) return finish(failure());
      if (!Array.isArray(result.authMethods) || !result.authMethods.some(m => m?.id === 'cached_token'))
        return finish(signedOut());
      return request('authenticate', { methodId: 'cached_token', _meta: { headless: true } });
    }
    if (step === 2) {
      if (!task) return finish(null);
      return request('session/new', { cwd: run.cwd, mcpServers: [] });
    }
    if (step === 3) {
      sessionId = result?.sessionId;
      if (typeof sessionId !== 'string' || !sessionId.trim()) return finish(failure());
      const config = Array.isArray(result.configOptions) && result.configOptions.find(o => o?.category === 'model');
      const selected = result.models?.currentModelId ?? config?.currentValue;
      if (selected && selected !== MODEL) return finish(failure());
      return request('session/prompt', { sessionId, prompt: [{ type: 'text', text: task.text }] });
    }
    if (step !== 4 || result?.stopReason !== 'end_turn') return finish(failure());
    finishing = true;
    settle();
  }
  try {
    const result = await run(args.slice(), onLine);
    if (!done && finishing && result?.code === 0 && text.trim()) return text;
  } finally { clearTimeout(timer); }
  if (!done || problem) {
    if (!task && problem?.reason === 'login') return false;
    throw problem || failure();
  }
  return task ? text : true;
}

async function probe(run) {
  // Grok Build 2 on Windows can wait indefinitely in ACP while signed out.
  // Its status command can exit 0 even for "Not logged in". Check that the
  // command exists first, since earlier versions may treat words as prompts.
  const help = await run(['status', '--help']);
  if (help.code === 0 && /\bNot logged in:|Usage:\s+grok(?:\.exe)? status\b/i.test(help.stdout)) {
    const status = await run(['status']);
    if (/\bnot logged in\b/i.test(status.stdout) || status.code === 1) return false;
  }
  // Never take a status exit code alone as proof of a usable login.
  return (await exchange(run)) && [{ id: MODEL, name: 'Grok 4.7' }];
}
async function ask(run, task) {
  if (task?.model !== MODEL || typeof task.text !== 'string' || !task.text.trim()) throw failure();
  return exchange(run, task);
}

module.exports = { binary: 'grok', loginArgs: ['login'], probe, ask };
