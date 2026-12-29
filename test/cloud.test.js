'use strict';
// No account, API key, CLI, network connection or project files required.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Cloud } = require('../cloud.js');
const { SCHEMA } = require('../plain.js');

const key = 'fake-key-for-testing';
const providers = {
  gemini: ['https://generativelanguage.googleapis.com/v1beta/openai/', 'gemini-helium'],
  grok: ['https://api.grok.com/v1/', 'grok-4.7'],
  deepseek: ['https://api.deepseek.com/', 'deepseek-flash'],
};
const catalog = model => Response.json({ data: [{ id: model }, { id: 'untrusted-remote-id' }, { id: model }] });
const complete = (content, finish_reason = 'stop') => Response.json({ choices: [{ finish_reason, message: { content } }] });

function fixture(id, handler) {
  const [base, model] = providers[id], calls = [], events = [];
  const engine = new Cloud({ emit: event => events.push(event) }, id, (url, options) => {
    const body = options.body && JSON.parse(options.body);
    calls.push({ url, options, body });
    return handler({ url, options, body }) ?? catalog(id === 'gemini' ? 'models/' + model : model);
  });
  return { engine, calls, events, base, model };
}

for (const id of Object.keys(providers)) {
  test(id + ' discovers approved text models and validates one-shot JSON answers without persisting credentials', async () => {
    const result = { what: 'Finished', next: 'Nothing' };
    const { engine, calls, events, base, model } = fixture(id, ({ body }) => body && complete(JSON.stringify(result)));
    await engine.init();
    assert.equal(calls.length, 0);
    assert.equal(engine.state.need, 'key');
    await engine.connect(key);
    assert.equal(engine.state.status, 'ready');
    assert.ok(engine.state.keyWarning);
    assert.deepEqual(engine.state.models.map(m => m.id), [model]);
    assert.equal(engine.state.models[0].sees, false);
    const hooks = [], response = await engine.turn({ model, text: 'Summarize', once: true, schema: SCHEMA },
      { session: s => hooks.push(s), delta: t => hooks.push(t) }).done;
    assert.deepEqual(response.output, result);
    assert.deepEqual(hooks, []);
    assert.deepEqual(calls.map(c => c.url), [base + 'models', base + 'chat/completions']);
    const body = calls[1].body;
    assert.equal(body.model, model);
    assert.equal(body.stream, false);
    assert.equal(body.tools, undefined);
    assert.equal(body.response_format.type, id === 'deepseek' ? 'json_object' : 'json_schema');
    assert.equal(body[id === 'grok' ? 'max_completion_tokens' : 'max_tokens'], 16384);
    assert.ok(body.messages[0].content.includes(JSON.stringify(SCHEMA)));
    for (const call of calls) {
      assert.equal(call.options.headers.Authorization, 'Bearer ' + key);
      assert.equal(call.options.redirect, 'error');
      assert.equal(call.options.credentials, 'omit');
      assert.equal(JSON.stringify([call.body, call.url]).includes(key), false);
    }
    assert.equal(JSON.stringify([engine, events]).includes(key), false);
    engine.disconnect();
    assert.equal(engine.state.status, 'unavailable');
    assert.equal(engine.state.keyWarning, '');
    assert.equal(engine.state.models.length, 0);
    assert.ok((await engine.turn({ model, text: 'Disconnected' }).done).error);
    assert.equal(calls.length, 2);
  });
}

