'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { freshCopy, changes, diff, apply, undo } = require('../files.js');

const before = { 'note.txt': 'original\r\n', 'old.txt': 'keep' };
const after = { 'new.txt': 'added', 'note.txt': 'edited\r\n' };

async function fixture(t) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, 'tandem-files-'));
  assert.equal(path.dirname(root), temp);
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));

  const real = path.join(root, 'project');
  const dir = path.join(root, 'thread');
  const work = path.join(dir, 'work');
  const backup = path.join(root, 'undo');
  await fs.mkdir(real);
  for (const [name, text] of Object.entries(before)) await fs.writeFile(path.join(real, name), text);
  await freshCopy(real, dir);
  await fs.unlink(path.join(work, 'old.txt'));
  for (const [name, text] of Object.entries(after)) await fs.writeFile(path.join(work, name), text);
  const { files, review } = await changes(dir);
  return { real, dir, work, backup, files, review, applyReview: () => apply(real, dir, files, backup) };
}

async function checkProject(real, expected) {
  assert.deepEqual((await fs.readdir(real)).sort(), Object.keys(expected).sort());
  for (const [name, text] of Object.entries(expected)) {
    assert.equal(await fs.readFile(path.join(real, name), 'utf8'), text);
  }
}

test('Review leaves originals untouched, Apply commits the batch and Undo restores it', async t => {
  const { real, dir, backup, files, applyReview } = await fixture(t);
  assert.deepEqual(files.map(f => [f.path, f.kind]), [
    ['new.txt', 'added'], ['note.txt', 'changed'], ['old.txt', 'deleted'],
  ]);
  assert.deepEqual(await diff(dir, 'note.txt'), [['-', 'original'], ['+', 'edited']]);
  await checkProject(real, before);
  assert.deepEqual(await applyReview(), []);
  await checkProject(real, after);
  assert.deepEqual(await undo(backup), []);
  await checkProject(real, before);
});

test('Apply rejects the whole batch if the original changed', async t => {
  const { real, applyReview } = await fixture(t);
  await fs.writeFile(path.join(real, 'note.txt'), 'user edit');
  assert.match((await applyReview()).join(), /note\.txt.*changed/);
  await checkProject(real, { ...before, 'note.txt': 'user edit' });
});

test('A change to the working copy invalidates the previous review', async t => {
  const { real, dir, work, review, applyReview } = await fixture(t);
  await fs.writeFile(path.join(work, 'new.txt'), 'unreviewed');
  assert.notEqual((await changes(dir)).review, review);
  assert.match((await applyReview()).join(), /new\.txt.*changed/);
  await checkProject(real, before);
});

test('Undo preserves the whole batch if a file was edited after Apply', async t => {
  const { real, backup, applyReview } = await fixture(t);
  assert.deepEqual(await applyReview(), []);
  await fs.writeFile(path.join(real, 'note.txt'), 'user edit');
  assert.match((await undo(backup)).join(), /note\.txt.*changed/);
  await checkProject(real, { ...after, 'note.txt': 'user edit' });
});
