// The server owns agent roles and permissions. Only preset IDs go back with a task.
const teamExamples = {
  build: 'Add a clear empty state to the search results and a button to reset the filters. Check keyboard navigation and mobile layout.',
  triage: 'After a refresh my saved filters disappear. Identify the likely cause, give a minimal reproduction and propose the next check.',
  research: 'Compare these two requests from our users: easier setup and better search. Recommend which to prioritize and how to validate that choice.',
  studio: 'Write a short launch email for our new project dashboard. Highlight live progress and one-click access to file reviews. Keep it under 120 words.'
};
const teamIcon = team => el('span.team-symbol.' + team.id, { 'aria-hidden': 'true' }, icon(team.id));
const teamAccess = team => team.members.some(m => !m.readOnly) ? 'Can suggest edits' : 'Read only';
const readyProviders = () => Object.keys(names).filter(id => engines[id]?.status === 'ready');

function teamsPage() {
  const main = document.querySelector('main');
  const cards = teamPresets.map(team => el('article.team-tile', {},
    el('div.team-heading', {}, teamIcon(team), el('h2', {}, team.name)),
    el('p', {}, team.description),
    el('div.team-roster', {}, ...[...team.members, team.reviewer].map((member, i) =>
      el('div', { title: member.role }, el('span', {}, i === team.members.length ? icon('peer') : icon('agents')), member.name))),
    el('footer', {}, el('span.meta', {}, teamAccess(team)),
      el('button', { onclick: () => showTeam(team), 'aria-label': 'Choose ' + team.name }, 'Use team', icon('go')))));
  const availability = el('div.team-availability');
  const refresh = () => {
    const count = readyProviders().length;
    availability.replaceChildren(icon(count ? 'did' : 'gear'), el('span', {}, count === 2
      ? 'Both providers are connected. A separate reviewer checks the result.'
      : count ? 'One provider connected. Each specialist and reviewer gets a separate session.'
      : 'Connect Claude Code or Codex to run a team.'));
    if (!count) availability.append(el('button.link', { onclick: () => show({ name: 'setup' }) }, 'Open setup'));
  };
  main.className = '';
  main.replaceChildren(el('section.whole', { 'aria-label': 'Teams' }, el('header.bar-top', {}, menuB()),
    el('div.agent-scroll', {}, el('div.agent-body', {},
      el('div.agent-heading', {}, el('h1', {}, 'Teams'), el('button', { onclick: () => show({ name: 'demo' }) }, icon('play'), 'Try the demo')),
      el('p.agent-intro', {}, 'Give two specialists the same task. A third agent reviews their work and reports back.'),
      el('div.team-library', {}, ...cards), availability))));
  refresh();
  live.push(e => { if (e.key?.startsWith('engine:') && e.fields?.status) refresh(); });
}

function teamDialog(title, ...content) {
  const d = el('dialog.profile-dialog.team-dialog', { 'aria-label': title, onclose: () => d.remove() });
  d.append(el('header', {}, el('h2', {}, title),
    el('button.quiet.icon', { onclick: () => d.close(), 'aria-label': 'Close' }, icon('failed'))), ...content);
  document.body.append(d);
  d.showModal();
  return d;
}

function showTeam(team, currentProject) {
  const projects = Object.values(feeds).filter(p => p.threadIds);
  const picker = el('select', { 'aria-label': 'Select a project' }, new Option('Create a new project', ''),
    ...projects.map(p => new Option(p.name, p.id)));
  picker.value = currentProject || (projects.some(p => p.id === lastProject) ? lastProject : projects[0]?.id || '');
  const roles = [...team.members, team.reviewer].map((a, i) => el('div.team-role', {},
    el('span', {}, i === 2 ? icon('peer') : String(i + 1)),
    el('div', {}, el('b', {}, a.name), el('p.meta', {}, a.role))));
  const body = el('div.profile-body', {}, el('div.team-explainer', {}, ...roles),
    el('p.meta', {}, 'This uses three AI sessions and can use both connected providers. The reviewer receives the task, replies and available text changes. Only you can apply edits.'),
    !currentProject && el('label', {}, 'Project', picker));
  const go = el('button.primary', { onclick: () => {
    dialog.close();
    if (currentProject) return;
    show({ name: picker.value ? 'project' : 'new', id: picker.value || undefined, teamId: team.id });
  } }, currentProject ? 'Got it' : 'Continue', icon('go'));
  const dialog = teamDialog(team.name, body, el('footer', {}, el('span.status', {}, teamAccess(team)), go));
}

