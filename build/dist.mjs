// Builds dist/Kyma-darwin-arm64/Kyma.app and ad-hoc signs it. Run: npm run dist
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

// Packages the app really needs: runtime dependencies (minus electron, the .app already
// is Electron) and their dependencies. Everything else in node_modules stays out.
const keep = new Set();
const walk = (deps = {}) => {
  for (const name of Object.keys(deps)) {
    if (name === 'electron' || keep.has(name)) continue;
    keep.add(name);
    const p = JSON.parse(readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    walk(p.dependencies);
  }
};
walk(pkg.dependencies);
// shortcut: assumes a flat (hoisted) node_modules, which npm gives here; nested copies are kept as-is.
const notNeeded = (file) => {
  const m = file.match(/^\/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (!m) return false;
  if (m[1].startsWith('@') && !m[1].includes('/')) return ![...keep].some((k) => k.startsWith(m[1] + '/')); // scope folder
  return !keep.has(m[1]);
};

const [out] = await packager({
  dir: root,
  out: path.join(root, 'dist'),
  name: 'Kyma',
  platform: 'darwin',
  arch: 'arm64',
  appVersion: pkg.version,
  appBundleId: 'app.kyma.workspace',
  appCategoryType: 'public.app-category.developer-tools',
  darwinDarkModeSupport: true,
  icon: path.join(root, 'build', 'icon.icns'),
  // No asar: renderer loads monaco/xterm from ../node_modules by file path, and
  // node-pty's spawn-helper must stay a real executable on disk.
  asar: false,
  overwrite: true,
  // Our allowlist below decides node_modules; packager's own prune would keep electron's deps.
  prune: false,
  ignore: (file) => notNeeded(file) || [
    /^\/(dist|test|docs|build|target|web|crates|src-tauri)(\/|$)/,
    /^\/Cargo\.(toml|lock)$/,
    /^\/\.(git|gitignore|DS_Store|claude)/,
    /^\/package-lock\.json$/,
    /^\/node_modules\/node-pty\/prebuilds\/(?!darwin-arm64)/,
  ].some((re) => re.test(file)),
});

const app = path.join(out, 'Kyma.app');
execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
console.log(`built and ad-hoc signed ${path.relative(root, app)}`);
