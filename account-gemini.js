'use strict';
// Antigravity handles account authentication in its own browser login and
// credential store. Pin an available Gemini model even if the default differs.
// https://antigravity.google/docs/cli/headless/
const settings = JSON.stringify({
  agentMode: '', toolPermission: 'strict', allowNonWorkspaceAccess: false,
  modelProvider: '', model: '', useG1Credits: false,
});
const overrides = ['--no-server', '--settings', settings];
const failed = () => new Error('Antigravity could not complete the request.');
const valid = /^gemini-[a-z0-9.-]{1,100}$/;

async function probe(run) {
  const status = await run(['login', '--status', ...overrides]);
  if (status.code === 1) return false;
  if (status.code !== 0) throw failed();
  const { code, stdout } = await run(['models', ...overrides]);
  if (code !== 0) throw failed();
  const models = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const [id, ...label] = line.trim().split(/\s+/);
    if (!valid.test(id) || id.includes('orchestrator')) continue;
    models.set(id, { id, name: label.join(' ').slice(0, 100) || id });
  }
  return [...models.values()];
}

async function ask(run, { text, model, schema }) {
  if (!valid.test(model) || typeof text !== 'string' || !text.trim()) throw failed();
  const args = [...overrides, '--model', model, '--disable-slash-commands',
    '--input-format', 'stream-json', '--output-format', 'stream-json'];
  if (schema) args.push('--json-schema', JSON.stringify(schema));
  const { code, stdout } = await run(args, JSON.stringify({ event: 'user', message: { content: text } }) + '\n');
  if (code !== 0) throw failed();
  const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const first = events.shift(), last = events.pop();
  if (first?.event !== 'init' || first.init?.permission_mode !== 'strict' ||
      events.some(e => e?.event !== 'step_update') ||
      last?.event !== 'result' || last.result?.status !== 'SUCCESS') throw failed();
  const { response, structured_output: output } = last.result;
  if (schema) {
    if (!output || typeof output !== 'object' || Array.isArray(output)) throw failed();
    return JSON.stringify(output);
  }
  if (typeof response !== 'string' || !response.trim()) throw failed();
  return response;
}

module.exports = { binary: 'agy', loginArgs: ['login', ...overrides], probe, ask };
