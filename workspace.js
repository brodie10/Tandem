// Reusable agent profiles and assignment. Messages and profile text are always plain text.
const agentTemplates = [
  { name: 'Code reviewer', role: 'Find correctness issues and gaps in tests', readOnly: true, mark: 'review',
    instructions: 'Review the supplied files for bugs and regressions. Prioritize issues by impact, point to relevant files and give a short reproduction or test idea for each. Distinguish what you saw from what you could not verify.' },
  { name: 'UI developer', role: 'Build accessible, responsive interfaces', mark: 'columns',
    instructions: 'Follow the existing visual system. Implement the requested UI with keyboard support, clear focus states and useful empty, error and loading states. Explain how to check it at narrow and wide widths.' },
  { name: 'Test writer', role: 'Write focused tests for important behavior', mark: 'did',
    instructions: 'Follow the project’s test conventions. Add focused tests for the expected behavior and likely edge cases. Keep production files unchanged unless explicitly asked. Explain how to run the tests and say what remains unverified.' },
];
function agentSummary(a) {
  return [names[a.app] || 'Automatic', a.model && modelName(a.app, a.model), a.effort, a.readOnly ? 'Read only' : 'Suggest edits'].filter(Boolean).join(' · ');
}

function editAgent(initial = {}, saved = () => {}) {
  const editing = !!initial.id;
  const title = editing ? 'Edit agent' : 'New agent';
  const dialog = el('dialog.profile-dialog', { 'aria-label': title, onclose: () => dialog.remove() });
  const input = (field, maxLength, placeholder) => el('input', { type: 'text', maxLength, placeholder, value: initial[field] || '', autocomplete: 'off' });
  const name = input('name', 60, 'e.g. Release reviewer'), role = input('role', 120, 'What should this agent specialize in?');
  const instructions = el('textarea', { rows: 5, maxLength: 12000, value: initial.instructions || '',
    placeholder: 'Describe how to approach each task, what to avoid and how to report results.' });
  const provider = el('select', { onchange: () => models('','') },
    new Option('Automatic', ''), ...Object.entries(names).map(([id, name]) => new Option(id === 'claude' ? 'Claude Code' : name, id)));
  const model = el('select', { onchange: () => efforts('') }), effort = el('select');
  const permission = el('select', { onchange: describe }, new Option('Suggest edits', 'edit'), new Option('Read only', 'read'));
  const hint = el('p.meta'), modelHint = el('p.meta');
  function describe() {
    hint.textContent = permission.value === 'read'
      ? 'Gets a limited text snapshot and replies in chat. Cannot propose file changes.'
      : 'Works on a copy when a folder is attached. You review and apply changes.';
  }
  function fill(select, list, current) {
    select.replaceChildren(new Option('Automatic', ''), ...list.map(([v, label]) => new Option(label, v)));
    if (current && !list.some(([v]) => v === current)) select.append(new Option(current + ' (unavailable)', current));
    select.value = current;
    select.disabled = select.options.length === 1;
  }
  function efforts(keep) {
    const m = engines[provider.value]?.models.find(x => x.id === model.value);
    fill(effort, (m?.efforts || []).map(e => [e, e]), keep);
  }
  function models(keep, power) {
    const e = engines[provider.value];
    fill(model, (e?.models || []).map(m => [m.id, m.name || m.id]), keep);
    modelHint.textContent = !e ? 'Automatic picks an available provider and model for each new task.'
      : e.status === 'ready' ? 'This agent will use ' + names[provider.value] + (e.auth === 'account' ? ' for text tasks. Account limits and charges apply.'
        : apiProviders.includes(provider.value) ? ' for text tasks. API usage may incur charges.' : '.')
      : 'You can save this profile now. Connect ' + names[provider.value] + ' in Setup before assigning work.';
    efforts(power);
  }
  provider.value = initial.app || '';
  permission.value = initial.readOnly ? 'read' : 'edit';
  models(initial.model || '', initial.effort || '');
  describe();
  const error = el('span.status.bad', { role: 'alert' });
  const button = el('button.primary', { type: 'submit' }, editing ? 'Save changes' : 'Create agent');
  const field = (label, input) => el('label', {}, label, input);
  const form = el('form', { onsubmit: async e => {
    e.preventDefault();
    if (button.disabled) return;
    if (!name.value.trim()) { error.textContent = 'Give the agent a name.'; name.focus(); return; }
    error.textContent = '';
    button.disabled = true;
    const r = await api('agents.save', { id: initial.id, name: name.value, role: role.value, instructions: instructions.value,
      app: provider.value, model: model.value, effort: effort.value, readOnly: permission.value === 'read' });
    button.disabled = false;
    if (r.error) { error.textContent = r.error; return; }
    if (!dialog.open) return;
    dialog.close();
    saved(r.data);
  } },
    el('header', {}, el('h2', {}, title), el('button.quiet.icon', { 'aria-label': 'Close editor', onclick: () => dialog.close() }, icon('failed'))),
    el('div.profile-body', {},
      field('Name', name), field('Role', role), field('Instructions', instructions),
      el('div.profile-model', {}, field('Provider', provider), field('Model', model), field('Effort', effort)), modelHint,
      field('File access', permission), hint,
      editing && el('p.meta', {}, 'Changes apply to new tasks. Existing threads keep their original instructions and permissions.')),
    el('footer', {}, error, el('button', { onclick: () => dialog.close() }, 'Cancel'), button));
  dialog.append(form);
  document.body.append(dialog);
  dialog.showModal();
  name.focus(); name.select();
}

