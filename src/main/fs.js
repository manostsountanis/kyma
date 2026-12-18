const fs = require('fs/promises');
const path = require('path');

const MAX_BYTES = 5 * 1024 * 1024;
const HIDDEN = new Set(['.DS_Store']);

async function readDir(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => !HIDDEN.has(e.name))
    .map((e) => ({ name: e.name, path: path.join(dir, e.name), isDir: e.isDirectory() }))
    .sort((a, b) => b.isDir - a.isDir || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

async function readFile(file) {
  const { size } = await fs.stat(file);
  if (size > MAX_BYTES) throw new Error(`File is too large to open (${(size / 1048576).toFixed(1)} MB, limit 5 MB).`);
  const buf = await fs.readFile(file);
  // A NUL byte in the first 8 KB is the same heuristic git uses for "binary".
  if (buf.subarray(0, 8192).includes(0)) throw new Error('File looks binary and cannot be opened as text.');
  return buf.toString('utf8');
}

const writeFile = (file, text) => fs.writeFile(file, text, 'utf8');

function register(getWindow) {
  const { ipcMain, dialog } = require('electron');
  ipcMain.handle('fs:openFolderDialog', async () => {
    const r = await dialog.showOpenDialog(getWindow(), { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('fs:readDir', (_e, dir) => readDir(dir));
  ipcMain.handle('fs:readFile', (_e, file) => readFile(file));
  ipcMain.handle('fs:writeFile', (_e, file, text) => writeFile(file, text));
}

module.exports = { register, readDir, readFile, writeFile, MAX_BYTES };
