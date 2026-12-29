'use strict';

// No network or provider sign-ins. Fake engines implement the same turn interface
// as the two command-line clients and the three text-only API adapters.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Projects, chooseStart, validatePlan, SideChat } = require('../projects.js');
const { NAMES, CLOUD } = require('../providers.js');

async function until(ok) {
  const deadline = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > deadline) assert.fail('Timed out waiting for a test engine');
    await delay(5);
  }
}
const selected = app => ({ app, model: app + '-model', effort: '' });
const task = (app, extra = {}) => ({ ...selected(app), task: 'Check the details', title: 'Checks', ...extra });

async function fixture(t, providers, withFiles = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-routing-'));
  const app = { engines: {}, emit() {}, dataDir: path.join(root, 'data'), workDir: root };
  const calls = [];
  for (const name of Object.keys(NAMES)) {
    const cloud = CLOUD.includes(name), model = { id: selected(name).model, auto: true, sees: !cloud, efforts: [] };
    app.engines[name] = {
      state: { status: providers.includes(name) ? 'ready' : 'unavailable', models: [model], limits: {}, keyWarning: cloud ? 'API' : '' },
      connection: 1, sessions: new Set(),
      hasSession(id) { return this.sessions.has(id); },
      async readLimits() {},
      check(m, effort) { return this.state.status === 'ready' && m === model.id && !effort ? '' : 'Unavailable'; },
      turn(options, hooks) {
        calls.push({ ...options, name });
        const done = Promise.resolve().then(() => {
          if (!options.once) {
            const id = options.session || 'id-' + calls.length;
            this.sessions.add(id);
            hooks.session?.(id);
          }
          const schema = options.schema?.properties;
          if (schema?.threads) return { output: { reply: 'Started', threads: [task(name)] } };
          if (schema?.changes) return { output: { message: 'Edited.', look: [], changes: [
            { action: 'edit', path: 'info.txt', find: 'Before', text: 'After' },
          ], drawings: [] } };
          if (schema?.what) return { output: { what: 'Short answer.', next: 'Nothing' } };
          hooks.delta?.('Checked by ' + name);
          return { text: 'Checked by ' + name };
        });
        return { done };
      },
    };
  }
  app.projects = new Projects(app);
  t.after(() => {
    app.projects.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const folder = withFiles ? path.join(root, 'source') : '';
  if (folder) {
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'info.txt'), 'Before');
    fs.writeFileSync(path.join(folder, '.env'), 'Not shared');
  }
  const project = app.projects.get(await app.projects.create({ name: 'Trial', folder }));
  return { app, calls, project, folder };
}

for (const provider of CLOUD) {
  test(provider + ' can run alone as planner, task worker, follow-up and simplifier', async t => {
    const { app, project, calls } = await fixture(t, [provider]);
    await assert.rejects(project.send({ text: 'Plan' }), { code: 428 });
    await assert.rejects(project.send({ text: 'Photo', photos: ['bad'], keyOk: true }), /cannot look at pictures/);
    assert.equal(calls.length, 0);
    await project.send({ text: 'Plan', keyOk: true });
    await until(() => !project.state.busy && calls.length === 2);
    const thread = project.thread(project.state.threadIds[0]);
    await until(() => !thread.active);
    assert.equal(thread.state.state, 'done');
    assert.ok(calls[0].schema.properties.threads.items.properties.app.enum.includes(provider));
    assert.match(calls[0].text, /"photos": false/);
    assert.equal(thread.state.app, provider);
    assert.throws(() => thread.send({ text: 'Again', ...selected(provider) }), { code: 428 });
    thread.send({ text: 'Continue', ...selected(provider), keyOk: true });
    await until(() => !thread.active);
    assert.equal(calls[2].session, 'id-2');
    app.engines[provider].sessions.clear();
    thread.send({ text: 'Restore context', ...selected(provider), keyOk: true });
    await until(() => !thread.active);
    assert.equal(calls[3].session, null);
    assert.match(calls[3].text, /Earlier in this thread/);
    assert.match(calls[3].text, /Checked by/);
    assert.ok(thread.state.messages.some(m => m.role === 'note' && m.text.includes('fresh')));
    const where = { tid: thread.state.id, n: thread.state.messages.findIndex(m => m.role === 'assistant') };
    await assert.rejects(project.simplify(where), { code: 428 });
    await project.simplify({ ...where, keyOk: true });
    assert.equal(thread.state.messages[where.n].plain.what, 'Short answer.');
    assert.ok(calls.every(c => c.name === provider && !c.effort && !c.files && !c.images?.length));
  });

  test(provider + ' agent changes require review and support undo', async t => {
    const { app, project, calls, folder } = await fixture(t, ['claude', 'codex', provider], true);
    const a = app.agents.save({ name: 'Editor', ...selected(provider) });
    const send = keyOk => project.send({ text: 'Edit info.txt', agentId: a.id, keyOk });
    await assert.rejects(send(false), { code: 428 });
    const thread = project.thread(await send(true));
    await until(() => !thread.active);
    assert.equal(calls[0].name, provider);
    assert.ok(calls[0].schema.properties.changes);
    assert.match(calls[0].text, /Before/);
    assert.doesNotMatch(calls[0].text, /Not shared/);
    assert.equal(thread.state.changes.state, 'pending');
    const read = () => fs.readFileSync(path.join(folder, 'info.txt'), 'utf8');
    assert.equal(read(), 'Before');
    await thread.apply({ review: thread.state.changes.review });
    assert.equal(read(), 'After');
    await thread.undo();
    assert.equal(read(), 'Before');
  });
}

