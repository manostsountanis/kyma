const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const git = require('../src/main/git.js');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kyma-git-')));
async function ok(p) {
  const r = await p;
  assert.ok(r.ok, r.error);
  return r;
}
const identity = (cwd) => Promise.all([git.run(['config', 'user.email', 't@t'], cwd), git.run(['config', 'user.name', 'T'], cwd)]);

test('validCloneUrl', () => {
  for (const u of ['https://github.com/a/b.git', 'ssh://git@host/a/b', 'git@github.com:a/b.git', '/tmp/repo.git']) assert.ok(git.validCloneUrl(u), u);
  for (const u of ['', '-u', '--upload-pack=x', 'http://x/y', 'ext::sh -c x', 'file:///x', 'git@host:-oProxy', 'relative/path', '/', 'https://x/a b']) assert.ok(!git.validCloneUrl(u), u);
});

test('repoName', () => {
  assert.strictEqual(git.repoName('https://github.com/a/kyma.git'), 'kyma');
  assert.strictEqual(git.repoName('git@github.com:a/kyma.git'), 'kyma');
  assert.strictEqual(git.repoName('/tmp/x/bare.git/'), 'bare');
  assert.strictEqual(git.repoName('https://host/..'), null);
});

test('parseStatus', () => {
  const raw = [
    '# branch.oid abc', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
    '1 M. N... 100644 100644 100644 h1 h2 a file.js',
    '2 R. N... 100644 100644 100644 h1 h2 R100 new.js', 'old.js',
    'u UU N... 100644 100644 100644 100644 h1 h2 h3 c.js',
    '? untracked.txt', '',
  ].join('\0');
  assert.deepStrictEqual(git.parseStatus(raw), {
    ok: true, isRepo: true, branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1,
    files: [
      { path: 'a file.js', index: 'M', worktree: '.' },
      { path: 'new.js', index: 'R', worktree: '.' },
      { path: 'c.js', index: 'U', worktree: 'U' },
      { path: 'untracked.txt', index: '?', worktree: '?' },
    ],
  });
});

test('not a repo', async () => {
  const r = await git.status(tmp());
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.isRepo, false);
});

test('init, status, stage, unstage, commit', async () => {
  const dir = tmp();
  await ok(git.run(['init', '-q', '-b', 'main'], dir));
  await identity(dir);
  fs.writeFileSync(path.join(dir, '-dash.txt'), 'x');
  let s = await ok(git.status(dir));
  assert.deepStrictEqual(s.files, [{ path: '-dash.txt', index: '?', worktree: '?', added: 1, deleted: 0 }]);
  assert.strictEqual(s.root, dir);

  await ok(git.stage(dir, ['-dash.txt']));
  assert.strictEqual((await git.status(dir)).files[0].index, 'A');
  await ok(git.unstage(dir, ['-dash.txt']));
  assert.strictEqual((await git.status(dir)).files[0].index, '?');
  await ok(git.stage(dir, ['-dash.txt']));

  assert.strictEqual((await git.commit(dir, '  ')).ok, false);
  await ok(git.commit(dir, 'first'));
  s = await ok(git.status(dir));
  assert.deepStrictEqual(s.files, []);
  assert.strictEqual(s.branch, 'main');
});

test('clone from local bare repo, then push', async () => {
  const base = tmp();
  const bare = path.join(base, 'origin.git');
  await ok(git.run(['init', '-q', '--bare', '-b', 'main', bare], base));

  const parent = path.join(base, 'work');
  fs.mkdirSync(parent);
  const c = await ok(git.clone(bare, parent));
  assert.strictEqual(c.path, path.join(parent, 'origin'));
  assert.strictEqual((await git.clone(bare, parent)).ok, false, 'target exists');
  assert.strictEqual((await git.clone('--upload-pack=touch /tmp/pwn', parent)).ok, false);

  await identity(c.path);
  fs.writeFileSync(path.join(c.path, 'a.txt'), 'a');
  await ok(git.stage(c.path, ['a.txt']));
  await ok(git.commit(c.path, 'a'));
  await ok(git.push(c.path));
  assert.match((await ok(git.run(['log', '--oneline', 'main'], bare))).out, /a$/);
  await ok(git.pull(c.path));

  await ok(git.run(['switch', '-q', '-c', 'feature'], c.path));
  assert.strictEqual((await git.status(c.path)).upstream, null);
  await ok(git.push(c.path)); // no upstream: pushes with -u origin feature
  const s = await ok(git.status(c.path));
  assert.strictEqual(s.upstream, 'origin/feature');
  assert.strictEqual(s.ahead, 0);
});