test('Streaming handles fragmented UTF-8 and ignores reasoning, then reuses only completed turns', async () => {
  const stream = () => {
    const packet = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\r\n\r\n';
    const data = packet({ reasoning_content: 'hidden' }) + packet({ content: 'Hé' }) + packet({ content: 'llo' }, 'stop') + 'data: [DONE]\n\n';
    return new Response(new ReadableStream({ start(c) {
      for (const byte of Buffer.from(data)) c.enqueue(Uint8Array.of(byte));
      c.close();
    } }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
  };
  const { engine, model, calls } = fixture('gemini', ({ body }) => body && stream());
  await engine.connect(key);
  let session;
  const chunks = [];
  const first = await engine.turn({ model, text: 'First' }, { session: s => { session = s; }, delta: d => chunks.push(d) }).done;
  assert.deepEqual(chunks, ['Hé', 'llo']);
  assert.equal(first.text, 'Héllo');
  assert.equal(engine.hasSession(session), true);
  await engine.turn({ model, text: 'Second', session }).done;
  assert.deepEqual(calls[2].body.messages.map(m => m.content), ['First', 'Héllo', 'Second']);
  await engine.turn({ model, text: 'Independent review', session, once: true }).done;
  assert.deepEqual(calls[3].body.messages.map(m => m.content), ['Independent review']);
  engine.disconnect();
  assert.equal(engine.hasSession(session), false);
});

test('Unknown engines, model IDs, efforts, photos, web and file tools cannot trigger requests', async () => {
  assert.throws(() => new Cloud({}, '__proto__'));
  assert.throws(() => new Cloud({}, 'https://example.org'));
  const { engine, model, calls } = fixture('grok', () => undefined);
  await assert.rejects(engine.connect('abc\r\nBad: header'), { reason: 'key' });
  assert.equal(calls.length, 0);
  await engine.connect(key);
  for (const bad of [{ model: 'untrusted-remote-id' }, { images: [{}] }, { files: true }, { web: true }, { effort: 'high' }]) {
    const r = await engine.turn({ model, text: 'test', ...bad }).done;
    assert.ok(r.error);
  }
  assert.equal(calls.length, 1);
});

test('No provider error, account detail or exception text can reach state or chat', async () => {
  for (const status of [401, 403, 402, 429, 302, 500, 0]) {
    const { engine, events } = fixture('grok', () => {
      if (!status) throw new Error(key);
      return new Response(key, { status });
    });
    await assert.rejects(engine.connect(key), error => !error.message.includes(key) && !!error.reason);
    assert.equal(engine.state.status, 'unavailable');
    assert.equal(JSON.stringify(events).includes(key), false);
  }
  const { engine, model } = fixture('deepseek', ({ body }) => body && new Response(key, { status: 429 }));
  await engine.connect(key);
  const r = await engine.turn({ model, text: 'Hello' }).done;
  assert.match(r.error, /quota/);
  assert.equal(r.error.includes(key), false);
});

test('Invalid, incomplete and out-of-schema responses cannot become edits or history', async () => {
  const schema = { type: 'object', required: ['actions'], properties: {
    actions: { type: 'array', items: { type: 'string', enum: ['edit'] } },
  } };
  const answers = [
    complete('not JSON'), complete('{"actions":["delete"]}'), complete('{"actions":[],"extra":"bad"}'),
    complete('{"actions":[1]}'), complete('{}'), complete('{"actions":[]}', 'length'),
  ];
  const { engine, model } = fixture('gemini', ({ body }) => body && answers.shift());
  await engine.connect(key);
  const sessions = [];
  for (let remaining = answers.length; remaining; remaining--) {
    const r = await engine.turn({ model, text: 'Try', schema }, { session: id => sessions.push(id) }).done;
    assert.ok(r.error);
    assert.equal(r.output, undefined);
  }
  assert.deepEqual(sessions, []);
});

test('Stopping generation and disconnecting during authentication drop late responses', async () => {
  let release;
  const { engine, model, calls } = fixture('deepseek', () => new Promise(resolve => { release = resolve; }));
  assert.equal(engine.connection, 0);
  const attempt = engine.connect(key);
  assert.equal(engine.connection, 1);
  await assert.rejects(engine.connect(key), { reason: 'busy' });
  const first = release;
  engine.disconnect();
  assert.equal(engine.connection, 2);
  assert.equal(calls[0].options.signal.aborted, true);
  const second = engine.connect(key);
  assert.equal(engine.connection, 3);
  release(catalog(model));
  await second;
  first(catalog('untrusted-remote-id'));
  await assert.rejects(attempt, { reason: 'cancelled' });
  assert.equal(engine.state.status, 'ready');
  assert.equal(engine.connection, 3);
  const chunks = [];
  const turn = engine.turn({ model, text: 'Hello' }, { delta: text => chunks.push(text) });
  await Promise.resolve();
  turn.stop();
  assert.equal(calls.at(-1).options.signal.aborted, true);
  release(complete('late answer'));
  assert.deepEqual(await turn.done, { stopped: true });
  assert.deepEqual(chunks, []);
});

test('Retained history preserves opening instructions, limits size and expires the least recently used session', async () => {
  const { engine, model, calls } = fixture('grok', ({ body }) => body && complete('Result'));
  await engine.connect(key);
  let session;
  const hooks = { session: id => { session = id; } };
  await engine.turn({ model, text: 'Opening instructions' }, hooks).done;
  for (let i = 1; i <= 14; i++)
    await engine.turn({ model, text: 'Follow-up ' + i, session }, hooks).done;
  const history = calls.at(-1).body.messages;
  assert.equal(history.length, 21);
  assert.equal(history[0].content, 'Opening instructions');
  assert.equal(history.at(-1).content, 'Follow-up 14');
  assert.ok(!history.some(m => m.content === 'Follow-up 1'));
  const old = session;
  for (let i = 0; i < 32; i++) await engine.turn({ model, text: 'New thread' }, hooks).done;
  assert.equal(engine.hasSession(old), false);
  assert.equal(engine.hasSession(session), true);
  await engine.close();
  assert.equal(engine.hasSession(session), false);
});

test('Provider timeouts reject authentication without retaining a key or exposing diagnostics', async t => {
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort(new DOMException(key, 'TimeoutError')));
  const { engine } = fixture('deepseek', () => undefined);
  await assert.rejects(engine.connect(key), { reason: 'timeout' });
  assert.equal(engine.state.status, 'unavailable');
  assert.ok(!engine.state.notice.includes(key));
});
