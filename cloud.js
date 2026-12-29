'use strict';
// Opt-in, text-only account and API connections. The provider key and conversation history
// stay in this process. Only an opaque session ID can reach project storage.
const { randomUUID } = require('node:crypto');
const { openAccount } = require('./accounts.js');
const { NAMES } = require('./providers.js');

// Use a fixed origin per provider and a short list of general-purpose models.
// Availability is the intersection with the user's own /models response.
const providers = {
  gemini: {
    base: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    models: {
      'gemini-helium': 'Gemini Helium', 'gemini-4-neon': 'Gemini 4 Neon', 'gemini-4-carbon': 'Gemini 4 Carbon',
      'gemini-3.8-flash': 'Gemini 3.8 Flash', 'gemini-3.6-flash': 'Gemini 3.6 Flash',
      'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite', 'gemini-3.1-flash-lite': 'Gemini 3.1 Flash-Lite',
    },
  },
  grok: {
    base: 'https://api.grok.com/v1/',
    models: { 'grok-4.7': 'Grok 4.7', 'grok-4.3': 'Grok 4.3' },
  },
  deepseek: {
    base: 'https://api.deepseek.com/',
    models: { 'deepseek-flash': 'DeepSeek Flash', 'deepseek-v4-pro': 'DeepSeek V4 Pro' },
  },
};

// Never pass provider diagnostics, headers, or exception text to the UI.
class CloudError extends Error {
  constructor(reason, message, code = 400) { super(message); this.reason = reason; this.code = code; }
}
function failure(status, connecting) {
  if (status === 401 || (status === 400 && connecting)) return new CloudError('key', 'The provider rejected this API key. Check the key in Setup.', 401);
  if (status === 403) return new CloudError('permission', 'Access denied. Check the API key permissions and model access.', 403);
  if (status === 402) return new CloudError('billing', 'Check your API billing balance with this provider.', 402);
  if (status === 429) return new CloudError('quota', 'The API quota or rate limit was reached. Check usage before trying again.', 429);
  if (status === 400 || status === 413) return new CloudError('service', 'The provider rejected the request. Try a shorter task or another model.');
  return new CloudError('service', 'The provider could not complete the request. Check service availability and try again.', 502);
}
const invalid = () => new CloudError('service', 'The provider returned an incomplete or invalid answer. Try again or select a different model.', 502);
const cancelled = () => new CloudError('cancelled', 'Connection cancelled.', 409);

// Validate exactly the schema subset used by the planner, editor and summarizer.
// Project code independently checks paths, edit permissions and assignments.
function matches(value, schema) {
  if (schema.enum && !schema.enum.includes(value)) return false;
  switch (schema.type) {
    case 'object':
      return !!value && typeof value === 'object' && !Array.isArray(value)
        && schema.required.every(k => Object.hasOwn(value, k))
        && Object.entries(value).every(([k, v]) => Object.hasOwn(schema.properties, k) && matches(v, schema.properties[k]));
    case 'array': return Array.isArray(value) && value.every(x => matches(x, schema.items));
    case 'integer': return Number.isSafeInteger(value);
    case 'string': case 'boolean': return typeof value === schema.type;
    default: return false;
  }
}
function parse(text) {
  try { return JSON.parse(text); } catch { throw invalid(); }
}

// Bound both ordinary JSON and event streams, including any hidden reasoning.
async function* chunks(response, signal) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    if ((size += chunk.byteLength) > 4 * 1024 * 1024) throw invalid();
    yield decoder.decode(chunk, { stream: true });
  }
  yield decoder.decode() + '\n';
}

async function readResponse(response, signal, chat, delta) {
  const stream = chat && response.headers.get('content-type')?.includes('text/event-stream');
  let buffer = '', text = '', finished = false;
  for await (const chunk of chunks(response, signal)) {
    buffer += chunk;
    if (!stream) continue;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') { finished = true; continue; }
      const event = parse(data), first = event?.choices?.[0];
      if (event?.error || (first?.finish_reason && first.finish_reason !== 'stop')) throw invalid();
      if (first?.finish_reason === 'stop') finished = true;
      const part = first?.delta?.content;
      if (typeof part === 'string' && part) { text += part; delta?.(part); }
    }
  }
  if (stream) {
    if (!finished || !text.trim()) throw invalid();
    return text;
  }
  const json = parse(buffer);
  if (!chat) return json;
  const first = json?.choices?.[0], content = first?.message?.content;
  if (json?.error || first?.finish_reason !== 'stop' || typeof content !== 'string' || !content.trim()) throw invalid();
  delta?.(content);
  return content;
}

