// The whole renderer <-> main contract. See docs/ARCHITECTURE.md.
const { contextBridge, ipcRenderer } = require('electron');

const inv = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
const send = (ch) => (...a) => ipcRenderer.send(ch, ...a);
const on = (ch) => (cb) => {
  const h = (_e, ...a) => cb(...a);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('api', {
  fs: {
    openFolderDialog: inv('fs:openFolderDialog'), // () -> path | null
    readDir: inv('fs:readDir'), // (path) -> [{ name, path, isDir }] dirs first, sorted
    readFile: inv('fs:readFile'), // (path) -> string
    writeFile: inv('fs:writeFile'), // (path, text) -> void
  },
  git: {
    // every call resolves { ok, out, error } and never rejects
    clone: inv('git:clone'), // (url, parentDir) -> { ok, out, path, error } path is null on failure
    status: inv('git:status'), // (cwd) -> { ok, isRepo, root, branch, upstream, ahead, behind, files: [{ path, index, worktree }] } paths are relative to root
    stage: inv('git:stage'), // (cwd, paths[])
    unstage: inv('git:unstage'), // (cwd, paths[])
    commit: inv('git:commit'), // (cwd, message)
    push: inv('git:push'), // (cwd, remote?) pushes the current branch to that remote (default: the branch's upstream remote, else origin)
    remotes: inv('git:remotes'), // (cwd) -> { ok, remotes: [{ name, url, repo }], current, error } repo = 'owner/name' for GitHub URLs else null; current = remote the branch tracks or null
    pull: inv('git:pull'), // (cwd)
    // status files also carry line counts: { path, index, worktree, added, deleted } (numbers vs HEAD; null for binary)
    watch: inv('git:watch'), // (cwd | null) -> void. Watch this folder for file changes (replaces any previous watch; null stops)
    onChanged: on('git:changed'), // cb() -> unsubscribe. Fired (debounced) when files under the watched folder change
    diff: inv('git:diff'), // (cwd, path relative to root) -> { ok, original, modified, error } original = HEAD text ('' if new), modified = file on disk ('' if deleted)
  },
  github: {
    status: inv('github:status'), // () -> { ok, installed, connected, user, error } via the gh CLI; never returns a token
    accounts: inv('github:accounts'), // () -> { ok, accounts: [{ user, active }], error } every account gh is logged in to on github.com
    repos: inv('github:repos'), // () -> { ok, repos: [{ nameWithOwner, account, isPrivate, updatedAt, description }], errors: [{ account, error }] } newest first, all accounts merged
    addRemote: inv('github:addRemote'), // (cwd, remoteName, nameWithOwner, account) -> { ok, out, error } adds a GitHub repo as a remote of this folder's repository, pushing as that account
    clone: inv('github:clone'), // (nameWithOwner, account, parentDir) -> { ok, out, path, existed, error } clones as that account; existed = folder was already a clone of it
  },
  pty: {
    create: inv('pty:create'), // ({ cwd, cols, rows }) -> id
    write: send('pty:write'), // (id, data)
    resize: send('pty:resize'), // (id, cols, rows)
    kill: send('pty:kill'), // (id)
    onData: on('pty:data'), // cb(id, data) -> unsubscribe
    onExit: on('pty:exit'), // cb(id) -> unsubscribe
  },
  claude: {
    listSessions: inv('claude:listSessions'), // (cwd) -> [{ id, title, mtime }] newest first
    listProjects: inv('claude:listProjects'), // () -> [{ cwd, name, sessions: [{ id, title, mtime }] }] every project folder that still exists and has saved sessions, most recent first
  },
});
