import { state, on, emit, isWin } from './bus.js';

const MAX_SHOWN = 50;
const KEYS = isWin ? { files: 'Ctrl+P', text: 'Ctrl+Shift+F' } : { files: '⌘P', text: '⇧⌘F' };
const MODES = { files: 'Go to file', text: 'Find in files' };

// Ranks a path for a query: substring of the file name > subsequence of the name > substring of the path > subsequence of the path. 0 = no match.
function rank(q, p) {
  const lp = p.toLowerCase();
  const name = lp.slice(lp.lastIndexOf('/') + 1);
  const sub = (s) => { let i = 0; for (const c of s) if (c === q[i]) i++; return i === q.length; };
  return name.includes(q) ? 4 : sub(name) ? 3 : lp.includes(q) ? 2 : sub(lp) ? 1 : 0;
}

export function init(el) {
  el.innerHTML = `
    <div class="search-box" role="dialog" aria-modal="true" aria-label="Search">
      <div class="search-tabs" role="tablist" aria-label="Search mode">
        <button type="button" role="tab" data-mode="files">Files <kbd>${KEYS.files}</kbd></button>
        <button type="button" role="tab" data-mode="text">Text <kbd>${KEYS.text}</kbd></button>
      </div>
      <input class="search-input" type="text" role="combobox" aria-expanded="true" aria-controls="search-list" aria-autocomplete="list" spellcheck="false" autocomplete="off">
      <p class="search-status muted" role="status" aria-live="polite"></p>
      <div id="search-list" class="search-list" role="listbox" aria-label="Results"></div>
    </div>`;
  const box = el.querySelector('.search-box');
  const input = el.querySelector('.search-input');
  const status = el.querySelector('.search-status');
  const list = el.querySelector('.search-list');
  const tabs = [...el.querySelectorAll('[role="tab"]')];

  let mode = 'files', items = [], sel = 0, files = null, loads = 0, seq = 0, timer = null, back = null;
  const queries = { files: '', text: '' };

  const setStatus = (t) => { status.textContent = t; status.hidden = !t; };

  function select(i) {
    sel = i;
    [...list.children].forEach((o, k) => o.setAttribute('aria-selected', k === i));
    const o = list.children[i];
    if (o) { input.setAttribute('aria-activedescendant', o.id); o.scrollIntoView({ block: 'nearest' }); }
    else input.removeAttribute('aria-activedescendant');
  }

  // items: [{ main, detail, open() }]; detail is the muted part.
  function render(next) {
    items = next;
    list.replaceChildren(...items.map((it, i) => {
      const o = document.createElement('div');
      o.id = `search-opt-${i}`;
      o.className = 'search-opt';
      o.setAttribute('role', 'option');
      const a = document.createElement('span');
      a.className = 'search-main';
      a.textContent = it.main;
      const b = document.createElement('span');
      b.className = 'search-detail';
      b.textContent = it.detail;
      o.append(a, b);
      o.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the input
      o.addEventListener('click', () => choose(i));
      return o;
    }));
    select(0);
  }

  function showFiles() {
    const q = input.value.replace(/\s+/g, '').toLowerCase();
    if (!files) { render([]); return setStatus('Loading files…'); }
    if (!files.ok) { render([]); return setStatus(`Could not list files: ${files.error}`); }
    const hits = q
      ? files.files.map((p) => ({ p, r: rank(q, p) })).filter((x) => x.r).sort((a, b) => b.r - a.r || a.p.length - b.p.length || a.p.localeCompare(b.p)).map((x) => x.p)
      : files.files;
    render(hits.slice(0, MAX_SHOWN).map((p) => {
      const cut = p.lastIndexOf('/');
      return { main: p.slice(cut + 1), detail: p.slice(0, cut + 1), open: () => emit('file:open', `${state.folder}/${p}`) };
    }));
    setStatus(!hits.length ? 'No results' : files.truncated ? `Only the first ${files.files.length} files are listed.` : '');
  }

  async function runText() {
    const q = input.value;
    const n = ++seq;
    if (q.trim().length < 2) { render([]); return setStatus('Type at least 2 characters.'); }
    setStatus('Searching…');
    const root = state.folder;
    const r = await window.api.search.text(root, q);
    if (n !== seq || el.hidden) return; // a newer query (or a close) won
    if (!r.ok) { render([]); return setStatus(`Search failed: ${r.error}`); }
    render(r.matches.map((m) => ({ main: m.text, detail: `${m.path}:${m.line}`, open: () => emit('file:reveal', { path: `${root}/${m.path}`, line: m.line }) })));
    setStatus(!r.matches.length ? 'No results' : r.truncated ? `Showing the first ${r.matches.length} matches.` : '');
  }

  function update() {
    queries[mode] = input.value;
    if (!state.folder) { render([]); return setStatus('Open a folder to search.'); }
    clearTimeout(timer);
    if (mode === 'files') showFiles();
    else timer = setTimeout(runText, 200);
  }

  function setMode(m) {
    mode = m;
    tabs.forEach((t) => t.setAttribute('aria-selected', t.dataset.mode === m));
    input.placeholder = m === 'files' ? 'Type a file name' : 'Text to find (literal, ignores case)';
    input.setAttribute('aria-label', MODES[m]);
    box.setAttribute('aria-label', MODES[m]);
    input.value = queries[m];
    seq++; // drop any text answer still on its way
    render([]);
    setStatus('');
    update();
    input.focus();
    input.select();
  }

  function open(m) {
    if (el.hidden) {
      back = document.activeElement;
      el.hidden = false;
      files = null;
      const n = ++loads, root = state.folder;
      if (root) window.api.search.files(root).then((r) => {
        if (n !== loads || el.hidden) return; // the palette was closed or reopened meanwhile
        files = r;
        if (mode === 'files') showFiles();
      });
    }
    setMode(m);
  }

  function close(restore = true) {
    el.hidden = true;
    clearTimeout(timer);
    seq++;
    if (restore && back?.isConnected) back.focus();
    back = null;
  }

  function choose(i) {
    const it = items[i];
    if (!it) return;
    close(false); // the editor takes focus itself
    it.open();
  }

  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length) select((sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
    } else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
  });
  tabs.forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));
  el.addEventListener('mousedown', (e) => e.target === el && close());
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') { // keep focus inside the dialog
      const f = [...tabs, input];
      const i = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    }
  });

  // Capture phase, so the shortcuts win over Monaco and xterm. e.code keeps them working on non-Latin layouts.
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const m = e.code === 'KeyP' && !e.shiftKey ? 'files' : e.code === 'KeyF' && e.shiftKey ? 'text' : null;
    if (!m) return;
    e.preventDefault();
    e.stopPropagation();
    open(m);
  }, true);
  const btn = document.querySelector('#tb-search');
  btn?.addEventListener('click', () => open('files'));
  if (btn && isWin) btn.title = btn.title.replaceAll('Cmd', 'Ctrl');
  on('search:open', (m) => open(m === 'text' ? 'text' : 'files'));
}
