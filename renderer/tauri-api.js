// window.api for the Windows app, on top of Tauri's commands and events: the same shape as
// preload.js, which documents every entry. In the Electron app preload.js has already defined
// window.api and there is no __TAURI__, so this file does nothing.
// Classic script loaded in <head>, so window.api exists before the panels start.
(() => {
  if (!window.__TAURI__) return;
  const { core, event } = window.__TAURI__;
  document.documentElement.classList.add('tauri'); // native title bar, see toolbar.css

  const text = (e) => String(e?.message ?? e);
  // Rejects with an Error whose message is the plain text from Rust.
  const call = async (cmd, args) => {
    try { return await core.invoke(cmd, args); } catch (e) { throw new Error(text(e)); }
  };
  // For the calls that never reject: a failed invoke (wrong argument type, a crash) becomes a normal failure answer.
  const safe = async (cmd, args, failure = { out: '' }) => {
    try { return await core.invoke(cmd, args); } catch (e) { return { ok: false, ...failure, error: text(e) }; }
  };

  // Events. The listeners are registered now; whatever could cause an event waits for `ready`.
  const subs = { 'pty:data': new Set(), 'pty:exit': new Set(), 'git:changed': new Set() };
  const send = (name, args) => subs[name].forEach((cb) => cb(...args));
  const on = (name) => (cb) => {
    subs[name].add(cb);
    return () => subs[name].delete(cb);
  };
  // A shell can print before pty.create has handed its id to the window, and the terminal panel
  // ignores ids it does not know. Hold such events: a lost first one can leave the shell waiting for an answer.
  const known = new Set();
  const held = new Map(); // id -> [[event, args]]
  const ptyEvent = (name) => ({ payload }) => {
    const id = payload[0];
    if (known.has(id)) return send(name, payload);
    if (!held.has(id)) held.set(id, []);
    held.get(id).push([name, payload]);
  };
  const release = (id) => {
    known.add(id);
    (held.get(id) || []).forEach(([name, args]) => send(name, args));
    held.delete(id);
  };
  const ready = Promise.all([
    event.listen('pty:data', ptyEvent('pty:data')),
    event.listen('pty:exit', ptyEvent('pty:exit')),
    event.listen('git:changed', () => send('git:changed', [])),
  ]);
  ready.catch((e) => console.error('Kyma: no events from the system side:', e));

  // One call in flight per terminal; what arrives meanwhile is merged and sent next. Keystrokes
  // therefore keep their order, and one stuck terminal does not hold up the others.
  const lane = (run, merge) => {
    const next = new Map(); // id -> value waiting; an id is present while its call is in flight
    return async (id, value) => {
      if (next.has(id)) { next.set(id, next.get(id) === null ? value : merge(next.get(id), value)); return; }
      while (value !== null) {
        next.set(id, null);
        try { await core.invoke(...run(id, value)); } catch {} // the terminal may have just exited
        value = next.get(id);
      }
      next.delete(id);
    };
  };
  const write = lane((id, data) => ['pty_write', { id, data }], (a, b) => a + b);
  const resize = lane((id, size) => ['pty_resize', { id, ...size }], (_old, size) => size);

  // Folder switches are watched in the order they were made.
  let watching = ready.catch(() => {});
  const watch = (dir) => (watching = watching.then(() => safe('git_watch', { dir })));

  window.api = {
    fs: {
      openFolderDialog: () => call('fs_open_folder_dialog'),
      readDir: (path) => call('fs_read_dir', { path }),
      readFile: (path) => call('fs_read_file', { path }),
      writeFile: (path, text) => call('fs_write_file', { path, text }),
    },
    git: {
      clone: (url, parentDir) => safe('git_clone', { url, parentDir }, { out: '', path: null }),
      status: (cwd) => safe('git_status', { cwd }, { out: '', isRepo: false, files: [] }),
      stage: (cwd, paths) => safe('git_stage', { cwd, paths }),
      unstage: (cwd, paths) => safe('git_unstage', { cwd, paths }),
      commit: (cwd, message) => safe('git_commit', { cwd, message }),
      push: (cwd, remote) => safe('git_push', { cwd, remote }),
      remotes: (cwd) => safe('git_remotes', { cwd }, { remotes: [], current: null }),
      pull: (cwd) => safe('git_pull', { cwd }),
      watch,
      onChanged: on('git:changed'),
      branches: (cwd) => safe('git_branches', { cwd }, { current: null, branches: [] }),
      checkout: (cwd, name) => safe('git_checkout', { cwd, name }),
      createBranch: (cwd, name) => safe('git_create_branch', { cwd, name }),
      discard: (cwd, paths) => safe('git_discard', { cwd, paths }),
      diff: (cwd, rel) => safe('git_diff', { cwd, rel }, { original: '', modified: '' }),
    },
    github: {
      status: () => safe('github_status', {}, { installed: true, connected: false, user: null }),
      accounts: () => safe('github_accounts', {}, { accounts: [] }),
      repos: async () => {
        const r = await safe('github_repos', {}, { repos: [] });
        return r.errors ? r : { ...r, errors: [{ account: null, error: r.error }] };
      },
      addRemote: (cwd, remoteName, nameWithOwner, account) => safe('github_add_remote', { cwd, remoteName, nameWithOwner, account }),
      clone: (nameWithOwner, account, parentDir) => safe('github_clone', { nameWithOwner, account, parentDir }, { out: '', path: null, existed: false }),
    },
    pty: {
      create: async ({ cwd, cols, rows } = {}) => {
        await ready;
        const id = await call('pty_create', { cwd, cols, rows });
        setTimeout(() => release(id)); // after the caller has seen the id
        return id;
      },
      write: (id, data) => void write(id, data),
      resize: (id, cols, rows) => void resize(id, { cols, rows }),
      kill: (id) => void call('pty_kill', { id }).catch(() => {}),
      onData: on('pty:data'),
      onExit: on('pty:exit'),
    },
    search: {
      files: (root) => safe('search_files', { root }, { files: [], truncated: false }),
      text: (root, query) => safe('search_text', { root, query }, { matches: [], truncated: false }),
    },
    shell: {
      openExternal: (url) => safe('shell_open_external', { url }, {}),
    },
    claude: {
      listSessions: (cwd) => call('claude_list_sessions', { cwd }),
      // Some tools start Claude with a lower-case drive letter. git and the folder dialog say
      // C:, and the panels compare paths as text, so a project must not have two spellings.
      listProjects: async () => (await call('claude_list_projects'))
        .map((p) => ({ ...p, cwd: p.cwd.replace(/^[a-z]:/, (d) => d.toUpperCase()) })),
    },
  };

  // The browser's own menu (Back, Reload, Print) has no place in an app; text fields keep Cut, Copy and Paste.
  addEventListener('contextmenu', (e) => e.target.closest?.('input, textarea') || e.preventDefault());
})();
