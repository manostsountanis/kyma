import { on, emit } from './bus.js';

// Monaco 0.58's editor.main sets its own MonacoEnvironment (blob workers that importScripts the
// file:// asset URLs and post the 'vscode-worker-ready' handshake), so we must not override it.
const monacoReady = new Promise((resolve) => {
  require.config({ paths: { vs: '../node_modules/monaco-editor/min/vs' } });
  require(['vs/editor/editor.main'], () => resolve(window.monaco));
});

const THEME = {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '6b7385', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'e8a33d' },
    { token: 'string', foreground: '9fcf8f' },
    { token: 'number', foreground: 'd7a2e8' },
    { token: 'type', foreground: '7cc4d8' },
    { token: 'delimiter', foreground: '8a92a3' },
  ],
  colors: {
    'editor.background': '#14161b',
    'editor.foreground': '#d9dde6',
    'editor.lineHighlightBackground': '#1b1e25',
    'editor.selectionBackground': '#e8a33d40',
    'editorCursor.foreground': '#e8a33d',
    'editorLineNumber.foreground': '#4a5163',
    'editorLineNumber.activeForeground': '#d9dde6',
    'editorIndentGuide.background1': '#242833',
    'editorWidget.background': '#1b1e25',
    'editorWidget.border': '#2e3340',
    'scrollbarSlider.background': '#2e334080',
  },
};

