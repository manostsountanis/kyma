const test = require('node:test');
const assert = require('node:assert');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { readDir, readFile, writeFile, MAX_BYTES } = require('../src/main/fs.js');

test('readDir lists dirs first, alphabetical, hides .DS_Store', async () => {
  const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'kyma-'));
  for (const f of ['b.txt', 'A.md', '.DS_Store', '.env']) await fsp.writeFile(path.join(d, f), 'x');
  for (const f of ['zdir', 'node_modules', '.git']) await fsp.mkdir(path.join(d, f));
  const list = await readDir(d);
  assert.deepStrictEqual(list.map((e) => e.name), ['.git', 'node_modules', 'zdir', '.env', 'A.md', 'b.txt']);
  assert.deepStrictEqual(list[0], { name: '.git', path: path.join(d, '.git'), isDir: true });
});

test('writeFile then readFile round-trips utf8', async () => {
  const f = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'kyma-')), 'a.txt');
  await writeFile(f, 'γεια σου\n');
  assert.strictEqual(await readFile(f), 'γεια σου\n');
});

test('readFile rejects binary and oversized files', async () => {
  const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'kyma-'));
  await fsp.writeFile(path.join(d, 'bin'), Buffer.from([0x89, 0x50, 0x00, 0x47]));
  await assert.rejects(readFile(path.join(d, 'bin')), /binary/);
  await fsp.writeFile(path.join(d, 'big'), Buffer.alloc(MAX_BYTES + 1, 'a'));
  await assert.rejects(readFile(path.join(d, 'big')), /too large/);
});
