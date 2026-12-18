import { state, on, emit, setFolder } from './bus.js';

// "+12 −3" for the eye (aria-hidden) and a sentence for screen readers; nothing for binary files.
const linesText = (a, d) => `${a} line${a === 1 ? '' : 's'} added, ${d} removed`;
function linesEl(a, d) {
  const s = document.createElement('span');
  s.className = 'lines';
  s.setAttribute('aria-hidden', 'true');
  if (a != null) s.innerHTML = `<span class="add">+${a}</span> <span class="del">\u2212${d}</span>`;
  return s;
}
const total = (files) => files.reduce((t, f) => (f.added == null ? t : [t[0] + f.added, t[1] + f.deleted]), [0, 0]);

const DEST_KEY = 'kyma.pushDest'; // { folder: remote name }
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const DEST_ROWS = 50;

const STATUS_LABEL = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', U: 'conflict', T: 'type changed', '?': 'untracked' };

export function init(el) {
  el.innerHTML = `
    <h2>Git</h2>
    <form class="git-clone">
      <label for="git-url">Clone repository</label>
      <div class="git-row">
        <input id="git-url" type="text" placeholder="https://github.com/user/repo.git" spellcheck="false" autocomplete="off">
        <button type="submit">Clone</button>
      </div>
    </form>
    <p class="git-empty muted"></p>
    <div class="git-repo" hidden>
      <div class="git-row git-branch-row">
        <span class="git-branch"></span>
        <button type="button" data-act="refresh" aria-label="Refresh status" title="Refresh">↻</button>
        <button type="button" data-act="pull">Pull</button>
      </div>
      <div class="git-h git-dest-h"><label for="git-dest">Push destination</label>
        <button type="button" data-act="dest-add" class="git-mini" aria-expanded="false" aria-controls="git-dest-form">Add destination…</button></div>
      <div class="git-row">
        <select id="git-dest"></select>
        <span class="git-dest-one"></span>
        <button type="button" data-act="push">Push</button>
      </div>
      <form class="git-dest-form" id="git-dest-form" aria-label="Add push destination" hidden>
        <label for="git-dest-filter">GitHub repository</label>
        <input id="git-dest-filter" type="search" placeholder="Filter repositories" spellcheck="false" autocomplete="off">
        <ul class="git-dest-list" aria-label="Your GitHub repositories"></ul>
        <label for="git-dest-name">Remote name</label>
        <div class="git-row">
          <input id="git-dest-name" type="text" spellcheck="false" autocomplete="off">
          <button type="submit">Add</button>
          <button type="button" data-act="dest-cancel">Cancel</button>
        </div>
      </form>
      <h3 class="git-h">Staged <span class="git-count" data-count="staged"></span><span data-lines="staged"></span></h3>
      <ul class="git-files" data-list="staged" aria-label="Staged changes"></ul>
      <h3 class="git-h">Changes <span class="git-count" data-count="changes"></span><span data-lines="changes"></span>
        <button type="button" data-act="stage-all" class="git-mini">Stage all</button></h3>
      <ul class="git-files" data-list="changes" aria-label="Changes"></ul>
      <label for="git-msg">Commit message</label>
      <textarea id="git-msg" rows="3"></textarea>
      <button type="button" data-act="commit" class="git-commit">Commit</button>
    </div>
    <p class="git-out muted" role="status" aria-live="polite"></p>`;

  const $ = (s) => el.querySelector(s);
  const url = $('#git-url');
  const msg = $('#git-msg');
  const out = $('.git-out');
  const commitBtn = $('[data-act="commit"]');
  let current = null; // last status result
  let busy = false;
  let remotes = { remotes: [], current: null }; // last git.remotes result for the open folder
  let remotesKey = null; // folder|branch|upstream the remotes were read for
  let repoList = null; // GitHub repositories for the Add destination form
  let picked = null; // repository row chosen in that form
  let nameEdited = false;
  const destSel = $('#git-dest');
  const pushBtn = $('[data-act="push"]');
  const form = $('.git-dest-form');
  const addBtn = $('[data-act="dest-add"]');
  const destName = $('#git-dest-name');
  const destFilter = $('#git-dest-filter');

  const staged = () => (current?.files || []).filter((f) => f.index !== '.' && f.index !== '?');
  const changed = () => (current?.files || []).filter((f) => f.worktree !== '.');

  function setBusy(b) {
    busy = b;
    el.querySelectorAll('button, input, textarea, select').forEach((c) => (c.disabled = b));
    if (!b) { updateCommitBtn(); updatePushBtn(); }
  }
  function updateCommitBtn() {
    commitBtn.disabled = busy || !staged().length || !msg.value.trim();
  }
  // Push destination: the saved choice for this folder, else the tracked remote, else origin, else the only remote.
  const prefs = () => JSON.parse(localStorage.getItem(DEST_KEY) || '{}');
  const findRemote = (n) => remotes.remotes.find((x) => x.name === n);
  function dest() {
    const r = remotes.remotes;
    const saved = prefs()[state.folder];
    return [saved, remotes.current, 'origin', r.length === 1 && r[0].name].find((n) => n && findRemote(n)) || null;
  }
  const destText = (x) => `${x.name} · ${x.repo || x.url}`;
  function updatePushBtn() {
    pushBtn.disabled = busy || !dest();
  }
  function pushLabel() {
    const d = dest();
    pushBtn.textContent = d ? `${current?.files?.length ? 'Commit & push' : 'Push'} to ${d}` : 'Push';
  }
  function renderDest() {
    const r = remotes.remotes;
    const d = dest();
    destSel.hidden = r.length < 2;
    const one = $('.git-dest-one');
    one.hidden = r.length > 1;
    one.textContent = r.length ? destText(r[0]) : 'No destination yet';
    one.title = one.textContent;
    destSel.replaceChildren(...(d ? [] : [new Option('Choose…', '')]), ...r.map((x) => new Option(destText(x), x.name)));
    destSel.value = d || '';
    pushLabel();
    pushBtn.title = d && current?.branch ? `Push ${current.branch} to ${findRemote(d).repo || findRemote(d).url}` : 'Choose a destination first';
    updatePushBtn();
    if (!r.length && current?.isRepo && form.hidden) openForm(false);
  }
  async function loadRemotes() {
    const folder = state.folder;
    const r = folder && current?.ok && current.isRepo ? await window.api.git.remotes(folder) : null;
    if (folder !== state.folder) return;
    remotes = r?.ok ? r : { remotes: [], current: null };
    renderDest();
  }

  // Add destination form
  function uniqueName(base) {
    let n = REMOTE_NAME.test(base) ? base : 'github';
    for (let i = 2; findRemote(n); i++) n = `${base}-${i}`;
    return n;
  }
  function renderRepoList() {
    const list = $('.git-dest-list');
    if (!repoList) return list.replaceChildren(Object.assign(document.createElement('li'), { className: 'muted', textContent: 'Loading repositories…' }));
    const q = destFilter.value.trim().toLowerCase();
    const rows = repoList.filter((r) => !q || r.nameWithOwner.toLowerCase().includes(q)).slice(0, DEST_ROWS);
    if (!rows.length) return list.replaceChildren(Object.assign(document.createElement('li'), { className: 'muted', textContent: repoList.length ? 'No repository matches.' : 'No GitHub repositories found.' }));
    list.replaceChildren(...rows.map((r) => {
      const b = document.createElement('button');
      b.type = 'button';
      const on = picked === r;
      b.className = `git-dest-repo${on ? ' on' : ''}`;
      b.setAttribute('aria-pressed', String(on));
      b.innerHTML = '<span class="git-dest-check" aria-hidden="true"></span><span class="git-dest-nwo"></span><span class="git-dest-acct"></span>';
      b.querySelector('.git-dest-check').textContent = on ? '✓' : '';
      b.querySelector('.git-dest-nwo').textContent = r.nameWithOwner;
      b.querySelector('.git-dest-acct').textContent = `as ${r.account}`;
      b.addEventListener('click', () => {
        picked = r;
        if (!nameEdited) destName.value = remotes.remotes.length ? uniqueName(r.nameWithOwner.split('/')[0].toLowerCase()) : 'origin';
        renderRepoList();
        list.querySelector('.on')?.focus();
      });
      const li = document.createElement('li');
      li.append(b);
      return li;
    }));
  }
  async function openForm(focus = true) {
    form.hidden = false;
    addBtn.setAttribute('aria-expanded', 'true');
    picked = null;
    nameEdited = false;
    destName.value = remotes.remotes.length ? '' : 'origin';
    destFilter.value = '';
    if (focus) destFilter.focus();
    repoList = JSON.parse(localStorage.getItem('kyma.repos') || 'null')?.repos || null;
    renderRepoList();
    if (!repoList?.length) {
      const r = await window.api.github.repos().catch(() => null);
      repoList = r?.repos || [];
      renderRepoList();
    }
  }
  function closeForm() {
    form.hidden = true;
    addBtn.setAttribute('aria-expanded', 'false');
    addBtn.focus();
  }

  function say(text, isError) {
    out.textContent = text || '';
    out.className = `git-out ${isError ? 'error' : 'muted'}`;
  }

  // Runs one action with buttons locked, reports its output, then refreshes status.
  async function act(fn, doneText) {
    if (busy) return;
    setBusy(true);
    say('Working…');
    let r;
    try {
      r = await fn();
    } catch (e) {
      r = { ok: false, error: String(e?.message || e) };
    }
    say(r.ok ? (r.out || doneText || 'Done.').split('\n').slice(-3).join('\n') : r.error, !r.ok);
    setBusy(false);
    await refresh(true);
    return r;
  }

  function fileItem(f, isStaged) {
    const code = isStaged ? f.index : f.worktree;
    const li = document.createElement('li');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'git-file';
    open.title = f.path;
    open.textContent = f.path;
    open.setAttribute('aria-label', `Show changes in ${f.path} (${STATUS_LABEL[code] || code}${f.added == null ? '' : `, ${linesText(f.added, f.deleted)}`})`);
    open.addEventListener('click', () => emit('diff:open', { root: current.root, path: f.path }));
    const badge = document.createElement('span');
    badge.className = `git-badge git-${code === '?' ? 'new' : code}`;
    badge.textContent = code === '?' ? 'U' : code;
    badge.setAttribute('aria-hidden', 'true');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'git-mini';
    toggle.textContent = isStaged ? '−' : '+';
    toggle.setAttribute('aria-label', `${isStaged ? 'Unstage' : 'Stage'} ${f.path}`);
    toggle.title = isStaged ? 'Unstage' : 'Stage';
    toggle.addEventListener('click', () => act(() => window.api.git[isStaged ? 'unstage' : 'stage'](current.root, [f.path])));
    li.append(open, linesEl(f.added, f.deleted), badge, toggle);
    li.append(discardBtn(f));
    return li;
  }

  // The main side discards staged and unstaged changes of the file together, so both lists offer it.
  function discardBtn(f) {
    const isNew = f.index === '?' || f.index === 'A';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'git-mini git-discard';
    b.textContent = '↺';
    b.title = b.ariaLabel = `Discard changes to ${f.path}`;
    b.addEventListener('click', () => {
      const what = isNew ? `Delete the new file “${f.path}”?` : `Discard all uncommitted changes to “${f.path}”?`;
      if (window.confirm(`${what}\n\nThis cannot be undone.`)) act(() => window.api.git.discard(current.root, [f.path]), 'Discarded.');
    });
    return b;
  }

  function render() {
    const repo = $('.git-repo');
    const empty = $('.git-empty');
    const isRepo = !!current?.ok && current.isRepo;
    repo.hidden = !isRepo;
    empty.hidden = isRepo;
    if (!state.folder) empty.textContent = 'No folder open. Open a folder or clone a repository.';
    else if (current && !current.ok) empty.textContent = current.error;
    else if (!isRepo) empty.textContent = 'This folder is not a git repository.';
    if (!isRepo) return;

    const sync = [current.ahead && `↑${current.ahead}`, current.behind && `↓${current.behind}`].filter(Boolean).join(' ');
    $('.git-branch').textContent = `⑂ ${current.branch}${sync ? `  ${sync}` : ''}${current.upstream ? '' : '  (no upstream)'}`;
    for (const [name, list, isStaged] of [['staged', staged(), true], ['changes', changed(), false]]) {
      $(`[data-list="${name}"]`).replaceChildren(...list.map((f) => fileItem(f, isStaged)));
      $(`[data-count="${name}"]`).textContent = list.length || '';
      const [a, d] = total(list);
      const sr = Object.assign(document.createElement('span'), { className: 'sr-only', textContent: `, ${linesText(a, d)}` });
      $(`[data-lines="${name}"]`).replaceChildren(...(list.length ? [linesEl(a, d), sr] : []));
    }
    $('[data-act="stage-all"]').hidden = !changed().length;
    updateCommitBtn();
    pushLabel();
  }

  // One status call at a time; triggers that land meanwhile collapse into exactly one more run.
  let running = null;
  let again = false;
  function refresh(keepMessage) {
    if (!keepMessage) say('');
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        const folder = state.folder;
        const r = folder ? await window.api.git.status(folder) : null;
        if (folder !== state.folder) { again = true; continue; } // folder switched meanwhile: this result is stale
        // Re-rendering an unchanged list every second would throw keyboard focus out of it.
        if (JSON.stringify(r) !== JSON.stringify(current)) {
          current = r;
          render();
        }
        emit('git:status', current || { ok: true, isRepo: false, files: [] });
        const key = `${folder}|${current?.isRepo}|${current?.branch}|${current?.upstream}`;
        if (key !== remotesKey) { remotesKey = key; await loadRemotes(); }
      } while (again);
    })().finally(() => (running = null));
    return running;
  }

  // Terminal and Claude edits happen outside the app; pick them up when the window comes back.
  let lastFocus = 0;
  window.addEventListener('focus', () => {
    if (Date.now() - lastFocus < 2000) return;
    lastFocus = Date.now();
    refresh(true);
  });

  $('.git-clone').addEventListener('submit', async (e) => {
    e.preventDefault();
    const u = url.value.trim();
    if (!u) return say('Enter a repository URL.', true);
    const parent = await window.api.fs.openFolderDialog();
    if (!parent) return;
    const r = await act(() => window.api.git.clone(u, parent), 'Cloned.');
    if (r?.ok && r.path) {
      url.value = '';
      setFolder(r.path);
      say(`Cloned into ${r.path}`);
    }
  });
  $('[data-act="refresh"]').addEventListener('click', () => refresh());
  $('[data-act="pull"]').addEventListener('click', () => act(() => window.api.git.pull(state.folder), 'Pulled.'));
  pushBtn.addEventListener('click', async () => {
    const d = dest();
    const x = d && findRemote(d);
    if (!x || !current?.branch) return;
    const where = x.repo || x.url;
    // Pushing somewhere other than the tracked repository is easy to get wrong, so it is confirmed.
    if (remotes.current && d !== remotes.current
      && !window.confirm(`Push branch “${current.branch}” to ${where} (remote “${d}”)?\n\nThe branch tracks “${remotes.current}”; Pull keeps using that.`)) return;
    const branch = current.branch;
    // Push only sends commits. People press Push with uncommitted work and nothing goes up, so offer to commit it first.
    const files = current.files || [];
    let committed = '';
    if (files.length) {
      const message = msg.value.trim() || (files.length === 1 ? `Update ${files[0].path.split('/').pop()}` : `Update ${files.length} files`);
      const n = `${files.length} changed file${files.length > 1 ? 's' : ''}`;
      if (window.confirm(`${n} not committed yet. Push only sends commits (saved snapshots of your changes).\n\nCommit all of them as “${message}” and push to ${where}?\n\nCancel leaves them out of this push.`)) {
        const root = current.root;
        const todo = changed().map((f) => f.path);
        if (todo.length && !(await act(() => window.api.git.stage(root, todo)))?.ok) return;
        if (!(await act(() => window.api.git.commit(state.folder, message), 'Committed.'))?.ok) return;
        msg.value = '';
        committed = `Committed ${n}. `;
      } else if (!current.ahead && current.upstream) return say('Nothing was pushed: your changes are not committed.');
    }
    const r = await act(() => window.api.git.push(state.folder, d));
    if (r?.ok) say(`${committed}Pushed ${branch} to ${d} · ${where}. A project that deploys from GitHub starts its deploy now.`);
  });
  destSel.addEventListener('change', () => {
    if (!destSel.value) return;
    localStorage.setItem(DEST_KEY, JSON.stringify({ ...prefs(), [state.folder]: destSel.value }));
    renderDest();
  });
  addBtn.addEventListener('click', () => (form.hidden ? openForm() : closeForm()));
  $('[data-act="dest-cancel"]').addEventListener('click', closeForm);
  form.addEventListener('keydown', (e) => e.key === 'Escape' && (e.preventDefault(), closeForm()));
  destFilter.addEventListener('input', renderRepoList);
  destName.addEventListener('input', () => (nameEdited = true));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = destName.value.trim();
    if (!picked) return say('Choose a repository first.', true);
    if (!REMOTE_NAME.test(name)) return say('Use a remote name of letters, digits, dot, dash or underscore.', true);
    if (findRemote(name)) return say(`A remote named ${name} already exists.`, true);
    const nwo = picked.nameWithOwner;
    const r = await act(() => window.api.github.addRemote(state.folder, name, nwo, picked.account));
    if (!r?.ok) return;
    localStorage.setItem(DEST_KEY, JSON.stringify({ ...prefs(), [state.folder]: name }));
    await loadRemotes();
    closeForm();
    say(`Added ${name} · ${nwo}. Push now goes there.`);
  });
  $('[data-act="stage-all"]').addEventListener('click', () => act(() => window.api.git.stage(current.root, changed().map((f) => f.path))));
  commitBtn.addEventListener('click', async () => {
    const r = await act(() => window.api.git.commit(state.folder, msg.value), 'Committed.');
    if (r?.ok) {
      msg.value = '';
      updateCommitBtn();
    }
  });
  msg.addEventListener('input', updateCommitBtn);

  on('folder', () => {
    form.hidden = true;
    addBtn.setAttribute('aria-expanded', 'false');
    window.api.git.watch(state.folder || null);
    refresh();
  });
  // Edits from the terminal (Claude, scripts, git itself) arrive here without any window focus.
  window.api.git.onChanged(() => refresh(true));
  on('file:saved', () => refresh(true));
  on('git:refresh', () => refresh(true)); // e.g. the toolbar switched branch; the watcher misses .git when the folder is a subfolder
  on('view', (v) => v === 'git' && refresh(true));
  render();
}