test('diff: modified, new, deleted, refused paths', async () => {
  const dir = tmp();
  await ok(git.run(['init', '-q', '-b', 'main'], dir));
  await identity(dir);
  assert.deepStrictEqual(await git.diff(dir, 'none.txt'), { ok: true, original: '', modified: '', error: null }, 'no commits yet');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'mod.txt'), 'old\n');
  fs.writeFileSync(path.join(dir, 'gone.txt'), 'bye\n');
  await ok(git.stage(dir, ['sub/mod.txt', 'gone.txt']));
  await ok(git.commit(dir, 'first'));
  fs.writeFileSync(path.join(dir, 'sub', 'mod.txt'), 'new\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'hi\n');
  fs.unlinkSync(path.join(dir, 'gone.txt'));

  const sub = path.join(dir, 'sub'); // relative to the root even when asked from a subfolder
  assert.deepStrictEqual(await git.diff(sub, 'sub/mod.txt'), { ok: true, original: 'old\n', modified: 'new\n', error: null });
  assert.deepStrictEqual(await git.diff(dir, 'new.txt'), { ok: true, original: '', modified: 'hi\n', error: null });
  assert.deepStrictEqual(await git.diff(dir, 'gone.txt'), { ok: true, original: 'bye\n', modified: '', error: null });

  fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([1, 0, 2]));
  assert.match((await git.diff(dir, 'bin.dat')).error, /binary/);
  for (const p of ['../x', '-p', '/etc/passwd', '', 'sub/../../x']) assert.strictEqual((await git.diff(dir, p)).ok, false, p);
  assert.strictEqual((await git.diff(tmp(), 'a')).ok, false, 'not a repo');
});

test('parseNumstat', () => {
  const raw = ['3\t1\ta file.js', '-\t-\tbin.dat', '2\t0\t', 'old.js', 'new.js', '0\t4\tgone.txt', ''].join('\0') + 'warning: noise';
  assert.deepStrictEqual([...git.parseNumstat(raw)], [
    ['a file.js', { added: 3, deleted: 1 }],
    ['bin.dat', { added: null, deleted: null }],
    ['new.js', { added: 2, deleted: 0 }],
    ['gone.txt', { added: 0, deleted: 4 }],
  ]);
});

const counts = (s) => Object.fromEntries(s.files.map((f) => [f.path, [f.index + f.worktree, f.added, f.deleted]]));

test('status line counts: no commits yet', async () => {
  const dir = tmp();
  await ok(git.run(['init', '-q', '-b', 'main'], dir));
  fs.writeFileSync(path.join(dir, 'staged.txt'), 'a\nb\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'x\ny\nz'); // no final newline still counts
  await ok(git.stage(dir, ['staged.txt']));
  assert.deepStrictEqual(counts(await ok(git.status(dir))), { 'staged.txt': ['A.', 2, 0], 'new.txt': ['??', 3, 0] });
});

test('status line counts: modified, untracked, deleted, renamed, binary', async () => {
  const dir = tmp();
  await ok(git.run(['init', '-q', '-b', 'main'], dir));
  await identity(dir);
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'mod.txt'), '1\n2\n3\n');
  fs.writeFileSync(path.join(dir, 'gone.txt'), 'a\nb\n');
  fs.writeFileSync(path.join(dir, 'old name.txt'), 'same\ncontent\nhere\n');
  fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([1, 0, 2]));
  await ok(git.stage(dir, ['.']));
  await ok(git.commit(dir, 'first'));

  fs.writeFileSync(path.join(dir, 'sub', 'mod.txt'), '1\nTWO\n3\n4\n');
  fs.unlinkSync(path.join(dir, 'gone.txt'));
  await ok(git.run(['mv', 'old name.txt', 'new name.txt'], dir));
  fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([1, 0, 3]));
  fs.writeFileSync(path.join(dir, 'fresh.js'), 'one\ntwo\n');
  fs.writeFileSync(path.join(dir, 'fresh.bin'), Buffer.from([0, 1]));
  fs.writeFileSync(path.join(dir, 'big.txt'), 'x\n'.repeat(600 * 1024));

  assert.deepStrictEqual(counts(await ok(git.status(path.join(dir, 'sub')))), {
    'bin.dat': ['.M', null, null],
    'gone.txt': ['.D', 0, 2],
    'new name.txt': ['R.', 0, 0],
    'sub/mod.txt': ['.M', 2, 1],
    'big.txt': ['??', null, null],
    'fresh.bin': ['??', null, null],
    'fresh.js': ['??', 2, 0],
  });
});

