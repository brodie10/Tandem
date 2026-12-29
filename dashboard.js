// Group only threads that belong to the same project. A filtered-out sibling
// stays visible on the map when it is a real dependency of the selected run.
function dashboardGroups(tasks, presets) {
  const projects = new Map(), result = [];
  for (const task of tasks) {
    if (!projects.has(task.p.id)) projects.set(task.p.id, []);
    projects.get(task.p.id).push(task);
  }
  for (const items of projects.values()) {
    const linked = new Set();
    function add(workers, review = null) {
      const members = review ? [...workers, review] : workers;
      const first = members[0];
      const team = presets.find(p => p.id === first.t?.teamId);
      const label = team?.name || (review ? 'Peer review' : workers.length === 1 ? first.title : 'Project tasks');
      const at = Math.max(...members.map(m => m.at));
      result.push({ p: first.p, workers, review, members, label, at, key: (review || first).key });
      for (const task of members) linked.add(task);
    }
    // Review inputs are explicit. No edges between unrelated agents.
    const byId = new Map(items.filter(x => x.t).map(x => [x.t.id, x]));
    for (const reviewer of items.filter(x => x.t?.isReview)) {
      const workers = (reviewer.t.dependsOn || []).map(id => byId.get(id)).filter(x => x && !x.t.isReview);
      if (workers.length) add(workers, reviewer);
    }
    const runs = new Map(), independent = [];
    for (const task of items) {
      if (linked.has(task)) continue;
      if (task.t?.runId) {
        if (!runs.has(task.t.runId)) runs.set(task.t.runId, []);
        runs.get(task.t.runId).push(task);
      } else independent.push(task);
    }
    for (const run of runs.values()) add(run);
    // A small map keeps the independent lanes legible at phone widths.
    for (let i = independent.length; i > 0; i -= 2) add(independent.slice(Math.max(0, i - 2), i));
  }
  return result;
}