export function init(tabsEl, editorEl) {
  // key -> file tab { model, saved, tab, view } or diff tab { diff, models, host, tab, root, path }; a file's key is its path
  const open = new Map();
  const auto = new Set(); // diff tabs opened by "follow changes", oldest first
  const AUTO_MAX = 8;
  let editor, host, current = null;

  const msg = document.createElement('div');
  msg.className = 'editor-msg muted';
  msg.textContent = 'Open a file from the explorer.';
  editorEl.append(msg);

  const ready = monacoReady.then((monaco) => {
    monaco.editor.defineTheme('kyma-dark', THEME);
    host = document.createElement('div');
    host.className = 'editor-host';
    editorEl.append(host);
    editor = monaco.editor.create(host, {
      model: null,
      theme: 'kyma-dark',
      automaticLayout: true, // ResizeObserver: covers window resize and grid changes
      fontFamily: 'ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, monospace',
      fontSize: 13,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => current && save(current));
    return monaco;
  });

  const isDirty = (f) => !f.diff && f.model.getAlternativeVersionId() !== f.saved;
  const renderDirty = (f) => f.tab.classList.toggle('dirty', isDirty(f));

  function show(key) {
    const prev = current && open.get(current);
    if (prev && !prev.diff) prev.view = editor.saveViewState();
    current = key;
    const f = key && open.get(key);
    f?.tab.classList.remove('updated');
    editor.setModel(f && !f.diff ? f.model : null);
    host.hidden = !!f?.diff;
    for (const [k, o] of open) {
      o.tab.classList.toggle('active', k === key);
      o.tab.setAttribute('aria-selected', k === key);
      if (o.diff) o.host.hidden = k !== key;
    }
    if (f && !f.diff) { editor.restoreViewState(f.view); editor.focus(); }
    msg.hidden = !!f;
  }

  function showError(text) {
    msg.hidden = false;
    msg.textContent = text;
    msg.classList.add('error');
    // Don't leave the error covering a file that is still open.
    setTimeout(() => {
      msg.classList.remove('error');
      msg.textContent = 'Open a file from the explorer.';
      msg.hidden = !!current;
    }, 4000);
  }

  async function openFile(path) {
    const monaco = await ready;
    if (open.has(path)) return show(path);
    let text;
    try {
      text = await window.api.fs.readFile(path);
    } catch (err) {
      return showError(`Could not open ${path.split('/').pop()}: ${err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`);
    }
    if (open.has(path)) return show(path); // a second click landed while we were reading
    // Monaco picks the language from the URI's extension when none is given.
    const uri = monaco.Uri.file(path);
    const model = monaco.editor.getModel(uri) || monaco.editor.createModel(text, undefined, uri);
    const f = { model, saved: model.getAlternativeVersionId(), tab: makeTab(path, path.split('/').pop(), path), view: null };
    model.onDidChangeContent(() => renderDirty(f));
    open.set(path, f);
    tabsEl.append(f.tab);
    show(path);
  }

  function makeTab(key, name, title) {
    const tab = document.createElement('div');
    tab.className = 'tab';
    tab.tabIndex = 0;
    tab.title = title;
    tab.setAttribute('role', 'tab');
    tab.innerHTML = '<span class="name"></span><span class="dot" aria-label="unsaved">●</span><span class="upd" aria-label="updated">●</span><button class="close" aria-label="Close">×</button>';
    tab.querySelector('.name').textContent = name;
    tab.addEventListener('click', () => show(key));
    tab.addEventListener('keydown', (e) => e.key === 'Enter' && show(key));
    tab.addEventListener('auxclick', (e) => e.button === 1 && close(key));
    tab.querySelector('.close').addEventListener('click', (e) => { e.stopPropagation(); close(key); });
    return tab;
  }

  const reqs = new Map(); // key -> newest diff request, so a slow older answer never overwrites a newer one
  async function fetchDiff(key, root, path) {
    const n = (reqs.get(key) || 0) + 1;
    reqs.set(key, n);
    const r = await window.api.git.diff(root, path);
    return reqs.get(key) === n ? r : null;
  }

  // Puts new text in both sides, keeping the scroll position. Returns whether anything changed.
  function fillDiff(f, r) {
    if (f.models[0].getValue() === r.original && f.models[1].getValue() === r.modified) return false;
    const ed = f.diff.getModifiedEditor();
    const pos = { scrollTop: ed.getScrollTop(), scrollLeft: ed.getScrollLeft() };
    f.models[0].setValue(r.original);
    f.models[1].setValue(r.modified);
    ed.setScrollPosition(pos);
    return true;
  }

  // A background open must never move keyboard focus or cover unsaved work.
  function mayTakeOver() {
    const c = current && open.get(current);
    return !(c && isDirty(c)) && !editorEl.contains(document.activeElement);
  }

  // HEAD vs disk, side by side and read-only. Opening it again refreshes both sides.
  async function openDiff({ root, path, background }) {
    const monaco = await ready;
    const abs = `${root}/${path}`;
    const key = `${abs}\0diff`;
    const r = await fetchDiff(key, root, path);
    if (r && !r.ok) return background || showError(`Could not show changes in ${path.split('/').pop()}: ${r.error}`);
    let f = open.get(key);
    if (!f) {
      if (!r) return; // a newer open of the same diff is on its way and will create the tab
      const el = document.createElement('div');
      el.className = 'diff-host';
      el.hidden = true;
      editorEl.append(el);
      // The URI only gives Monaco the file extension, which picks the language.
      const models = ['original', 'modified'].map((side) => monaco.editor.createModel('', undefined, monaco.Uri.from({ scheme: 'kyma-diff', path: `/${side}${abs}` })));
      const diff = monaco.editor.createDiffEditor(el, {
        theme: 'kyma-dark',
        readOnly: true,
        originalEditable: false,
        renderSideBySide: true,
        useInlineViewWhenSpaceIsLimited: false,
        automaticLayout: true,
        fontFamily: 'ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, monospace',
        fontSize: 13,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
      });
      diff.setModel({ original: models[0], modified: models[1] });
      f = { diff, models, host: el, root, path, tab: makeTab(key, `${path.split('/').pop()} (changes)`, `Changes in ${abs}`) };
      open.set(key, f);
      tabsEl.append(f.tab);
      if (background) auto.add(key);
    }
    if (!background) auto.delete(key); // opened by hand: never closed automatically
    const changed = r ? fillDiff(f, r) : false;
    if (!background) return show(key);
    if (auto.has(key)) {
      auto.delete(key);
      auto.add(key);
      for (const k of auto) if (auto.size > AUTO_MAX && k !== current) close(k);
    }
    if (current === key) return;
    if (mayTakeOver()) show(key);
    else if (changed) f.tab.classList.add('updated');
  }

  // Open diff tabs follow their file: refresh both sides whenever git reports a change anywhere.
  function refreshDiffs() {
    for (const [key, f] of open) {
      if (!f.diff) continue;
      fetchDiff(key, f.root, f.path).then((r) => {
        if (r?.ok && open.get(key) === f && fillDiff(f, r) && key !== current) f.tab.classList.add('updated');
      });
    }
  }

  // Reload clean tabs whose file changed on disk (git pull, terminal, Claude). Dirty tabs are never touched.
  let reloading = false;
  async function reloadClean() {
    if (reloading) return;
    reloading = true;
    for (const [path, f] of open) {
      if (f.diff || isDirty(f)) continue;
      let text;
      try { text = await window.api.fs.readFile(path); } catch { continue; } // deleted or unreadable: keep the tab as is
      if (open.get(path) !== f || isDirty(f) || text === f.model.getValue()) continue;
      const view = path === current ? editor.saveViewState() : null;
      f.model.setValue(text);
      f.saved = f.model.getAlternativeVersionId();
      renderDirty(f);
      if (view) editor.restoreViewState(view);
    }
    reloading = false;
  }

  async function save(path) {
    const f = open.get(path);
    const version = f.model.getAlternativeVersionId();
    try {
      await window.api.fs.writeFile(path, f.model.getValue());
    } catch (err) {
      alert(`Could not save ${path}:\n${err.message}`);
      return;
    }
    f.saved = version;
    renderDirty(f);
    emit('file:saved', path);
  }

  function close(key) {
    const f = open.get(key);
    if (isDirty(f) && !confirm(`${key.split('/').pop()} has unsaved changes. Close it anyway?`)) return;
    const keys = [...open.keys()];
    open.delete(key);
    auto.delete(key);
    f.tab.remove();
    if (f.diff) {
      f.diff.dispose(); // before its models, which it still holds
      f.models.forEach((m) => m.dispose());
      f.host.remove();
    } else f.model.dispose();
    if (current === key) {
      current = null; // drop the closed tab's view state
      const i = keys.indexOf(key);
      show(keys[i + 1] || keys[i - 1] || null);
    }
  }

  // Open (or switch to) the file, then put the cursor on that line; runs after show() restored the old view.
  async function reveal({ path, line }) {
    await openFile(path);
    if (current !== path) return; // could not open it
    editor.revealLineInCenter(line);
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.focus();
  }

  on('file:open', openFile);
  on('file:reveal', reveal);
  on('diff:open', openDiff);
  on('git:status', () => { reloadClean(); refreshDiffs(); });
  window.addEventListener('focus', reloadClean);
}