test('shouldTrigger', () => {
  for (const p of [null, 'a.js', 'src/x/y.ts', '.git/index', '.git/HEAD', '.git/refs/heads/main', '.git/packed-refs', '.gitignore']) assert.ok(git.shouldTrigger(p), p);
  for (const p of ['node_modules/a/b.js', 'web/node_modules/x', '.git/objects/ab/cd', '.git/index.lock', '.git/logs/HEAD', '.git/refs/heads/main.lock', '.git/FETCH_HEAD', '.git']) assert.ok(!git.shouldTrigger(p), p);
});

test('watch: survives a bad or vanished folder', async () => {
  const dir = tmp();
  assert.strictEqual((await git.watch(path.join(dir, 'missing'))).ok, false);
  assert.strictEqual((await git.watch('relative')).ok, false);
  await ok(git.watch(dir));
  fs.rmSync(dir, { recursive: true });
  await new Promise((r) => setTimeout(r, 300));
  await ok(git.watch(null));
});

test('githubRepo, stripUserinfo, parseRemotes', () => {
  for (const u of ['https://github.com/o/n.git', 'https://github.com/o/n', 'https://x:tok@github.com/o/n.git', 'git@github.com:o/n.git', 'ssh://git@github.com/o/n.git', 'ssh://git@github.com/o/n/']) assert.strictEqual(git.githubRepo(u), 'o/n', u);
  for (const u of ['https://gitlab.com/o/n.git', '/tmp/bare.git', 'https://github.com/o/n/extra', 'https://github.com/o', '']) assert.strictEqual(git.githubRepo(u), null, u);
  assert.strictEqual(git.stripUserinfo('https://user:secret@github.com/o/n.git'), 'https://github.com/o/n.git');
  assert.strictEqual(git.stripUserinfo('https://ghp_token@github.com/o/n.git'), 'https://github.com/o/n.git');
  assert.strictEqual(git.stripUserinfo('ssh://git:pw@host/x'), 'ssh://host/x');
  assert.strictEqual(git.stripUserinfo('ssh://git@github.com/o/n'), 'ssh://git@github.com/o/n');
  const raw = 'origin\thttps://u:p@github.com/o/n.git (fetch)\norigin\thttps://u:p@github.com/o/n.git (push)\nbak\t/tmp/b.git (fetch)\nbak\t/tmp/b.git (push)';
  assert.deepStrictEqual(git.parseRemotes(raw), [{ name: 'origin', url: 'https://github.com/o/n.git', repo: 'o/n' }, { name: 'bak', url: '/tmp/b.git', repo: null }]);
});

