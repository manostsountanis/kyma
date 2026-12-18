import { state, on, emit } from './bus.js';

const LABEL = { M: 'Modified', A: 'Added', U: 'Untracked', D: 'Deleted', R: 'Renamed', '!': 'Conflict' };

// One letter per file from git's two-column status (index, worktree).
function letter({ index, worktree }) {
  if (index === '?') return 'U';
  if (index === 'U' || worktree === 'U') return '!';
  if (index === 'D' || worktree === 'D') return 'D';
  if (index === 'R') return 'R';
  if (index === 'A') return 'A';
  return 'M';
}

const linesText = (a, d) => (a == null ? 'binary' : `${a} line${a === 1 ? '' : 's'} added, ${d} removed`);
function linesEl(a, d, cls = 'lines') {
  const s = document.createElement('span');
  s.className = cls;
  s.setAttribute('aria-hidden', 'true');
  if (a != null) s.innerHTML = `<span class="add">+${a}</span> <span class="del">\u2212${d}</span>`;
  return s;
}

export function init(el) {
  el.innerHTML = `
    <div class="files-head"><h2>Files</h2><button class="files-refresh" title="Refresh" aria-label="Refresh file tree">↻</button></div>
    <section class="changes" aria-label="Changes" hidden>
      <div class="changes-head">
        <button type="button" class="changes-toggle" aria-controls="changes-list"><span class="twisty" aria-hidden="true"></span>Changes <span class="changes-count"></span></button>
        <button type="button" class="changes-follow" title="Open the changes of each file as it is edited">Follow</button>
      </div>
      <ul class="changes-list" id="changes-list"></ul>
    </section>
    <div class="files-tree" role="tree"></div>`;
  const tree = el.querySelector('.files-tree');
  const box = el.querySelector('.changes');
  const toggle = el.querySelector('.changes-toggle');
  const followBtn = el.querySelector('.changes-follow');
  const list = el.querySelector('.changes-list');
  el.querySelector('.files-refresh').addEventListener('click', render);

  let changes = new Map(); // absolute path -> { code, root, rel, added, deleted }
  let changedDirs = new Set(); // absolute folders that contain a change

  // Changes block state: open/closed and Follow survive restarts.
  let expanded = localStorage.getItem('kyma.changes.open') !== '0';
  let follow = localStorage.getItem('kyma.follow') !== '0';
  let prev = null; // abs -> signature from the previous status of this folder; null = next status is only the baseline
  let prevFor = '';
  let tick = 0;
  const lastChange = new Map(); // abs -> tick of the status that last showed it changing

  function setExpanded(v) {
    expanded = v;
    localStorage.setItem('kyma.changes.open', v ? '1' : '0');
    toggle.setAttribute('aria-expanded', v);
    toggle.querySelector('.twisty').textContent = v ? '▾' : '▸';
    list.hidden = !v;
  }
  function setFollow(v) {
    follow = v;
    localStorage.setItem('kyma.follow', v ? '1' : '0');
    followBtn.setAttribute('aria-pressed', v);
  }
  toggle.addEventListener('click', () => setExpanded(!expanded));
  followBtn.addEventListener('click', () => setFollow(!follow));
  setExpanded(expanded);
  setFollow(follow);

  on('git:status', (s) => {
    changes = new Map();
    changedDirs = new Set();
    const ok = s?.ok && s.isRepo && state.folder;
    if (ok) {
      // git reports the real path; the folder may have been opened through /tmp or /var, which are /private/... on macOS.
      const base = !state.folder.startsWith(s.root) && s.root.startsWith('/private/') ? s.root.slice(8) : s.root;
      for (const f of s.files) {
        const abs = `${base}/${f.path}`;
        if (!abs.startsWith(`${state.folder}/`)) continue; // outside the open subfolder
        changes.set(abs, { code: letter(f), root: s.root, rel: f.path, added: f.added, deleted: f.deleted });
        for (let d = abs.slice(0, abs.lastIndexOf('/')); d.length > state.folder.length; d = d.slice(0, d.lastIndexOf('/'))) changedDirs.add(d);
      }
    }

    // What changed since the last status: new entries, or a different letter or line count.
    const key = ok ? `${state.folder}\0${s.root}` : '';
    const baseline = !prev || prevFor !== key;
    const sig = new Map();
    const fresh = [];
    tick++;
    for (const [abs, c] of changes) {
      sig.set(abs, `${c.code} ${c.added} ${c.deleted}`);
      if (!baseline && prev.get(abs) !== sig.get(abs)) {
        lastChange.set(abs, tick);
        fresh.push(abs);
      }
    }
    for (const abs of lastChange.keys()) if (!changes.has(abs)) lastChange.delete(abs);
    prev = ok ? sig : null;
    prevFor = key;

    tree.querySelectorAll('.files-item').forEach(decorate);
    renderChanges();
    if (follow && fresh.length) {
      const c = changes.get(fresh[0]);
      emit('diff:open', { root: c.root, path: c.rel, background: true });
    }
  });
  on('folder', () => (prev = null));

  let shown = ''; // what the list shows now, so an unchanged status does not rebuild it (and drop keyboard focus)
  function renderChanges() {
    const rows = [...changes].sort((a, b) => (lastChange.get(b[0]) || 0) - (lastChange.get(a[0]) || 0)); // stable: ties keep git's order
    const snapshot = JSON.stringify([state.folder, rows]);
    if (snapshot === shown) return;
    shown = snapshot;
    box.hidden = !rows.length;
    let added = 0, deleted = 0;
    for (const [, c] of rows) if (c.added != null) { added += c.added; deleted += c.deleted; }
    const count = toggle.querySelector('.changes-count');
    count.replaceChildren(String(rows.length), ' ', linesEl(added, deleted));
    toggle.setAttribute('aria-label', `Changes, ${rows.length} file${rows.length === 1 ? '' : 's'}, ${linesText(added, deleted)}`);
    list.replaceChildren(...rows.map(([abs, c]) => {
      const rel = abs.slice(state.folder.length + 1);
      const cut = rel.lastIndexOf('/');
      const name = rel.slice(cut + 1);
      const dir = cut < 0 ? '' : rel.slice(0, cut);
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'changes-row';
      b.dataset.git = c.code;
      b.title = rel;
      b.setAttribute('aria-label', `${name}${dir ? ` in ${dir}` : ''}, ${LABEL[c.code]}, ${linesText(c.added, c.deleted)}. Show changes`);
      b.innerHTML = '<span class="changes-badge" aria-hidden="true"></span><span class="name"></span><span class="dir"></span>';
      b.querySelector('.changes-badge').textContent = c.code;
      b.querySelector('.name').textContent = name;
      b.querySelector('.dir').textContent = dir;
      b.append(linesEl(c.added, c.deleted));
      b.addEventListener('click', () => emit('diff:open', { root: c.root, path: c.rel }));
      li.append(b);
      return li;
    }));
  }

  function decorate(row) {
    const c = changes.get(row.dataset.path);
    const mark = c ? `${c.code} ${c.added} ${c.deleted}` : changedDirs.has(row.dataset.path) ? 'dir' : '';
    if (row.dataset.mark === mark) return; // unchanged: keep the badge (and any focus on it)
    row.dataset.mark = mark;
    row.dataset.git = c?.code || '';
    row.querySelector('.files-badge')?.remove();
    row.querySelector('.files-lines')?.remove();
    row.querySelector('.files-dot')?.remove();
    if (c) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'files-badge';
      b.textContent = c.code;
      b.title = `${LABEL[c.code]}: show changes`;
      b.setAttribute('aria-label', `${LABEL[c.code]}${c.added == null ? '' : `, ${linesText(c.added, c.deleted)}`}, show changes`);
      b.addEventListener('click', (ev) => { ev.stopPropagation(); emit('diff:open', { root: c.root, path: c.rel }); });
      b.addEventListener('keydown', (ev) => ev.stopPropagation()); // Enter/Space must press the badge, not open the file
      row.append(linesEl(c.added, c.deleted, 'files-lines'), b);
    } else if (changedDirs.has(row.dataset.path)) {
      const d = document.createElement('span');
      d.className = 'files-dot';
      d.title = 'Contains changes';
      d.setAttribute('role', 'img');
      d.setAttribute('aria-label', 'contains changes');
      row.append(d);
    }
  }

  async function render() {
    tree.replaceChildren();
    if (!state.folder) {
      const empty = document.createElement('div');
      empty.className = 'files-empty muted';
      empty.innerHTML = '<p>No folder open.</p><button>Open Folder…</button>';
      empty.querySelector('button').addEventListener('click', () => document.querySelector('#open-folder').click());
      tree.append(empty);
      return;
    }
    await fill(tree, state.folder, 0);
  }

  async function fill(container, dir, depth) {
    let entries;
    try {
      entries = await window.api.fs.readDir(dir);
    } catch (err) {
      container.innerHTML = `<div class="error" style="padding-left:${depth * 12 + 8}px">${escape(err.message)}</div>`;
      return;
    }
    container.replaceChildren(...entries.map((e) => item(e, depth)));
  }

  function item(entry, depth) {
    const wrap = document.createElement('div');
    const row = document.createElement('div');
    row.className = 'files-item' + (entry.isDir ? ' dir' : '');
    row.tabIndex = 0;
    row.setAttribute('role', 'treeitem');
    row.title = entry.path;
    row.dataset.path = entry.path;
    row.style.paddingLeft = `${depth * 12 + 8}px`;
    row.innerHTML = `<span class="twisty">${entry.isDir ? '▸' : ''}</span><span class="name"></span>`;
    row.querySelector('.name').textContent = entry.name;
    decorate(row);
    wrap.append(row);

    let kids;
    const activate = async () => {
      if (!entry.isDir) return emit('file:open', entry.path);
      const open = row.getAttribute('aria-expanded') !== 'true';
      row.setAttribute('aria-expanded', open);
      row.querySelector('.twisty').textContent = open ? '▾' : '▸';
      if (!kids) {
        kids = document.createElement('div');
        kids.setAttribute('role', 'group');
        wrap.append(kids);
      }
      kids.hidden = !open;
      if (open) await fill(kids, entry.path, depth + 1); // re-read on every expand so it stays fresh
    };
    if (entry.isDir) row.setAttribute('aria-expanded', 'false');
    row.addEventListener('click', activate);
    row.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); activate(); }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        const rows = [...tree.querySelectorAll('.files-item')].filter((r) => r.offsetParent);
        rows[rows.indexOf(row) + (ev.key === 'ArrowDown' ? 1 : -1)]?.focus();
      }
    });
    return wrap;
  }

  on('folder', render);
  render();
}

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