// The normal dashboard uses the live feeds. The optional demo supplies a
// separate set of example feeds and callbacks, without any project API calls.
function dashboardPage(options = {}) {
  const demo = !!options.demo;
  const groups = [
    ['running', 'Running', 'running'], ['queued', 'Queued', 'queued'],
    ['attention', 'Needs you', 'warn'], ['finished', 'Finished', 'done'],
  ];
  const groupFor = state => active({ state }) ? state
    : ['review', 'paused', 'failed', 'stale'].includes(state) ? 'attention' : 'finished';
  const order = ['running', 'attention', 'queued', 'finished'];
  const status = { running: 'Running', queued: 'Queued', review: 'Review files', paused: 'Needs approval',
    failed: 'Failed', stopped: 'Stopped', done: 'Done', stale: 'Outdated' };
  const controls = el('div.dash-metrics', { role: 'group', 'aria-label': 'Filter by task status' });
  const subtitle = el('div.dash-subtitle');
  const heading = el('h2');
  const result = el('span.meta', { role: 'status' });
  const project = el('select', { 'aria-label': 'Filter by project', onchange: filter });
  const query = el('input', { type: 'text', placeholder: 'Search tasks or agents', 'aria-label': 'Search tasks, agents or models', oninput: filter });
  const reset = el('button.quiet', { onclick: () => {
    selected = ''; query.value = ''; project.value = ''; filter(); query.focus();
  } }, 'Clear filters');
  const filters = el('div.dash-filters', {}, el('div.dash-count', {}, heading, result), reset, project, el('div.dash-search', {}, icon('find'), query));
  const list = el('div.dash-list', { role: 'group', 'aria-label': 'Project tasks' });
  const visible = new Map(), streaming = new Set();
  let selected = '', projectNames = '', focusKey = !demo && view.tid ? 't:' + view.tid : '';
  let focused = null, current = null, inspectProject = false, mapOptions = [], runSignature = '', runKey = '';
  const metrics = groups.map(([key, label, mark]) => {
    const count = el('strong', {}, '0');
    const button = el('button.dash-metric', { 'data-kind': key, 'aria-pressed': 'false',
      onclick: () => { selected = selected === key ? '' : key; filter(); } },
      el('span', {}, icon(mark), label), count);
    controls.append(button);
    return { key, label, count, button };
  });
  const header = el('div.dash-head', {},
    el('div.dash-title', {}, el('h1', {}, 'Agent dashboard'), subtitle),
    !demo && el('button', { onclick: () => show({ name: 'teams' }) }, icon('agents'), 'Teams'),
    !demo && el('button.primary', { onclick: () => show({ name: 'new' }) }, icon('plus'), 'New project'));
  const banner = demo && el('div.dash-demo', {},
    el('span', {}, icon('play'), el('b', {}, 'Interactive demo'), 'Sample data only'),
    el('button', { onclick: () => options.onReset() }, 'Replay'),
    el('button.primary', { onclick: () => options.exit() }, 'Exit demo'));
  const scope = el('select', { 'aria-label': 'Choose a project or team run', onchange: () => {
    const pick = mapOptions.find(run => run.key === scope.value);
    if (pick) selectTask(pick.members[0].key, pick.key);
  } });
  const badge = el('span.dash-live', {}, 'Live');
  const stage = el('div.dash-stage', { role: 'group', 'aria-label': 'Select a node to inspect it' });
  const inspector = el('div.dash-inspector');
  const summary = el('p'), detailTime = el('span.dash-time');
  const map = el('div.dash-map', {},
    el('div.dash-map-head', {}, el('h2', {}, 'Agent map'), badge, scope),
    stage, inspector);
  const main = document.querySelector('main');
  main.className = '';
  main.replaceChildren(el('section.whole', { 'aria-label': 'Agent dashboard' },
    el('header.bar-top', {}, menuB()),
    el('div.dash-scroll', {}, el('div.dash-body', {}, banner, header, controls, map, filters, list))));

  function tasksFor(p, data) {
    const tasks = p.threadIds.map(id => data['t:' + id]).filter(Boolean).map(t => ({
      p, t, key: 't:' + t.id, title: t.title, who: t.agent?.name || names[t.app] || 'Agent',
      app: t.app, model: demo ? t.model : modelName(t.app, t.model), effort: t.effort,
      state: t.stale && t.state === 'done' ? 'stale' : kindOf(t), at: lastAt(t), start: t.startedAt, end: t.finishedAt,
    }));
    if (p.busy) {
      const { app, model, effort } = p.using || {};
      tasks.push({ p, key: 'p:' + p.id, who: 'Coordinator', title: 'Planning the work',
        app, model: demo ? model : modelName(app, model), effort, state: 'running', at: lastAt(p) });
    }
    return tasks;
  }

  function openTask({ p, t, state }) {
    if (demo) return options.openTask(p, t);
    show(t ? { name: 'project', id: p.id, tid: t.id, open: true, review: state === 'review' } : { name: 'project', id: p.id });
  }

  function filter() { runKey = focusKey = ''; inspectProject = false; draw(); }
  function selectTask(key, run = '') { runKey = run; focusKey = key; inspectProject = false; draw(); }
  function progress({ p, t, state }) {
    if (!t) return p.messages.findLast(m => m.role === 'user')?.text || 'Reading the project context';
    if (state === 'paused') return p.messages.findLast(m => m.tid === t.id && m.paused)?.text || 'Open the thread to approve or stop this task.';
    if (state === 'stale') return 'The source changed after this review. Review the latest changes before applying them.';
    if (state === 'failed') return t.messages.findLast(m => m.role === 'error')?.text || 'Open the thread for details.';
    if (state === 'queued' && t.waitingFor?.length) {
      const data = demo ? options.feeds : feeds;
      const pending = t.waitingFor.map(id => data['t:' + id]?.agent?.name).filter(Boolean);
      return 'Waiting for ' + (pending.join(' and ') || plural(t.waitingFor.length, 'task')) + ' to finish.';
    }
    if (state === 'running') {
      const m = t.messages.at(-1);
      return m && m.role !== 'user' && plain((m.text || '').slice(0, 800)) || 'Working on the request';
    }
    return latest(t) || t.reason || 'Open the thread for details.';
  }

  function updateTime({ start, end, at, state }, clock) {
    if (state === 'running' && start) clock.textContent = lasted(Date.now() - start);
    else if (state === 'queued' || state === 'running' || state === 'paused') clock.textContent = at ? when(at / 1000) : '';
    else clock.textContent = [end >= start && start && lasted(end - start), at && when(at / 1000)].filter(Boolean).join(' · ');
  }
  const avatar = who => el('span.dash-avatar', { 'aria-hidden': 'true' },
    who.trim().split(/\s+/).slice(0, 2).map(s => [...s][0]).join('').toUpperCase());
  const engineName = ({ t, app, model, effort }) => [t?.agent && names[app] !== model && names[app], model, effort].filter(Boolean).join(' · ');
  const chipFor = state => el('span.dash-status', {}, icon(state === 'stale' ? 'warn' : state), status[state]);

  function row(task) {
    const { t, p, who, app, key, state, title } = task;
    const engine = engineName(task);
    const identity = el('span.dash-person', { title: [who, t?.agent?.role, engine].filter(Boolean).join('\n') },
      avatar(who), el('span.dash-lines', {}, el('b', {}, who), el('span', {}, engine)));
    task.preview = el('span', {}, progress(task).slice(0, 240));
    task.clock = el('span.dash-time', { title: task.at ? new Date(task.at).toLocaleString() : '' });
    updateTime(task, task.clock);
    visible.set(key, task);
    return el('div.dash-entry', { 'data-selected': key === focused?.key && !inspectProject },
      keyed(key, el('button.dash-row.' + app, { onclick: () => openTask(task), 'data-kind': state },
        identity, el('span.dash-lines', {},
          el('span.dash-project', {}, projectIcon(p.id), el('span', {}, p.name)),
          el('b', { title }, title), task.preview),
        el('span.dash-end', {}, chipFor(state), task.clock))),
      keyed('focus-' + key, el('button.quiet.icon', { title: 'Locate on map', 'aria-label': 'Locate ' + title + ' on map',
        onclick: () => {
          selectTask(key);
          stage.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
          map.scrollIntoView({ block: 'nearest' });
        } }, icon('dashboard'))));
  }

  // The connector spans a whole gap in the grid. A lane's end is its
  // midpoint. CSS transposes the same SVG on narrow screens.
  function connector(workers, review) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'dash-connector');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    workers.forEach((task, index) => {
      const y = (index + .5) * 100 / workers.length;
      const [start, end] = review ? [y, 50] : [50, y];
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', 'M0 ' + start + ' C53 ' + start + ' 47 ' + end + ' 100 ' + end);
      path.setAttribute('vector-effect', 'non-scaling-stroke');
      if ((review || task).state === 'running') path.setAttribute('class', 'flowing');
      else if (task.state === 'done' || task.state === 'review') path.setAttribute('class', 'passed');
      svg.append(path);
    });
    return svg;
  }

  function vertex(task) {
    const { app, key, title, who, state } = task;
    return keyed('node-' + key, el('button.dash-vertex.' + app, {
      'data-kind': state, 'aria-pressed': !inspectProject && focused.key === key,
      title: [who, title, engineName(task)].filter(Boolean).join('\n'),
      onclick: () => selectTask(key, current.key)
    }, el('span.dash-person', {}, avatar(who), el('span.dash-lines', {},
      el('b', {}, who), el('span', {}, engineName(task) || title))), chipFor(state)));
  }

  function inspect() {
    const { p, t, title, key, who } = focused;
    const viewing = inspectProject;
    const details = el('div.dash-detail', {},
      el('div.dash-caption', {}, el('b', {}, viewing ? p.name : title), detailTime),
      summary,
      !viewing && t?.reviewScope && el('span.meta', {}, t.reviewScope));
    const actions = el('div.dash-actions');
    if (viewing) {
      detailTime.textContent = '';
      summary.textContent = current.label + ' · ' + plural(current.members.length, 'task');
      actions.append(el('button', { onclick: () => openTask({ p }) }, demo ? 'View brief' : 'Open project', icon('go')));
    } else {
      updateTime(focused, detailTime);
      summary.textContent = progress(focused).slice(0, 440);
      if (t?.reviewId && current.review) {
        actions.append(keyed('review', el('button', { onclick: () => selectTask(current.review.key, current.key) }, 'View reviewer')));
      } else if (!demo && t && t.state === 'done' && !t.isReview && !t.reviewId && !t.teamId) {
        actions.append(keyed('review', el('button', { onclick: () => requestPeerReview(p.id, t.id) }, 'Peer review')));
      }
      const action = demo ? 'View details' : !t ? 'Open project' : focused.state === 'review' ? 'Review changes' : 'Open thread';
      actions.append(keyed('open-' + key, el('button.primary', { onclick: () => openTask(focused),
        'aria-label': action + ' for ' + who }, action, icon('go'))));
    }
    redraw(inspector, details, actions);
  }

  function drawMap(tasks, shown) {
    map.hidden = !shown.length;
    if (map.hidden) { focused = current = null; return; }
    const byKey = new Map(shown.map((m, i) => [m.key, i]));
    mapOptions = dashboardGroups(tasks, teamPresets).map(run => ({
      ...run, rank: Math.min(...run.members.map(m => byKey.get(m.key) ?? Infinity))
    })).filter(run => run.rank < Infinity).sort((a, b) => a.rank - b.rank);
    const candidates = mapOptions.filter(run => run.members.some(m => m.key === focusKey));
    const wanted = candidates.find(run => run.key === runKey) ||
      candidates.find(run => run.review && run.workers.some(m => m.key === focusKey && m.t?.reviewId === run.review.t.id)) || candidates[0];
    if (inspectProject && current && wanted?.key !== current.key) inspectProject = false;
    current = wanted || mapOptions[0];
    focused = current.members.find(m => m.key === focusKey) || shown[current.rank];
    const { p, workers, members, review } = current;
    const labels = mapOptions.map(run => [run.key, [run.p.name, run.label,
      run.at && when(run.at / 1000)].filter(Boolean).join(' · ')]);
    const signature = JSON.stringify(labels);
    if (runSignature !== signature) {
      scope.replaceChildren(...labels.map(([key, label], i) => new Option((labels.length > 1 ? (i + 1) + '. ' : '') + label, key)));
      runSignature = signature;
    }
    scope.value = current.key;
    scope.title = scope.selectedOptions[0]?.text || '';
    scope.disabled = mapOptions.length === 1;
    badge.hidden = !members.some(m => m.state === 'running');
    const origin = keyed('origin', el('button.dash-vertex.dash-origin', {
      title: p.name, 'aria-pressed': inspectProject,
      onclick: () => { inspectProject = true; focusKey = focused.key; runKey = current.key; draw(); }
    }, el('span.dash-person', {}, projectIcon(p.id), el('span.dash-lines', {},
      el('span', {}, 'Project'), el('b', {}, p.name)))));
    stage.classList.toggle('review-flow', !!review);
    const stack = el('div.dash-lanes', {}, ...workers.map(vertex));
    stack.style.setProperty('--lanes', String(workers.length));
    redraw(stage, origin, connector(workers), stack, ...(review ? [connector(workers, review), vertex(review)] : []));
    inspect();
  }

  function empty(projects) {
    if (demo) return el('div.dash-empty', {}, icon('thread'), el('h2', {}, 'Preparing the sample project'));
    const ready = Object.values(engines).some(e => e.status === 'ready');
    const checking = Object.values(engines).some(e => e.status === 'starting');
    const route = !ready && !checking ? 'setup' : projects.length ? 'projects' : 'teams';
    return el('div.dash-empty', {},
      el('div.dash-glyphs', { 'aria-hidden': 'true' }, icon('project'), icon('agents'), icon('did')),
      el('h2', {}, 'See your team at work'),
      el('p', {}, 'Follow a task from assignment to peer review. Try the interactive demo without connecting an account or using any credits.'),
      el('div.dash-actions', {},
        el('button.primary', { onclick: () => show({ name: 'demo', back: 'dashboard' }) }, icon('play'), 'Try the demo'),
        el('button', { onclick: () => show({ name: route }) }, { setup: 'Connect a provider', projects: 'Open projects', teams: 'Choose a team' }[route])));
  }

  function draw() {
    const data = demo ? options.feeds : feeds;
    const projects = Object.values(data).filter(p => Array.isArray(p.threadIds)).sort((a, b) => a.name.localeCompare(b.name));
    const signature = JSON.stringify(projects.map(p => [p.id, p.name]));
    if (signature !== projectNames) {
      const previous = !projectNames && !demo ? view.id : project.value;
      projectNames = signature;
      project.replaceChildren(new Option('All projects', ''), ...projects.map(p => new Option(p.name, p.id)));
      project.value = projects.length > 1 && projects.some(p => p.id === previous) ? previous : '';
    }
    subtitle.textContent = demo ? 'Follow the sample task from assignment to review.'
      : plural(projects.length, 'project') + ' · ' + plural(agentProfiles.length, 'custom agent');
    const term = query.value.trim().toLowerCase();
    const tasks = projects.flatMap(p => tasksFor(p, data));
    const matches = tasks.filter(({ p, t, title, who, app, model }) =>
      (!project.value || project.value === p.id) && (!term ||
        [p.name, title, who, t?.agent?.role, names[app], model, teamPresets.find(team => team.id === t?.teamId)?.name]
          .some(s => s?.toLowerCase().includes(term))));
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
    drawMap(tasks, shown);
    if (!tasks.length) redraw(list, empty(projects));
    else if (!shown.length) redraw(list, el('div.dash-empty', {}, icon('find'), el('h2', {}, 'No matching tasks'),
      el('button', { onclick: () => reset.click() }, 'Show all tasks')));
    else redraw(list, ...shown.map(row));
  }

  // Coalesce streamed tokens into at most one preview update per second.
  draw();
  live.push(e => {
    if (e.type === 'delta') {
      if (visible.has(e.key) || focused?.key === e.key) streaming.add(e.key);
    } else if (e.type === 'second') {
      for (const task of visible.values()) {
        if (task.state === 'running' && task.start) updateTime(task, task.clock);
        if (streaming.has(task.key)) task.preview.textContent = progress(task).slice(0, 240);
      }
      if (focused && !inspectProject) {
        if (focused.state === 'running' && focused.start) updateTime(focused, detailTime);
        if (streaming.has(focused.key)) summary.textContent = progress(focused).slice(0, 440);
      }
      streaming.clear();
    } else if (['feed', 'gone', 'agents', 'redraw'].includes(e.type) ||
      (e.key?.startsWith('engine:') && (e.fields?.status || e.fields?.models)) ||
      ((e.key?.startsWith('p:') || e.key?.startsWith('t:')) && ['patch', 'msg'].includes(e.type))) draw();
  });
}
