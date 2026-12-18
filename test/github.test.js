const test = require('node:test');
const assert = require('node:assert');
const { decide } = require('../src/main/github.js');

const fail = (message, code = 1) => Object.assign(new Error(message), { code });

test('gh missing -> installed false', () => {
  const r = decide(fail('spawn gh ENOENT', 'ENOENT'), '', '');
  assert.deepStrictEqual(r, { ok: true, installed: false, connected: false, user: null });
});

test('login printed -> connected with that user', () => {
  assert.deepStrictEqual(decide(null, 'octo-cat\n', ''), { ok: true, installed: true, connected: true, user: 'octo-cat' });
});

test('not logged in -> connected false, no error', () => {
  const r = decide(fail('Command failed'), '', 'To get started with GitHub CLI, please run:  gh auth login\n');
  assert.deepStrictEqual(r, { ok: true, installed: true, connected: false, user: null });
  assert.strictEqual(decide(fail('x'), '', 'HTTP 401: Bad credentials').connected, false);
});

test('other failures -> ok false with first stderr line', () => {
  const r = decide(fail('Command failed'), '', 'error connecting to api.github.com\ncheck your internet connection');
  assert.deepStrictEqual(r, { ok: false, installed: true, connected: false, user: null, error: 'error connecting to api.github.com' });
});

test('odd stdout is never trusted as a login', () => {
  assert.strictEqual(decide(null, 'some <html> junk', '').connected, false);
});

const { scrub, parseAccounts, mapRepos, mergeRepos, validName, sameRepo, credentialHelper } = require('../src/main/github.js');

test('parseAccounts keeps github.com logins with their active flag', () => {
  const json = JSON.stringify({ hosts: { 'github.com': [
    { login: 'alice', active: true, state: 'success' },
    { login: 'bob-2', active: false, state: 'failure' },
    { login: '-bad', active: false },
  ], 'ghe.io': [{ login: 'x', active: true }] } });
  assert.deepStrictEqual(parseAccounts(json), [{ user: 'alice', active: true }, { user: 'bob-2', active: false }]);
  assert.deepStrictEqual(parseAccounts('{"hosts":{}}'), []);
  assert.throws(() => parseAccounts('not json'));
});

test('mapRepos maps REST rows to the contract and drops odd names', () => {
  const rows = [
    { full_name: 'alice/app', private: true, pushed_at: '2026-01-02T00:00:00Z', updated_at: '2025-01-01T00:00:00Z', description: null, extra: 1 },
    { full_name: '../evil', private: false },
  ];
  assert.deepStrictEqual(mapRepos(rows, 'alice'), [{ nameWithOwner: 'alice/app', account: 'alice', isPrivate: true, updatedAt: '2026-01-02T00:00:00Z', description: '' }]);
  assert.deepStrictEqual(mapRepos({ message: 'x' }, 'alice'), []);
});

test('mergeRepos de-duplicates, prefers the owner, sorts newest first', () => {
  const r = (nwo, account, updatedAt) => ({ nameWithOwner: nwo, account, isPrivate: false, updatedAt, description: '' });
  const merged = mergeRepos([
    [r('Bob/shared', 'alice', '2026-03-01'), r('org/tool', 'alice', '2026-01-01'), r('alice/a', 'alice', '2026-02-01')],
    [r('bob/shared', 'bob', '2026-03-01'), r('org/tool', 'bob', '2026-01-01')],
  ]);
  assert.deepStrictEqual(merged.map((x) => `${x.nameWithOwner}@${x.account}`), ['bob/shared@bob', 'alice/a@alice', 'org/tool@alice']);
});

test('validName accepts owner/name only', () => {
  for (const ok of ['a/b', 'octo-cat/my.repo_1', 'A1/.github', 'x/y-']) assert.ok(validName(ok), ok);
  for (const bad of ['-a/b', 'x/-y', 'a/..', 'a/.', 'a/b/c', 'a', 'a/b..c', 'a b/c', 'a/b c', 'a/b;rm', 'https://github.com/a/b', '', null, 'a_b/c']) assert.ok(!validName(bad), String(bad));
});

test('sameRepo matches the usual remote forms', () => {
  for (const u of ['https://github.com/a/b.git', 'https://github.com/A/B', 'https://u@github.com/a/b.git\n', 'git@github.com:a/b.git', 'ssh://git@github.com/a/b']) assert.ok(sameRepo(u, 'a/b'), u);
  for (const u of ['https://github.com/a/bc.git', 'https://gitlab.com/a/b.git', '', 'https://github.com/x/a/b']) assert.ok(!sameRepo(u, 'a/b'), u);
});

test('scrub removes tokens and keeps one line', () => {
  const t = 'gho_' + 'A'.repeat(36);
  assert.strictEqual(scrub(`HTTP 401 for ${t}\nmore`), 'HTTP 401 for ***');
  assert.strictEqual(scrub('secret-value leaked', ['secret-value']), '*** leaked');
  assert.strictEqual(scrub('github_pat_' + 'x'.repeat(30)), '***');
  assert.strictEqual(scrub(''), 'failed');
});

test('credentialHelper names the account and refuses odd logins', () => {
  const h = credentialHelper('bob-2');
  assert.match(h, /^!f\(\) \{/);
  assert.match(h, /gh auth token --hostname github\.com --user bob-2\)/);
  assert.throws(() => credentialHelper('bob; rm -rf ~'));
});

const { remoteConfig, REMOTE } = require('../src/main/github.js');

test('remoteConfig scopes the helper to that repository URL, reset first', () => {
  const c = remoteConfig('Bob-2/my.repo', 'bob-2');
  assert.strictEqual(c.url, 'https://github.com/Bob-2/my.repo.git');
  assert.strictEqual(c.key, 'credential.https://github.com/Bob-2/my.repo.git.helper');
  assert.deepStrictEqual(c.values, ['', credentialHelper('bob-2')]);
  assert.throws(() => remoteConfig('a/b', 'x;y'));
});

test('REMOTE accepts plain remote names only', () => {
  for (const ok of ['origin', 'bob-2', 'a.b_c', 'X1']) assert.ok(REMOTE.test(ok), ok);
  for (const bad of ['-f', '--mirror', '', 'a b', 'a/b', '.x', 'a'.repeat(41), 'a\nb']) assert.ok(!REMOTE.test(bad), bad);
});

test('addRemote refuses bad input before touching git', async () => {
  const { addRemote } = require('../src/main/github.js');
  const os = require('os');
  assert.match((await addRemote(os.tmpdir(), 'x', '../evil', 'a')).error, /owner\/name/);
  assert.match((await addRemote(os.tmpdir(), '-f', 'a/b', 'a')).error, /remote name/);
  assert.match((await addRemote('relative', 'x', 'a/b', 'a')).error, /Open a folder/);
  const dir = require('fs').mkdtempSync(require('path').join(os.tmpdir(), 'kyma-gh-'));
  assert.match((await addRemote(dir, 'x', 'a/b', 'a')).error, /not inside a git repository/);
});
