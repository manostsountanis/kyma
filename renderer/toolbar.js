import { state, on, emit } from './bus.js';

const $ = (s) => document.querySelector(s);
const LOGIN = 'gh auth login --hostname github.com --git-protocol https --web && gh auth setup-git';
const LOGOUT = 'gh auth logout --hostname github.com';

export function init(showView) {
  // The Sessions panel owns the rule: start in state.folder, or ask for a folder when none is open.
  $('#tb-new-session').addEventListener('click', () => {
    if (!state.folder) showView('claude');
    emit('claude:new');
  });
  $('#tb-new-terminal').addEventListener('click', () => emit('terminal:open', { title: 'zsh', command: '' }));
  on('folder', (p) => $('#open-folder').setAttribute('aria-label', `Project ${p.split('/').pop() || p}, open another folder`));

  // Branch indicator, fed by the git panel.
  const branch = $('#branch');
  branch.addEventListener('click', () => showView('git'));
  on('git:status', (s) => {
    branch.hidden = !s?.isRepo;
    if (branch.hidden) return;
    $('#branch-name').textContent = s.branch || 'detached';
    const sync = [s.ahead ? `↑${s.ahead}` : '', s.behind ? `↓${s.behind}` : ''].filter(Boolean).join(' ');
    $('#branch-sync').textContent = sync;
    branch.setAttribute('aria-label', `Branch ${s.branch || 'detached'}${sync ? `, ${s.ahead || 0} ahead, ${s.behind || 0} behind` : ''}, open Git`);
  });

  initTerminalToggle();
  initGitHub();
}

function initTerminalToggle() {
  const btn = $('#toggle-terminal');
  const apply = (hidden) => {
    document.body.classList.toggle('terminal-hidden', hidden);
    btn.setAttribute('aria-pressed', String(!hidden));
    btn.title = btn.ariaLabel = hidden ? 'Show terminal' : 'Hide terminal';
    localStorage.setItem('kyma.terminalHidden', hidden ? '1' : '');
  };
  btn.addEventListener('click', () => apply(!document.body.classList.contains('terminal-hidden')));
  on('terminal:open', () => apply(false)); // a new terminal should be seen
  apply(localStorage.getItem('kyma.terminalHidden') === '1');
}

function initGitHub() {
  const btn = $('#gh-btn'), pop = $('#gh-pop'), label = $('#gh-label'), dot = $('#gh-dot');
  let gh = { ok: false, installed: true, connected: false, user: null };
  let poll = null;

  async function check() {
    try { gh = await window.api.github.status(); } catch (e) { gh = { ok: false, installed: true, connected: false, error: e.message }; }
    label.textContent = !gh.installed ? 'Install GitHub CLI' : gh.connected ? gh.user : 'Connect GitHub';
    dot.hidden = !gh.connected;
    btn.setAttribute('aria-label', gh.connected ? `GitHub account ${gh.user}, menu` : label.textContent);
    btn.title = gh.ok ? '' : `GitHub status unknown: ${gh.error}`;
    return gh;
  }

  // After a login/logout/install terminal opens, re-check every 4 s for up to 3 min, until the state changes.
  function watch() {
    clearInterval(poll);
    const was = `${gh.installed}${gh.connected}`, until = Date.now() + 180000;
    poll = setInterval(async () => {
      const now = await check();
      if (`${now.installed}${now.connected}` !== was || Date.now() > until) clearInterval(poll);
    }, 4000);
  }

  function run(title, command) {
    emit('terminal:open', { title, command });
    watch();
  }

  function close() {
    if (pop.hidden) return;
    pop.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  }

  function show(nodes, role) {
    pop.replaceChildren(...nodes);
    pop.setAttribute('role', role);
    pop.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    pop.querySelector('[role="menuitem"]')?.focus();
  }

  const p = (text, cls) => Object.assign(document.createElement('p'), { textContent: text, className: cls || '' });
  const item = (text, fn) => {
    const b = Object.assign(document.createElement('button'), { textContent: text });
    b.setAttribute('role', 'menuitem');
    b.addEventListener('click', () => { close(); fn(); });
    return b;
  };

  btn.addEventListener('click', async () => {
    if (!pop.hidden) return close();
    if (!gh.installed) {
      run('Install gh', 'brew install gh');
      return show([p('Installing the GitHub CLI with Homebrew in the terminal below. When it finishes, click Connect GitHub.')], 'status');
    }
    if (gh.connected) {
      return show([
        p(`Signed in as ${gh.user}`, 'tb-who'),
        item('Switch account', () => run('GitHub', LOGIN)),
        item('Disconnect', () => run('GitHub', LOGOUT)),
      ], 'menu');
    }
    run('GitHub', LOGIN);
    show([p('A terminal opened: gh prints a one-time code and opens github.com in your browser. Enter the code there to finish. Kyma never sees your token.')], 'status');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) { close(); btn.focus(); }
  });
  document.addEventListener('mousedown', (e) => pop.hidden || pop.contains(e.target) || btn.contains(e.target) || close());
  window.addEventListener('focus', check);
  check();
}
