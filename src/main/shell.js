// Opens local preview URLs in the default browser. Only localhost addresses, so a
// compromised page or terminal output can never make Kyma open an arbitrary site or scheme.
function isLocalUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const h = u.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.endsWith('.localhost');
}

function register() {
  const { ipcMain, shell } = require('electron');
  ipcMain.handle('shell:openExternal', async (_e, url) => {
    if (!isLocalUrl(url)) return { ok: false, error: 'Only http(s) addresses on localhost can be opened.' };
    try {
      await shell.openExternal(new URL(url).href);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
}

module.exports = { register, isLocalUrl };