test('push to a chosen remote keeps the tracked upstream', async () => {
  const base = tmp();
  const [a, b] = [path.join(base, 'a.git'), path.join(base, 'b.git')];
  for (const bare of [a, b]) await ok(git.run(['init', '-q', '--bare', '-b', 'main', bare], base));
  const dir = path.join(base, 'w');
  await ok(git.run(['init', '-q', '-b', 'main', dir], base));
  await identity(dir);
  assert.deepStrictEqual(await ok(git.remotes(dir)), { ok: true, remotes: [], current: null, error: null });
  assert.match((await git.push(dir)).error, /no remote named origin/);
  await ok(git.run(['remote', 'add', 'origin', a], dir));
  await ok(git.run(['remote', 'add', 'backup', b], dir));
  fs.writeFileSync(path.join(dir, 'x.txt'), 'x');
  await ok(git.stage(dir, ['x.txt']));
  await ok(git.commit(dir, 'x'));

  await ok(git.push(dir, 'backup')); // first push: sets the upstream to where it went
  assert.strictEqual((await git.status(dir)).upstream, 'backup/main');
  assert.strictEqual((await git.remotes(dir)).current, 'backup');

  fs.writeFileSync(path.join(dir, 'y.txt'), 'y');
  await ok(git.stage(dir, ['y.txt']));
  await ok(git.commit(dir, 'y'));
  await ok(git.push(dir, 'origin')); // not the tracked remote: upstream stays
  assert.strictEqual((await git.status(dir)).upstream, 'backup/main');
  assert.match((await ok(git.run(['log', '--oneline', 'main'], a))).out, /y\n.*x$/);
  assert.match((await ok(git.run(['log', '--oneline', 'main'], b))).out, /^\w+ x$/);
  await ok(git.push(dir)); // default: the tracked remote
  assert.match((await ok(git.run(['log', '--oneline', '-1', 'main'], b))).out, / y$/);

  for (const bad of ['nope', '-f', '--mirror', '../a', 'a b', 7]) assert.strictEqual((await git.push(dir, bad)).ok, false, String(bad));
  await ok(git.run(['checkout', '-q', '--detach'], dir));
  assert.match((await git.push(dir, 'origin')).error, /Not on a branch/);
  assert.match((await git.push(tmp())).error, /Not a git repository/);
});

test('branches, createBranch, checkout', async () => {
  const base = tmp();
  const bare = path.join(base, 'o.git');
  await ok(git.run(['init', '-q', '--bare', '-b', 'main', bare], base));
  const dir = path.join(base, 'w');
  await ok(git.run(['init', '-q', '-b', 'main', dir], base));
  await identity(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  await ok(git.stage(dir, ['a.txt']));
  await ok(git.commit(dir, 'a'));
  await ok(git.run(['remote', 'add', 'origin', bare], dir));
  await ok(git.run(['push', '-q', 'origin', 'main', 'main:remote-only'], dir));
  await ok(git.run(['remote', 'set-head', 'origin', 'main'], dir));

  for (const bad of ['-x', '', '  ', 7]) assert.strictEqual((await git.createBranch(dir, bad)).ok, false, String(bad));
  await ok(git.createBranch(dir, 'feature'));
  assert.deepStrictEqual(await ok(git.branches(dir)), {
    ok: true, current: 'feature', error: null,
    branches: [{ name: 'feature', remote: false }, { name: 'main', remote: false }, { name: 'remote-only', remote: true }],
  });

  await ok(git.checkout(dir, 'main'));
  assert.strictEqual((await git.status(dir)).branch, 'main');
  await ok(git.checkout(dir, 'remote-only')); // creates the local tracking branch
  const s = await ok(git.status(dir));
  assert.strictEqual(s.branch, 'remote-only');
  assert.strictEqual(s.upstream, 'origin/remote-only');
  assert.strictEqual((await git.checkout(dir, '-f')).ok, false);
  assert.strictEqual((await git.checkout(dir, 'nope')).ok, false);
  assert.strictEqual((await git.branches(tmp())).ok, false, 'not a repo');
});

test('discard: tracked, staged new, untracked; others left alone', async () => {
  const dir = tmp();
  await ok(git.run(['init', '-q', '-b', 'main'], dir));
  await identity(dir);
  fs.mkdirSync(path.join(dir, 'sub'));
  for (const f of ['mod.txt', 'keep.txt', 'gone.txt', '*.txt']) fs.writeFileSync(path.join(dir, f), 'old\n');
  await ok(git.stage(dir, ['.']));
  await ok(git.commit(dir, 'first'));

  fs.writeFileSync(path.join(dir, 'mod.txt'), 'new\n');
  await ok(git.stage(dir, ['mod.txt']));
  fs.writeFileSync(path.join(dir, 'mod.txt'), 'newer\n'); // staged and unstaged changes
  fs.unlinkSync(path.join(dir, 'gone.txt'));
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'dirty\n');
  fs.writeFileSync(path.join(dir, '*.txt'), 'dirty\n');
  fs.writeFileSync(path.join(dir, 'sub', 'staged-new.txt'), 'x\n');
  await ok(git.stage(dir, ['sub/staged-new.txt']));
  fs.writeFileSync(path.join(dir, 'sub', 'staged-new.txt'), 'y\n');
  fs.writeFileSync(path.join(dir, 'untracked.txt'), 'u\n');
  fs.writeFileSync(path.join(dir, 'other-new.txt'), 'u\n');

  await ok(git.discard(path.join(dir, 'sub'), ['mod.txt', 'gone.txt', 'sub/staged-new.txt', 'untracked.txt']));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'mod.txt'), 'utf8'), 'old\n');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'gone.txt'), 'utf8'), 'old\n');
  assert.ok(!fs.existsSync(path.join(dir, 'sub', 'staged-new.txt')));
  assert.ok(!fs.existsSync(path.join(dir, 'untracked.txt')));
  assert.deepStrictEqual(counts(await ok(git.status(dir))), { '*.txt': ['.M', 1, 1], 'keep.txt': ['.M', 1, 1], 'other-new.txt': ['??', 1, 0] });

  await ok(git.discard(dir, ['*.txt'])); // literal: does not match keep.txt
  assert.deepStrictEqual(Object.keys(counts(await git.status(dir))), ['keep.txt', 'other-new.txt']);
  for (const bad of [[], ['../x'], ['/etc/passwd'], [''], 'a']) assert.strictEqual((await git.discard(dir, bad)).ok, false, JSON.stringify(bad));
});

