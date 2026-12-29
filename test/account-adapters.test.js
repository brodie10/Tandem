'use strict';
// Exercise the actual bridges, stdin protocol and temporary overlay. No live tools.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openAccount, runProcess, accountEnv } = require('../accounts.js');
const signal = new AbortController().signal;

test('Account tools only receive selected environment variables', t => {
  const keys = ['XAI_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'DEEPSEEK_API_KEY', 'GOOGLE_API_KEY',
    'AGY_ADC_AUTH', 'NODE_OPTIONS', 'GROK_MODELS_BASE_URL'];
  for (const key of keys) {
    const saved = process.env[key];
    t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
    process.env[key] = 'remove-me';
  }
  for (const id of ['gemini', 'grok', 'deepseek']) {
    for (const key of keys) assert.equal(accountEnv(id)[key], undefined);
    assert.ok(accountEnv(id).PATH);
  }
});

test('Missing account tools never launch anything or attempt sign-in', async () => {
  for (const id of ['gemini', 'grok', 'deepseek']) {
    const calls = [];
    await assert.rejects(openAccount(id, signal, { find: () => null, refresh: () => calls.push('refresh'),
      invoke: () => calls.push('invoke') }), { reason: 'install' });
    assert.deepEqual(calls, ['refresh']);
  }
});

test('Cancellation and a timeout stop a child that never returns a response', { timeout: 12000 }, async () => {
  const options = { id: 'test', exe: [process.execPath], args: ['-e', 'setTimeout(()=>process.exit(1),20000)'],
    signal, timeout: 250 };
  await assert.rejects(runProcess(options), { reason: 'timeout' });
  const ctrl = new AbortController();
  const pending = runProcess({ ...options, signal: ctrl.signal, timeout: 5000 });
  ctrl.abort();
  await assert.rejects(pending, { reason: 'cancelled' });
});

function grokInvoke(mode) {
  return async ({ input, login, args, cwd }) => {
    assert.equal(login, false);
    if (args[0] === 'status') return { code: 0, stdout: args.includes('--help') ? 'Usage: grok status' : 'Signed in' };
    assert.deepEqual(args.slice(-2), ['agent', 'stdio']);
    assert.deepEqual(fs.readdirSync(cwd), []);
    let done = false;
    const sent = [];
    const deliver = msg => input(msg && JSON.stringify({ jsonrpc: '2.0', ...msg }),
      line => sent.push(JSON.parse(line)), () => { done = true; });
    deliver(null);
    assert.equal(sent[0].method, 'initialize');
    deliver({ id: 1, result: { protocolVersion: 1, authMethods: [{ id: 'cached_token' }] } });
    assert.equal(sent[1].params.methodId, 'cached_token');
    deliver({ id: 2, result: {} });
    if (done) return { code: 0 };
    assert.deepEqual(sent[2].params.mcpServers, []);
    assert.equal(sent[2].params.cwd, cwd);
    deliver({ id: 3, result: { sessionId: 's1', models: { currentModelId: 'grok-4.7' } } });
    assert.match(sent[3].params.prompt[0].text, /Test task/);
    if (mode === 'permission') {
      deliver({ id: 17, method: 'session/request_permission', params: {} });
      assert.equal(sent.at(-1).result.outcome.outcome, 'cancelled');
    } else {
      const update = (sessionUpdate, text) => deliver({ method: 'session/update', params: { sessionId: 's1',
        update: { sessionUpdate, content: { type: 'text', text } } } });
      update('agent_thought_chunk', 'private');
      update('agent_message_chunk', 'ok');
      deliver({ id: 4, result: { stopReason: 'end_turn' } });
      update('agent_message_chunk', '!');
    }
    return { code: 0 };
  };
}

test('Grok uses cached auth, skips thoughts and accepts late text chunks', async () => {
  const account = await openAccount('grok', signal, { find: () => 'grok', invoke: grokInvoke('answer') });
  assert.equal(await account.ask({ model: account.models[0].id, text: 'Test task' }, [], signal), 'ok!');
});

test('Grok never grants a requested permission', async () => {
  const account = await openAccount('grok', signal, { find: () => 'grok', invoke: grokInvoke('permission') });
  await assert.rejects(account.ask({ model: account.models[0].id, text: 'Test task' }, [], signal), { reason: 'agent' });
});