function useAgent(agent) {
  const projects = Object.entries(feeds).filter(([key]) => key.startsWith('p:')).map(([, p]) => p);
  const create = () => show({ name: 'new', agentId: agent.id });
  if (!projects.length) return create();
  const dialog = el('dialog.profile-dialog.choose-project', { 'aria-label': 'Choose a project', onclose: () => dialog.remove() });
  dialog.append(el('header', {}, el('h2', {}, 'Use ' + agent.name), el('button.quiet.icon', { 'aria-label': 'Close', onclick: () => dialog.close() }, icon('failed'))),
    el('div.profile-body', {}, el('p.meta', {}, 'Choose a project, then describe the task.'),
      ...projects.map(p => el('button', { onclick: () => { dialog.close(); show({ name: 'project', id: p.id, agentId: agent.id }); } }, projectIcon(p.id), p.name)),
      el('button', { onclick: () => { dialog.close(); create(); } }, icon('plus'), 'New project')));
  document.body.append(dialog);
  dialog.showModal();
}

function agentsPage() {
  const grid = el('div.agent-grid'), status = el('p.meta', { role: 'status' });
  const saved = agent => { status.textContent = agent.name + ' saved.'; };
  async function remove(agent) {
    if (!window.confirm('Delete “' + agent.name + '”? Existing threads will keep their instructions.')) return;
    const r = await api('agents.remove', { id: agent.id });
    status.textContent = r.error || agent.name + ' deleted.';
  }
  const draw = () => {
    redraw(grid, ...agentProfiles.map(a => {
      const initials = a.name.split(/\s+/).slice(0, 2).map(s => [...s][0]).join('').toUpperCase();
      const summary = agentSummary(a);
      return el('article.agent-card', {},
        el('div.agent-top', {}, el('span.agent-avatar.' + (a.app || 'auto'), { 'aria-hidden': 'true' }, initials),
          el('h2', {}, a.name), more('Options for ' + a.name, () => [
            pick1([icon('copy'), 'Duplicate'], () => editAgent({ ...a, id: undefined, name: (a.name.slice(0, 53) + ' copy') }, saved)),
            pick1([icon('failed'), 'Delete agent'], () => remove(a), '.danger')])),
        el('p', { title: a.instructions }, a.role || a.instructions || 'General assistant'),
        el('div.meta', { title: summary }, summary),
        el('div.agent-actions', {}, keyed('edit' + a.id, el('button.quiet', { onclick: () => editAgent(a, saved) }, 'Edit')),
          keyed('use' + a.id, el('button', { onclick: () => useAgent(a) }, 'Use agent', icon('go')))));
    }));
    grid.hidden = !agentProfiles.length;
  };
  const templates = el('div.agent-starters', {}, ...agentTemplates.map(t =>
    el('button', { onclick: () => editAgent(t, saved) }, icon(t.mark), el('span', {}, el('b', {}, t.name), el('span.meta', {}, t.role)), icon('plus'))));
  const main = document.querySelector('main');
  main.className = '';
  main.replaceChildren(el('section.whole', { 'aria-label': 'Custom agents' },
    el('header.bar-top', {}, menuB()),
    el('div.agent-scroll', {}, el('div.agent-body', {},
      el('div.agent-heading', {}, el('h1', {}, 'Custom agents'), el('button.primary', { onclick: () => editAgent({}, saved) }, icon('plus'), 'New agent')),
      el('p.agent-intro', {}, 'Save a specialist for any project. Select it above the message box to start a dedicated thread.'),
      status, grid, el('h2.agent-templates', {}, 'Start from a template'), templates))));
  draw();
  live.push(e => { if (e.type === 'agents' || e.fields?.models) draw(); });
}

