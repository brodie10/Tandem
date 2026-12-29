'use strict';
// Presets live in trusted app code. A client selects a preset by ID, never by
// sending instructions, file permissions, or thread dependencies.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const files = require('./files.js');

const role = (name, description, instructions, readOnly = true) =>
  ({ name, role: description, instructions, readOnly, app: '', model: '', effort: '' });

const peer = role('Peer reviewer', 'Independently review the latest answer and file changes',
  'Decide whether the result meets the request. Lead with concrete problems in priority order, citing files or evidence. Give specific fixes and verification steps. If there are no actionable findings, say so and note what remains unverified.');

const teams = [
  {
    id: 'build', name: 'Build & review', description: 'Propose a change, design checks and review the result.',
    members: [
      role('Developer', 'Implement the requested change',
        'Implement the smallest complete change in the working copy. If no folder is attached, provide the implementation in chat. Summarize the behavior, scope and checks still needed. Never claim tests ran unless verified.', false),
      role('Test designer', 'Design acceptance checks and edge cases',
        'Work independently from the original request and available context. Identify acceptance criteria, failure cases and a small reproducible test plan. Do not claim to have run the tests.')
    ],
    reviewer: role('Code reviewer', 'Check the implementation against the test plan',
      'Review the actual proposed edits or implementation against the request and independent test plan. Prioritize defects and omissions, cite concrete evidence and suggest targeted fixes. Flag missing tests and unverified assumptions. Do not claim you ran the code.')
  },
  {
    id: 'triage', name: 'Bug triage', description: 'Investigate symptoms, isolate likely causes and plan a fix.',
    members: [
      role('Investigator', 'Trace symptoms to likely causes',
        'Inspect the supplied evidence. Rank root-cause hypotheses, explain the mechanism and identify what would disprove each. Separate evidence from assumptions.'),
      role('Reproduction specialist', 'Design a minimal reproduction',
        'Develop the smallest useful reproduction and a short diagnostic sequence to distinguish likely failure modes. Include expected and observed behavior where known.')
    ],
    reviewer: role('Triage lead', 'Reconcile evidence and recommend next steps',
      'Challenge the diagnosis against the reproduction. Provide a prioritized action plan, the most defensible cause and a concrete next test. Explain remaining uncertainty. Do not invent observations.')
  },
  {
    id: 'research', name: 'Product research', description: 'Explore customer needs and trade-offs using supplied material.',
    members: [
      role('Customer analyst', 'Identify user needs and assumptions',
        'Use the supplied material to identify an audience, its unmet needs, and the strongest signals supporting or contradicting them. Distinguish unknowns and hypotheses. Do not invent research or citations.'),
      role('Product strategist', 'Compare approaches and trade-offs',
        'Compare practical alternatives, opportunity costs and risks. Suggest a small experiment with a measurable outcome. Do not claim web access or invent market data.')
    ],
    reviewer: role('Research lead', 'Synthesize a recommendation and evidence gaps',
      'Reconcile the strongest evidence and disagreements. Propose one decision, supporting rationale and a validation experiment. Identify unsupported claims. Do not invent market data or citations.')
  },
  {
    id: 'studio', name: 'Content studio', description: 'Draft copy, explore a second angle and deliver a final edit.',
    members: [
      role('Writer', 'Draft for the requested audience',
        'Produce a complete, reader-ready draft using the brief and facts provided. Match the requested format and tone. Flag missing facts separately.'),
      role('Audience editor', 'Explore a different voice and structure',
        'Assess audience, voice and structure. Offer a distinct angle, alternative opening and concrete improvements. Stay faithful to the brief and do not invent facts.')
    ],
    reviewer: role('Managing editor', 'Combine the strongest ideas into a final draft',
      'Deliver a polished final draft that meets the brief and draws on the strongest ideas. Remove unsupported claims, preserve important facts and separately note any details the user needs to supply.')
  }
];

// Verify the very bytes we show against the hashes on the proposal. Only
// open selected, changed files in the thread copy, never the original tree.
async function verifiedText(dir, tree, rel, hash) {
  const file = path.join(dir, tree, rel);
  if (hash === null) {
    try { await fs.lstat(file); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
    throw new Error('Expected a missing file');
  }
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > 512 * 1024 || path.relative(file, await fs.realpath(file)))
    throw new Error('Unavailable preview');
  const bytes = await fs.readFile(file);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error('Changed since proposal');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw new Error('Binary content');
  return text;
}

async function reviewPacket(sources, only = []) {
  const limitations = new Set();
  let remaining = 32000;
  const excerpts = [];
  const clip = (s, limit) => {
    if (s.length <= limit) return s;
    limitations.add('Long inputs were shortened.');
    return s.slice(0, limit) + '…';
  };
  for (const source of sources) {
    const { messages, agent, changes } = source.state;
    const start = messages.findLastIndex(m => m.role === 'user');
    const task = messages[start];
    const answer = messages.slice(start + 1).filter(m => m.role === 'assistant').map(m => m.text).join('\n\n');
    if (start > 0 && messages.slice(0, start).some(m => m.role === 'user')) limitations.add('Only the most recent turn from each thread is included.');
    if (task?.photos?.length) limitations.add('Original attachments were not forwarded.');
    if (!answer.trim()) limitations.add('A worker provided no written answer.');
    const excerpt = { role: agent?.name || 'Assistant', request: clip(task?.text || '', 6000), answer: clip(answer, 10000), diffs: [] };
    excerpts.push(excerpt);
    if (!changes?.files.length) continue;
    if (changes.files.length > 12) limitations.add('Only the first 12 files per thread were considered.');
    for (const f of changes.files.slice(0, 12)) {
      if (remaining <= 0) { limitations.add('Some changes exceeded the review limit.'); break; }
      if (files.badName(f.path) || (only.length && !only.some(d => f.path.toLowerCase().startsWith(d.toLowerCase() + '/')))) {
        limitations.add('Changes outside the selected folders were omitted.');
        continue;
      }
      const entry = { path: clip(f.path, 300), kind: f.kind };
      excerpt.diffs.push(entry);
      if (files.BINARY.test(f.path)) {
        limitations.add('Binary changes have no text preview.');
        continue;
      }
      try {
        const base = await verifiedText(source.dir, 'base', f.path, f.baseHash);
        const work = await verifiedText(source.dir, 'work', f.path, f.workHash);
        const rows = files.diffLines(base, work);
        if (rows.some(([mark, line]) => mark === '@' && line !== '…')) limitations.add('Some changes have only a partial or unavailable text preview.');
        entry.diff = clip(rows.map(([mark, line]) => mark + line).join('\n'), Math.min(10000, remaining));
        remaining -= entry.diff.length;
      } catch { limitations.add('A file changed or could not be previewed safely. Its diff was omitted.'); }
    }
  }
  return { evidence: JSON.stringify(excerpts), scope: [...limitations].join(' ') };
}

module.exports = { teams, peer, reviewPacket };