function projectWelcome(p, target, box) {
  const team = target.team(), agent = target.agent();
  const suggestions = el('div.welcome-picks');
  if (team) {
    const example = teamExamples[team.id];
    if (example) suggestions.append(el('button', { title: example, onclick: () => {
      if (box.value.trim() && !window.confirm('Replace the current draft with an example?')) return;
      box.value = example;
      box.dispatchEvent(new Event('input'));
      box.focus();
    } }, icon('studio'), 'Use example prompt'));
    suggestions.append(el('button.quiet', { onclick: () => target.chooseTeam('') }, 'Use planner'));
  } else if (!agent) {
    for (const item of teamPresets) suggestions.append(el('button', { onclick: () => target.chooseTeam(item.id), title: item.description },
      icon(item.id), item.name));
  }
  const info = team ? (team.id === 'build' && !p.folder ? 'No folder attached. The developer will suggest code in chat.' : team.description)
    : agent ? agent.role || 'Give your specialist a task to start a dedicated thread.'
    : 'Let the project planner divide your request, or pick a team for an independent review.';
  return el('div.empty.project-welcome', {},
    team ? teamIcon(team) : icon(agent ? 'agents' : 'teams'),
    el('h2', {}, team?.name || agent?.name || 'What should we work on?'), el('p', {}, info), suggestions,
    team && el('p.meta', {}, 'Uses three AI sessions. Both connected providers may participate.'),
    !readyProviders().length && el('button.link', { onclick: () => show({ name: 'setup' }) }, 'Connect a provider'));
}

function requestPeerReview(id, tid) {
  const t = feeds['t:' + tid];
  if (!t || t.isReview) return;
  const ready = readyProviders();
  const warning = ready.map(a => engines[a].keyWarning).filter(Boolean).join('\n');
  const ack = el('input', { type: 'checkbox', onchange: () => { start.disabled = !ack.checked; } });
  const error = el('p.bad', { role: 'alert' });
  const start = el('button.primary', { disabled: !!warning, onclick: async () => {
    if (!ready.length) { dialog.close(); show({ name: 'setup' }); return; }
    start.disabled = ack.disabled = true;
    const r = await api('project.review', { id, tid, keyOk: ack.checked });
    if (!dialog.open) return;
    if (r.error) { error.textContent = r.error; start.disabled = ack.disabled = false; return; }
    dialog.close();
    show({ name: 'dashboard', id, tid: r.data });
  } }, ready.length ? 'Start peer review' : 'Open setup', icon('go'));
  const dialog = teamDialog('Request peer review',
    el('div.profile-body', {}, el('b', {}, t.title),
      el('p', {}, 'A separate read-only session will inspect the latest request, answer and available text changes. You decide what to apply.'),
      el('p.meta', {}, ready.length > 1 ? 'Tandem prefers the other connected provider. This uses your account limits.'
        : ready.length ? names[ready[0]] + ' will review in a fresh session using your account limits.' : 'Connect a provider to request a review.'),
      warning && el('label.review-key', {}, ack, el('span', {}, warning, ' I understand the potential cost.')), error),
    el('footer', {}, el('span.status'), el('button', { onclick: () => dialog.close() }, 'Cancel'), start));
}

// Peer review is independent of the human file approval step.
function peerActions(id, t) {
  const linked = t.reviewId && feeds['t:' + t.reviewId];
  const go = tid => show({ name: 'project', id, tid, open: true });
  const bar = el('div.peer-actions');
  if (t.isReview) {
    if (t.stale) bar.append(el('p.peer-note', {}, 'The source changed after this review. Check the latest work before applying edits.'));
    if (t.reviewScope) bar.append(el('p.peer-note', {}, t.reviewScope));
    if (t.waitingFor?.length && t.state === 'queued') bar.append(el('p.meta', {}, 'Waiting for ' + plural(t.waitingFor.length, 'specialist') + '.'));
    for (const source of t.dependsOn || []) {
      const task = feeds['t:' + source];
      if (task) bar.append(el('button', { title: task.title, onclick: () => go(source) }, icon('back'), task.agent?.name || 'Source thread'));
    }
  } else {
    if (linked) bar.append(el('button', { onclick: () => go(linked.id) }, icon('peer'),
      linked.stale ? 'Previous review' : 'Peer review · ' + (states[linked.state] || 'Open')));
    if (t.state === 'done' && (!linked || linked.stale || ['stopped','failed'].includes(linked.state)))
      bar.append(el('button', { onclick: () => requestPeerReview(id, t.id) }, icon('peer'), linked ? 'Review again' : 'Request peer review'));
  }
  if (t.runId || linked) bar.append(el('button.quiet', { onclick: () => show({ name: 'dashboard', id, tid: t.id }) }, icon('dashboard'), 'Activity'));
  return bar.children.length ? bar : null;
}
