const { app, BrowserWindow } = require('electron');
const path = require('path');

let win;
const getWindow = () => win;

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#14161b',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  // Each module owns its own ipc channels: register(getWindow).
  // A Finder-launched app gets a minimal PATH; git, gh and claude live in these.
  if (process.platform !== 'win32') process.env.PATH = [`${app.getPath('home')}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin', process.env.PATH].join(':');
  for (const m of ['fs', 'git', 'pty', 'claude', 'github', 'search', 'shell']) require(`./src/main/${m}.js`).register(getWindow);
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length || createWindow());
});

app.on('window-all-closed', () => app.quit());
