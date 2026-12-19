// Git over the system `git` binary. Every handler resolves { ok, out, error } and never rejects.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { readFile, MAX_BYTES } = require('./fs.js');

const AUTH_HINT = 'Git could not authenticate. Run `gh auth login` in the terminal (or set up an SSH key), then try again.';

// Apps launched from Finder get a minimal PATH, so credential helpers like gh would not be found.
const ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0', // a missing credential fails instead of waiting for a prompt nobody can see
  GIT_OPTIONAL_LOCKS: '0', // status must not rewrite .git/index, or the watcher would see its own refresh and loop
  PATH: process.platform === 'win32' ? process.env.PATH : [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':'),
};

// timeout 0 = none: a push, pull or clone of a big repository legitimately takes longer than any fixed limit.
function run(args, cwd, timeout = 5 * 60 * 1000) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, env: ENV, maxBuffer: 32 * 1024 * 1024, timeout }, (err, stdout, stderr) => {
      const out = `${stdout}${stderr}`.trim();
      if (!err) return resolve({ ok: true, out, error: null });
      let error = err.killed ? `Stopped: git ${args[0]} took longer than ${timeout / 60000} minutes.` : out || err.message;
      if (/terminal prompts disabled|could not read (Username|Password)|Authentication failed|Permission denied \(publickey/i.test(error)) error += `\n${AUTH_HINT}`;
      resolve({ ok: false, out, error });
    });
  });
}

// Fast-forward when possible. When both sides have new commits, replay the local ones on top of the
// remote ones; if they touch the same lines, undo that and say so instead of leaving a half-done rebase.
async function pull(cwd) {
  const r = await run(['pull', '--ff-only'], cwd, 0);
  if (r.ok || !/fast-forward|diverg/i.test(r.error)) return r;
  const rb = await run(['pull', '--rebase'], cwd, 0);
  if (rb.ok) return rb;
  if (!/conflict/i.test(rb.error)) return rb; // e.g. uncommitted changes: git refused before starting
  await run(['rebase', '--abort'], cwd);
  return { ok: false, out: rb.out, error: 'Pull stopped: your commits and the new commits on the remote change the same lines. Nothing was changed. Ask Claude in the terminal to merge them, or resolve it with git.' };
}

function validCloneUrl(url) {
  if (typeof url !== 'string' || !url || url.startsWith('-') || /\s/.test(url)) return false;
  return /^https:\/\/[^/]+\/./.test(url) || /^ssh:\/\/[^/]+\/./.test(url) || /^[\w.-]+@[\w.-]+:[^/-]/.test(url) || (path.isAbsolute(url) && url.length > 1);
}

function repoName(url) {
  const name = url.replace(/[/\\]+$/, '').split(/[/:]/).pop().replace(/\.git$/, '');
  return !name || name === '.' || name === '..' || name.startsWith('-') ? null : name;
}

// Parses `git status --porcelain=v2 --branch -z --untracked-files=all`.
function parseStatus(raw) {
  const r = { ok: true, isRepo: true, branch: '', upstream: null, ahead: 0, behind: 0, files: [] };
  const parts = raw.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) continue;
    if (line.startsWith('# branch.head ')) r.branch = line.slice(14);
    else if (line.startsWith('# branch.upstream ')) r.upstream = line.slice(18);
    else if (line.startsWith('# branch.ab ')) {
      const [, a, b] = line.match(/\+(\d+) -(\d+)/) || [];
      r.ahead = +a || 0;
      r.behind = +b || 0;
    } else if (line[0] === '?') r.files.push({ path: line.slice(2), index: '?', worktree: '?' });
    else if (line[0] === '1' || line[0] === '2' || line[0] === 'u') {
      const fieldCount = { 1: 8, 2: 9, u: 10 }[line[0]];
      const fields = line.split(' ');
      r.files.push({ path: fields.slice(fieldCount).join(' '), index: fields[1][0], worktree: fields[1][1] });
      if (line[0] === '2') i++; // rename/copy: the original path follows as its own NUL-terminated entry
    }
  }
  return r;
}

// Parses `git diff --numstat -z` into path -> { added, deleted }; binary files get null counts.
// A rename is "a\td\t\0old\0new\0", so the counts belong to the new path.
function parseNumstat(raw) {
  const counts = new Map();
  const parts = raw.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
    if (!m) continue;
    let file = m[3];
    if (!file) { file = parts[i + 2]; i += 2; }
    const bin = m[1] === '-';
    counts.set(file, { added: bin ? null : +m[1], deleted: bin ? null : +m[2] });
  }
  return counts;
}