test('DeepSeek sends nothing to an unrecognized headless launcher', async () => {
  let writes = 0;
  await assert.rejects(openAccount('deepseek', signal, { find: () => 'dsh', invoke: async ({ input }) => {
    input('unrecognized runner', () => writes++, () => {});
    return { code: 0 };
  } }), { reason: 'agent' });
  assert.equal(writes, 0);
});

test('A signed-out Harness requires explicit sign-in with the provider', async () => {
  const invocations = [];
  await assert.rejects(openAccount('deepseek', signal, { find: () => 'dsh', invoke: async ({ input, login }) => {
    invocations.push(login);
    input('tandem-model-ready-v1', line => assert.equal(JSON.parse(line).type, 'probe'));
    input(JSON.stringify({ type: 'signed-out' }));
    return { code: 0 };
  } }), { reason: 'login' });
  assert.deepEqual(invocations, [false]);
});

test('DeepSeek runs the packaged plugin in an isolated child, with account-only text replies', async () => {
  // Replace the Harness host services with a tiny in-memory implementation.
  const fake = [
    "import { apply } from './account-deepseek-plugin.mjs';",
    "const llm = { listModels: provider => [{ provider, id:'deepseek-flash', name:'Flash' }],",
    "async *stream(r) { if (r.tools.length || r.provider !== 'deepseek-account') throw Error();",
    "yield { type:'text-delta', text: r.messages[0].content[0].text.endsWith('Example') ? 'yes' : 'no' };",
    "yield { type:'finish', reason:{kind:'stop'} }; } };",
    "apply({ llm, cmdlineArgs:{get:()=>['--tandem-model']},",
    "get: k => k === 'appExit' ? n=>process.exit(n) : { onReady:f=>f() } });",
  ].join('\n');
  const dirs = [];
  const account = await openAccount('deepseek', signal, { find: () => 'dsh', invoke: call => {
    dirs.push(call.cwd);
    assert.match(fs.readFileSync(path.join(call.cwd, 'tandem.yml'), 'utf8'), /llm-deepseek-account/);
    assert.equal(call.args.includes('Example'), false);
    return runProcess({ ...call, exe: process.execPath, args: ['--input-type=module', '-e', fake], timeout: 6000 });
  } });
  assert.equal(await account.ask({ model: 'deepseek-flash', text: 'Example' }, [], signal), 'yes');
  assert.equal(new Set(dirs).size, 2);
  for (const dir of dirs) assert.equal(fs.existsSync(dir), false);
});

test('Account probing retries only after explicit provider login, then rechecks the session', async () => {
  let launched = 0, probes = 0;
  const account = await openAccount('grok', signal, { find: () => 'grok', invoke: async call => {
    if (call.login) {
      launched++;
      assert.equal(call.args[0], 'login');
      return { code: 0 };
    }
    if (call.args[0] === 'status') return { code: 0, stdout: 'Older version' };
    if (++probes === 1) {
      const reply = packet => call.input(packet && JSON.stringify({ jsonrpc: '2.0', ...packet }), () => {}, () => {});
      reply(null);
      reply({ id: 1, result: { protocolVersion: 1, authMethods: [{ id: 'cached_token' }] } });
      reply({ id: 2, error: { code: -32000, message: 'Authentication required' } });
      return { code: 0 };
    }
    return grokInvoke('answer')(call);
  } });
  assert.equal(launched, 1);
  assert.equal(probes, 2);
  assert.equal(account.models[0].id, 'grok-4.7');
});

test('Successful login command without a verified session cannot mark the account ready', async () => {
  let attempts = 0;
  await assert.rejects(openAccount('gemini', signal, { find: () => 'agy', invoke: async call => {
    if (call.login) { attempts++; return { code: 0 }; }
    return { code: 1 };
  } }), { reason: 'login' });
  assert.equal(attempts, 1);
});

test('Grok Build 2 can exit zero even when no user has signed in', async () => {
  let launches = 0;
  const steps = [];
  await assert.rejects(openAccount('grok', signal, { find: () => 'grok', invoke: async ({ args, login }) => {
    if (login) { launches++; return { code: 0 }; }
    steps.push(args[0]);
    return { code: 0, stdout: args.includes('--help') ? 'Usage: grok status' : 'Not logged in: no saved account' };
  } }), { reason: 'login' });
  assert.deepEqual(steps, ['status', 'status', 'status', 'status']);
  assert.equal(launches, 1);
});
