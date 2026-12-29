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
  const app = createApp({ tools: { claude: null, codex: null }, dataDir });
  try {
    await app.listen();
    const base = new URL(app.url).origin;
    const response = await fetch(app.url);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes('<title>Tandem</title>'));
    assert.doesNotMatch(html, /__NONCE__|__THEME__|__NAME__/);
    const [, script] = html.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/);
    new vm.Script(script, { filename: 'window.html' });
    assert.equal((await fetch(base)).status, 403);
    const headers = { 'x-token': app.token, origin: base };
    const stream = await fetch(base + '/events', { headers });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    const state = JSON.parse(new TextDecoder().decode((await reader.read()).value));
    await reader.cancel();
    assert.equal(state.type, 'state');
    assert.equal(state.engines.claude.need, 'install');
    assert.equal(state.engines.codex.need, 'install');
    assert.equal(state.portable, process.env.TANDEM_PORTABLE === '1');
    const post = (origin, body) => fetch(base + '/api', {
      method: 'POST', headers: { ...headers, origin }, body: JSON.stringify(body),
    });
    const project = { do: 'project.create', name: 'Smoke test', folder: '', only: [] };
    assert.equal((await post('https://example.org', project)).status, 403);
    const created = await post(base, project);
    assert.equal(created.status, 200);
    const { data: id } = await created.json();
    assert.ok(id);
    assert.equal((await post(base, { do: 'project.remove', id })).status, 200);
    console.log('Tandem startup, Setup, local permissions and project lifecycle passed.');
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
}
check().catch(e => { console.error(e); process.exitCode = 1; });
