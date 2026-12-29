'use strict';
// Real loopback server plus the account adapter. Mock the provider's CLI only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createApp } = require('../server.js');
const { SCHEMA } = require('../plain.js');
const model = 'gemini-4-neon-medium';
function answer(response, structured_output) {
  const init = { event: 'init', init: { permission_mode: 'strict' } };
  const result = { event: 'result', result: { status: 'SUCCESS', response, structured_output } };
  return { code: 0, stdout: JSON.stringify(init) + '\n' + JSON.stringify(result) + '\n' };
}

async function fixture(t, { signedIn = false, login, probe, ask } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-account-test-'));
  const commands = [], prompts = [], events = [];
  let apiCalls = 0;
  const app = createApp({
    dataDir, tools: { claude: null, codex: null }, freshPath: async () => {},
    cloudFetch() { apiCalls++; throw Error('Unexpected API fallback'); },
    accountTools: {
      find: binary => path.join(dataDir, binary + '.exe'),
      async invoke(call) {
        const { args, input } = call;
        commands.push(args);
        if (args.includes('login') && args.includes('--status')) {
          if (probe) return probe(call);
          return { code: signedIn ? 0 : 1, stdout: 'private-cli-data' };
        }
        if (args.includes('login')) {
          if (login) return login(call);
          signedIn = true;
          return { code: 0, stdout: 'private-cli-data' };
        }
        if (args.includes('models')) return { code: 0, stdout: model + '  Gemini Neon (Medium)\nother-model Other\n' };
        prompts.push(JSON.parse(input).message.content);
        return ask ? ask(call) : answer('Reply ' + prompts.length);
      },
    },
  });
  const emit = app.emit;
  app.emit = event => { events.push(JSON.stringify(event)); emit(event); };
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
    assert.equal(apiCalls, 0);
    assert.doesNotMatch(events.join(''), /private-cli-data/);
  });
  await app.listen();
  const origin = new URL(app.url).origin;
  async function post(action, data = { app: 'gemini' }, success = true) {
    const res = await fetch(origin + '/api', {
      method: 'POST', headers: { origin, 'x-token': app.token },
      body: JSON.stringify({ do: action, ...data }),
    });
    const body = await res.json();
    assert.doesNotMatch(JSON.stringify(body), /private-cli-data/);
    assert.equal(res.ok, success, action + ' ' + JSON.stringify(body));
    if (!success) assert.ok(body.error);
    return body;
  }
  const chat = app.chats.gemini.state;
  async function send(text) {
    await post('chat.send', { side: 'gemini', model, text, keyOk: true });
    for (let i = 0; chat.busy && i < 400; i++) await delay(10);
    assert.equal(chat.busy, false);
    return chat.messages.at(-1);
  }
  return { post, send, engine: app.engines.gemini, prompts, commands };
}

test('Account login enables text chat, pins Gemini and clears context on disconnect', async t => {
  const { post, send, engine, prompts, commands } = await fixture(t);
  assert.deepEqual(commands, []);
  await post('provider.signin');
  await post('chat.send', { side: 'gemini', model, text: 'Needs billing consent' }, false);
  assert.equal(prompts.length, 0);
  assert.deepEqual(commands.map(a => a.find(v => v === 'login' || v === 'models')), ['login', 'login', 'login', 'models']);
  assert.equal(engine.state.status, 'ready');
  assert.equal(engine.state.auth, 'account');
  assert.deepEqual(engine.state.models.map(m => m.id), [model]);
  assert.equal(engine.state.models[0].sees, false);
  assert.equal((await send('First question')).text, 'Reply 1');
  const argv = commands.at(-1);
  assert.equal(argv[argv.indexOf('--model') + 1], model);
  assert.doesNotMatch(argv.join(' '), /First question/);
  assert.equal((await send('Second question')).text, 'Reply 2');
  assert.match(prompts[1], /First question/);
  assert.match(prompts[1], /Reply 1/);
  assert.match(prompts[1], /Second question/);
  await post('provider.disconnect');
  assert.equal(engine.state.status, 'unavailable');
  await post('provider.signin');
  assert.equal((await send('New conversation')).text, 'Reply 3');
  assert.doesNotMatch(prompts[2], /First question|Second question|Reply [12]/);
  assert.equal(commands.filter(a => a.includes('login') && !a.includes('--status')).length, 1);
});

test('An existing Google session skips login and validates structured replies', async t => {
  const valid = { what: 'Planned', next: 'Review' };
  const outputs = [valid, { ...valid, extra: 'untrusted' }];
  const { engine, post, commands } = await fixture(t, {
    signedIn: true, ask: () => answer('ignored', outputs.shift()),
  });
  await post('provider.signin');
  assert.deepEqual(commands.map(a => a.find(v => v === 'login' || v === 'models')), ['login', 'models']);
  const opts = { model, once: true, text: 'Summarize', schema: SCHEMA };
  assert.deepEqual((await engine.turn(opts).done).output, valid);
  assert.ok((await engine.turn(opts).done).error);
});

test('Failed account login stays disconnected and never falls back to the API', async t => {
  const { post, engine, prompts } = await fixture(t, { login() { throw Error('private-cli-data'); } });
  await post('provider.signin', { app: 'gemini' }, false);
  assert.equal(engine.state.status, 'unavailable');
  await post('chat.send', { side: 'gemini', model, text: 'Blocked' }, false);
  assert.deepEqual(prompts, []);
});

test('Failed account turns never expose diagnostics or retry with API billing', async t => {
  const { post, send, prompts } = await fixture(t, {
    signedIn: true, ask: () => ({ code: 1, stdout: 'private-cli-data' }),
  });
  await post('provider.signin');
  const last = await send('Question');
  assert.equal(last.role, 'error');
  assert.doesNotMatch(last.text, /private-cli-data/);
  assert.equal(prompts.length, 1);
});

test('Disconnect cancels a pending sign-in even if its status arrives late', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(), late = Promise.withResolvers();
  const { post, engine } = await fixture(t, {
    probe({ signal }) { started.resolve(signal); return late.promise; },
  });
  const pending = post('provider.signin', { app: 'gemini' }, false);
  const signal = await started.promise;
  try {
    await post('provider.disconnect');
    assert.equal(signal.aborted, true);
  } finally {
    late.resolve({ code: 0, stdout: 'private-cli-data' });
  }
  await pending;
  assert.equal(engine.state.status, 'unavailable');
  assert.deepEqual(engine.state.models, []);
});
