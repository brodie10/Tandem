'use strict';
// In-memory controls only. Exercise input changes and the same live engine events
// that drive the Setup page, without a browser, network or account.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'onboarding.js'), 'utf8');

function setup(request) {
  const elements = [];
  function el(tag, props = {}, ...children) {
    const node = {
      tag, dataset: {}, value: '', children, classList: { toggle() {} },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      setAttribute(k, v) { this[k] = v; },
      focus() { document.activeElement = this; }, ...props,
    };
    elements.push(node);
    return node;
  }
  const main = el('main'), document = { querySelector: () => main };
  const engines = Object.fromEntries(['claude', 'codex', 'gemini', 'grok', 'deepseek']
    .map(id => [id, { status: 'unavailable', need: ['claude', 'codex'].includes(id) ? 'install' : 'key' }]));
  const live = [];
  vm.runInNewContext(source + '\nonboardingPage();', {
    document, el, live, engines, feeds: {}, menuB() {}, icon: name => name, api: request,
    portable: true, nodeVersion: process.versions.node, updateState: {},
    webLink: (href, text) => el('a', { href }, ...text),
  });
  const get = tag => elements.find(n => n.tag === tag);
  function patch(app, fields) {
    Object.assign(engines[app], fields);
    live.forEach(fn => fn({ type: 'patch', key: 'engine:' + app, fields }));
  }
  return { get, patch, field: get('input.onb-key'), connect: get('button.onb-connect.primary'),
    choose: name => get('button.onb-api-choice.' + name).onclick(),
    useKey(name) { this.choose(name); get('button.onb-toggle.quiet').onclick(); } };
}

test('API key entry is masked, never submitted by switching providers and reset on collapse', () => {
  const ui = setup(() => assert.fail('Unexpected network request'));
  assert.equal(ui.field.type, 'password');
  assert.equal(ui.field.autocomplete, 'off');
  for (const provider of ['gemini', 'grok', 'deepseek']) {
    ui.useKey(provider);
    assert.equal(ui.field.value, '');
    ui.field.value = 'discard-me';
  }
  ui.field.onkeydown({ key: 'Escape', preventDefault() {} });
  assert.equal(ui.field.value, '');
  assert.equal(ui.get('div.onb-api-editor').hidden, true);
});

test('A single connected API provider enables projects, shows model names and can be disconnected', async () => {
  const calls = [];
  const ui = setup(async (action, body) => {
    calls.push([action, { ...body }]);
    return { data: true };
  });
  const start = ui.get('button.primary');
  assert.equal(start.hidden, true);
  ui.useKey('gemini');
  ui.field.value = ' sample-key ';
  const pending = ui.connect.onclick();
  assert.equal(ui.field.value, '');
  assert.equal(ui.connect.disabled, true);
  ui.connect.onclick();
  ui.patch('gemini', { status: 'ready', models: [{ name: 'Example' }] });
  await pending;
  assert.equal(start.hidden, false);
  assert.equal(ui.get('div.onb-api-active').children[0].textContent, 'Example');
  assert.equal(ui.get('div.onb-api-signin').hidden, true);
  await ui.get('button.onb-disconnect').onclick();
  ui.patch('gemini', { status: 'unavailable', models: [] });
  assert.equal(start.hidden, true);
  assert.equal(ui.get('div.onb-api-signin').hidden, false);
  assert.deepEqual(calls, [
    ['provider.connect', { app: 'gemini', key: 'sample-key' }],
    ['provider.disconnect', { app: 'gemini' }],
  ]);
});

test('Empty keys are rejected locally and provider errors cannot echo the key', async () => {
  let attempts = 0;
  const ui = setup(async (_, body) => {
    attempts++;
    return { error: 'Rejected ' + body.key, reason: 'permission' };
  });
  ui.useKey('grok');
  ui.field.value = '   ';
  await ui.connect.onclick();
  assert.equal(attempts, 0);
  ui.field.value = 'sensitive-example';
  await ui.connect.onclick();
  assert.equal(attempts, 1);
  const error = ui.get('p.onb-api-error');
  assert.equal(error.hidden, false);
  assert.match(error.textContent, /access/);
  assert.doesNotMatch(error.textContent, /sensitive-example/);
  assert.equal(ui.field.value, '');
  assert.equal(ui.connect.disabled, false);
});

test('Each provider offers account sign-in first without sending a key', async () => {
  for (const app of ['gemini', 'grok', 'deepseek']) {
    const calls = [];
    const ui = setup(async (action, body) => { calls.push([action, { ...body }]); return { data: true }; });
    ui.choose(app);
    assert.equal(ui.get('div.onb-api-signin').hidden, true);
    assert.equal(ui.get('div.onb-account').hidden, false);
    if (app === 'deepseek') assert.match(ui.get('p.onb-account-info').textContent, /prepaid/);
    ui.get('button.onb-toggle.quiet').onclick();
    ui.field.value = 'stale-key';
    ui.get('button.onb-toggle.quiet').onclick();
    assert.equal(ui.field.value, '');
    const login = ui.get('button.onb-login.primary');
    const task = login.onclick();
    assert.equal(login.disabled, true);
    ui.patch(app, { auth: 'account', status: 'ready', models: [{ name: 'Model' }] });
    await task;
    assert.equal(ui.get('div.onb-api-active').hidden, false);
    assert.equal(ui.get('div.onb-account').hidden, true);
    assert.deepEqual(calls, [['provider.signin', { app }]]);
  }
});

test('Missing software offers setup help and never retries with a key', async () => {
  const calls = [];
  const ui = setup(async action => { calls.push(action); return { error: 'private path', reason: 'install' }; });
  ui.choose('gemini');
  await ui.get('button.onb-login.primary').onclick();
  assert.deepEqual(calls, ['provider.signin']);
  const message = ui.get('p.onb-api-error').textContent;
  assert.match(message, /Install Antigravity CLI/);
  assert.doesNotMatch(message, /private path/);
  assert.equal(ui.get('div.onb-api-signin').hidden, true);
  assert.equal(ui.get('button.onb-toggle.quiet').hidden, false);
});

test('Cancel sign-in discards late results, even after switching providers', async () => {
  const calls = [];
  let finish;
  const ui = setup(async (action, { app }) => {
    calls.push([action, app]);
    if (action === 'provider.signin') return new Promise(resolve => { finish = resolve; });
    return { data: true };
  });
  ui.choose('grok');
  const task = ui.get('button.onb-login.primary').onclick();
  ui.patch('grok', { status: 'starting', auth: 'account' });
  const cancel = ui.get('button.onb-cancel');
  assert.equal(cancel.hidden, false);
  await cancel.onclick();
  ui.patch('grok', { status: 'unavailable', auth: '' });
  ui.useKey('deepseek');
  ui.field.value = 'keep-unsubmitted';
  finish({ error: 'late failure', reason: 'login' });
  await task;
  assert.equal(ui.field.value, 'keep-unsubmitted');
  assert.equal(ui.get('p.onb-api-error').hidden, true);
  assert.deepEqual(calls, [['provider.signin', 'grok'], ['provider.disconnect', 'grok']]);
});
