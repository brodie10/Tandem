// The dashboard reads the same live feeds as the project and thread panels.
function dashboardPage() {
  const groups = [
    ['running', 'Running', 'running'], ['queued', 'Queued', 'queued'],
    ['attention', 'Needs you', 'warn'], ['finished', 'Finished', 'done'],
  ];
  const groupFor = state => active({ state }) ? state
    : ['review', 'paused', 'failed'].includes(state) ? 'attention' : 'finished';
  const order = ['running', 'attention', 'queued', 'finished'];
  const status = { running: 'Running', queued: 'Queued', review: 'Review files', paused: 'Needs approval',
    failed: 'Failed', stopped: 'Stopped', done: 'Done' };
  const controls = el('div.dash-metrics', { role: 'group', 'aria-label': 'Filter by task status' });
  const subtitle = el('div.dash-subtitle');
  const heading = el('h2');
  const result = el('span.meta', { role: 'status' });
  const project = el('select', { 'aria-label': 'Filter by project', onchange: draw });
  const query = el('input', { type: 'text', placeholder: 'Search tasks or agents', 'aria-label': 'Search tasks, agents or models', oninput: draw });
  const reset = el('button.quiet', { onclick: () => {
    selected = ''; query.value = ''; project.value = ''; draw(); query.focus();
  } }, 'Clear filters');
  const filters = el('div.dash-filters', {}, el('div.dash-count', {}, heading, result), reset, project, el('div.dash-search', {}, icon('find'), query));
  const list = el('div.dash-list', { role: 'group', 'aria-label': 'Project tasks' });
  const visible = new Map(), streaming = new Set();
  let selected = '', projectNames = '';
  const metrics = groups.map(([key, label, mark]) => {
    const count = el('strong', {}, '0');
    const button = el('button.dash-metric', { 'data-kind': key, 'aria-pressed': 'false',
      onclick: () => { selected = selected === key ? '' : key; draw(); } },
      el('span', {}, icon(mark), label), count);
    controls.append(button);
    return { key, label, count, button };
  });
  const header = el('div.dash-head', {},
    el('div.dash-title', {}, el('h1', {}, 'Agent dashboard'), subtitle),
    el('button', { onclick: () => show({ name: 'agents' }) }, 'Manage agents'),
    el('button.primary', { onclick: () => show({ name: 'new' }) }, icon('plus'), 'New project'));
  const main = document.querySelector('main');
  main.className = '';
  main.replaceChildren(el('section.whole', { 'aria-label': 'Agent dashboard' },
    el('header.bar-top', {}, menuB()),
    el('div.dash-scroll', {}, el('div.dash-body', {}, header, controls, filters, list))));

  // Include the coordinator while it is planning, before the first thread exists.
  function tasksFor(p) {
    const tasks = threadsOf(p).map(t => ({
      p, t, key: 't:' + t.id, title: t.title, who: t.agent?.name || names[t.app],
      app: t.app, model: modelName(t.app, t.model), effort: t.effort,
      state: kindOf(t), at: lastAt(t), start: t.startedAt, end: t.finishedAt,
    }));
    if (p.busy) {
      const { app, model, effort } = p.using || {};
      tasks.push({ p, key: 'p:' + p.id, who: 'Coordinator', title: 'Planning the work',
        app, model: modelName(app, model), effort, state: 'running', at: lastAt(p) });
    }
    return tasks;
  }

  function progress({ p, t, state }) {
    if (!t) return p.messages.findLast(m => m.role === 'user')?.text || 'Reading the project context';
    if (state === 'paused') return p.messages.findLast(m => m.tid === t.id && m.paused)?.text || 'Open the thread to approve or stop this task.';
    if (state === 'failed') return t.messages.findLast(m => m.role === 'error')?.text || 'Open the thread for details.';
    if (state === 'running') {
      const m = t.messages.at(-1);
      return m && m.role !== 'user' && plain(m.text.slice(0, 800)) || 'Working on the request';
    }
    return latest(t) || t.reason || 'Open the thread for details.';
  }

  function updateTime(task) {
    const { start, end, at, state, clock } = task;
    if (state === 'running' && start) clock.textContent = lasted(Date.now() - start);
    else if (state === 'queued' || state === 'running' || state === 'paused') clock.textContent = at ? when(at / 1000) : '';
    else clock.textContent = [end >= start && start && lasted(end - start), at && when(at / 1000)].filter(Boolean).join(' · ');
  }

  function row(task) {
    const { t, p, who, app, model, effort, key, state, title } = task;
    const review = state === 'review';
    const open = () => show(t ? { name: 'project', id: p.id, tid: t.id, open: true, review } : { name: 'project', id: p.id });
    const initials = who.trim().split(/\s+/).slice(0, 2).map(s => [...s][0]).join('').toUpperCase();
    const engine = [t?.agent && names[app], model, effort].filter(Boolean).join(' · ');
    const identity = el('span.dash-person', { title: [who, t?.agent?.role, engine].filter(Boolean).join('\n') },
      el('span.dash-avatar', { 'aria-hidden': 'true' }, initials),
      el('span.dash-lines', {}, el('b', {}, who), el('span', {}, engine)));
    task.preview = el('span', {}, progress(task).slice(0, 240));
    task.clock = el('span.dash-time', { title: task.at ? new Date(task.at).toLocaleString() : '' });
    updateTime(task);
    visible.set(key, task);
    return keyed(key, el('button.dash-row.' + app, { onclick: open, 'data-kind': state },
      identity, el('span.dash-lines', {},
        el('span.dash-project', {}, projectIcon(p.id), el('span', {}, p.name)),
        el('b', { title }, title), task.preview),
      el('span.dash-end', {}, el('span.dash-status', {}, icon(state), status[state]), task.clock), icon('go')));
  }

  function empty(projects) {
    const ready = Object.values(engines).some(e => e.status === 'ready');
    const checking = Object.values(engines).some(e => e.status === 'starting');
    const route = !ready && !checking ? 'setup' : projects.length ? 'projects' : 'new';
    return el('div.dash-empty', {}, icon('thread'), el('h2', {}, 'No tasks yet'),
      el('p', {}, route === 'setup' ? 'Connect Claude Code or Codex to start your first task.'
        : 'Send a request in a project. You can choose a custom agent or let Tandem assign the work.'),
      el('button', { onclick: () => show({ name: route }) }, { setup: 'Open setup', projects: 'Open projects', new: 'Create your first project' }[route], icon('go')));
  }

  function draw() {
    const projects = Object.values(feeds).filter(p => Array.isArray(p.threadIds)).sort((a, b) => a.name.localeCompare(b.name));
    const signature = JSON.stringify(projects.map(p => [p.id, p.name]));
    if (signature !== projectNames) {
      projectNames = signature;
      const previous = project.value;
      project.replaceChildren(new Option('All projects', ''), ...projects.map(p => new Option(p.name, p.id)));
      project.value = projects.some(p => p.id === previous) ? previous : '';
    }
    subtitle.textContent = plural(projects.length, 'project') + ' · ' + plural(agentProfiles.length, 'custom agent');
    const term = query.value.trim().toLowerCase();
    const tasks = projects.flatMap(tasksFor);
    const matches = tasks.filter(({ p, t, title, who, app, model }) =>
      (!project.value || project.value === p.id) && (!term ||
        [p.name, title, who, t?.agent?.role, names[app], model].some(s => s?.toLowerCase().includes(term))));
    for (const { key, count, button } of metrics) {
      count.textContent = matches.filter(item => groupFor(item.state) === key).length;
      button.setAttribute('aria-pressed', selected === key);
    }
    const shown = matches.filter(item => !selected || groupFor(item.state) === selected);
    shown.sort((a, b) => order.indexOf(groupFor(a.state)) - order.indexOf(groupFor(b.state)) || b.at - a.at);
    heading.textContent = metrics.find(m => m.key === selected)?.label || 'All tasks';
    const countText = shown.length === tasks.length ? plural(tasks.length, 'task') : shown.length + ' of ' + tasks.length;
    if (result.textContent !== countText) result.textContent = countText;
    reset.hidden = !selected && !term && !project.value;
    controls.hidden = filters.hidden = !tasks.length;
    project.hidden = projects.length < 2;
    visible.clear();
    streaming.clear();
    if (!tasks.length) redraw(list, empty(projects));
    else if (!shown.length) redraw(list, el('div.dash-empty', {}, icon('find'), el('h2', {}, 'No matching tasks'),
      el('button', { onclick: () => reset.click() }, 'Show all tasks')));
    else redraw(list, ...shown.map(row));
  }

  // Coalesce streamed tokens into at most one preview update per second.
  draw();
  live.push(e => {
    if (e.type === 'delta') {
      if (visible.has(e.key)) streaming.add(e.key);
    } else if (e.type === 'second') {
      for (const task of visible.values()) {
        if (task.state === 'running' && task.start) updateTime(task);
        if (streaming.has(task.key)) task.preview.textContent = progress(task).slice(0, 240);
      }
      streaming.clear();
    } else if (['feed', 'gone', 'agents'].includes(e.type) ||
      (e.key?.startsWith('engine:') && (e.fields?.status || e.fields?.models)) ||
      ((e.key?.startsWith('p:') || e.key?.startsWith('t:')) && ['patch', 'msg'].includes(e.type))) draw();
  });
}