test('discard with no commits yet', async () => {
  const dir = tmp();
  await ok(git.run(['init', '-q', '-b', 'main'], dir));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b');
  await ok(git.stage(dir, ['a.txt']));
  await ok(git.discard(dir, ['a.txt']));
  assert.ok(!fs.existsSync(path.join(dir, 'a.txt')));
  assert.deepStrictEqual(Object.keys(counts(await git.status(dir))), ['b.txt']);
});

test('pull: diverged branches are rebased; a conflict changes nothing', async () => {
  const bare = tmp();
  await ok(git.run(['init', '-q', '--bare', '-b', 'main'], bare));
  const mk = async () => { const c = await ok(git.clone(bare, tmp())); await identity(c.path); return c.path; };
  const a = await mk();
  const commit = async (dir, file, text, m) => { fs.writeFileSync(path.join(dir, file), text); await ok(git.run(['add', '-A'], dir)); await ok(git.commit(dir, m)); };
  await commit(a, 'f.txt', 'base\n', 'base');
  await ok(git.push(a));
  const b = await mk();
  await commit(a, 'a.txt', 'a\n', 'from a');
  await ok(git.push(a));
  await commit(b, 'b.txt', 'b\n', 'from b');
  await ok(git.pull(b)); // different files: rebased
  assert.match((await ok(git.run(['log', '--format=%s'], b))).out, /^from b\nfrom a\nbase$/);
  await ok(git.push(b));

  await commit(b, 'f.txt', 'b side\n', 'b edits f');
  await ok(git.push(b));
  await commit(a, 'f.txt', 'a side\n', 'a edits f');
  const head = (await ok(git.run(['rev-parse', 'HEAD'], a))).out;
  const r = await git.pull(a);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /same lines/);
  assert.strictEqual((await ok(git.run(['rev-parse', 'HEAD'], a))).out, head);
  assert.strictEqual((await ok(git.status(a))).files.length, 0); // not left mid-rebase
});
