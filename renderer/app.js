import { state, on, emit, setFolder } from './bus.js';
import { init as initExplorer } from './explorer.js';
import { init as initEditor } from './editor.js';
import { init as initGit } from './git.js';
import { init as initRepos } from './repos.js';
import { init as initDeploy } from './deploy.js';
import { init as initPreview } from './preview.js';
import { init as initSearch } from './search.js';
import { init as initTerminal } from './terminal.js';
import { init as initClaude } from './claude.js';
import { init as initToolbar } from './toolbar.js';

const $ = (s) => document.querySelector(s);

// Rail: switch which sidebar view is visible.
function showView(name) {
  document.querySelectorAll('#rail button[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  document.querySelectorAll('#sidebar .view').forEach((v) => (v.hidden = v.id !== `view-${name}`));
  emit('view', name);
}
document.querySelectorAll('#rail button[data-view]').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

async function openFolder() {
  const p = await window.api.fs.openFolderDialog();
  if (p) setFolder(p);
}
$('#open-folder').addEventListener('click', openFolder);
on('folder', (p) => ($('#folder-name').textContent = p.split('/').pop() || p));

initEditor($('#editor-tabs'), $('#editor'));
initExplorer($('#view-files'));
initGit($('#git-panel'));
initPreview($('#preview-panel'));
initDeploy($('#deploy-panel'));
initSearch($('#search-overlay'));
initRepos($('#repos-panel'));
initTerminal($('#terminal-tabs'), $('#terminal'));
initClaude($('#view-claude'));
initToolbar(showView);

showView('claude');
const last = localStorage.getItem('kyma.folder');
if (last) setFolder(last);
window.kyma = { state }; // handy in devtools
