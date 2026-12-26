// Deploy section of the Git view: runs the project's deploy command in a terminal tab,
// after an explicit confirmation, because it publishes.
import { state, on, emit, npm } from './bus.js';

const key = (folder) => `kyma.deploy.${folder}`;

// package.json "deploy" script if there is one; otherwise the user types a command once.
async function detect(folder) {
  try {
    const pkg = JSON.parse(await window.api.fs.readFile(`${folder}/package.json`));
    if (pkg.scripts?.deploy) return `${npm} run deploy`;
  } catch {}
  return '';
}

export function init(el) {
  el.innerHTML = `
    <h2>Deploy</h2>
    <label for="deploy-cmd">Deploy command</label>
    <div class="deploy-row">
      <input id="deploy-cmd" spellcheck="false" autocomplete="off" placeholder="e.g. ${npm} run deploy">
      <button id="deploy-run">Deploy</button>
    </div>
    <p id="deploy-note" class="muted" role="status"></p>`;
  const input = el.querySelector('#deploy-cmd');
  const run = el.querySelector('#deploy-run');
  const note = el.querySelector('#deploy-note');
  let pending = ''; // "not pushed yet" warning, from git status

  const sync = () => {
    run.disabled = !input.value.trim();
    note.textContent = pending || (input.value.trim() ? 'Runs in a terminal tab, after you confirm.' : 'No deploy script found in package.json. If this project deploys automatically from GitHub (Vercel, Cloudflare Pages, Netlify), Push is the deploy and nothing is needed here. Otherwise type the command it uses; it is remembered for this folder.');
  };

  on('folder', async (folder) => {
    el.hidden = false;
    pending = '';
    input.value = localStorage.getItem(key(folder)) ?? (await detect(folder));
    if (folder === state.folder) sync(); // a newer folder may have opened while reading
  });

  on('git:status', (s) => {
    const dirty = s?.isRepo ? s.files.length : 0;
    const ahead = s?.isRepo ? s.ahead || 0 : 0;
    pending = [ahead && `${ahead} commit${ahead > 1 ? 's' : ''} not pushed yet`, dirty && `${dirty} uncommitted change${dirty > 1 ? 's' : ''}`].filter(Boolean).join(', ');
    if (pending) pending += '. A deploy that builds from GitHub will not include them.';
    sync();
  });

  input.addEventListener('input', () => {
    if (state.folder) localStorage.setItem(key(state.folder), input.value);
    sync();
  });

  run.addEventListener('click', () => {
    const command = input.value.trim();
    const folder = state.folder;
    if (!command || !folder) return;
    const name = folder.split('/').pop();
    if (!confirm(`Deploy ${name}?\n\nThis runs:\n${command}\n\n${pending || 'It publishes the project.'}`)) return;
    emit('terminal:open', { title: 'Deploy', command, cwd: folder });
  });

  el.hidden = !state.folder;
  sync();
}
