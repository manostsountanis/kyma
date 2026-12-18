const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const search = require('../src/main/search.js');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kyma-search-')));
function tree(root, files) {
  for (const [p, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), body);
  }
  return root;
}
const FILES = {
  'src/app.js': 'const x = A.B(1);\nnothing here\n',
  'README.md': 'call a.b( here\n',
  'node_modules/dep/index.js': 'a.b(\n',
  '.cache/x.txt': 'a.b(\n',
  'aXb(.txt': 'aXb( is not a literal match\n',
};

test('non-repo: files skip node_modules and dot-directories', async () => {
  const r = await search.files(tree(tmp(), FILES));
  assert.ok(r.ok, r.error);
  assert.deepStrictEqual(r.files.sort(), ['README.md', 'aXb(.txt', 'src/app.js']);
  assert.strictEqual(r.truncated, false);
});

test('non-repo: literal, case-insensitive text search', async () => {
  const r = await search.text(tree(tmp(), FILES), 'a.b(');
  assert.ok(r.ok, r.error);
  assert.deepStrictEqual(r.matches.sort((a, b) => a.path.localeCompare(b.path)), [
    { path: 'README.md', line: 1, text: 'call a.b( here' },
    { path: 'src/app.js', line: 1, text: 'const x = A.B(1);' },
  ]);
});

test('repo: gitignored files excluded, untracked included', async () => {
  const root = tree(tmp(), { ...FILES, '.gitignore': 'node_modules\nsecret.txt\n', 'secret.txt': 'a.b(\n' });
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', 'src/app.js'], { cwd: root });
  const f = await search.files(root);
  assert.ok(f.ok, f.error);
  assert.deepStrictEqual(f.files.sort(), ['.cache/x.txt', '.gitignore', 'README.md', 'aXb(.txt', 'src/app.js']);
  const t = await search.text(root, 'A.b(');
  assert.ok(t.ok, t.error);
  assert.deepStrictEqual(t.matches.map((m) => `${m.path}:${m.line}`).sort(), ['.cache/x.txt:1', 'README.md:1', 'src/app.js:1']);
  assert.strictEqual(t.matches.find((m) => m.path === 'src/app.js').text, 'const x = A.B(1);');
});

test('repo: no matches and a query starting with a dash', async () => {
  const root = tree(tmp(), { 'a.txt': 'x --force y\n' });
  execFileSync('git', ['init', '-q'], { cwd: root });
  assert.deepStrictEqual(await search.text(root, 'zzz-none'), { ok: true, matches: [], truncated: false, error: null });
  const r = await search.text(root, '--force');
  assert.deepStrictEqual(r.matches, [{ path: 'a.txt', line: 1, text: 'x --force y' }]);
});

test('empty query', async () => {
  assert.deepStrictEqual(await search.text(tmp(), '   '), { ok: true, matches: [], truncated: false, error: null });
});

test('truncation', async () => {
  const body = 'hit\n'.repeat(search.MAX_MATCHES + 5);
  const plain = tree(tmp(), { 'a.txt': body });
  const r1 = await search.text(plain, 'HIT');
  assert.strictEqual(r1.matches.length, search.MAX_MATCHES);
  assert.strictEqual(r1.truncated, true);
  const repo = tree(tmp(), { 'a.txt': body });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const r2 = await search.text(repo, 'hit');
  assert.ok(r2.ok, r2.error);
  assert.strictEqual(r2.matches.length, search.MAX_MATCHES);
  assert.strictEqual(r2.truncated, true);
  const w = await search.walk(tree(tmp(), { a: '', b: '', c: '' }), 2);
  assert.deepStrictEqual([w.files.length, w.truncated], [2, true]);
});
