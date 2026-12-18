// node-pty ships its Mac spawn-helper without the execute bit; without it no shell can start.
// Windows has no such helper, so this does nothing there.
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds');
if (process.platform !== 'win32' && fs.existsSync(dir)) {
  for (const p of fs.readdirSync(dir)) {
    const helper = path.join(dir, p, 'spawn-helper');
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
  }
}
