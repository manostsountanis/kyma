// Preview section of the Git view: runs the project on a local server in a terminal tab
// and opens the address it prints, so changes can be checked before Deploy.
import { state, on, emit, isWin, npm } from './bus.js';

const key = (folder) => `kyma.preview.${folder}`;
const STEP = 'Step 1: check your changes here on your computer, then Deploy below.';

// First of the usual dev-server scripts; else a static server for a plain index.html site.
async function detect(folder) {
  try {
    const { scripts = {} } = JSON.parse(await window.api.fs.readFile(`${folder}/package.json`));
    const name = ['dev', 'start', 'serve', 'preview'].find((s) => scripts[s]);
    if (name) return `${npm} run ${name}`;
  } catch {}
  try {
    if ((await window.api.fs.readDir(folder)).some((e) => e.name === 'index.html' && !e.isDir)) return `${isWin ? 'python' : 'python3'} -m http.server 4173`;
  } catch {}
  return '';
}

export function init(el) {
  el.innerHTML = `
    <h2>Preview</h2>
    <label for="preview-cmd">Local server command</label>
    <div class="deploy-row">
      <input id="preview-cmd" spellcheck="false" autocomplete="off" placeholder="e.g. ${npm} run dev">
      <button id="preview-run">Run preview</button>
    </div>
    <div class="deploy-row" id="preview-url-row" hidden>
      <a id="preview-url" href="#"></a>
      <button id="preview-open">Open in browser</button>
    </div>
    <p id="preview-note" class="muted" role="status"></p>`;
  const input = el.querySelector('#preview-cmd');
  const run = el.querySelector('#preview-run');
  const urlRow = el.querySelector('#preview-url-row');
  const link = el.querySelector('#preview-url');
  const note = el.querySelector('#preview-note');
  const tb = document.querySelector('#tb-preview');
  let url = '';
  let waiting = false; // a run was started and its address has not been opened yet

  const sync = () => {
    run.disabled = !input.value.trim();
    if (tb) tb.disabled = !state.folder;
    urlRow.hidden = !url;
    link.textContent = url;
    note.textContent = input.value.trim() ? STEP : 'No dev server found. Type the command that runs this project locally; it is remembered for this folder.';
  };

  const openUrl = async () => {
    const r = await window.api.shell.openExternal(url);
    if (!r.ok) note.textContent = r.error;
  };

  function start() {
    const command = input.value.trim();
    const folder = state.folder;
    if (!folder) return;
    if (!command) {
      document.querySelector('#rail button[data-view="git"]')?.click();
      input.focus();
      return sync();
    }
    url = '';
    waiting = true;
    sync();
    note.textContent = 'Starting… the address appears here once the server prints it.';
    // shortcut: each run opens a new Preview tab even if one is still serving; track the tab if that becomes a nuisance.
    emit('terminal:open', { title: 'Preview', command, cwd: folder });
  }

  on('folder', async (folder) => {
    el.hidden = false;
    url = '';
    waiting = false;
    sync();
    const cmd = localStorage.getItem(key(folder)) || (await detect(folder));
    if (folder !== state.folder) return; // a newer folder opened while reading
    input.value = cmd;
    sync();
  });

  on('terminal:url', ({ title, url: u }) => {
    if (title !== 'Preview') return;
    url = u;
    sync();
    if (waiting) { waiting = false; openUrl(); }
  });

  input.addEventListener('input', () => {
    if (state.folder) localStorage.setItem(key(state.folder), input.value);
    sync();
  });
  run.addEventListener('click', start);
  el.querySelector('#preview-open').addEventListener('click', openUrl);
  link.addEventListener('click', (e) => { e.preventDefault(); openUrl(); });
  tb?.addEventListener('click', start);
  on('preview:run', start);

  el.hidden = !state.folder;
  sync();
}
