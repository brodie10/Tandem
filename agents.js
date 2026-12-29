'use strict';
// Profiles are shared across projects. Threads take their own immutable snapshot.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { NAMES } = require('./providers.js');

const fail = (message, code = 400) => Object.assign(new Error(message), { code });
function field(value = '', max, label, multiline = false) {
  if (typeof value !== 'string' || value.includes('\0') || (!multiline && /[\r\n]/.test(value)))
    throw fail('Invalid ' + label + '.');
  const text = value.trim();
  if (text.length > max) throw fail(label + ' must be ' + max + ' characters or fewer.');
  return text;
}

function profile(data) {
  const { id, app = '', readOnly = false } = data;
  if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) throw fail('Invalid agent ID.');
  const name = field(data.name, 60, 'Agent name');
  if (!name) throw fail('Give the agent a name.');
  if (typeof app !== 'string' || (app && !Object.hasOwn(NAMES, app))) throw fail('Choose Automatic or a supported provider.');
  if (typeof readOnly !== 'boolean') throw fail('Choose a valid file permission.');
  const model = field(data.model, 512, 'Model');
  const effort = field(data.effort, 64, 'Effort');
  if (model && !app) throw fail('Choose a provider before choosing a model.');
  if (effort && !model) throw fail('Choose a model before choosing an effort level.');
  return Object.freeze({
    id, name, role: field(data.role, 120, 'Role'), instructions: field(data.instructions, 12000, 'Instructions', true),
    app, model, effort, readOnly,
  });
}

class Agents {
  constructor(app) {
    this.app = app;
    this.file = path.join(app.dataDir, 'agents.json');
    this.items = [];
    try {
      const items = JSON.parse(fs.readFileSync(this.file, 'utf8')).map(profile);
      if (new Set(items.map(a => a.id)).size !== items.length) throw fail('Duplicate agent IDs.');
      this.items = items;
    } catch (e) {
      // Do not replace a damaged or inaccessible profile collection with an empty one.
      this.unreadable = e.code !== 'ENOENT';
    }
  }

  list() { return this.items.slice(); }
  get(id) {
    const item = this.items.find(a => a.id === id);
    if (!item) throw fail('That agent no longer exists. Choose another agent.', 404);
    return item;
  }

  save(data) {
    const old = data.id === undefined || data.id === '' ? null : this.get(data.id);
    const next = profile({ ...old, ...data, id: old?.id || randomBytes(8).toString('hex') });
    if (this.items.some(a => a.id !== next.id && a.name.toLowerCase() === next.name.toLowerCase()))
      throw fail('There is already an agent with that name.', 409);
    // A previously selected model may be offline. Its profile can still be renamed or reassigned.
    if (next.model && (old?.app !== next.app || old.model !== next.model || old.effort !== next.effort)) {
      const bad = this.app.engines[next.app]?.check(next.model, next.effort) ?? 'Choose an available provider.';
      if (bad) throw fail(bad);
    }
    this.commit(old ? this.items.map(a => a === old ? next : a) : [...this.items, next]);
    return next;
  }

  remove({ id }) {
    const old = this.get(id);
    this.commit(this.items.filter(a => a !== old));
    return true;
  }

  commit(items) {
    if (this.unreadable) throw fail('Could not read agents.json. Restore that file and restart Tandem before saving agents.', 409);
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(items));
    fs.renameSync(this.file + '.tmp', this.file);
    this.items = items;
    this.app.emit({ type: 'agents', agents: this.list() });
  }
}

module.exports = { Agents };