test('Teams use three distinct providers when available and preserve a pinned planner', async t => {
  const { app, calls, project } = await fixture(t, CLOUD);
  project.setCoordinator(selected('deepseek'));
  assert.equal(project.pickCoordinator(false, false).app, 'deepseek');
  app.engines.deepseek.state.status = 'unavailable';
  assert.throws(() => project.pickCoordinator(false, false), /unavailable/);
  app.engines.deepseek.state.status = 'ready';
  for (const id of ['constructor', '__proto__', 'unsupported']) {
    assert.throws(() => project.setCoordinator(selected(id)));
    assert.throws(() => app.agents.save({ name: 'Fake', app: id }));
  }
  await assert.rejects(project.send({ teamId: 'studio', text: 'Draft' }), { code: 428 });
  await project.send({ teamId: 'studio', text: 'Draft', keyOk: true });
  await until(() => calls.length === 3 && [...project.threads.values()].every(x => !x.active));
  assert.deepEqual(new Set(calls.map(c => c.name)), new Set(CLOUD));
  assert.equal(calls[2].once, true);
  assert.equal(calls[2].files, false);
  assert.match(calls[2].text, /Checked by gemini/);
  assert.match(calls[2].text, /Checked by grok/);
});

test('Only eligible models can see photos, run Claude-only jobs or receive pinned requests', async t => {
  const { app } = await fixture(t, Object.keys(NAMES));
  const engines = app.engines;
  const { actions } = validatePlan({ threads: [task('grok', { photos: [1] }), task('deepseek', { needs_claude: true })] },
    { engines, threadIds: [], hasFolder: true, photoCount: 1 });
  assert.equal(actions[0].app, 'codex');
  assert.equal(actions[1].app, 'claude');
  assert.ok(chooseStart(engines, { ...selected('grok'), fixed: true, photos: [{}] }).pause);
  assert.ok(chooseStart(engines, { ...selected('claude'), claudeOnly: true, allowed: CLOUD }).pause);
  assert.equal(chooseStart(engines, { ...selected('gemini'), photos: [{}] }).app, 'codex');
});

test('Queued tasks cannot use a newly connected provider or an API key from another connection', async t => {
  const { app, project, calls } = await fixture(t, ['gemini']);
  const { id } = app.agents.save({ name: 'Automatic' });
  let release;
  app.engines.codex.readLimits = () => new Promise(resolve => { release = resolve; });
  const thread = project.thread(await project.send({ text: 'Review', agentId: id, keyOk: true }));
  app.engines.gemini.connection++;
  app.engines.grok.state.status = 'ready';
  release();
  await until(() => !thread.active);
  assert.equal(thread.state.state, 'paused');
  assert.equal(calls.length, 0);
  assert.throws(() => thread.resume({}), { code: 428 });
  app.engines.codex.readLimits = async () => {};
  thread.resume({ keyOk: true });
  await until(() => !thread.active);
  assert.deepEqual(calls.map(c => c.name), ['gemini']);
});

test('Recovering a side chat after disconnect excludes messages from the previous account', async t => {
  const { app, calls } = await fixture(t, ['grok']);
  const chat = new SideChat(app, 'grok');
  async function send(text) {
    await chat.send({ text, ...selected('grok'), keyOk: true });
    await until(() => !chat.state.busy);
  }
  await send('Old account');
  chat.detach();
  await send('New account');
  app.engines.grok.sessions.clear();
  await send('Next');
  assert.equal(calls[1].text, 'New account');
  assert.match(calls[2].text, /New account/);
  assert.doesNotMatch(calls[2].text, /Old account/);
});
