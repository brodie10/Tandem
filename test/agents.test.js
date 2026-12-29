'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { Agents } = require('../agents.js');
const { Projects } = require('../projects.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-agents-'));
  const calls = [], events = [];
  const app = {
    dataDir: path.join(root, 'data'), workDir: path.join(root, 'empty'),
    engines: {}, emit(event) { events.push(event); },
  };
  for (const name of ['claude', 'codex']) {
    const model = { id: name + '-one', auto: true, efforts: ['low', 'medium', 'high'] };
    app.engines[name] = {
      state: { status: 'ready', models: [model], limits: {} },
      async readLimits() {},
      check(id, effort) {
        if (this.state.status !== 'ready') return 'Provider offline';
        if (!this.state.models.some(m => m.id === id)) return 'Invalid model';
        if (effort && !model.efforts.includes(effort)) return 'Invalid effort';
        return '';
      },
      turn(opts, hooks) {
        calls.push({ name, ...opts });
        const text = 'Reviewed.\n<drawing>\nuntrusted\n</drawing>';
        return { done: Promise.resolve().then(() => {
          hooks.session?.(name + '-session');
          hooks.delta?.(text);
          return { text, output: { reply: 'Planned.', threads: [], message: 'Done.', look: [], drawings: ['ignored'],
            changes: [{ action: 'create', path: 'unwanted.txt', text: 'unexpected', find: '' }] } };
        }) };
      },
    };
  }
  app.projects = new Projects(app);
  t.after(() => {
    app.projects.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return { root, app, calls, events };
}

async function waitFor(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail('Timed out waiting for thread');
    await delay(5);
  }
}

test('Profiles validate input, persist independently of a project, and notify the window', t => {
  const { app, events } = fixture(t);
  const a = app.agents;
  for (const bad of [{ name: '' }, { name: 'x'.repeat(61) }, { role: 'x'.repeat(121) },
    { instructions: 'x'.repeat(12001) }, { app: 'other' }, { readOnly: 'yes' }, { model: 'claude-one' },
    { effort: 'high' }, { app: 'claude', model: 'invented' }, { app: 'codex', model: 'codex-one', effort: 'invalid' }]) {
    assert.throws(() => a.save({ name: 'Invalid', ...bad }));
  }
  const agent = a.save({ name: '  Reviewer  ', app: 'claude', model: 'claude-one', effort: 'high', readOnly: true });
  assert.equal(agent.name, 'Reviewer');
  assert.throws(() => a.save({ name: 'reviewer' }), { code: 409 });
  assert.deepEqual(events.at(-1), { type: 'agents', agents: [agent] });
  assert.deepEqual(new Agents(app).list(), [agent]);
  app.engines.claude.state.status = 'unavailable';
  const renamed = a.save({ id: agent.id, name: 'Reviewer 2' });
  assert.equal(renamed.readOnly, true);
  assert.deepEqual(new Agents(app).list(), [renamed]);
  assert.equal(a.remove({ id: agent.id }), true);
  assert.deepEqual(new Agents(app).list(), []);
  assert.throws(() => a.save({ id: agent.id, name: 'Missing' }), { code: 404 });
  assert.deepEqual(events.at(-1), { type: 'agents', agents: [] });
});

test('Corrupted profiles are preserved rather than silently overwritten', t => {
  const { app } = fixture(t);
  const file = path.join(app.dataDir, 'agents.json');
  fs.writeFileSync(file, 'incomplete');
  const agents = new Agents(app);
  assert.deepEqual(agents.list(), []);
  assert.throws(() => agents.save({ name: 'New' }), { code: 409 });
  assert.equal(fs.readFileSync(file, 'utf8'), 'incomplete');
});

test('Direct assignments bypass planning and retain their persona after edits, deletion and restart', async t => {
  const { app, calls } = fixture(t);
  const profile = app.agents.save({ name: 'Editor', role: 'Copy editor', instructions: 'Keep the headings.', app: 'claude', model: 'claude-one', effort: 'high' });
  const id = await app.projects.create({ name: 'Guide' });
  const project = app.projects.get(id);
  const tid = await project.send({ text: 'Review this.', agentId: profile.id });
  const thread = project.thread(tid);
  await waitFor(() => !thread.active);
  assert.equal(thread.state.state, 'done');
  assert.equal(thread.state.agentId, profile.id);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].effort, 'high');
  assert.equal(calls[0].model, profile.model);
  assert.match(calls[0].text, /Copy editor/);
  assert.ok(thread.state.finishedAt >= thread.state.startedAt);
  app.agents.save({ id: profile.id, instructions: 'Remove the headings.' });
  app.agents.remove({ id: profile.id });
  await assert.rejects(project.send({ text: 'Another.', agentId: profile.id }), { code: 404 });
  app.projects.close();
  app.projects = new Projects(app);
  const next = app.projects.get(id).thread(tid);
  assert.deepEqual(next.state.agent, profile);
  next.send({ text: 'Continue.', app: 'claude', model: profile.model });
  await waitFor(() => !next.active);
  assert.equal(calls[1].session, 'claude-session');
  assert.match(calls[1].text, /Keep the headings/);
  assert.doesNotMatch(calls[1].text, /Remove the headings/);
});

