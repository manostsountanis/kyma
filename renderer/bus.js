// Tiny event bus so the panels never import each other.
// Events: 'folder' (path) | 'file:open' (path) | 'file:saved' (path)
//         'terminal:open' ({ title, command, cwd? }) cwd defaults to the open folder | 'view' (name)
//         'git:status' (the git.status result, sent by the git panel after every refresh)
//         'diff:open' ({ root, path, background? }) path relative to root; the editor opens a diff tab
//           background: true = opened by "follow changes": never steal keyboard focus or hide unsaved work
//         'file:reveal' ({ path, line }) absolute path, 1-based line; the editor opens the file and puts the cursor there
//         'terminal:url' ({ title, url }) a terminal tab printed a local http URL (first one per tab)
//         'git:refresh' () ask the git panel to re-read status now (e.g. after a branch switch)
//         'preview:run' () start (or focus) the local preview | 'search:open' ('files' | 'text')
const subs = {};
export const state = { folder: null };
// Windows differences: Ctrl for Cmd, PowerShell for a Unix shell. The class is set in resize.js, before the first paint.
export const isWin = document.documentElement.classList.contains('win');
// Plain `npm` in PowerShell is npm.ps1, which Windows refuses to run by default; npm.cmd always runs.
export const npm = isWin ? 'npm.cmd' : 'npm';
export const on = (ev, cb) => (subs[ev] ||= []).push(cb);
export const emit = (ev, data) => (subs[ev] || []).forEach((cb) => cb(data));

export function setFolder(path) {
  state.folder = path;
  localStorage.setItem('kyma.folder', path);
  emit('folder', path);
}
