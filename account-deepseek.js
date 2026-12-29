'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

// A per-process overlay, never installed into the user's Harness profiles.
// https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md
// Disable both the stdin task parser and its agent. Reset the sandbox policy
// because the stock policy depends on the task parser's extra writable roots.
const overlay = `- id: credentials
  disabled: false
- id: authorization
  disabled: false
- id: deepseek-account
  disabled: false
  config: {}
- id: llm-deepseek-account
  disabled: false
  config: {}
- id: headless-startup
  disabled: true
- id: headless-runner
  disabled: true
- id: sandbox-policy
  inject: []
  config:
    mode: read-only
- insert:
    - id: tandem-model
      name: ./account-deepseek-plugin.mjs
`;

const failed = () => new Error('DeepSeek Harness could not complete a text-only request.');
const signedOut = () => Object.assign(new Error('Sign in to DeepSeek Harness and reconnect in Setup.'), { reason: 'login' });

async function exchange(run, request) {
  let sent = false, response, invalid = false;
  const patch = path.join(run.cwd, 'tandem.yml');
  const plugin = 'account-deepseek-plugin.mjs';
  const source = await fs.readFile(path.join(__dirname, plugin));
  await fs.writeFile(path.join(run.cwd, plugin), source, { flag: 'wx' });
  await fs.writeFile(patch, overlay, { flag: 'wx' });
  // A stock headless parser rejects this app flag. Never provide the prompt
  // as a CLI argument, or send it to a process missing our ready handshake.
  const args = ['--profile', 'headless', '--patch', patch, '--', '--tandem-model'];
  const result = await run(args, (line, write, end) => {
    if (line === null || invalid) return;
    if (!sent && line === 'tandem-model-ready-v1') {
      sent = true;
      return write(JSON.stringify(request));
    }
    if (sent && !response) {
      try { response = JSON.parse(line); } catch { /* unexpected CLI output */ }
      if (response && typeof response === 'object') return;
    }
    invalid = true;
    end();
  });
  if (!sent || invalid || result.code !== 0 || !response) throw failed();
  return response;
}

async function probe(run) {
  const result = await exchange(run, { type: 'probe' });
  if (result.type === 'signed-out') return false;
  if (result.type !== 'models' || !Array.isArray(result.models) || !result.models.length) throw failed();
  return result.models.map(model => {
    if (!model || typeof model.id !== 'string' || !/^deepseek-[a-z0-9.-]{1,100}$/i.test(model.id) ||
        typeof model.name !== 'string' || !model.name.trim() || model.name.length > 160) throw failed();
    return { id: model.id, name: model.name };
  });
}

async function ask(run, { text, model }) {
  if (typeof text !== 'string' || !text.trim() || typeof model !== 'string' || !model) throw failed();
  const result = await exchange(run, { type: 'ask', text, model });
  if (result.type === 'signed-out') throw signedOut();
  if (result.type !== 'answer' || typeof result.text !== 'string' || !result.text.trim()) throw failed();
  return result.text;
}

module.exports = { binary: 'dsh', loginArgs: null, probe, ask };