for (const name of ['claude', 'codex']) {
  test(name + ' read-only agents receive file context without tools, changes or drawing writes', async t => {
    const { app, calls, root } = fixture(t);
    const folder = path.join(root, 'project');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'Useful context');
    fs.writeFileSync(path.join(folder, '.env'), 'Private settings');
    const project = app.projects.get(await app.projects.create({ name: 'Docs', folder }));
    const agent = app.agents.save({ name: 'Read only', app: name, readOnly: true });
    const thread = project.thread(await project.send({ text: 'Inspect notes.txt', agentId: agent.id }));
    await waitFor(() => !thread.active);
    assert.equal(thread.state.state, 'done');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, name);
    assert.equal(calls[0].files, false);
    assert.equal(calls[0].cwd, app.workDir);
    assert.equal(calls[0].schema, undefined);
    assert.match(calls[0].text, /Useful context/);
    assert.doesNotMatch(calls[0].text, /Private settings/);
    assert.equal(thread.state.changes, null);
    assert.deepEqual(fs.readdirSync(path.join(thread.dir, 'work')), ['notes.txt']);
    assert.deepEqual(fs.readdirSync(folder).sort(), ['.env', 'notes.txt']);
    await assert.rejects(thread.apply({ review: 'no' }), { code: 403 });
    await assert.rejects(thread.undo(), { code: 403 });
  });
}

test('A writable agent prepares changes for review, Apply and Undo', async t => {
  const { app, root } = fixture(t);
  const folder = path.join(root, 'project');
  fs.mkdirSync(folder);
  const file = path.join(folder, 'notes.txt');
  fs.writeFileSync(file, 'Original');
  const project = app.projects.get(await app.projects.create({ name: 'Editable', folder }));
  const agent = app.agents.save({ name: 'Writer', app: 'codex' });
  app.engines.codex.turn = opts => {
    assert.ok(opts.schema.properties.changes);
    const changes = [{ action: 'edit', path: 'notes.txt', find: 'Original', text: 'Edited' }];
    return { done: Promise.resolve({ output: { message: 'Edited', look: [], changes, drawings: [] } }) };
  };
  const thread = project.thread(await project.send({ text: 'Edit notes.txt', agentId: agent.id }));
  await waitFor(() => !thread.active);
  assert.equal(thread.state.changes.state, 'pending');
  assert.equal(fs.readFileSync(file, 'utf8'), 'Original');
  await thread.apply({ review: thread.state.changes.review });
  assert.equal(fs.readFileSync(file, 'utf8'), 'Edited');
  await thread.undo();
  assert.equal(fs.readFileSync(file, 'utf8'), 'Original');
});

test('Provider preferences, billing, availability and usage pauses are respected', async t => {
  const { app, calls } = fixture(t);
  const p = app.projects.get(await app.projects.create({ name: 'Sample' }));
  const a = app.agents.save({ name: 'Pinned', app: 'codex', model: 'codex-one' });
  const codex = app.engines.codex.state;
  const send = () => p.send({ agentId: a.id, text: 'Review' });
  codex.status = 'unavailable';
  await assert.rejects(send(), /unavailable/);
  codex.status = 'ready';
  codex.keyWarning = 'API key';
  await assert.rejects(send(), { code: 428 });
  codex.keyWarning = '';
  codex.models[0].sees = false;
  await assert.rejects(p.send({ agentId: a.id, text: 'Photo', photos: ['abc'] }), /cannot look at pictures/);
  assert.equal(p.threads.size, 0);
  codex.limits.fiveHour = { percent: 90 };
  const paused = p.thread(await send());
  await waitFor(() => paused.state.state === 'paused');
  assert.equal(calls.length, 0);
  paused.resume({});
  await waitFor(() => !paused.active);
  assert.equal(calls[0].name, 'codex');
  const auto = app.agents.save({ name: 'Automatic' });
  const picked = p.thread(await p.send({ text: 'Review again', agentId: auto.id }));
  await waitFor(() => !picked.active);
  assert.equal(calls[1].name, 'claude');
  await p.send({ text: 'Normal request' });
  await waitFor(() => !p.state.busy);
  assert.ok(calls[2].schema.properties.threads);
});
