// A self-contained example. Nothing enters app.feeds, project storage or the AI queue.
function createDemo(team, startAt) {
  const brief = 'Keep the search text when someone clears filters in our trail guide. Check it before I apply the change.';
  const project = { id: 'sample', name: 'Trail guide', threadIds: ['developer', 'tests', 'review'],
    messages: [{ role: 'user', text: brief, at: startAt }], busy: false };
  const data = { 'p:sample': project };
  const roles = [...team.members, team.reviewer];
  const tasks = ['Keep search text when clearing filters', 'Check reset behavior', 'Review the proposed change'];
  const threads = roles.map((agent, i) => {
    const id = project.threadIds[i], review = i === 2;
    const t = { id, title: tasks[i], agent, app: i ? 'claude' : 'codex', model: i ? 'Claude' : 'Codex',
      runId: 'demo-run', teamId: team.id, state: review ? 'queued' : 'running', busy: true,
      startedAt: review ? null : startAt, messages: [{ role: 'user', text: brief, at: startAt }],
      isReview: review, dependsOn: review ? project.threadIds.slice(0, 2) : [], reviewId: review ? null : 'review',
      waitingFor: review ? project.threadIds.slice(0, 2) : [], changes: null, applied: [] };
    data['t:' + id] = t;
    return t;
  });
  const [dev, tests, review] = threads;
  const activity = [
    [0, dev, 'Reading the filter reset handler.'],
    [0, tests, 'Listing the cases a reset must preserve.'],
    [2, dev, 'Found the cause. Reset clears the query along with the filters.'],
    [3, tests, 'Check a typed search, an empty search and an already clear filter list.'],
    [5, dev, 'Removed the line that clears the text. The filter list still resets and the results refresh.', 'done'],
    [7, tests, 'Search for “River”, set difficulty to Easy, then clear filters. “River” should remain visible and results should include every difficulty. Repeat with a blank search and a second reset.', 'done'],
    [7, review, 'Comparing the edit with the request and the independent test plan.', 'running'],
    [10, review, 'The change keeps the query and still clears difficulty. Before applying it, confirm that the results refresh and keyboard focus stays on the reset button. These checks have not been run.', 'done']
  ];
  let cursor = 0;
  function advance(now) {
    const changes = new Set();
    while (cursor < activity.length && startAt + activity[cursor][0] * 1000 <= now) {
      const [seconds, t, text, state] = activity[cursor++], at = startAt + seconds * 1000;
      if (state === 'running') { t.state = state; t.startedAt = at; }
      if (state === 'done') {
        t.state = state;
        t.busy = false;
        t.finishedAt = at;
        if (t === dev) t.changes = { state: 'pending', files: [{ path: 'filters.js', kind: 'changed' }] };
        if (t !== review) { review.waitingFor = review.waitingFor.filter(id => id !== t.id); changes.add(review.id); }
      }
      t.messages.push({ role: state === 'done' ? 'assistant' : 'note', text, at });
      changes.add(t.id);
    }
    return [...changes];
  }
  advance(startAt);
  return { data, advance };
}

function demoPage() {
  const sample = createDemo(teamPresets.find(t => t.id === 'build'), Date.now());
  const exit = () => show({ name: ['teams', 'dashboard', 'setup'].includes(view.back) ? view.back : 'setup' });
  const reset = () => show({ name: 'demo', back: view.back });
  const openTask = (p, t) => {
    const body = el('div.profile-body.demo-body');
    function draw() {
      const messages = t?.messages || p.messages;
      body.replaceChildren(el('p.meta', {}, 'Interactive demo · Sample output only'),
        ...messages.map(m => el('div.demo-step', {}, el('b', {}, m.role === 'user' ? 'Task' : m.role === 'assistant' ? 'Result' : 'Progress'), el('p', {}, m.text))));
      if (t?.changes) body.append(el('div.demo-diff', {}, el('b', {}, 'filters.js'),
        el('code', {}, '  function clearFilters() {'), el('code.removed', {}, '−   search.value = "";'),
        el('code', {}, '    filters.clear();'), el('code', {}, '    refreshResults();'), el('code', {}, '  }')));
    }
    draw();
    const d = teamDialog(t?.agent?.name || p.name, body, el('footer', {}, el('span.status', {}, 'No files or accounts are used.'),
      el('button.primary', { onclick: () => d.close() }, 'Back to demo')));
    const listener = e => { if (e.type === 'patch' && e.key === 't:' + t?.id) draw(); };
    live.push(listener);
    d.addEventListener('close', () => { live = live.filter(f => f !== listener); }, { once: true });
  };
  dashboardPage({ demo: true, feeds: sample.data, openTask, onReset: reset, exit });
  // Reuse the window clock. Navigating elsewhere clears this subscription.
  live.push(e => {
    if (e.type !== 'second') return;
    for (const id of sample.advance(Date.now())) {
      const key = 't:' + id;
      live.forEach(f => f({ type: 'patch', key, fields: sample.data[key] }));
    }
  });
}