// Preserve the user's selected target on reload. A removed profile must never
// silently redirect an unsent task to a different provider.
function projectAgentTarget(id, refreshWelcome) {
  const storage = 'target:p:' + id;
  let selected = view.teamId ? 'team:' + view.teamId : view.agentId ?? sessionStorage.getItem(storage) ?? '';
  const remember = () => selected ? sessionStorage.setItem(storage, selected) : sessionStorage.removeItem(storage);
  remember();
  const select = el('select', { 'aria-label': 'Assign task to', onchange: () => choose(select.value) });
  const summary = el('span.meta');
  const details = el('button.quiet', { onclick: () => showTeam(target.team(), id) }, 'Roles', icon('turn'));
  const newButton = el('button.quiet.icon', { title: 'Create agent', 'aria-label': 'Create agent',
    onclick: () => editAgent({}, a => {
      if (!target.node.isConnected) return;
      if (!agentProfiles.some(x => x.id === a.id)) agentProfiles.push(a);
      choose(a.id);
    }) }, icon('plus'));
  function choose(value) {
    if (select.disabled) return;
    selected = value;
    remember();
    if (view.name === 'project' && view.id === id) {
      view.teamId = selected.startsWith('team:') ? selected.slice(5) : '';
      view.agentId = view.teamId ? '' : selected;
      keepView();
    }
    target.draw();
    refreshWelcome();
  }
  const target = {
    node: el('div.agent-target', {}, icon('agents'), select, newButton, details, summary),
    lock: on => { select.disabled = newButton.disabled = details.disabled = on; },
    agent: () => agentProfiles.find(a => a.id === selected),
    team: () => teamPresets.find(t => 'team:' + t.id === selected),
    chooseTeam: id => choose(id ? 'team:' + id : ''),
    missing: () => !!selected && !target.agent() && !target.team(),
    draw() {
      select.replaceChildren(new Option('Project planner', ''),
        el('optgroup', { label: 'Teams' }, ...teamPresets.map(t => new Option(t.name, 'team:' + t.id))),
        ...(agentProfiles.length ? [el('optgroup', { label: 'Custom agents' }, ...agentProfiles.map(a => new Option(a.name, a.id)))] : []));
      if (target.missing()) select.append(new Option('Unavailable', selected));
      select.value = selected;
      const a = target.agent(), team = target.team();
      details.hidden = !team;
      newButton.hidden = !!team;
      summary.textContent = team ? '3 sessions · May use multiple providers' : a ? agentSummary(a) : target.missing() ? '' : 'Splits the task into threads';
      summary.title = summary.textContent;
      target.onchange?.();
    }
  };
  return target;
}

// Software updates. Only version numbers and preferences cross the app API.
function drawUpdateNotice() {
  const button = document.querySelector('.update-notice');
  const { status, latest } = updateState;
  const label = { available: 'Update to v' + latest, downloading: 'Downloading v' + latest, ready: 'Update ready on exit' }[status];
  button.hidden = !label;
  if (label && label !== button.textContent) button.replaceChildren(icon('update'), label);
}

