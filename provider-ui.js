// Chats, history, model choices and unsent drafts belong to the provider, not
// to a column. Rearranging two conversations never sends or copies a message.
function chatPair(saved, ready) {
  const pair = Array.isArray(saved) ? saved : [];
  return [...new Set([...pair, ...ready, ...providerIds].filter(id => providerIds.includes(id)))].slice(0, 2);
}
function switchChat(pair, index, id) {
  if (!providerIds.includes(id)) return pair;
  const next = pair.slice();
  if (next[1 - index] === id) next[1 - index] = pair[index];
  next[index] = id;
  return next;
}

function chatsPage() {
  const saved = sessionStorage.getItem('chat-pair')?.split(',');
  const ready = readyProviders();
  const pair = providerIds.includes(view.provider)
    ? chatPair([view.provider, ...(saved || []).filter(id => ready.includes(id))], ready)
    : chatPair(saved, ready);
  if (view.provider) {
    sessionStorage.setItem('chat-pair', pair.join(','));
    delete view.provider;
  }
  const main = document.querySelector('main'), node = el('div.duo');
  const tabs = el('div.panes', { role: 'group', 'aria-label': 'Show chat' });
  const set = i => {
    node.dataset.pane = i;
    [...tabs.children].forEach((b, j) => b.setAttribute('aria-pressed', i === j));
    view.pane = i;
    keepView();
  };
  const change = (i, id) => {
    sessionStorage.setItem('chat-pair', switchChat(pair, i, id).join(','));
    show({ name: 'chats', pane: i });
    document.querySelectorAll('.chat-provider')[i]?.focus();
  };
  tabs.append(...pair.map((id, i) => el('button', { onclick: () => set(i) }, names[id])));
  main.className = '';
  node.append(tabs, ...pair.map((id, i) => sidePanel(id, i, next => change(i, next))));
  main.replaceChildren(node);
  set(view.pane === 1 ? 1 : 0);
}

function sidePanel(side, index, change) {
  const busy = () => feeds[side].busy, stop = () => api('chat.stop', { side }), work = workingLine(side);
  const label = names[side], storage = 'chat-model:' + side;
  const select = el('select.chat-provider', { 'aria-label': index ? 'Right chat provider' : 'Left chat provider',
    onchange: () => change(select.value) });
  const connect = () => show({ name: 'setup' });
  const drawProviders = () => {
    select.replaceChildren(...providerIds.map(id => new Option(names[id] +
      (engines[id].status === 'ready' ? '' : engines[id].status === 'starting' ? ' · Checking' : ' · Set up'), id)));
    select.value = side;
  };
  drawProviders();
  const empty = () => {
    const e = engines[side];
    if (e.status === 'unavailable') return el('div.empty.chat-connect', {},
      el('b', {}, 'Connect ' + label), el('p', {}, e.notice || 'Open Setup to connect this provider.'),
      el('button', { onclick: connect }, icon('gear'), 'Open setup'));
    if (e.status === 'starting') return ['Checking ' + label, 'Checking your connection…'];
    return ['Chat with ' + label, 'Choose a provider on each side to compare answers. Each chat has its own history.'];
  };
  const l = log(side, label + ' conversation', empty, null, null, { side }, [work.node]);
  const p = picker([side], { label: label + ' model', onchange: () => {
    sessionStorage.setItem(storage, JSON.stringify(p.value()));
    c.draw();
  } });
  const c = composer({ key: side, who: label, placeholder: 'Message ' + label, apps: [side], pick: p, busy, stop,
    sees: () => modelSees(p.value()), can: () => engines[side].status === 'unavailable' ? 'Connect in Setup' : modelWait(p.value()),
    send: b => api('chat.send', { side, ...b, ...p.value() }) });
  const clear = el('button.quiet.push', { 'aria-label': 'New ' + label + ' chat',
    onclick: async () => { await api('chat.new', { side }); c.box.focus(); } }, icon('plus'), 'New chat');
  const node = el('section.' + side, { 'aria-label': label }, el('header.bar-top', {}, menuB(),
    el('div.name', {}, el('span.chat-dot', { 'aria-hidden': 'true' }), select), clear), l.node, c.node);
  escStops(node, busy, stop);
  requestAnimationFrame(() => { if (node.isConnected) l.draw(); });
  let choice;
  try { choice = JSON.parse(sessionStorage.getItem(storage)); } catch { /* no saved selection */ }
  p.draw(choice?.app === side ? choice : null);
  c.draw();
  live.push(e => {
    if (e.key === side || e.type === 'focus') { l.on(e); if (e.key) c.draw(); }
    if (e.key === side || e.type === 'second') work.draw();
    if (e.key?.startsWith('engine:') && e.fields?.status) drawProviders();
    if (e.key === 'engine:' + side) {
      if (e.fields?.models) p.draw();
      if (e.fields?.status || e.fields?.notice) l.draw();
      c.draw();
    }
  });
  return node;
}

function modelWait(value) {
  if (value.app && engines[value.app]?.status === 'ready' && value.model &&
      !engines[value.app].models.some(m => m.id === value.model)) return 'Choose an available model.';
  return engineWait(value.app);
}

function billingNotice(ids) {
  const ready = ids.filter(id => engines[id]?.status === 'ready' && engines[id].keyWarning);
  const byKey = id => apiProviders.includes(id) && engines[id].auth !== 'account';
  const paid = ready.filter(byKey).map(id => names[id]);
  const warnings = ready.filter(id => !byKey(id)).map(id => engines[id].keyWarning);
  if (paid.length) warnings.push('API usage may be billed separately for ' + paid.join(', ') + '.');
  return warnings.join('\n');
}
