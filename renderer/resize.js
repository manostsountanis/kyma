// Drag splitters for the sidebar width and the terminal height.
// Classic script loaded in <head> so saved sizes apply before the first paint.
(() => {
  const root = document.documentElement;
  if (navigator.platform.startsWith('Win')) root.classList.add('win'); // for the CSS and for isWin in bus.js
  const GAP = 6;
  const splits = {
    side: { key: 'kyma.sidebarW', prop: '--sidebar-w', def: 280, axis: 'x', sign: 1,
      min: () => 180, max: () => Math.round(innerWidth * 0.6) },
    term: { key: 'kyma.terminalH', prop: '--terminal-h', def: 280, axis: 'y', sign: -1,
      min: () => 100, // keep about 120px for the editor
      max: () => (document.getElementById('workspace')?.clientHeight ?? innerHeight) - GAP - 120 },
  };

  function set(s, v, save) {
    // Terminal minimum wins over the editor's room in a tiny window, so neither pane reaches zero.
    s.size = Math.round(Math.max(s.min(), Math.min(s.max(), v)));
    root.style.setProperty(s.prop, s.size + 'px');
    if (s.el) {
      s.el.setAttribute('aria-valuenow', s.size);
      s.el.setAttribute('aria-valuemin', s.min());
      s.el.setAttribute('aria-valuemax', s.max());
    }
    if (save) localStorage.setItem(s.key, s.size);
  }

  for (const s of Object.values(splits)) set(s, Number(localStorage.getItem(s.key)) || s.def);

  function wire(s, el) {
    s.el = el;
    let start = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      start = { pos: s.axis === 'x' ? e.clientX : e.clientY, size: s.size };
      document.body.classList.add('resizing', `resizing-${s.axis}`);
      el.classList.add('dragging');
    });
    el.addEventListener('pointermove', (e) => {
      if (start) set(s, start.size + s.sign * ((s.axis === 'x' ? e.clientX : e.clientY) - start.pos));
    });
    const end = () => {
      if (!start) return;
      start = null;
      document.body.classList.remove('resizing', `resizing-${s.axis}`);
      el.classList.remove('dragging');
      set(s, s.size, true);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('lostpointercapture', end);
    el.addEventListener('dblclick', () => set(s, s.def, true));
    el.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 64 : 16;
      const grow = s.axis === 'x' ? 'ArrowRight' : 'ArrowUp';
      const shrink = s.axis === 'x' ? 'ArrowLeft' : 'ArrowDown';
      const next = { [grow]: s.size + step, [shrink]: s.size - step, Home: s.min(), End: s.max() }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      set(s, next, true);
    });
    set(s, s.size);
  }

  addEventListener('DOMContentLoaded', () => {
    wire(splits.side, document.getElementById('split-side'));
    wire(splits.term, document.getElementById('split-term'));
  });
  // Re-clamp without saving, so a briefly shrunk window does not overwrite the chosen size.
  addEventListener('resize', () => Object.values(splits).forEach((s) => set(s, Number(localStorage.getItem(s.key)) || s.def)));
})();
