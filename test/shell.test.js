const test = require('node:test');
const assert = require('node:assert');
const { isLocalUrl } = require('../src/main/shell.js');

test('isLocalUrl allows http(s) on loopback names only', () => {
  for (const u of ['http://localhost:5173/', 'https://localhost', 'http://127.0.0.1:8080/a?b=1', 'http://[::1]:3000/', 'http://app.localhost:4321'])
    assert.ok(isLocalUrl(u), u);
  for (const u of ['https://example.com', 'http://localhost.evil.com', 'http://127.0.0.2', 'file:///etc/passwd', 'javascript:alert(1)',
    'http://evil.com@example.com', 'http://localhost@example.com', 'ftp://localhost', 'localhost:3000', '', undefined, null, 42])
    assert.ok(!isLocalUrl(u), String(u));
});