function updatesPage() {
  const heading = el('h2', { role: 'status' }), summary = el('p');
  const progress = el('progress', { 'aria-label': 'Update download' });
  const error = el('p.bad', { role: 'alert' });
  const check = el('button', { onclick: () => run('updates.check') }, 'Check now');
  const download = el('button.primary', { onclick: () => run('updates.download', { version: updateState.latest }) }, icon('update'), 'Download and install on exit');
  const checks = el('input', { type: 'checkbox', onchange: () => run('updates.settings', { enabled: checks.checked }) });
  const install = el('input', { type: 'checkbox', onchange: () => run('updates.settings', { autoInstall: install.checked }) });
  const info = el('div.update-version');
  const release = webLink(updateState.url, ['Release notes on GitHub']);
  const option = (input, label, hint) => el('label.update-option', {}, input, el('span', {}, el('b', {}, label), el('span.meta', {}, hint)));
  let saving = false;
  async function run(action, body) {
    error.textContent = '';
    if (action === 'updates.settings') saving = true;
    else { check.disabled = true; download.disabled = true; }
    const r = await api(action, body);
    saving = false;
    if (!heading.isConnected) return;
    if (r.error) error.textContent = r.error;
    // Status updates arrive over the live feed, even for background checks.
    if (r.data && action === 'updates.settings') {
      updateState.enabled = r.data.enabled;
      updateState.autoInstall = r.data.autoInstall;
    }
    draw();
  }
  function draw() {
    const s = updateState;
    const labels = { idle: 'Ready to check', checking: 'Checking GitHub…', current: 'Tandem is up to date',
      available: 'Version ' + s.latest + ' is available', downloading: 'Downloading version ' + s.latest,
      ready: 'Update ready to install', error: 'Update unavailable' };
    const mb = value => (value / 1048576).toFixed(1) + ' MB';
    info.textContent = 'Tandem v' + s.current + (s.portable ? ' · Windows x64' : ' · Source checkout');
    if (heading.textContent !== labels[s.status]) heading.textContent = labels[s.status] || 'Software updates';
    const detail = {
      idle: s.enabled ? 'Check for the latest stable release.' : 'Automatic checks are off. You can still check manually.',
      current: 'Last checked ' + new Date(s.checkedAt).toLocaleString(),
      checking: 'Looking for the latest stable release.',
      available: s.portable ? mb(s.size) + ' · Installation waits until you close Tandem.' : 'Update your source checkout or download the Windows app from GitHub.',
      downloading: mb(s.received) + ' of ' + mb(s.size) + ' · Keep Tandem open until the download finishes.',
      ready: 'Close Tandem when your work is finished. Reopen it to use version ' + s.latest + '. The current executable will be kept as a backup.',
      error: s.error
    };
    summary.textContent = detail[s.status] || '';
    progress.hidden = s.status !== 'downloading';
    progress.max = s.size || 1;
    progress.value = s.received || 0;
    checks.checked = s.enabled;
    install.checked = s.autoInstall;
    checks.disabled = saving;
    install.disabled = saving || !s.enabled;
    check.disabled = ['checking', 'downloading', 'ready'].includes(s.status);
    download.hidden = s.status !== 'available' || !s.portable;
    download.disabled = download.hidden;
    release.href = release.title = s.url;
  }
  page('Software updates', info,
    el('div.update-panel', {}, heading, summary, progress, el('div.update-actions', {}, download, check), release),
    option(checks, 'Check for updates automatically', 'Contact GitHub when Tandem opens and every 12 hours while it is running.'),
    updateState.portable && option(install, 'Automatically download and install on exit',
      'Trust future stable Windows releases from brodie10/Tandem. These builds are unsigned. Tandem verifies the SHA-256 digest supplied by GitHub and replaces the executable when you close the app.'),
    error);
  draw();
  live.push(e => { if (e.type === 'updates') draw(); });
}
