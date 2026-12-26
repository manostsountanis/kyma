// Gathers what the Windows app embeds into web/. Run: npm run web
// renderer/ and node_modules/ keep their places relative to each other, so no path inside
// renderer/ changes. They sit one level down (web/app/) because the Tauri CLI refuses a web
// folder that has a node_modules directly inside it.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const web = path.join(root, 'web');
const app = path.join(web, 'app');

rmSync(web, { recursive: true, force: true });
for (const dir of [
  'renderer',
  'node_modules/monaco-editor/min/vs',
  'node_modules/@xterm/xterm/css',
  'node_modules/@xterm/xterm/lib',
  'node_modules/@xterm/addon-fit/lib',
]) {
  cpSync(path.join(root, dir), path.join(app, dir), {
    recursive: true,
    // Not needed: source maps, the module builds of xterm, and Monaco's translations (the window is in English).
    filter: (src) => !/\.(map|mjs)$|[\\/]vs[\\/]nls$/.test(src),
  });
}

// The window talks to Rust through ipc: / http://ipc.localhost. Only this copy allows it, so
// the Mac app's policy stays as strict as it is. Tauri also sends the policy in
// tauri.conf.json as a header; the two must agree, because the browser applies both.
const index = path.join(app, 'renderer', 'index.html');
const html = readFileSync(index, 'utf8').replace("connect-src 'self'", "connect-src 'self' ipc: http://ipc.localhost");
const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1];
const conf = JSON.parse(readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).app.security.csp;
if (csp !== conf) throw new Error(`The Content-Security-Policy differs:\n  renderer/index.html, as copied: ${csp}\n  src-tauri/tauri.conf.json:      ${conf}`);
writeFileSync(index, html);
console.log('built web/');
