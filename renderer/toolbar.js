import { state, on, emit, setFolder, isWin } from './bus.js';

const $ = (s) => document.querySelector(s);
const LOGIN_ONLY = 'gh auth login --hostname github.com --git-protocol https --web';
// Windows PowerShell 5.1 has no &&.
const LOGIN = isWin ? `${LOGIN_ONLY}; if ($?) { gh auth setup-git }` : `${LOGIN_ONLY} && gh auth setup-git`;
const LOGOUT = 'gh auth logout --hostname github.com';

export function init(showView) {
  // The Sessions panel owns the rule: start in state.folder, or ask for a folder when none is open.
  $('#tb-new-session').addEventListener('click', () => {
    if (!state.folder) showView('claude');
    emit('claude:new');
  });
  $('#tb-new-terminal').addEventListener('click', () => emit('terminal:open', { title: isWin ? 'PowerShell' : 'zsh', command: '' }));
  on('folder', (p) => $('#open-folder').setAttribute('aria-label', `Project ${p.split('/').pop() || p}, open another folder`));

  // Branch indicator, fed by the git panel.
  const branch = $('#branch');
  branch.title = 'Switch branch';
  initBranchPop(showView);
  initRecent();
  on('git:status', (s) => {
    branch.hidden = !s?.isRepo;
    if (branch.hidden) return;
    $('#branch-name').textContent = s.branch || 'detached';
    const sync = [s.ahead ? `↑${s.ahead}` : '', s.behind ? `↓${s.behind}` : ''].filter(Boolean).join(' ');
    $('#branch-sync').textContent = sync;
    branch.setAttribute('aria-label', `Branch ${s.branch || 'detached'}${sync ? `, ${s.ahead || 0} ahead, ${s.behind || 0} behind` : ''}, switch branch`);
  });

  initTerminalToggle();
  initGitHub();
}

const el = (tag, props, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};

// Shared open/close for a toolbar button and its .tb-pop: Esc and outside click close, aria-expanded follows.
function popover(btn, pop, label) {
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.setAttribute('aria-expanded', 'false');
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', label);
  const close = () => {
    if (pop.hidden) return;
    pop.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  };
  const show = (nodes) => {
    pop.replaceChildren(...nodes);
    pop.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    (pop.querySelector('[aria-current="true"]') || pop.querySelector('button, input'))?.focus();
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) { close(); btn.focus(); }
  });
  document.addEventListener('mousedown', (e) => pop.hidden || pop.contains(e.target) || btn.contains(e.target) || close());
  return { show, close };
}

const item = (text, fn, cls = '') => {
  const b = el('button', { type: 'button', className: `tb-item ${cls}` }, ...[].concat(text));
  b.addEventListener('click', fn);
  return b;
};

function initBranchPop(showView) {
  const btn = $('#branch'), pop = $('#branch-pop');
  const { show, close } = popover(btn, pop, 'Branches');
  const msg = el('p', { className: 'tb-msg' });
  msg.setAttribute('role', 'status');
  const say = (t) => (msg.textContent = t || '');
  const lock = (b) => pop.querySelectorAll('button, input').forEach((c) => (c.disabled = b));

  // Runs a git call; on success the popover closes and the Git panel re-reads status.
  async function run(fn) {
    lock(true);
    const r = await fn().catch((e) => ({ ok: false, error: e.message }));
    emit('git:refresh');
    if (!r.ok) { lock(false); return say(r.error); }
    close();
  }

  btn.addEventListener('click', async () => {
    if (!pop.hidden) return close();
    const cwd = state.folder;
    const r = await window.api.git.branches(cwd);
    if (cwd !== state.folder) return;
    say(r.ok ? '' : r.error);
    const list = el('div', { className: 'tb-list' }, ...(r.branches || []).map((b) => {
      const cur = b.name === r.current;
      const row = item([el('span', { className: 'tb-check', textContent: cur ? '✓' : '' }), el('span', { className: 'tb-name', textContent: b.name }),
        ...(b.remote ? [el('span', { className: 'tb-tag', textContent: 'remote' })] : [])],
      () => (cur ? close() : run(() => window.api.git.checkout(cwd, b.name))));
      row.title = b.name;
      row.setAttribute('aria-label', `${b.name}${cur ? ', current branch' : b.remote ? ', remote branch' : ''}`);
      if (cur) row.setAttribute('aria-current', 'true');
      return row;
    }));
    const input = el('input', { type: 'text', placeholder: 'New branch', spellcheck: false, autocomplete: 'off' });
    input.setAttribute('aria-label', 'New branch name');
    const form = el('form', { className: 'tb-new' }, input, el('button', { type: 'submit', textContent: 'Create' }));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (name) run(() => window.api.git.createBranch(cwd, name));
    });
    show([list, form, item('Open Git', () => { close(); showView('git'); }), msg]);
  });
}

const RECENT_KEY = 'kyma.recent';
const RECENT_MAX = 8;
const recents = () => JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');

function initRecent() {
  const btn = $('#open-folder'), pop = $('#recent-pop');
  const { show, close } = popover(btn, pop, 'Recent projects');
  const save = (list) => localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)));
  on('folder', (p) => p && save([p, ...recents().filter((x) => x !== p)]));
  const msg = el('p', { className: 'tb-msg' });
  msg.setAttribute('role', 'status');

  // Capture phase on the target runs before app.js's plain click listener, which opens the dialog directly.
  btn.addEventListener('click', (e) => {
    const others = recents().filter((p) => p !== state.folder);
    if (!others.length) return; // nothing to pick from: let app.js open the folder dialog
    e.stopImmediatePropagation();
    if (!pop.hidden) return close();
    msg.textContent = '';
    show([
      item('Open folder…', async () => {
        close();
        const p = await window.api.fs.openFolderDialog();
        if (p) setFolder(p);
      }),
      el('div', { className: 'tb-list' }, ...others.map((p) => {
        const row = item([el('span', { className: 'tb-name', textContent: p.split('/').pop() || p }), el('span', { className: 'tb-path', textContent: p })], async () => {
          // A folder moved or deleted since: drop it rather than open an empty project.
          const there = await window.api.fs.readDir(p).then(() => true, () => false);
          if (there) { close(); return setFolder(p); }
          save(recents().filter((x) => x !== p));
          row.remove();
          msg.textContent = `${p} no longer exists; removed from the list.`;
        }, 'tb-recent');
        row.title = p;
        return row;
      })),
      msg,
    ]);
  }, true);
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
      run('Install gh', isWin ? 'winget install --id GitHub.cli --exact --source winget' : 'brew install gh');
      return show([p(isWin
        // A running program does not see the PATH an installer has just changed.
        ? 'Installing the GitHub CLI with winget in the terminal below. When it finishes, close Kyma, open it again and click Connect GitHub.'
        : 'Installing the GitHub CLI with Homebrew in the terminal below. When it finishes, click Connect GitHub.')], 'status');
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
