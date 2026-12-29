'use strict';

// This is the entire provider list. API endpoints and models are controlled by
// the bundled adapters, never by project files, agent definitions or prompts.
const NAMES = Object.freeze({
  claude: 'Claude', codex: 'Codex', gemini: 'Gemini', grok: 'Grok', deepseek: 'DeepSeek',
});
const CLI = Object.freeze(['claude', 'codex']);
const CLOUD = Object.freeze(Object.keys(NAMES).filter(id => !CLI.includes(id)));

module.exports = { NAMES, CLI, CLOUD };