const COUNT_LIMIT = 1024 * 1024;
const UNTRACKED_COUNT_MAX = 1000; // shortcut: later untracked files get null counts; raise if anyone has more new files at once

// Lines in a new file, counted the way git counts them; null for large or binary files.
async function countLines(file) {
  try {
    const st = await fs.promises.stat(file);
    if (!st.isFile() || st.size > COUNT_LIMIT) return null;
    const buf = await fs.promises.readFile(file);
    if (buf.subarray(0, 8192).includes(0)) return null;
    let n = 0;
    for (const b of buf) if (b === 10) n++;
    return buf.length && buf[buf.length - 1] !== 10 ? n + 1 : n;
  } catch {
    return null;
  }
}

async function status(cwd) {
  const top = await run(['rev-parse', '--show-toplevel'], cwd);
  if (!top.ok) return /not a git repository/i.test(top.error) ? { ok: true, isRepo: false, out: '', error: null } : top;
  const root = top.out;
  const numstat = (base) => run(['diff', '--numstat', '-z', '--no-ext-diff', base, '--'], root);
  const [s, n] = await Promise.all([run(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'], cwd), numstat('HEAD')]);
  if (!s.ok) return s;
  let counts = n.ok ? parseNumstat(n.out) : new Map();
  if (!n.ok && /# branch\.oid \(initial\)/.test(s.out)) {
    // No commits yet: compare with the empty tree instead of HEAD.
    const empty = await run(['hash-object', '-t', 'tree', require('os').devNull], root);
    if (empty.ok) counts = parseNumstat((await numstat(empty.out)).out);
  }
  const r = parseStatus(s.out);
  let untracked = 0;
  await Promise.all(r.files.map(async (f) => {
    const c = f.index === '?' ? { added: untracked++ < UNTRACKED_COUNT_MAX ? await countLines(path.join(root, f.path)) : null, deleted: 0 } : counts.get(f.path);
    f.added = c ? c.added : null;
    f.deleted = c && c.added !== null ? c.deleted : null;
  }));
  return { ...r, root, out: '', error: null };
}

// Status paths are relative to the repo root, so path commands run there, not in a subfolder.
async function inRoot(cwd, args, paths) {
  if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || !p)) return { ok: false, out: '', error: 'No files given.' };
  const top = await run(['rev-parse', '--show-toplevel'], cwd);
  return top.ok ? run([...args, '--', ...paths], top.out) : top;
}

async function clone(url, parentDir) {
  if (!validCloneUrl(url)) return { ok: false, out: '', error: 'Use an https://, ssh://, git@host:path URL or an absolute local path.' };
  const name = repoName(url);
  if (!name) return { ok: false, out: '', error: 'Could not work out a folder name from that URL.' };
  if (typeof parentDir !== 'string' || !path.isAbsolute(parentDir)) return { ok: false, out: '', error: 'Choose a folder to clone into.' };
  const target = path.join(parentDir, name);
  if (fs.existsSync(target)) return { ok: false, out: '', error: `${target} already exists.` };
  const r = await run(['clone', '--', url, target], parentDir, 0);
  return { ...r, path: r.ok ? target : null };
}

const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,99}$/;

// Pure: 'owner/name' for a github.com remote URL (https, ssh or scp form), else null.
function githubRepo(url) {
  const m = String(url || '').trim().match(/^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i);
  return m ? m[1] : null;
}

// Pure: drops credentials from a URL: any userinfo on http(s) (a token can be the user name), user:pass elsewhere.
const stripUserinfo = (url) => url.replace(/^(https?:\/\/)[^@/]*@/i, '$1').replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/:]*:[^@/]*@/i, '$1');

// Pure: `git remote -v` -> [{ name, url, repo }] using the push URLs.
function parseRemotes(raw) {
  return String(raw).split('\n').map((l) => l.match(/^(\S+)\t(.+) \(push\)$/)).filter(Boolean)
    .map(([, name, url]) => ({ name, url: stripUserinfo(url), repo: githubRepo(url) }));
}

// The current branch (null when detached) and the remote it tracks (null when none).
async function tracking(cwd) {
  const b = await run(['symbolic-ref', '--short', '-q', 'HEAD'], cwd);
  const branch = b.ok && b.out ? b.out : null;
  const r = branch ? await run(['config', '--get', `branch.${branch}.remote`], cwd) : null;
  return { branch, remote: r?.ok && r.out ? r.out : null };
}

async function remotes(cwd) {
  const r = await run(['remote', '-v'], cwd);
  if (!r.ok) return { ok: false, remotes: [], current: null, error: r.error };
  const list = parseRemotes(r.out);
  const { remote } = await tracking(cwd);
  return { ok: true, remotes: list, current: list.some((x) => x.name === remote) ? remote : null, error: null };
}

