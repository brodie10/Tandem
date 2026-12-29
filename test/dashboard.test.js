'use strict';
// Exercise the dashboard with in-memory feed updates, without a provider or browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { teams } = require('../teams.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const app = read('window.html').split('\n').filter(line => /^const (active|kindOf|toReview|lastAt|lasted|plain|plural) = /.test(line)).join('\n');

function ui() {
  function el(tag, props = {}, ...kids) {
    return {
      tag, ...props, children: kids.filter(Boolean), dataset: {}, style: { setProperty() {} },
      append(...nodes) { this.children.push(...nodes); },
      setAttribute(name, value) { this[name] = value; },
      replaceChildren(...nodes) { this.children = nodes; },
      classList: { toggle() {} }, selectedOptions: [], value: props.value || '', focus() {},
    };
  }
  const main = el('main'), body = [];
  const ctx = {
    document: { querySelector: () => main, createElementNS: (_, name) => el(name) },
    Option: function(text, value) { return el('option', { value }, text); },
    el, menuB: () => null, names: { claude: 'Claude', codex: 'Codex' },
    icon: name => el('icon', {}, name), projectIcon: () => el('icon'),
    keyed: (key, elem) => Object.assign(elem, { key }), redraw: (parent, ...items) => parent.replaceChildren(...items),
    view: {}, agentProfiles: [], feeds: {}, live: [], engines: {}, teamPresets: teams,
    latest: t => t.messages.at(-1)?.text, when: t => String(t), modelName: (_, name) => name,
    show: route => body.push(route), requestPeerReview: (id, tid) => body.push([id, tid]),
  };
  vm.createContext(ctx);
  vm.runInContext([app, read('dashboard.js'), read('demo.js')].join('\n'), ctx);
  function *walk(node) {
    if (!node?.children) return;
    yield node;
    for (const child of node.children) yield *walk(child);
  }
  const all = tag => Array.from(walk(main)).filter(node => node.tag === tag);
  const get = key => Array.from(walk(main)).find(node => node.key === key);
  const event = (type, key) => ctx.live.forEach(listener => listener({ type, key }));
  return { ctx, all, event, get, body };
}

test('Setup offers the demo before sign-in and enables projects when the first provider connects', () => {
  const { ctx, all, body } = ui();
  Object.assign(ctx, {
    updateState: { current: '0.3.0' }, portable: true, nodeVersion: process.versions.node,
    engines: { claude: { status: 'offline', need: 'install' }, codex: { status: 'offline', need: 'login' } },
    webLink: (href, label) => ctx.el('a', { href }, ...label),
  });
  vm.runInContext(read('onboarding.js'), ctx);
  ctx.onboardingPage();
  const start = all('button.primary')[0];
  assert.equal(start.hidden, true);
  all('button.onb-demo')[0].onclick();
  assert.equal(body[0].name, 'demo');
  ctx.engines.codex.status = 'ready';
  ctx.live.forEach(fn => fn({ type: 'patch', key: 'engine:codex', fields: { status: 'ready' } }));
  assert.equal(start.hidden, false);
  start.onclick();
  assert.equal(body[1].name, 'new');
});

test('Project drafts remember their target, respect overrides and block a removed agent', () => {
  const { ctx } = ui();
  const saved = new Map();
  Object.assign(ctx, {
    sessionStorage: { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v), removeItem: k => saved.delete(k) },
    keepView() {}, view: { name: 'project', id: 'a' }, agentProfiles: [{ id: 'custom', name: 'Design' }],
  });
  vm.runInContext(read('workspace.js') + '\n' + read('team-ui.js'), ctx);
  const target = ctx.projectAgentTarget('a', () => {});
  target.chooseTeam('build');
  target.lock(true);
  target.chooseTeam('studio');
  assert.equal(target.team().id, 'build');
  ctx.view = { name: 'project', id: 'a' };
  assert.equal(ctx.projectAgentTarget('a').team().id, 'build');
  assert.equal(ctx.projectAgentTarget('b').team(), undefined);
  ctx.view.agentId = 'custom';
  const other = ctx.projectAgentTarget('a');
  assert.equal(other.agent().name, 'Design');
  ctx.agentProfiles = [];
  other.draw();
  assert.equal(other.missing(), true);
});

test('Demo map connects both inputs, tracks review state, and stays isolated from real projects', () => {
  const { ctx, all, get, event, body } = ui();
  const start = Date.now(), sample = ctx.createDemo(teams.find(t => t.id === 'build'), start);
  ctx.feeds = { 'p:private': { id: 'private', name: 'Private', threadIds: ['private'] } };
  ctx.dashboardPage({ feeds: sample.data, demo: true, openTask: (p, t) => body.push([p.id, t?.id]) });
  const counts = () => all('strong').map(n => n.textContent);
  assert.deepEqual(counts(), [2, 1, 0, 0]);
  assert.equal(all('path').length, 4);
  assert.equal(all('path').filter(x => x.class === 'flowing').length, 2);
  get('node-t:review').onclick();
  assert.match(all('p')[0].textContent, /Waiting for/);
  for (const id of sample.advance(start + 7000)) event('patch', 't:' + id);
  assert.deepEqual(counts(), [1, 0, 1, 1]);
  assert.equal(get('node-t:review')['aria-pressed'], true);
  for (const id of sample.advance(start + 10000)) event('patch', 't:' + id);
  assert.deepEqual(counts(), [0, 0, 1, 2]);
  get('open-t:review').onclick();
  get('t:developer').onclick();
  assert.deepEqual(body, [['sample', 'review'], ['sample', 'developer']]);
});

test('Task filtering retains dependency context and live tokens update the inspector in place', () => {
  const { ctx, all, get, event, body } = ui();
  const sample = ctx.createDemo(teams.find(t => t.id === 'build'), Date.now());
  ctx.feeds = sample.data;
  ctx.view = { id: 'sample', tid: 'developer' };
  ctx.dashboardPage();
  const box = all('input')[0];
  box.value = sample.data['t:developer'].agent.name;
  box.oninput();
  assert.equal(all('div.dash-entry').length, 1);
  assert.ok(get('node-t:review'));
  const row = get('t:developer');
  ctx.feeds['t:developer'].messages.at(-1).text = 'Live update';
  event('delta', 't:developer');
  event('second');
  assert.equal(all('p')[0].textContent, 'Live update');
  assert.equal(get('t:developer'), row);
  get('node-t:review').onclick();
  get('open-t:review').onclick();
  assert.equal(body[0].tid, 'review');
  box.value = '';
  box.oninput();
  all('button.dash-metric')[1].onclick();
  assert.equal(all('div.dash-entry').length, 1);
  assert.ok(get('t:review'));
});

test('Standalone task can request a peer, and a removed project leaves no dangling nodes', () => {
  const { ctx, all, get, event, body } = ui();
  ctx.feeds = {
    'p:a': { id: 'a', name: 'Small project', threadIds: ['writer'] },
    't:writer': { id: 'writer', title: 'Write a memo', app: 'codex', model: 'Sample', state: 'done', messages: [] },
  };
  ctx.dashboardPage();
  get('review').onclick();
  assert.deepEqual(body, [['a', 'writer']]);
  delete ctx.feeds['p:a'];
  event('gone', 'p:a');
  assert.ok(all('div.dash-map')[0].hidden);
  all('button.primary').find(b => b.children.includes('Try the demo')).onclick();
  assert.equal(body.at(-1).name, 'demo');
});
