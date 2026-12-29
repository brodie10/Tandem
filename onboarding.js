// The two CLI tools manage their own sign-in. Cloud keys go to Tandem's local
// server only when the user connects. They never become part of a project draft.
function onboardingPage() {
  const providers = [
    { id: 'claude', name: 'Claude Code', maker: 'Anthropic', account: 'Claude',
      url: 'https://code.claude.com/docs/en/setup#install-on-native-windows', command: 'claude auth login' },
    { id: 'codex', name: 'Codex CLI', maker: 'OpenAI', account: 'ChatGPT',
      url: 'https://learn.chatgpt.com/docs/codex/cli', command: 'codex login' },
  ];
  const cloud = [
    { id: 'gemini', name: 'Google Gemini', url: 'https://aistudio.google.com/apikey' },
    { id: 'grok', name: 'xAI Grok', url: 'https://console.x.ai/team/default/api-keys' },
    { id: 'deepseek', name: 'DeepSeek', url: 'https://platform.deepseek.com/api_keys' },
  ].filter(p => engines[p.id]);
  const returning = Object.keys(feeds).some(k => k.startsWith('p:'));
  const main = document.querySelector('main');
  const go = name => () => show({ name });
  const intro = el('p');
  const summary = el('p.onb-summary', { role: 'status', 'aria-atomic': 'true' });
  const check = el('button.onb-check', { onclick: recheck, title: 'Check Claude Code and Codex CLI again' }, 'Check again');
  const teams = el('button', { onclick: go('teams') }, icon('agents'), 'Explore teams');
  const start = el('button.primary', { onclick: go('new') }, returning ? 'New project' : 'Create first project', icon('go'));
  let checking = false, checked = false, failed = false;

  async function recheck() {
    if (checking || check.disabled) return;
    checking = true;
    failed = false;
    draw();
    try {
      const result = await api('setup.check');
      failed = !!result.error;
    } catch { failed = true; }
    checking = false;
    checked = true;
    if (summary.isConnected) {
      draw();
      if (document.activeElement === document.body) (start.hidden ? check : start).focus();
    }
  }

  function signIn(p) {
    const code = el('code', { tabIndex: 0 }, p.command);
    const notice = el('span.onb-copy-status', { role: 'status' });
    const label = el('span', {}, 'Copy');
    let timer;
    const copy = el('button.quiet', {
      'aria-label': 'Copy ' + p.name + ' sign-in command',
      onclick: async () => {
        clearTimeout(timer);
        try {
          await navigator.clipboard.writeText(p.command);
          label.textContent = 'Copied';
          notice.textContent = 'Command copied. Paste it in Command Prompt.';
          notice.className = 'onb-copy-status sr';
        } catch {
          code.focus();
          window.getSelection()?.selectAllChildren(code);
          notice.className = 'onb-copy-status';
          notice.textContent = 'Select the command and press Ctrl+C to copy.';
        }
        timer = setTimeout(() => { label.textContent = 'Copy'; notice.textContent = ''; }, 4000);
      }
    }, icon('copy'), label);
    return el('div.onb-login', {},
      el('p', {}, 'Open Start, type ', el('code', {}, 'cmd'), ' and press Enter. Run this command to sign in with your ' + p.account + ' account.'),
      el('div.onb-command', {}, code, copy), notice);
  }

  function providerCard(p) {
    const heading = 'onb-' + p.id;
    const badge = el('span.onb-badge');
    const info = el('div.onb-info');
    const warning = el('p.onb-warning', {}, icon('warn'), 'An API key is configured. Usage may be billed separately.');
    const node = el('article.onb-card.' + p.id, { 'aria-labelledby': heading },
      el('div.onb-label', {}, el('div', {}, el('span.onb-maker', {}, p.maker), el('h2', { id: heading }, p.name)), badge),
      info, warning);
    let previous;
    function update() {
      const e = engines[p.id];
      const state = e.status === 'ready' ? 'ready' : e.status === 'starting' ? 'checking'
        : e.need === 'install' ? 'install' : e.need === 'login' ? 'login' : 'error';
      warning.hidden = !e.keyWarning;
      const signature = state + '/' + (e.models?.length || 0);
      if (signature === previous) return state;
      previous = signature;
      node.dataset.state = state;
      const badgeText = { ready: 'Connected', checking: 'Checking', install: 'Install needed', login: 'Sign in', error: 'Check setup' };
      badge.replaceChildren(...(state === 'ready' ? [icon('done')] : []), badgeText[state]);
      const guide = webLink(p.url, [state === 'install' ? 'Windows installation guide' : 'Official setup guide', icon('go')]);
      guide.setAttribute('aria-label', p.name + ' Windows setup guide, opens in your browser');
      if (state === 'ready') {
        const n = e.models?.length || 0;
        info.replaceChildren(el('p', {}, n ? plural(n, 'model') + ' available for your projects.' : 'Connected to your account.'), guide);
      } else if (state === 'checking') {
        info.replaceChildren(el('p', {}, 'Checking the installation and sign-in on this PC…'));
      } else if (state === 'install') {
        info.replaceChildren(guide, signIn(p));
      } else if (state === 'login') {
        info.replaceChildren(signIn(p), guide);
      } else {
        // CLI error output can include private paths and account details.
        info.replaceChildren(el('p', {}, 'Tandem couldn’t verify this installation. Check that the command-line app opens and is signed in, then try again.'), guide);
      }
      return state;
    }
    return { node, update };
  }

  function apiConnections() {
    let current, pending = false;
    const id = 'onb-api-editor';
    const editor = el('div.onb-api-editor', { id, hidden: true });
    const title = el('label', { htmlFor: 'onb-key' });
    const help = el('p.onb-api-terms', { id: 'onb-api-terms' },
      'Tandem keeps your key in memory until you disconnect or close the app. Automatic tasks and teams can send prompts, responses and project text to any connected provider. API charges may apply.');
    const error = el('p.onb-api-error', { id: 'onb-api-error', role: 'alert', hidden: true });
    const field = el('input.onb-key', { type: 'password', id: 'onb-key', autocomplete: 'off', spellcheck: false,
      autocapitalize: 'none', placeholder: 'Paste API key', 'aria-describedby': 'onb-api-terms onb-api-error',
      oninput: () => { error.hidden = true; },
      onkeydown: e => {
        if (e.isComposing || pending) return;
        if (e.key === 'Enter') { e.preventDefault(); connect(); }
        if (e.key === 'Escape') { e.preventDefault(); select(current); }
      } });
    const submit = el('button.onb-connect.primary', { onclick: connect }, 'Connect');
    const disconnect = el('button.onb-disconnect', { onclick: () => change(true) }, 'Disconnect');
    const guide = el('span.onb-api-link');
    const signIn = el('div.onb-api-signin', {}, el('div.onb-api-label', {}, title, guide),
      el('div.onb-api-entry', {}, field, submit));
    const models = el('p', { role: 'status' });
    const chat = el('button.onb-start-chat', { onclick: () => show({ name: 'chats', provider: current.id }) }, 'Open chat', icon('go'));
    const connected = el('div.onb-api-active', {}, models, chat, disconnect,
      el('span.meta', {}, 'Disconnecting stops active requests and starts a fresh chat next time.'));
    editor.append(signIn, connected, error, help);
    const choices = cloud.map(p => {
      const status = el('span.onb-api-status');
      const node = el('button.onb-api-choice.' + p.id, { 'aria-controls': id, onclick: () => select(p) },
        el('b', {}, p.name), status);
      return { p, node, status };
    });

    function select(p) {
      if (pending) return;
      field.value = '';
      error.hidden = true;
      current = current === p ? null : p;
      if (current) {
        title.textContent = p.name + ' API key';
        const link = webLink(p.url, ['Get API key', icon('go')]);
        link.setAttribute('aria-label', 'Get a ' + p.name + ' API key in your browser');
        guide.replaceChildren(link);
      }
      update();
      if (!current) choices.find(c => c.p === p).node.focus();
      else (signIn.hidden ? disconnect : field).focus();
    }

    function showError(text) {
      error.hidden = false;
      error.textContent = text;
    }

    function connect() {
      if (pending || !current || signIn.hidden) return;
      if (!field.value.trim()) {
        field.value = '';
        showError('Paste a ' + current.name + ' API key to connect.');
        field.focus();
        return;
      }
      return change(false);
    }

    async function change(remove) {
      if (pending || !current) return;
      pending = true;
      error.hidden = true;
      const app = current.id;
      try {
        const request = remove ? api('provider.disconnect', { app })
          : api('provider.connect', { app, key: field.value.trim() });
        field.value = '';
        update();
        const result = await request;
        if (result.error) {
          // Never copy a raw provider or network error into the document.
          const hints = {
            key: 'Check your API key, then paste it again.',
            permission: 'Check that this key can access the provider’s models.',
            models: 'This key has no supported text models. Check your model access.',
            billing: 'Check your API billing or remaining credits.',
            quota: 'The provider’s limit was reached. Try again later.',
            busy: 'Wait for the current request to finish and try again.',
            service: 'The provider is unavailable. Try again later.',
            network: 'Check your internet connection and try again.',
            timeout: 'The provider took too long to respond. Try again.',
          };
          showError(Object.hasOwn(hints, result.reason) ? hints[result.reason]
            : remove ? 'Couldn’t disconnect. Try again or close Tandem.' : 'Couldn’t connect. Check your API key and try again.');
        }
      } catch {
        showError('Tandem couldn’t finish the request. Try again.');
      } finally {
        field.value = '';
        pending = false;
        update();
        if (!error.hidden && !signIn.hidden) field.focus();
      }
    }

    function update() {
      for (const { p, node, status } of choices) {
        const state = engines[p.id].status;
        node.disabled = pending;
        node.setAttribute('aria-expanded', String(current === p));
        if (node.dataset.state !== state) {
          node.dataset.state = state;
          if (state === 'ready') status.replaceChildren(icon('done'), 'Connected');
          else status.replaceChildren(state === 'starting' ? 'Connecting…' : 'Add API key');
        }
      }
      editor.hidden = !current;
      if (!current) return;
      const e = engines[current.id];
      const ready = e.status === 'ready';
      const busy = pending || e.status === 'starting';
      signIn.hidden = ready;
      connected.hidden = !ready;
      submit.disabled = disconnect.disabled = field.disabled = chat.disabled = busy;
      submit.textContent = busy ? 'Connecting…' : 'Connect';
      disconnect.textContent = busy ? 'Disconnecting…' : 'Disconnect';
      if (ready) {
        field.value = '';
        const available = (e.models || []).map(m => m.name || m.id);
        models.textContent = available.length ? available.join(' · ') : current.name + ' is connected.';
      }
    }
    const node = el('div.onb-api', {}, el('div.onb-api-head', {},
      el('h2', {}, 'Connect with an API key'), el('span.meta', {}, 'Text only')),
      el('div.onb-api-choices', {}, ...choices.map(c => c.node)), editor);
    return { node, update };
  }

  const cards = providers.map(providerCard);
  const remote = cloud.length ? apiConnections() : null;
  const demo = el('button.onb-demo', { onclick: go('demo') },
    el('span.onb-diagram', { 'aria-hidden': 'true' },
      el('i', {}, icon('thread')), el('i', {}, icon('files')), el('i', {}, icon('done'))),
    el('span.onb-demo-text', {}, el('b', {}, 'Try the interactive demo'),
      el('span', {}, 'Follow a sample team from task to review. No account needed.')),
    el('span.onb-play', {}, icon('play')));
  const updates = el('button.quiet', { onclick: go('updates') }, icon('update'), 'Software updates · v' + updateState.current);
  const actions = el('div.onb-actions', {}, summary, check, teams, start);
  const content = el('div.onb-content', {},
    el('div.onb-intro', {}, el('h1', {}, returning ? 'Your connections' : 'Welcome to Tandem'), intro),
    demo, remote?.node, remote && el('h2.onb-cli-heading', {}, 'Connect with a command-line tool'),
    el('div.onb-providers', {}, ...cards.map(card => card.node)), actions,
    el('p.onb-privacy', {}, 'Tandem saves project history on this PC. Prompts, attachments and relevant files may be sent to the providers you use. Your account limits and charges apply.'),
    el('div.onb-version', {}, el('span', {}, 'Node.js ' + nodeVersion + (portable ? ' included' : ' detected')), updates));
  const panel = el('section.whole.onb', { 'aria-label': 'Tandem setup' },
    el('header.bar-top', {}, menuB(), el('span', {}, 'Setup')),
    el('div.onb-scroll', {}, content));
  main.className = '';
  main.replaceChildren(panel);

  function draw() {
    const states = cards.map(card => card.update());
    remote?.update();
    const active = [...providers, ...cloud].filter(p => engines[p.id].status === 'ready');
    const busy = checking || states.includes('checking');
    const all = states.every(state => state === 'ready');
    const focusCheck = document.activeElement === check;
    start.hidden = teams.hidden = !active.length;
    check.disabled = busy;
    check.hidden = all && !busy;
    check.textContent = busy ? 'Checking…' : 'Check again';
    check.classList.toggle('primary', !active.length);
    intro.textContent = active.length > 1 ? 'Choose a team or start your own project. Tandem can use your connected providers together.'
      : active.length ? 'Choose a team or start your own project. Connect another provider for a second opinion.'
      : 'Choose one provider to get started, or explore a sample team first.';
    const text = failed ? 'Couldn’t finish the check. Try again or reopen Tandem.'
      : busy ? 'Checking your connections…'
      : active.length > 1 ? active.length + ' providers are connected.'
      : active.length ? active[0].name + ' is ready.'
      : checked ? 'No connection yet. Connect an API key or finish signing in to a tool.'
      : 'After signing in to Claude Code or Codex, select Check again.';
    if (summary.textContent !== text) summary.textContent = text;
    if (focusCheck && check.hidden) start.focus();
  }
  draw();
  live.push(e => {
    if (e.key?.startsWith('engine:') && ['status', 'need', 'keyWarning', 'models'].some(k => k in (e.fields || {}))) draw();
  });
}
