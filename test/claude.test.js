const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { encodePath, extractTitle, listSessions, cwdOf, scanProjects } = require('../src/main/claude.js');

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const ID3 = '33333333-3333-4333-8333-333333333333';
const jsonl = (...rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const user = (content, extra = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });

test('encodePath replaces every non-alphanumeric char with -', () => {
  assert.strictEqual(encodePath('/Users/me'), '-Users-me');
  assert.strictEqual(encodePath('/Users/me/My Project.v2/a_b'), '-Users-me-My-Project-v2-a-b');
});

test('extractTitle prefers latest custom title, then ai title, then first real prompt', () => {
  const custom = jsonl({ type: 'custom-title', customTitle: 'old' }, { type: 'ai-title', aiTitle: 'ai' }, { type: 'custom-title', customTitle: 'new' });
  assert.strictEqual(extractTitle(custom, custom), 'new');
  const ai = jsonl(user('hello'), { type: 'ai-title', aiTitle: 'Fix login bug' });
  assert.strictEqual(extractTitle(ai, ai), 'Fix login bug');
  const head = jsonl(
    { type: 'file-history-snapshot' },
    user('<command-name>/clear</command-name>'),
    user('injected', { isMeta: true }),
    user([{ type: 'tool_result', content: 'x' }]),
    user([{ type: 'image' }, { type: 'text', text: 'Add a\n  dark mode toggle' }]),
    user('second prompt'),
  );
  assert.strictEqual(extractTitle(head, ''), 'Add a dark mode toggle');
  assert.strictEqual(extractTitle('{"broken', ''), 'Untitled session');
  const long = extractTitle(jsonl(user('x'.repeat(200))), '');
  assert.ok(long.length <= 80 && !long.includes('\n'));
});

test('listSessions: newest first, uuid names only, missing dir is empty', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kyma-claude-'));
  const cwd = '/tmp/some project';
  const dir = path.join(base, encodePath(cwd));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, `${ID1}.jsonl`), jsonl(user('older one')));
  fs.writeFileSync(path.join(dir, `${ID2}.jsonl`), jsonl(user('first')) + 'x'.repeat(200 * 1024) + '\n' + jsonl({ type: 'ai-title', aiTitle: 'Big file' }));
  fs.writeFileSync(path.join(dir, `${ID3}.jsonl`), '');
  fs.writeFileSync(path.join(dir, 'agent-abc.jsonl'), jsonl(user('nope')));
  fs.mkdirSync(path.join(dir, ID1)); // Claude Code keeps per-session subdirs next to the files
  fs.utimesSync(path.join(dir, `${ID1}.jsonl`), 1000, 1000);
  fs.utimesSync(path.join(dir, `${ID2}.jsonl`), 3000, 3000);
  fs.utimesSync(path.join(dir, `${ID3}.jsonl`), 2000, 2000);

  const list = await listSessions(base, cwd);
  assert.deepStrictEqual(list.map((s) => [s.id, s.title]), [
    [ID2, 'Big file'],
    [ID3, 'Untitled session'],
    [ID1, 'older one'],
  ]);
  assert.strictEqual(list[0].mtime, 3000 * 1000);
  assert.deepStrictEqual(await listSessions(base, '/nope'), []);
  fs.rmSync(base, { recursive: true });
});

test('cwdOf returns the first cwd in the head chunk', () => {
  assert.strictEqual(cwdOf(jsonl({ type: 'file-history-snapshot' }, user('a', { cwd: '/x/one' }), user('b', { cwd: '/x/two' }))), '/x/one');
  assert.strictEqual(cwdOf(jsonl(user('a')) + '{"cwd":"/cut'), null);
});

test('scanProjects: real folders only, cwd from the sessions, newest project first', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kyma-claude-'));
  const live = fs.mkdtempSync(path.join(os.tmpdir(), 'kyma-proj '));
  const older = fs.mkdtempSync(path.join(os.tmpdir(), 'kyma-proj2_'));
  const write = (dirName, id, rows, t) => {
    const dir = path.join(base, dirName);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), jsonl(...rows));
    fs.utimesSync(path.join(dir, `${id}.jsonl`), t, t);
  };
  write(encodePath(live), ID1, [{ type: 'file-history-snapshot' }, user('alpha', { cwd: live })], 5000);
  write(encodePath(live), ID2, [user('beta', { cwd: live })], 6000);
  write(encodePath(older), ID3, [user('gamma', { cwd: older })], 4000);
  write(encodePath('/gone/away'), ID1, [user('x', { cwd: '/gone/away' })], 9000); // folder deleted
  write(`ssh-${ID2}`, ID1, [user('x', { cwd: live })], 9000);
  write('-somewhere-else', ID1, [user('x', { cwd: live })], 9000); // relocated: cwd does not encode to the dir
  write('-no-cwd', ID1, [user('x')], 9000);
  fs.mkdirSync(path.join(base, '-empty'));

  const { projects, skipped } = await scanProjects(base);
  assert.deepStrictEqual(projects.map((p) => [p.cwd, p.name, p.sessions.map((s) => s.title)]), [
    [live, path.basename(live), ['beta', 'alpha']],
    [older, path.basename(older), ['gamma']],
  ]);
  assert.deepStrictEqual(skipped, { ssh: 1, empty: 1, nocwd: 1, mismatch: 1, missing: 1 });
  assert.strictEqual((await scanProjects(base, { maxProjects: 1, perProject: 1 })).projects[0].sessions.length, 1);
  assert.deepStrictEqual((await scanProjects(path.join(base, 'nope'))).projects, []);
  for (const d of [base, live, older]) fs.rmSync(d, { recursive: true });
});
