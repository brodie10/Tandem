'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: sleep } = require('node:timers/promises');
const { Projects } = require('../projects.js');
const { teams } = require('../teams.js');

async function until(predicate) {
  const until = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > until) assert.fail('Task did not reach expected state');
    await sleep(5);
  }
}

async function fixture(t, withFiles = false) {
  // Windows can report TEMP with an 8.3 alias. Use the canonical path so
  // genuine review fixtures pass the same path check as the staged files.
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'tandem-team-'));
  const calls = [], events = [];
  const app = { dataDir: path.join(root, 'data'), workDir: path.join(root, 'empty'),
    engines: {}, emit(e) { events.push(e); } };
  for (const name of ['codex', 'claude']) {
    const model = { id: name + '-one', auto: true, efforts: ['low', 'medium', 'high'] };
    app.engines[name] = {
      state: { status: 'ready', limits: {}, models: [model] },
      async readLimits() {},
      check(id) { return id === model.id ? '' : 'Invalid model'; },
      turn(options, hooks) {
        const { promise, resolve } = Promise.withResolvers();
        calls.push({ name, ...options,
          answer(text, changes = []) {
            if (options.schema) return resolve({ output: { message: text, look: [], drawings: [], changes } });
            hooks.session('session-' + name);
            hooks.delta(text);
            resolve({ text });
          },
          fail() { resolve({ error: 'Provider disconnected' }); } });
        return { done: promise, stop() { resolve({ stopped: true }); } };
      }
    };
  }
  app.projects = new Projects(app);
  t.after(() => {
    app.projects.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const folder = withFiles ? path.join(root, 'docs') : '';
  if (folder) {
    fs.mkdirSync(path.join(folder, 'selected'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'selected', 'notes.txt'), 'Original');
    fs.writeFileSync(path.join(folder, 'selected', 'other.txt'), 'Unrelated item');
    fs.writeFileSync(path.join(folder, 'excluded.txt'), 'Private item');
    fs.writeFileSync(path.join(folder, 'selected', '.env'), 'Credentials');
  }
  const id = await app.projects.create({ name: 'Test', folder, only: withFiles ? ['selected'] : [] });
  const project = app.projects.get(id);
  return { project, app, calls, folder, events, threads: () => Array.from(project.threads.values()) };
}
const send = (p, teamId) => p.send({ teamId, text: 'Review the proposed change' });
const edit = [{ path: 'selected/notes.txt', action: 'edit', find: 'Original', text: 'Updated' }];

test('Build uses both slots and then reviews the worker results and real staged diff without applying', async t => {
  const { project: p, calls, folder, threads, app } = await fixture(t, true);
  const tid = await send(p, 'build');
  const [developer, tester, reviewer] = threads();
  assert.equal(developer.state.id, tid);
  assert.equal(developer.state.reviewId, reviewer.state.id);
  assert.equal(developer.state.runId, reviewer.state.runId);
  assert.deepEqual(reviewer.state.dependsOn, [tid, tester.state.id]);
  assert.equal(app.projects.running.size, 2);
  assert.equal(app.projects.queue.length, 0);
  assert.deepEqual(reviewer.state.waitingFor, reviewer.state.dependsOn);
  await until(() => calls.length === 2);
  assert.equal(calls[0].name === calls[1].name, false);
  for (const call of calls) assert.doesNotMatch(call.text, /Private item|Credentials/);
  calls.find(c => !c.schema).answer('Test plan from the second worker');
  await until(() => reviewer.state.waitingFor.length === 1);
  assert.equal(calls.length, 2);
  calls.find(c => c.schema).answer('Implementation from the first worker', edit);
  await until(() => calls.length === 3);
  const review = calls[2];
  assert.equal(reviewer.state.waitingFor.length, 0);
  assert.equal(review.name, 'claude');
  assert.equal(review.files, false);
  assert.equal(review.session, null);
  assert.equal(review.schema, undefined);
  assert.equal(review.cwd, app.workDir);
  assert.equal(review.once, true);
  assert.match(review.text, /Test plan from the second worker/);
  assert.match(review.text, /Implementation from the first worker/);
  assert.match(review.text, /-Original/);
  assert.match(review.text, /\+Updated/);
  assert.doesNotMatch(review.text, /Private item|Credentials|Unrelated item|other\.txt/);
  review.answer('Looks good.\n<find-references>\n{"subjects":[{"name":"Unsafe"}]}\n</find-references>');
  await until(() => reviewer.state.state === 'done');
  assert.equal(developer.state.changes.state, 'pending');
  assert.equal(reviewer.state.changes, null);
  assert.equal(p.state.finds.length, 0);
  assert.equal(fs.readFileSync(path.join(folder, 'selected', 'notes.txt'), 'utf8'), 'Original');
  await assert.rejects(reviewer.apply({ review: developer.state.changes.review }), { code: 403 });
  await developer.discard();
  assert.equal(reviewer.state.stale, true);
});

test('Each read-only preset produces an independent synthesis, including on a single provider', async t => {
  const { project: p, calls, app, threads } = await fixture(t);
  app.engines.claude.state.status = 'unavailable';
  for (const team of teams.filter(team => team.id !== 'build')) {
    const base = calls.length;
    await send(p, team.id);
    await until(() => calls.length === base + 2);
    calls[base].answer('A perspective');
    calls[base + 1].answer('Another perspective');
    await until(() => calls.length === base + 3);
    const review = calls[base + 2];
    assert.match(review.text, /A perspective/);
    assert.match(review.text, /Another perspective/);
    assert.ok(review.text.includes(team.reviewer.instructions));
    assert.ok(calls.slice(base).every(c => c.name === 'codex' && !c.files && !c.session && !c.schema));
    review.answer('Conclusion');
    await until(() => threads().at(-1).state.state === 'done');
  }
});

test('Changed staged files are withheld and changing the source stops an active review', async t => {
  const { project: p, calls, app } = await fixture(t, true);
  const { id: agentId } = app.agents.save({ name: 'Editor', app: 'codex', readOnly: false });
  const tid = await p.send({ agentId, text: 'Update the notes' });
  const source = p.thread(tid);
  await until(() => calls.length === 1);
  calls[0].answer('Proposed an edit', edit);
  await until(() => source.state.state === 'done');
  fs.writeFileSync(path.join(source.dir, 'work', 'selected', 'notes.txt'), 'Unreviewed local content');
  const review = p.thread(await p.review({ tid }));
  await until(() => calls.length === 2);
  assert.match(review.state.reviewScope, /omitted/);
  assert.doesNotMatch(calls[1].text, /Unreviewed local content|Original|Updated/);
  await source.discard();
  await until(() => review.state.state === 'stopped');
  assert.equal(review.state.stale, true);
  assert.throws(() => review.send({ text: 'Continue' }), { code: 409 });
});

test('Manual reviews use only the chosen thread and honor scope, duplicate, stale and restart rules', async t => {
  const { project: p, calls, app } = await fixture(t);
  const { id: agentId } = app.agents.save({ name: 'Writer', app: 'claude' });
  const tid = await p.send({ agentId, text: 'Summarize the plan' });
  await assert.rejects(p.review({ tid }), { code: 409 });
  await until(() => calls.length === 1);
  calls[0].answer('Selected answer ' + 'c'.repeat(25000));
  await until(() => !p.thread(tid).active);
  const other = await p.send({ agentId, text: 'Another question' });
  await until(() => calls.length === 2);
  calls[1].answer('Unrelated private answer');
  await until(() => !p.thread(other).active);
  app.engines.codex.state.keyWarning = 'API key enabled';
  await assert.rejects(p.review({ tid }), { code: 428 });
  const rid = await p.review({ tid, keyOk: true });
  const reviewer = p.thread(rid);
  await assert.rejects(p.review({ tid, keyOk: true }), { code: 409 });
  await until(() => calls.length === 3);
  const c = calls[2];
  assert.equal(c.name, 'codex');
  assert.match(c.text, /Selected answer/);
  assert.doesNotMatch(c.text, /Unrelated private answer/);
  assert.ok(c.text.length < 16000);
  assert.match(reviewer.state.reviewScope, /shortened/);
  c.answer('Needs clarification');
  await until(() => !reviewer.active);
  await assert.rejects(p.review({ tid: rid, keyOk: true }), { code: 400 });
  p.thread(tid).send({ app: 'claude', model: 'claude-one', text: 'Revise' });
  assert.equal(reviewer.state.stale, true);
  await until(() => calls.length === 4);
  calls[3].answer('Revised');
  await until(() => !p.thread(tid).active);
  app.projects.close();
  app.projects = new Projects(app);
  const restored = app.projects.get(p.state.id).thread(rid);
  assert.equal(restored.state.stale, true);
  assert.deepEqual(restored.state.dependsOn, [tid]);
  assert.match(restored.state.messages.at(-1).text, /source changed/);
});

test('No reviewer runs when a worker fails or a queued review is cancelled', async t => {
  const { project: p, calls, threads } = await fixture(t);
  await send(p, 'research');
  await until(() => calls.length === 2);
  const cancelled = threads()[2];
  cancelled.stop();
  assert.equal(cancelled.state.state, 'stopped');
  calls[0].answer('A'); calls[1].answer('B');
  await until(() => threads().every(x => !x.active));
  await send(p, 'studio');
  await until(() => calls.length === 4);
  calls[2].fail();
  calls[3].answer('Incomplete');
  await until(() => threads().every(x => !x.active));
  assert.equal(calls.length, 4);
  assert.equal(threads().at(-1).state.state, 'stopped');
  await send(p, 'triage');
  await until(() => calls.length === 6);
  calls[4].answer('');
  calls[5].answer('No reproduction yet');
  await until(() => threads().every(x => !x.active));
  assert.equal(calls.length, 6);
  assert.equal(threads().at(-1).state.state, 'stopped');
});

test('Billing and rate limits apply before work, and interrupted reviews never restart automatically', async t => {
  const { project: p, calls, app, threads } = await fixture(t);
  await assert.rejects(send(p, 'unknown'), { code: 400 });
  await assert.rejects(p.send({ teamId: 'triage', agentId: 'other', text: 'x' }), { code: 400 });
  app.engines.claude.state.keyWarning = 'API key enabled';
  await assert.rejects(send(p, 'triage'), { code: 428 });
  assert.equal(threads().length, 0);
  for (const e of Object.values(app.engines)) e.state.limits.fiveHour = { percent: 90 };
  await p.send({ teamId: 'triage', text: 'Check', keyOk: true });
  const [a, b, review] = threads();
  await until(() => a.state.state === 'paused' && b.state.state === 'paused');
  assert.equal(calls.length, 0);
  assert.equal(review.state.waitingFor.length, 2);
  assert.throws(() => a.resume({}), { code: 428 });
  a.resume({ keyOk: true });
  await until(() => calls.length === 1);
  calls[0].answer('Partial');
  await until(() => review.state.waitingFor.length === 1);
  app.projects.close();
  app.projects = new Projects(app);
  const restored = app.projects.get(p.state.id).thread(review.state.id);
  assert.equal(restored.state.state, 'stopped');
  assert.deepEqual(restored.state.waitingFor, []);
  assert.deepEqual(restored.state.pending, []);
  assert.equal(calls.length, 1);
});