async function push(cwd, remote) {
  const fail = (error) => ({ ok: false, out: '', error });
  const top = await run(['rev-parse', '--show-toplevel'], cwd);
  if (!top.ok) return fail(/not a git repository/i.test(top.error) ? 'Not a git repository.' : top.error);
  const [{ branch, remote: tracked }, list] = await Promise.all([tracking(cwd), remotes(cwd)]);
  if (!branch) return fail('Not on a branch.');
  if (remote != null && (typeof remote !== 'string' || !REMOTE_NAME.test(remote))) return fail('Invalid remote name.');
  const target = remote ?? tracked ?? 'origin';
  if (!list.remotes.some((x) => x.name === target)) return fail(`This repository has no remote named ${target}.`);
  // -u only when nothing is tracked yet: pushing to a second repository must not change where Pull comes from.
  if (target === tracked) return run(['push', target], cwd, 0);
  return run(['push', ...(tracked ? [] : ['-u']), target, branch], cwd, 0);
}

function commit(cwd, message) {
  if (typeof message !== 'string' || !message.trim()) return Promise.resolve({ ok: false, out: '', error: 'Write a commit message first.' });
  return run(['commit', '-m', message], cwd);
}

// `git show` output as raw bytes: run() merges and trims stdout/stderr, which would corrupt file text.
function show(spec, cwd) {
  return new Promise((resolve) => {
    execFile('git', ['show', spec], { cwd, env: ENV, encoding: 'buffer', maxBuffer: MAX_BYTES + 1, timeout: 30 * 1000 }, (err, stdout, stderr) => {
      if (!err) return resolve({ ok: true, buf: stdout });
      const error = String(stderr).trim() || err.message;
      // A new file, or a repo with no commits yet, has no HEAD version.
      if (/exists on disk, but not in|does not exist in|invalid object name 'HEAD'|bad revision 'HEAD/i.test(error)) return resolve({ ok: true, buf: Buffer.alloc(0) });
      resolve({ ok: false, error: /maxBuffer/i.test(error) ? 'The HEAD version is too large to show (limit 5 MB).' : error });
    });
  });
}

async function diff(cwd, rel) {
  const fail = (error) => ({ ok: false, original: '', modified: '', error });
  if (typeof rel !== 'string' || !rel || rel.startsWith('-') || path.isAbsolute(rel)) return fail('Invalid path.');
  const top = await run(['rev-parse', '--show-toplevel'], cwd);
  if (!top.ok) return fail(top.error);
  const file = path.resolve(top.out, rel);
  if (!file.startsWith(top.out + path.sep)) return fail('Path is outside the repository.');
  const relPosix = path.relative(top.out, file).split(path.sep).join('/');

  const head = await show(`HEAD:${relPosix}`, top.out);
  if (!head.ok) return fail(head.error);
  if (head.buf.subarray(0, 8192).includes(0)) return fail('File looks binary; there is no text diff to show.');
  let modified = '';
  try {
    modified = await readFile(file);
  } catch (e) {
    if (e.code !== 'ENOENT') return fail(/binary/.test(e.message) ? 'File looks binary; there is no text diff to show.' : e.message);
  }
  return { ok: true, original: head.buf.toString('utf8'), modified, error: null };
}

async function branches(cwd) {
  const r = await run(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'], cwd);
  if (!r.ok) return { ok: false, current: null, branches: [], error: r.error };
  const local = [], remote = new Set();
  for (const ref of r.out.split('\n')) {
    if (ref.startsWith('refs/heads/')) local.push(ref.slice(11));
    // shortcut: assumes remote names without '/', which is what `git remote add` users nearly always pick
    else if (ref.startsWith('refs/remotes/')) remote.add(ref.split('/').slice(3).join('/'));
  }
  remote.delete('HEAD');
  for (const n of local) remote.delete(n);
  const { branch } = await tracking(cwd);
  return { ok: true, current: branch, branches: [...local.map((name) => ({ name, remote: false })), ...[...remote].map((name) => ({ name, remote: true }))], error: null };
}

const badName = (name) => typeof name !== 'string' || !name.trim() || name.startsWith('-');

// `git switch` creates the tracking branch for a remote-only name and refuses to overwrite local changes.
const checkout = (cwd, name) => (badName(name) ? Promise.resolve({ ok: false, out: '', error: 'Invalid branch name.' }) : run(['switch', name], cwd));
const createBranch = (cwd, name) => (badName(name) ? Promise.resolve({ ok: false, out: '', error: 'Invalid branch name.' }) : run(['switch', '-c', name.trim()], cwd));

// Tracked files go back to HEAD; files HEAD does not have are unstaged and deleted. Only the given paths are touched.
async function discard(cwd, paths) {
  const fail = (error) => ({ ok: false, out: '', error });
  if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || !p || path.isAbsolute(p))) return fail('No files given.');
  const top = await run(['rev-parse', '--show-toplevel'], cwd);
  if (!top.ok) return top;
  const root = top.out;
  if (paths.some((p) => !path.resolve(root, p).startsWith(root + path.sep))) return fail('Path is outside the repository.');
  // --literal-pathspecs: a file named `*.js` must not match every .js file.
  const lit = (args, files) => run(['--literal-pathspecs', ...args, '--', ...files], root);
  const inHead = await lit(['ls-tree', '-r', '--name-only', '-z', 'HEAD'], paths); // fails when there are no commits: then nothing is tracked
  const tracked = new Set(inHead.ok ? inHead.out.split('\0').filter(Boolean) : []);
  const old = paths.filter((p) => tracked.has(p)), fresh = paths.filter((p) => !tracked.has(p));
  const outs = [];
  if (old.length) {
    const r = await lit(['restore', '--source=HEAD', '--staged', '--worktree'], old);
    if (!r.ok) return r;
    outs.push(r.out);
  }
  if (fresh.length) {
    const r = await lit(['rm', '--cached', '-f', '-q', '--ignore-unmatch'], fresh);
    if (!r.ok) return r;
    try {
      await Promise.all(fresh.map((p) => fs.promises.rm(path.join(root, p), { force: true })));
    } catch (e) {
      return fail(e.message);
    }
  }
  return { ok: true, out: outs.filter(Boolean).join('\n'), error: null };
}

