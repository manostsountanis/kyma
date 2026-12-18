const { ipcMain, app } = require('electron');
const pty = require('node-pty');
const fs = require('fs');
const os = require('os');

// Login shell (-l) so a GUI-launched app still gets the user's PATH. Windows: PowerShell, untested there.
const WIN = process.platform === 'win32';
function createPty({ cwd, cols = 80, rows = 24 } = {}) {
  let dir = os.homedir();
  try { if (cwd && fs.statSync(cwd).isDirectory()) dir = cwd; } catch {}
  return pty.spawn(WIN ? 'powershell.exe' : process.env.SHELL || '/bin/zsh', WIN ? [] : ['-l'], {
    name: 'xterm-256color',
    cwd: dir,
    cols, rows,
    env: { ...process.env, TERM: 'xterm-256color' },
  });
}

function register(getWindow) {
  const ptys = new Map();
  let nextId = 1;
  const send = (ch, ...a) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) w.webContents.send(ch, ...a);
  };

  ipcMain.handle('pty:create', (_e, opts) => {
    const id = nextId++;
    const p = createPty(opts);
    ptys.set(id, p);
    p.onData((d) => send('pty:data', id, d));
    p.onExit(() => { ptys.delete(id); send('pty:exit', id); });
    return id;
  });
  ipcMain.on('pty:write', (_e, id, data) => ptys.get(id)?.write(data));
  ipcMain.on('pty:resize', (_e, id, cols, rows) => {
    try { ptys.get(id)?.resize(cols, rows); } catch {} // pty may have just exited
  });
  ipcMain.on('pty:kill', (_e, id) => ptys.get(id)?.kill());
  app.on('before-quit', () => ptys.forEach((p) => p.kill()));
}

module.exports = { register, createPty };
