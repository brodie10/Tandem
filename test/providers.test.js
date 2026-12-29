'use strict';

// Real loopback server, project scheduler and adapters. Only the remote APIs are faked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { setTimeout: delay } = require('node:timers/promises');
const { NAMES, CLOUD } = require('../providers.js');
const { createApp } = require('../server.js');

const models = { gemini: 'gemini-helium', grok: 'grok-4.7', deepseek: 'deepseek-flash' };

async function waitFor(predicate) {
  for (let i = 0; i < 400; ++i) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail('Conversation did not settle');
}

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-provider-'));
  const calls = [], events = [], lookups = [];
  const app = createApp({
    dataDir, tools: { claude: null, codex: null }, freshPath: async () => {},
    find(id) { lookups.push(id); return null; },
    async cloudFetch(url, { method, body, headers }) {
      const auth = headers.Authorization;
      const id = CLOUD.find(x => auth.startsWith('Bearer test-only-' + x));
      if (!id) return new Response('private response ' + auth, { status: 401 });
      const input = body && JSON.parse(body);
      calls.push({ id, url, method, input });
      if (method === 'GET') return Response.json({ data: [{ id: models[id] }, { id: 'unlisted' }] });
      const schema = input.response_format?.json_schema?.schema;
      const content = schema?.properties.threads ? JSON.stringify({
        reply: 'Planning one task', references: [], plain: { what: 'Planned', next: 'Nothing' },
        threads: [{ existing: '', title: 'Summary', task: 'Summarize the request', app: 'grok', model: models.grok,
          effort: '', reason: 'Summary needed', needs_claude: false, edits: false, photos: [] }],
      }) : 'Answer from ' + id;
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
    },
  });
  const emit = app.emit;
  app.emit = e => { events.push(JSON.stringify(e)); emit(e); };
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  });
  await app.listen();
  const origin = new URL(app.url).origin, headers = { 'x-token': app.token, origin };
  const post = async (action, params = {}, status = 200) => {
    const response = await fetch(origin + '/api', {
      method: 'POST', headers, body: JSON.stringify({ do: action, ...params }),
    });
    const json = await response.json();
    assert.equal(response.status, status, action + ' ' + (json.error || ''));
    assert.doesNotMatch(JSON.stringify(json), /test-only-/);
    return json.data;
  };
  const connect = (id, key = 'test-only-' + id) => post('provider.connect', { app: id, key });
  return { app, calls, events, lookups, post, connect, dataDir };
}

test('Connection keys never appear in events, responses or saved files and a new key starts fresh', async t => {
  const { app, calls, events, post, connect, dataDir, lookups } = await fixture(t);
  await post('setup.check');
  assert.deepEqual(lookups.sort(), ['claude', 'codex']);
  for (const id of ['__proto__', 'custom', 'codex', 'https://example.org'])
    await post('provider.connect', { app: id, key: 'test-only-secret' }, 400);
  assert.equal(calls.length, 0);
  await post('provider.connect', { app: 'gemini', key: 'test-only-rejected' }, 401);
  for (const id of CLOUD) assert.equal(await connect(id), true);
  await post('provider.connect', { app: 'gemini', key: 'test-only-gemini-2' }, 409);
  const ask = { side: 'gemini', text: 'prior account conversation', model: models.gemini };
  await post('chat.send', ask, 428);
  assert.equal(calls.filter(x => x.method === 'POST').length, 0);
  await post('chat.send', { ...ask, keyOk: true });
  await waitFor(() => !app.chats.gemini.state.busy);
  assert.equal(app.chats.gemini.state.messages.at(-1).text, 'Answer from gemini');
  await post('provider.disconnect', { app: 'gemini' });
  await connect('gemini', 'test-only-gemini-2');
  await post('chat.send', { ...ask, text: 'New question', keyOk: true });
  await waitFor(() => !app.chats.gemini.state.busy);
  assert.doesNotMatch(JSON.stringify(calls.at(-1).input), /prior account|Answer from gemini/);
  assert.equal(app.chats.grok.state.messages.length, 0);
  await post('agents.save', { name: 'Analyst', app: 'deepseek', model: models.deepseek, readOnly: true, instructions: 'Check' });
  assert.doesNotMatch(events.join(''), /test-only-/);
  for (const file of fs.readdirSync(dataDir, { recursive: true })) {
    const p = path.join(dataDir, file);
    if (fs.statSync(p).isFile()) assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /test-only-/);
  }
});

test('API-only project coordinates across providers and a third provider reviews a team', async t => {
  const { app, calls, post, connect } = await fixture(t);
  for (const id of CLOUD) await connect(id);
  const id = await post('project.create', { name: 'API project', folder: '', only: [] });
  const project = app.projects.get(id);
  await post('project.coordinator', { id, app: 'gemini', model: models.gemini, effort: '' });
  await post('project.send', { id, text: 'Plan this' }, 428);
  await post('project.send', { id, text: 'Plan this', keyOk: true });
  await waitFor(() => !project.state.busy && [...project.threads.values()].every(t => !t.state.busy));
  assert.equal(project.threads.size, 1, JSON.stringify(project.state.messages));
  const [task] = project.threads.values();
  assert.equal(task.state.app, 'grok');
  assert.equal(task.state.state, 'done');
  assert.deepEqual(calls.filter(c => c.input).map(c => c.id), ['gemini', 'grok']);
  const tid = await post('project.send', { id, text: 'Draft this', keyOk: true, teamId: 'studio' });
  const reviewer = project.thread(project.thread(tid).state.reviewId);
  await waitFor(() => !reviewer.state.busy);
  assert.equal(reviewer.state.state, 'done', JSON.stringify(reviewer.state.messages));
  assert.deepEqual(calls.slice(-3).map(c => c.id).sort(), CLOUD.slice().sort());
  assert.match(JSON.stringify(calls.at(-1).input), /Answer from gemini/);
  assert.match(JSON.stringify(calls.at(-1).input), /Answer from grok/);
  assert.doesNotMatch(JSON.stringify(project.state), /test-only-/);
});

test('Chat selector prioritizes connected providers and swaps columns without duplicating a conversation', () => {
  const ctx = { names: NAMES, apiProviders: CLOUD, providerIds: Object.keys(NAMES),
    engines: { gemini: { status: 'ready', keyWarning: 'billable' }, grok: { status: 'unavailable' } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'provider-ui.js'), 'utf8'), ctx);
  assert.deepEqual([...ctx.chatPair(undefined, ['grok', 'gemini'])], ['grok', 'gemini']);
  assert.deepEqual([...ctx.chatPair(['unlisted', 'grok', 'grok'], ['gemini'])], ['grok', 'gemini']);
  assert.deepEqual([...ctx.switchChat(['grok', 'gemini'], 0, 'gemini')], ['gemini', 'grok']);
  assert.deepEqual([...ctx.switchChat(['grok', 'gemini'], 1, 'deepseek')], ['grok', 'deepseek']);
  assert.match(ctx.billingNotice(CLOUD), /Gemini/);
  assert.doesNotMatch(ctx.billingNotice(CLOUD), /Grok|DeepSeek/);
});