const api = {
  clone,
  branches,
  checkout,
  createBranch,
  discard,
  status,
  stage: (cwd, paths) => inRoot(cwd, ['add', '-A'], paths),
  unstage: (cwd, paths) => inRoot(cwd, ['reset', '-q'], paths),
  commit,
  push,
  remotes,
  pull,
  diff,
};

// Folder watcher: one at a time, debounced, and quiet about what cannot change the status.
const WATCH_DEBOUNCE = 400;
const WATCH_MAX_WAIT = 1000; // a steady stream of writes still reports about once a second

// rel is relative to the watched folder (null when the OS does not say which file changed).
function shouldTrigger(rel) {
  if (rel == null) return true;
  const parts = String(rel).split(/[\\/]/);
  if (parts.includes('node_modules')) return false;
  const g = parts.indexOf('.git');
  if (g < 0) return true;
  const inside = parts.slice(g + 1);
  if (inside[inside.length - 1]?.endsWith('.lock')) return false;
  return inside[0] === 'refs' || (inside.length === 1 && ['index', 'HEAD', 'packed-refs'].includes(inside[0]));
}

let getWin = () => null;
let watcher = null;
let timer = null;
let firstEvent = 0;

function stopWatch() {
  clearTimeout(timer);
  timer = null;
  if (watcher) watcher.close();
  watcher = null;
}

function notify() {
  timer = null;
  const w = getWin();
  if (w && !w.isDestroyed()) w.webContents.send('git:changed');
  else stopWatch();
}

function schedule() {
  const now = Date.now();
  if (!timer) firstEvent = now;
  clearTimeout(timer);
  timer = setTimeout(notify, Math.max(0, Math.min(WATCH_DEBOUNCE, firstEvent + WATCH_MAX_WAIT - now)));
}

async function watch(dir) {
  stopWatch();
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return { ok: dir == null, out: '', error: dir == null ? null : 'Invalid folder.' };
  try {
    const w = fs.watch(dir, { recursive: true }, (_ev, name) => shouldTrigger(name) && schedule());
    w.on('error', () => watcher === w && stopWatch()); // e.g. the folder was deleted
    watcher = w;
    return { ok: true, out: '', error: null };
  } catch (e) {
    return { ok: false, out: '', error: e.message };
  }
}

exports.register = (getWindow) => {
  const { ipcMain, app } = require('electron');
  if (getWindow) getWin = getWindow;
  for (const [name, fn] of Object.entries({ ...api, watch })) {
    ipcMain.handle(`git:${name}`, (_e, ...a) => fn(...a).catch((e) => ({ ok: false, out: '', error: String(e && e.message) })));
  }
  app.on('browser-window-created', (_e, w) => w.on('closed', stopWatch));
  app.on('before-quit', stopWatch);
};

Object.assign(exports, { run, validCloneUrl, repoName, githubRepo, stripUserinfo, parseRemotes, parseStatus, parseNumstat, shouldTrigger, watch, stopWatch }, api);
