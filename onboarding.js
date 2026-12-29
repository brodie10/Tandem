// Account setup is delegated to each provider's own Windows command-line app.
// Only these fixed sign-in commands can be copied. No credentials are requested here.
function onboardingPage() {
  const providers = [
    { id: 'claude', name: 'Claude Code', maker: 'Anthropic', account: 'Claude',
      url: 'https://code.claude.com/docs/en/setup#install-on-native-windows', command: 'claude auth login' },
    { id: 'codex', name: 'Codex CLI', maker: 'OpenAI', account: 'ChatGPT',
      url: 'https://learn.chatgpt.com/docs/codex/cli', command: 'codex login' },
  ];
  const returning = Object.keys(feeds).some(k => k.startsWith('p:'));
  const main = document.querySelector('main');
  const go = name => () => show({ name });
  const intro = el('p');
  const summary = el('p.onb-summary', { role: 'status', 'aria-atomic': 'true' });
  const check = el('button.onb-check', { onclick: recheck }, 'Check again');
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

  const cards = providers.map(providerCard);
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
    demo, el('div.onb-providers', {}, ...cards.map(card => card.node)), actions,
    el('p.onb-privacy', {}, 'Tandem saves project history on this PC. Prompts, attachments and relevant files may be sent to the providers you use. Your account limits and charges apply.'),
    el('div.onb-version', {}, el('span', {}, 'Node.js ' + nodeVersion + (portable ? ' included' : ' detected')), updates));
  const panel = el('section.whole.onb', { 'aria-label': 'Tandem setup' },
    el('header.bar-top', {}, menuB(), el('span', {}, 'Setup')),
    el('div.onb-scroll', {}, content));
  main.className = '';
  main.replaceChildren(panel);

  function draw() {
    const states = cards.map(card => card.update());
    const active = providers.filter((_, i) => states[i] === 'ready');
    const busy = checking || states.includes('checking');
    const all = active.length === providers.length;
    const focusCheck = document.activeElement === check;
    start.hidden = teams.hidden = !active.length;
    check.disabled = busy;
    check.hidden = all && !busy;
    check.textContent = busy ? 'Checking…' : 'Check again';
    check.classList.toggle('primary', !active.length);
    intro.textContent = all
      ? 'Claude and Codex are ready. Choose a team or start with your own project.'
      : 'Connect either tool to start. Add both to let Claude and Codex review each other’s work.';
    const text = failed ? 'Couldn’t finish the check. Try again or reopen Tandem.'
      : busy ? 'Checking your connections…'
      : all ? 'Both tools are ready.'
      : active.length ? active[0].name + ' is ready. The second tool is optional.'
      : checked ? 'No connection yet. Finish signing in, then check again.'
      : 'After signing in, select Check again.';
    if (summary.textContent !== text) summary.textContent = text;
    if (focusCheck && check.hidden) start.focus();
  }
  draw();
  live.push(e => {
    if (e.key?.startsWith('engine:') && ['status', 'need', 'keyWarning', 'models'].some(k => k in (e.fields || {}))) draw();
  });
}
