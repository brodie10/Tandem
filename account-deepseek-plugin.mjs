// A one-shot DeepSeek Harness plugin. The account provider owns authentication
// and has no API-key fallback. No agent, session, tools or credential APIs.
// https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/llm-streaming.md
import { createInterface } from 'node:readline';

export const name = 'tandem-model';
export const inject = ['llm', 'cmdlineArgs'];
const provider = 'deepseek-account';

async function request(llm, task) {
  const models = (await llm.listModels(provider))
    .filter(m => m.provider === provider)
    .map(({ id, name }) => ({ id, name }));
  if (!models.length) return { type: 'signed-out' };
  if (task.type === 'probe') return { type: 'models', models };
  if (task.type !== 'ask' || !models.some(m => m.id === task.model) ||
      typeof task.text !== 'string' || !task.text.trim()) throw new Error();

  let text = '', complete = false;
  for await (const part of llm.stream({
    provider, model: task.model, tools: [],
    messages: [{ role: 'user', content: [{ type: 'text', text: task.text }] }],
  })) {
    if (complete || part.type === 'tool-call-delta' || part.blockType === 'tool-call' ||
        part.block?.type === 'tool-call') throw new Error();
    if (part.type === 'text-delta') {
      if (typeof part.text !== 'string') throw new Error();
      text += part.text;
      if (text.length > 4 * 1024 * 1024) throw new Error();
    }
    if (part.type === 'finish') {
      if (part.reason.kind !== 'stop') throw new Error();
      complete = true;
    }
  }
  if (!complete || !text.trim()) throw new Error();
  return { type: 'answer', text };
}

async function serve(llm) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  try {
    process.stdout.write('tandem-model-ready-v1\n');
    for await (const line of lines) return await request(llm, JSON.parse(line));
    throw new Error();
  } finally {
    lines.close();
  }
}

export function apply(ctx) {
  const exit = ctx.get('appExit');
  const args = ctx.cmdlineArgs.get();
  if (args.length !== 1 || args[0] !== '--tandem-model') return exit(1);
  ctx.get('appReady').onReady(() => {
    serve(ctx.llm).then(
      reply => process.stdout.write(JSON.stringify(reply) + '\n', () => exit(0)),
      () => exit(1),
    );
  });
}
