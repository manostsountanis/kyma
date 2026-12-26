import { state, on, emit, setFolder, isWin } from './bus.js';

// Same rule as src/main/claude.js; the id is typed into a shell, so never trust it blindly.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// PowerShell would pick npm's claude.ps1, which Windows refuses to run by default; cmd picks claude.exe or claude.cmd.
const CLAUDE = isWin ? 'cmd /c claude' : 'claude';
const NEED_FOLDER = 'Open a project folder first, so the session is saved with it.';
const EXPANDED = 'kyma.claude.expanded'; // project folders only; titles stay in memory

function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  for (const [n, u] of [[86400 * 365, 'y'], [86400 * 30, 'mo'], [86400 * 7, 'w'], [86400, 'd'], [3600, 'h'], [60, 'm']]) {
    if (s >= n) return `${Math.floor(s / n)}${u} ago`;
  }
  return 'just now';
}

const h = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text != null ? { textContent: text } : {});
const baseName = (p) => p.split('/').pop() || p;

export function init(el) {
  el.classList.add('claude-panel');
  const icon = (d) => `<svg class="ic" viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;
  const iconBtn = (cls, label, d) => {
    const b = h('button', `claude-icon ${cls}`);
    b.title = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = icon(d);
    return b;
  };
  const head = h('div', 'claude-head');
  const newBtn = iconBtn('claude-new', 'New session', 'M8 3v10M3 8h10');
  const refreshBtn = iconBtn('claude-refresh', 'Refresh sessions', 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.5h-2.5');
  const tools = h('div', 'claude-tools');
  tools.append(newBtn, refreshBtn);
  head.append(h('h2', null, 'Sessions'), tools);
  const notice = h('p', 'claude-notice');
  notice.setAttribute('role', 'status');
  const filter = h('input', 'claude-filter');
  Object.assign(filter, { type: 'search', placeholder: 'Filter projects and sessions' });
  filter.setAttribute('aria-label', 'Filter projects and sessions');
  const group = h('h3', 'claude-group');
  const list = h('ul', 'claude-list');
  const othersHead = h('h3', 'claude-others-head', 'Other projects');
  const others = h('div', 'claude-others');
  el.append(head, notice, filter, group, list, othersHead, others);

  let mine = null, projects = []; // last results, in memory only; mine = null while loading
  let expanded = new Set();
  try { expanded = new Set(JSON.parse(localStorage.getItem(EXPANDED)) || []); } catch {}

  function newSession() {
    if (!state.folder) {
      notice.textContent = NEED_FOLDER;
      document.querySelector('#open-folder').click();
      return;
    }
    emit('terminal:open', { title: 'Claude', command: CLAUDE, cwd: state.folder });
  }

  // Always in the session's own folder: claude --resume only finds a session from there.
  function resume(s, cwd) {
    if (!UUID.test(s.id)) return;
    localStorage.setItem('kyma.lastSession', s.id);
    if (cwd !== state.folder) setFolder(cwd);
    const short = s.title.length > 24 ? s.title.slice(0, 23) + '…' : s.title;
    emit('terminal:open', { title: short, command: `${CLAUDE} --resume ${s.id}`, cwd });
  }

  function row(s, cwd, current) {
    const btn = h('button', 'claude-item');
    btn.dataset.key = `s:${s.id}`;
    if (current) { btn.classList.add('current'); btn.setAttribute('aria-current', 'true'); }
    btn.title = s.title;
    btn.append(h('span', 'claude-title', s.title), h('span', 'claude-time muted', ago(s.mtime)));
    btn.addEventListener('click', () => resume(s, cwd));
    const li = h('li');
    li.append(btn);
    return li;
  }

  const message = (ul, text, cls = 'muted') => ul.replaceChildren(h('li', `claude-empty ${cls}`, text));

  function render() {
    const focused = el.contains(document.activeElement) && document.activeElement.dataset.key;
    const q = filter.value.trim().toLowerCase();
    const hit = (s) => !q || s.title.toLowerCase().includes(q);
    const folder = state.folder;
    filter.hidden = projects.length < 6 && !q;

    group.textContent = folder ? baseName(folder) : '';
    group.title = folder || '';
    if (!folder) message(list, 'Open a folder to see its Claude sessions, or pick one below.');
    else if (!mine) message(list, 'Loading sessions…');
    else if (!mine.length) message(list, 'No saved sessions for this folder yet.');
    else {
      const last = localStorage.getItem('kyma.lastSession');
      const current = mine.some((s) => s.id === last) ? last : mine[0].id;
      const shown = mine.filter(hit);
      if (shown.length) list.replaceChildren(...shown.map((s) => row(s, folder, s.id === current)));
      else message(list, 'No matching sessions.');
    }

    const groups = projects.filter((p) => p.cwd !== folder).map((p) => {
      const nameHit = !q || p.name.toLowerCase().includes(q) || p.cwd.toLowerCase().includes(q);
      const sessions = nameHit ? p.sessions : p.sessions.filter(hit);
      if (!sessions.length) return null;
      const open = !!q || expanded.has(p.cwd);
      const btn = h('button', 'claude-proj');
      btn.dataset.key = `g:${p.cwd}`;
      btn.title = p.cwd;
      btn.setAttribute('aria-expanded', String(open));
      btn.append(h('span', 'claude-caret'), h('span', 'claude-title', p.name),
        h('span', 'claude-time muted', `${p.sessions.length} · ${ago(p.sessions[0].mtime)}`));
      btn.addEventListener('click', () => {
        expanded.has(p.cwd) ? expanded.delete(p.cwd) : expanded.add(p.cwd);
        localStorage.setItem(EXPANDED, JSON.stringify([...expanded]));
        render();
      });
      const wrap = h('div', 'claude-proj-group');
      wrap.append(btn);
      if (open) {
        const ul = h('ul', 'claude-list claude-sub');
        ul.append(...sessions.map((s) => row(s, p.cwd, false)));
        wrap.append(ul);
      }
      return wrap;
    }).filter(Boolean);
    othersHead.hidden = !groups.length;
    others.replaceChildren(...groups);

    if (focused) el.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
  }

  let seq = 0; // ignore results of a refresh that a newer one overtook
  let lastRefresh = 0;
  async function refresh() {
    const mineSeq = ++seq;
    lastRefresh = Date.now();
    const folder = state.folder;
    render(); // cached structure right away
    const [s, p] = await Promise.allSettled([
      folder ? window.api.claude.listSessions(folder) : [],
      window.api.claude.listProjects(),
    ]);
    if (mineSeq !== seq) return;
    mine = s.status === 'fulfilled' ? s.value.filter((x) => UUID.test(x.id)) : [];
    if (p.status === 'fulfilled') projects = p.value.map((x) => ({ ...x, sessions: x.sessions.filter((y) => UUID.test(y.id)) })).filter((x) => x.sessions.length);
    render();
    const err = [s, p].find((r) => r.status === 'rejected');
    if (err) notice.textContent = `Could not read sessions: ${err.reason?.message || err.reason}`;
  }

  newBtn.addEventListener('click', newSession);
  refreshBtn.addEventListener('click', refresh);
  filter.addEventListener('input', render);
  on('claude:new', newSession); // the toolbar's New Session button
  on('folder', () => { notice.textContent = ''; mine = null; refresh(); });
  on('view', (v) => v === 'claude' && refresh());
  window.addEventListener('focus', () => !el.hidden && Date.now() - lastRefresh > 15000 && refresh());
  refresh();
}
