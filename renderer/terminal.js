import { state, on, emit, isWin } from './bus.js';

const ANSI = /\x1b\[[0-?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]/g;
// The lookahead needs a character after the URL, so a URL cut at a chunk boundary is not taken half-read.
const LOCAL_URL = /https?:\/\/(localhost|127\.0\.0\.1|\[::1?\]|0\.0\.0\.0):\d{1,5}(?:\/[^\s'"<>)\]]*)?(?=[\s'"<>)\]])/;

// First local URL in text (escape codes removed); 0.0.0.0 and [::] are bind-all addresses, not browsable.
export function findLocalUrl(text) {
  // The Windows console often moves the cursor to the next line instead of printing a line end; without this the URL would run into the next line.
  if (isWin) text = text.replace(/\x1b\[[\d;]*[Hf]/g, '\n');
  const m = text.replace(ANSI, '').match(LOCAL_URL);
  return m && m[0].replace(/\/\/(0\.0\.0\.0|\[::\])/, '//localhost');
}

const theme = {
  background: '#14161b', foreground: '#d9dde6', cursor: '#e8a33d', cursorAccent: '#14161b',
  selectionBackground: '#e8a33d44',
  black: '#242833', red: '#e0706b', green: '#6fbf8b', yellow: '#e8a33d',
  blue: '#6c9be0', magenta: '#c48ad8', cyan: '#5fb8c2', white: '#d9dde6',
  brightBlack: '#5c6375', brightRed: '#f08f8a', brightGreen: '#8fd6a6', brightYellow: '#f2bc66',
  brightBlue: '#8fb4ee', brightMagenta: '#d6a6e6', brightCyan: '#80ccd4', brightWhite: '#ffffff',
};

export function init(tabsEl, termEl) {
  const terms = new Map(); // pty id -> { term, fit, tab, pane, key }
  let active = null;
  let started = false;
  const opening = new Set(); // resume keys whose pty is still being created (double clicks)

  window.api.pty.onData((id, data) => {
    const t = terms.get(id);
    if (!t) return;
    t.term.write(data);
    if (t.url) return;
    // Keep a short tail: a URL (or an escape code inside it) can be split across chunks.
    t.buf = (t.buf + data).slice(-1024);
    const url = findLocalUrl(t.buf);
    if (url) { t.url = url; t.buf = ''; emit('terminal:url', { title: t.title, url }); }
  });
  window.api.pty.onExit((id) => close(id));

  const plus = document.createElement('button');
  plus.className = 'tab term-new';
  plus.title = 'New terminal';
  plus.setAttribute('aria-label', 'New terminal');
  plus.textContent = '+';
  plus.onclick = () => open();
  tabsEl.append(plus);

  function fitIfVisible(t) {
    if (t.pane.clientWidth) t.fit.fit();
  }

  function select(id) {
    active = id;
    for (const [tid, t] of terms) {
      const sel = tid === id;
      t.tab.classList.toggle('active', sel);
      t.tab.setAttribute('aria-selected', sel);
      t.pane.hidden = !sel;
    }
    const t = terms.get(id);
    if (t) { fitIfVisible(t); t.term.focus(); }
  }

  function close(id) {
    const t = terms.get(id);
    if (!t) return;
    terms.delete(id);
    t.term.dispose();
    t.tab.remove();
    t.pane.remove();
    if (active === id) select([...terms.keys()].pop() ?? null);
  }

  async function open({ title, command, cwd } = {}) {
    started = true;
    cwd ||= state.folder;
    // A resumed Claude session already open in a tab gets focused, not started twice.
    const key = command && /^(cmd \/c )?claude --resume /.test(command) ? `${cwd}\n${command}` : null;
    const existing = key && [...terms].find(([, t]) => t.key === key);
    if (existing) return select(existing[0]);
    if (opening.has(key)) return;
    if (key) opening.add(key);
    const pane = document.createElement('div');
    pane.className = 'term-pane';
    termEl.append(pane);

    const term = new Terminal({ theme, fontFamily: 'ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, monospace', fontSize: 12, cursorBlink: true });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(pane);
    fit.fit();

    const paste = () => navigator.clipboard.readText().then((s) => term.paste(s));
    // Handle Cmd+C/V ourselves; preventDefault keeps the app menu from doing it a second time.
    term.attachCustomKeyEventHandler((e) => {
      if (isWin) return winKey(e);
      if (e.type !== 'keydown' || !e.metaKey) return true;
      if (e.key === 'c' && term.hasSelection()) {
        e.preventDefault();
        navigator.clipboard.writeText(term.getSelection());
        return false;
      }
      if (e.key === 'v') {
        e.preventDefault();
        paste();
        return false;
      }
      return true;
    });

    // Ctrl+V pastes; Ctrl+C copies a selection and otherwise interrupts, as always. With Shift they never reach the shell.
    // keyCode, because e.key is another letter on a Greek or Cyrillic layout. AltGr reports as Ctrl+Alt.
    function winKey(e) {
      if (e.type !== 'keydown' || !e.ctrlKey || e.altKey || e.metaKey) return true;
      const copy = e.keyCode === 67, selected = term.hasSelection();
      if (!copy && e.keyCode !== 86) return true;
      if (copy && !selected && !e.shiftKey) return true;
      e.preventDefault();
      if (!copy) paste();
      else if (selected) {
        navigator.clipboard.writeText(term.getSelection());
        term.clearSelection(); // so that the next Ctrl+C interrupts
      }
      return false;
    }

    const id = await window.api.pty.create({ cwd, cols: term.cols, rows: term.rows });

    const tab = document.createElement('button');
    tab.className = 'tab';
    tab.setAttribute('role', 'tab');
    const label = document.createElement('span');
    label.textContent = title || (cwd ? cwd.split('/').pop() : isWin ? 'PowerShell' : 'zsh');
    tab.title = cwd || '';
    const x = document.createElement('span');
    x.className = 'close';
    x.textContent = '×';
    x.title = 'Kill terminal';
    x.onclick = (e) => { e.stopPropagation(); window.api.pty.kill(id); };
    tab.append(label, x);
    tab.onclick = () => select(id);
    tabsEl.insertBefore(tab, plus);

    const t = { term, fit, tab, pane, key, title: label.textContent, buf: '', url: null };
    terms.set(id, t);
    opening.delete(key);
    term.onData((d) => window.api.pty.write(id, d));
    term.onResize(({ cols, rows }) => window.api.pty.resize(id, cols, rows));
    // Covers window resizes and the pane being un-hidden.
    new ResizeObserver(() => terms.has(id) && fitIfVisible(t)).observe(pane);

    if (command) {
      // Type the command once the shell has printed something (its prompt).
      const sub = term.onWriteParsed(() => { sub.dispose(); window.api.pty.write(id, command + '\r'); });
    }
    select(id);
  }

  on('terminal:open', (o) => open(o));
  on('folder', () => started || open());
  // app.js restores the folder synchronously right after init; if it didn't, start in home.
  setTimeout(() => started || open());
}
