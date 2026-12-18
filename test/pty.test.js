const { test } = require('node:test');
const assert = require('node:assert');
const { createPty } = require('../src/main/pty.js');

test('pty spawns a login shell, echoes, and exits on kill', async () => {
  const p = createPty({ cwd: '/definitely/not/here' });
  let out = '';
  const exited = new Promise((r) => p.onExit(r));
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no output, got: ' + out)), 10000);
    p.onData((d) => {
      out += d;
      if (/\nkyma-ok\r\n/.test(out)) { clearTimeout(t); resolve(); } // the output line, not the echoed "echo kyma-ok"
    });
    p.write('echo kyma-ok\n');
  });
  p.kill();
  await exited;
});
