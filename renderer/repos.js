// GitHub repositories of every gh account: click one to clone it into the projects folder and open it.
import { setFolder } from './bus.js';

const CACHE = 'kyma.repos';
const DIR = 'kyma.projectsDir';
const STALE = 5 * 60 * 1000;
const MAX_ROWS = 200;
const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' });

function ago(iso) {
  const s = (Date.parse(iso) - Date.now()) / 1000;
  if (!Number.isFinite(s)) return '';
  for (const [unit, sec] of [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) {
    if (Math.abs(s) >= sec) return rtf.format(Math.round(s / sec), unit);
  }
  return 'just now';
}

function h(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null && k !== false));
  return n;
}

export function init(el) {
  el.className = 'repos';
  el.innerHTML = `
    <div class="repos-head">
      <h2 id="repos-title">GitHub repositories</h2>
      <button type="button" class="repos-refresh" aria-label="Refresh repositories" title="Refresh">↻</button>
    </div>
    <p class="repos-note muted" hidden></p>
    <div class="repos-tools" hidden>
      <input type="search" class="repos-filter" placeholder="Filter repositories" aria-label="Filter repositories" spellcheck="false" autocomplete="off">
      <div class="repos-chips" role="group" aria-label="Account"></div>
      <div class="repos-dir"><span class="muted">Clone into</span> <span class="repos-dir-path"></span>
        <button type="button" class="repos-dir-change">change</button></div>
    </div>
    <p class="repos-msg muted" role="status" aria-live="polite"></p>
    <ul class="repos-list" aria-labelledby="repos-title"></ul>
    <p class="repos-more muted" hidden></p>`;

  const $ = (s) => el.querySelector(s);
  const list = $('.repos-list'), msg = $('.repos-msg'), note = $('.repos-note'), filter = $('.repos-filter');
  let data = JSON.parse(localStorage.getItem(CACHE) || 'null') || { repos: [], accounts: [], errors: [], at: 0 };
  let account = 'all';
  let loading = null;
  let cloning = null;

  function say(text, isError) {
    msg.textContent = text || '';
    msg.className = `repos-msg ${isError ? 'error' : 'muted'}`;
  }

  function showDir() {
    const d = localStorage.getItem(DIR);
    $('.repos-dir-path').textContent = d ? d.replace(/^([A-Z]:)?\/Users\/[^/]+/, '~') : 'asked on first clone';
    $('.repos-dir-path').title = d || '';
    $('.repos-dir-change').hidden = !d;
  }

  async function chooseDir() {
    const d = await window.api.fs.openFolderDialog();
    if (d) localStorage.setItem(DIR, d);
    showDir();
    return d;
  }

  function renderChips() {
    const names = data.accounts.map((a) => a.user);
    if (account !== 'all' && !names.includes(account)) account = 'all';
    $('.repos-chips').replaceChildren(...['all', ...names].map((n) => {
      const b = h('button', { type: 'button', className: 'repos-chip', textContent: n === 'all' ? 'All' : n });
      b.setAttribute('aria-pressed', String(n === account));
      b.addEventListener('click', () => { account = n; renderChips(); renderList(); });
      return b;
    }));
    $('.repos-chips').hidden = names.length < 2;
  }

  function row(r) {
    const [owner, name] = r.nameWithOwner.split('/');
    const busy = cloning === r.nameWithOwner;
    const b = h('button', { type: 'button', className: `repo${busy ? ' busy' : ''}`, title: r.description || r.nameWithOwner, disabled: !!cloning && !busy },
      h('span', { className: 'repo-line' },
        h('span', { className: 'repo-name', textContent: name }),
        r.isPrivate && h('span', { className: 'repo-lock', title: 'Private' },
          h('span', { innerHTML: '<svg class="ic" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2"/></svg>' }),
          h('span', { className: 'sr', textContent: 'private' })),
        h('span', { className: 'repo-time', textContent: busy ? 'Cloning…' : ago(r.updatedAt) })),
      h('span', { className: 'repo-line' },
        h('span', { className: 'repo-owner', textContent: owner }),
        account === 'all' && data.accounts.length > 1 && h('span', { className: 'repo-acct', textContent: r.account })));
    b.addEventListener('click', () => open(r));
    return h('li', {}, b);
  }

  function renderList() {
    const q = filter.value.trim().toLowerCase();
    const rows = data.repos.filter((r) => (account === 'all' || r.account === account)
      && (!q || r.nameWithOwner.toLowerCase().includes(q) || (r.description || '').toLowerCase().includes(q)));
    list.replaceChildren(...rows.slice(0, MAX_ROWS).map(row));
    const more = $('.repos-more');
    more.textContent = rows.length > MAX_ROWS ? `Showing ${MAX_ROWS} of ${rows.length}. Type to narrow the list.`
      : !rows.length && data.at ? (data.repos.length ? 'No repository matches.' : 'No repositories on these accounts.') : '';
    more.hidden = !more.textContent;
  }

  function render() {
    $('.repos-tools').hidden = !data.accounts.length;
    const lines = data.errors.map((e) => `${e.account || 'GitHub'}: ${e.error}`);
    if (data.accounts.length === 1) lines.push(`Only ${data.accounts[0].user} is connected. Add another account with “Switch account” in the toolbar GitHub menu.`);
    note.textContent = lines.join('\n');
    note.className = `repos-note ${data.errors.length ? 'error' : 'muted'}`;
    note.hidden = !lines.length;
    renderChips();
    renderList();
  }

  async function load() {
    if (loading || cloning) return loading;
    loading = (async () => {
      say(data.repos.length ? 'Refreshing…' : 'Loading repositories…');
      const st = await window.api.github.status().catch(() => ({ installed: true, connected: false }));
      if (!st.installed || !st.connected) {
        data = { repos: [], accounts: [], errors: [], at: 0 };
        localStorage.removeItem(CACHE);
        render();
        return say(!st.installed ? 'The GitHub CLI is not installed. Use the GitHub button in the toolbar to install it.' : 'Connect GitHub with the button in the toolbar to see your repositories here.');
      }
      const [a, r] = await Promise.all([window.api.github.accounts(), window.api.github.repos()]);
      data = { repos: r.repos || [], accounts: a.ok ? a.accounts : data.accounts, errors: r.errors || [], at: Date.now() };
      if (r.ok) localStorage.setItem(CACHE, JSON.stringify(data));
      say('');
      render();
    })().finally(() => { loading = null; });
    return loading;
  }

  async function open(r) {
    if (cloning) return;
    const dir = localStorage.getItem(DIR) || (await chooseDir());
    if (!dir) return;
    cloning = r.nameWithOwner;
    renderList();
    say(`Cloning ${r.nameWithOwner} as ${r.account}…`);
    const res = await window.api.github.clone(r.nameWithOwner, r.account, dir).catch((e) => ({ ok: false, error: e.message }));
    cloning = null;
    renderList();
    if (!res.ok) return say(res.error || 'Clone failed.', true);
    say(res.existed ? `Opened existing clone ${res.path}` : `Cloned into ${res.path}`);
    setFolder(res.path);
  }

  $('.repos-refresh').addEventListener('click', load);
  $('.repos-dir-change').addEventListener('click', chooseDir);
  filter.addEventListener('input', renderList);
  window.addEventListener('focus', () => Date.now() - data.at > STALE && load());

  showDir();
  render();
  load();
}