class Cloud {
  // Jobs capture this local revision before queuing so they cannot silently
  // run under credentials connected after the user approved the job.
  connection = 0;
  #key = '';
  #account = null;
  #accountOptions;
  #requests = new Set();
  #sessions = new Map();
  #fetch;
  constructor(app, id, fetchImpl = globalThis.fetch, accountOptions = {}) {
    if (!Object.hasOwn(providers, id)) throw new Error('Unknown API provider.');
    this.app = app;
    this.name = id;
    this.#fetch = fetchImpl;
    this.#accountOptions = accountOptions;
    this.state = { ...this.offline(), limits: {} };
  }
  offline() {
    return { status: 'unavailable', need: 'key', auth: '', models: [], plan: '', keyWarning: '',
      notice: 'Sign in to ' + NAMES[this.name] + ' or add an API key in Setup.' };
  }
  patch(fields) {
    Object.assign(this.state, fields);
    this.app.emit({ key: 'engine:' + this.name, type: 'patch', fields });
  }
  async init() { /* Keys are never discovered or connected automatically. */ }
  async readLimits() { /* The account's API console shows billed usage. */ }
  hasSession(id) { return this.#sessions.has(id); }
  check(model, effort) {
    if (!this.#account && !this.#key) return this.state.notice || 'Connect this provider in Setup.';
    if (!this.state.models.some(m => m.id === model)) return 'Pick a model from the list.';
    return effort ? 'This model has no adjustable effort level in Tandem.' : '';
  }

  async #request(key, controller, body, delta) {
    const chat = !!body, signal = AbortSignal.any([controller.signal, AbortSignal.timeout(chat ? 180000 : 20000)]);
    const url = providers[this.name].base + (chat ? 'chat/completions' : 'models');
    const headers = { Authorization: 'Bearer ' + key };
    if (chat) headers['Content-Type'] = 'application/json';
    try {
      const response = await this.#fetch(url, { method: chat ? 'POST' : 'GET', headers, redirect: 'error',
        credentials: 'omit', cache: 'no-store', signal, body: chat ? JSON.stringify(body) : undefined });
      signal.throwIfAborted();
      if (!response.ok || response.redirected) {
        response.body?.cancel().catch(() => {});
        throw failure(response.status, !chat);
      }
      const value = await readResponse(response, signal, chat, delta);
      signal.throwIfAborted();
      return value;
    } catch (error) {
      if (controller.signal.aborted) throw cancelled();
      if (signal.aborted) throw new CloudError('timeout', 'The provider took too long. Try again later.', 408);
      if (error instanceof CloudError) throw error;
      throw new CloudError('network', 'Could not reach the provider. Check your connection and try again.', 502);
    }
  }

  async signIn() {
    if (this.#requests.size || this.#key || this.#account)
      throw new CloudError('busy', 'Disconnect the current provider first.', 409);
    this.connection++;
    const controller = new AbortController();
    this.#requests.add(controller);
    this.#sessions.clear();
    this.patch({ ...this.offline(), auth: 'account', status: 'starting', notice: 'Checking account sign-in…' });
    try {
      const account = await openAccount(this.name, controller.signal, this.#accountOptions);
      if (controller.signal.aborted) throw cancelled();
      const models = account.models.map(({ id, name }) =>
        ({ id, name, about: 'Text only', efforts: [], defaultEffort: '', sees: false, auto: true }));
      this.#account = account;
      this.patch({ status: 'ready', need: '', notice: '', models, plan: 'Account',
        keyWarning: this.name === 'deepseek' ? 'DeepSeek uses your prepaid Open Platform balance.'
          : NAMES[this.name] + ' account limits and usage charges may apply.' });
    } catch (error) {
      if (controller.signal.aborted) throw cancelled();
      const safe = new CloudError(error.reason, error.message, error.code);
      this.patch({ ...this.offline(), notice: safe.message });
      throw safe;
    } finally { this.#requests.delete(controller); }
  }
  async connect(key) {
    if (this.#account) throw new CloudError('busy', 'Disconnect the current account first.', 409);
    if (this.#requests.size) throw new CloudError('busy', 'Wait for current requests to finish or disconnect first.', 409);
    key = typeof key === 'string' ? key.trim() : '';
    if (!/^[!-~]{8,512}$/.test(key)) throw new CloudError('key', 'Enter a valid API key without spaces.');
    this.connection++;
    const controller = new AbortController();
    this.#requests.add(controller);
    this.#key = '';
    this.#sessions.clear();
    this.patch({ ...this.offline(), auth: 'api', status: 'starting', notice: 'Checking model access…' });
    try {
      const list = await this.#request(key, controller);
      if (controller.signal.aborted) throw cancelled();
      if (!Array.isArray(list?.data)) throw invalid();
      const ids = new Set(list.data.map(m => typeof m?.id === 'string' && m.id.replace(/^models\//, '')));
      const models = Object.entries(providers[this.name].models).filter(([id]) => ids.has(id))
        .map(([id, name]) => ({ id, name, about: 'Text only', efforts: [], defaultEffort: '', sees: false, auto: true }));
      if (!models.length) throw new CloudError('models', 'No supported text models are available for this API key. Check model access with the provider.');
      this.#key = key;
      this.patch({ status: 'ready', need: '', notice: '', models, plan: 'API',
        keyWarning: NAMES[this.name] + ' API requests may incur usage charges.' });
    } catch (error) {
      if (controller.signal.aborted) throw cancelled();
      const safe = error instanceof CloudError ? error : invalid();
      this.patch({ ...this.offline(), notice: safe.message });
      throw safe;
    } finally { this.#requests.delete(controller); }
  }
  disconnect() {
    this.connection++;
    this.#account = null;
    this.#key = '';
    this.#sessions.clear();
    for (const controller of this.#requests) controller.abort();
    this.#requests.clear();
    this.patch(this.offline());
  }
  async close() { this.disconnect(); }

  turn(o, hooks = {}) {
    const controller = new AbortController();
    this.#requests.add(controller);
    const stop = () => controller.abort();
    // Defer all callbacks until Feed.reply has installed its handle.
    const done = Promise.resolve().then(() => this.#reply(o, hooks, controller))
      .catch(e => controller.signal.aborted ? { stopped: true } : { error: e instanceof CloudError ? e.message : invalid().message })
      .finally(() => this.#requests.delete(controller));
    return { done, stop, kill: stop };
  }
  async #reply(o, hooks, controller) {
    controller.signal.throwIfAborted();
    const bad = this.check(o.model, o.effort);
    if (bad) throw new CloudError('models', bad);
    if (o.images?.length || o.files || o.web) throw new CloudError('service', 'This connection supports text only.');
    const history = o.once || !o.session ? [] : this.#sessions.get(o.session);
    if (!history) throw new CloudError('service', 'This session expired. Send the message again to start a new one.');
    const user = { role: 'user', content: o.text };
    const budget = this.name === 'grok' ? 'max_completion_tokens' : 'max_tokens';
    const body = { model: o.model, messages: [...history, user], [budget]: 16384, stream: !o.schema };
    if (o.schema) {
      body.messages.unshift({ role: 'system', content: 'Return exactly one JSON object matching this JSON schema. No extra keys or Markdown.\n' + JSON.stringify(o.schema) });
      body.response_format = this.name === 'deepseek' ? { type: 'json_object' }
        : { type: 'json_schema', json_schema: { name: 'tandem_answer', strict: true, schema: o.schema } };
    }
    let text;
    if (this.#account) {
      try {
        text = await this.#account.ask(o, history, controller.signal);
      } catch (error) {
        throw new CloudError(error.reason, error.message, error.code);
      }
      controller.signal.throwIfAborted();
      if (!o.schema) hooks.delta?.(text);
    } else {
      text = await this.#request(this.#key, controller, body, o.schema ? undefined : hooks.delta);
    }
    controller.signal.throwIfAborted();
    const output = o.schema ? parse(text) : undefined;
    if (o.schema && !matches(output, o.schema)) throw invalid();
    if (!o.once) {
      const id = o.session || randomUUID();
      // Retain the opening instructions and most recent turns. Drop older pairs
      // together to keep messages alternating between user and assistant.
      const next = [...history, user, { role: 'assistant', content: text }];
      let total = next.reduce((n, m) => n + m.content.length, 0);
      while (next.length > 4 && (next.length > 20 || total > 240000)) {
        const [a, b] = next.splice(2, 2);
        total -= a.content.length + b.content.length;
      }
      this.#sessions.delete(id);
      this.#sessions.set(id, next);
      if (this.#sessions.size > 32) this.#sessions.delete(this.#sessions.keys().next().value);
      hooks.session?.(id);
    }
    return { text, output };
  }
}

module.exports = { Cloud };
