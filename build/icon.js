// Renders build/icon.svg to an iconset and build/icon.icns. Run: npm run icon
// Uses a hidden transparent Electron window so the corners stay transparent.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = __dirname;
const set = path.join(dir, 'icon.iconset');
const sizes = [16, 32, 128, 256, 512];

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
  const win = new BrowserWindow({ show: false, width: 1024, height: 1024, transparent: true, frame: false,
    webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,' + encodeURIComponent(
    `<style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const full = img.getSize().width === 1024 ? img : img.resize({ width: 1024, height: 1024, quality: 'best' });
  if (full.toBitmap()[3] !== 0) throw new Error('corner pixel is not transparent');

  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set);
  fs.writeFileSync(path.join(dir, 'icon.png'), full.toPNG());
  for (const s of sizes) {
    for (const [scale, suffix] of [[1, ''], [2, '@2x']]) {
      const px = s * scale;
      const out = px === 1024 ? full : full.resize({ width: px, height: px, quality: 'best' });
      fs.writeFileSync(path.join(set, `icon_${s}x${s}${suffix}.png`), out.toPNG());
    }
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(dir, 'icon.icns')]);
  console.log('wrote build/icon.png and build/icon.icns');
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
