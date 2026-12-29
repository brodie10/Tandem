'use strict';
// Exercise the exact packaged files without starting Edge, contacting AI providers
// or touching an existing Tandem profile. Also runs from the source checkout.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const root = fs.existsSync(path.join(__dirname, 'server.js')) ? __dirname : path.dirname(__dirname);
const { createApp } = require(path.join(root, 'server.js'));

async function check() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-test-'));
  const app = createApp({ tools: { claude: null, codex: null }, dataDir,
    accountTools: { find: () => null, refresh: async () => {} } });
  try {
    await app.listen();
    const base = new URL(app.url).origin;
    const response = await fetch(app.url);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes('<title>Tandem</title>'));
    for (const label of ['Sign in with Google', 'Sign in with Grok', 'Connect signed-in account', 'Use an API key instead']) {
      assert.ok(html.includes(label), 'Missing Setup option: ' + label);
    }
    const bridge = await import(require('node:url').pathToFileURL(path.join(root, 'account-deepseek-plugin.mjs')).href);
    assert.equal(typeof bridge.apply, 'function');
    assert.doesNotMatch(html, /__NONCE__|__THEME__|__NAME__|__PROVIDER_NAMES__|__API_PROVIDERS__|__FEATURE_(STYLES|SCRIPTS)__/);
    for (const name of ['dashboardPage', 'agentsPage', 'updatesPage', 'projectAgentTarget',
      'onboardingPage', 'demoPage', 'teamsPage', 'requestPeerReview', 'peerActions', 'chatsPage', 'billingNotice']) {
      assert.ok(html.includes('function ' + name + '('), 'Missing interface module for ' + name);
    }
    const [, script] = html.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/);
    new vm.Script(script, { filename: 'window.html' });
    assert.equal((await fetch(base)).status, 403);
    const headers = { 'x-token': app.token, origin: base };
    const stream = await fetch(base + '/events', { headers });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    let payload = '';
    const decoder = new TextDecoder();
    while (!payload.includes('\n')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      payload += decoder.decode(value, { stream: true });
    }
    const state = JSON.parse(payload.split('\n')[0]);
    await reader.cancel();
    assert.equal(state.type, 'state');
    assert.equal(state.engines.claude.need, 'install');
    assert.equal(state.engines.codex.need, 'install');
    assert.deepEqual(Object.keys(state.engines), ['claude', 'codex', 'gemini', 'grok', 'deepseek']);
    for (const id of ['gemini', 'grok', 'deepseek']) {
      assert.equal(state.engines[id].need, 'key');
      assert.equal(state.engines[id].status, 'unavailable');
      assert.deepEqual(state.feeds[id].messages, []);
    }
    assert.equal(state.portable, process.env.TANDEM_PORTABLE === '1');
    assert.deepEqual(state.agents, []);
    assert.deepEqual(state.teams.map(t => t.id), ['build', 'triage', 'research', 'studio']);
    assert.ok(state.teams.every(t => t.members.length === 2 && t.reviewer.readOnly));
    assert.equal(state.updates.current, fs.readFileSync(path.join(root, 'version.txt'), 'utf8').trim());
    assert.equal(state.updates.portable, state.portable);
    assert.equal(state.updates.autoInstall, false);
    const post = (origin, body) => fetch(base + '/api', {
      method: 'POST', headers: { ...headers, origin }, body: JSON.stringify(body),
    });
    assert.equal((await post('https://example.org', { do: 'provider.signin', app: 'grok' })).status, 403);
    for (const app of ['gemini', 'grok', 'deepseek']) {
      const missing = await post(base, { do: 'provider.signin', app });
      assert.equal((await missing.json()).reason, 'install');
    }
    assert.equal((await post('https://example.org', { do: 'provider.connect', app: 'gemini' })).status, 403);
    assert.equal((await post(base, { do: 'provider.connect', app: 'claude' })).status, 400);
    assert.equal((await post(base, { do: 'provider.connect', app: 'gemini', key: '' })).status, 400);
    assert.equal((await post(base, { do: 'provider.disconnect', app: 'grok' })).status, 200);
    const project = { do: 'project.create', name: 'Smoke test', folder: '', only: [] };
    assert.equal((await post('https://example.org', project)).status, 403);
    const created = await post(base, project);
    assert.equal(created.status, 200);
    const { data: id } = await created.json();
    assert.ok(id);
    assert.equal((await post(base, { do: 'project.send', id, teamId: 'unknown', text: 'Try' })).status, 400);
    assert.equal((await post(base, { do: 'project.review', id, tid: 'unknown' })).status, 404);
    const agent = { do: 'agents.save', name: 'Reviewer', readOnly: true, instructions: 'Report issues only.' };
    assert.equal((await post('https://example.org', agent)).status, 403);
    const saved = await (await post(base, agent)).json();
    assert.ok(saved.data.id);
    assert.equal(saved.data.readOnly, true);
    assert.equal((await post(base, { do: 'project.send', id, text: 'Inspect', agentId: saved.data.id })).status, 409);
    assert.equal((await post(base, { do: 'agents.remove', id: saved.data.id })).status, 200);
    assert.equal((await post(base, { do: 'updates.settings', enabled: false })).status, 200);
    assert.equal(app.updates.state.enabled, false);
    assert.equal((await post(base, { do: 'updates.settings', enabled: 'false' })).status, 400);
    assert.equal((await post(base, { do: 'project.remove', id })).status, 200);
    console.log('Tandem startup, interface, permissions, agents, teams, reviews, updates and project checks passed.');
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
}
check().catch(e => { console.error(e); process.exitCode = 1; });
