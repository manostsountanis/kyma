// Lists Claude Code sessions saved under ~/.claude/projects/<encoded cwd>/<uuid>.jsonl.
const fs = require('fs/promises');
const path = require('path');
const os = require('os');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHUNK = 64 * 1024;
const MAX = 100;

// Claude Code turns every non-alphanumeric char of the cwd into '-'.
// shortcut: very long paths (>200 chars) get truncated+hashed by Claude Code; not handled, add a prefix match if it ever matters.
const encodePath = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

function oneLine(s) {
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > 80 ? s.slice(0, 79) + '…' : s;
}

function parse(line) {
  try { return JSON.parse(line); } catch { return null; } // chunk edges cut lines; skip them
}

// Text of a real typed prompt, or null for meta / slash-command / tool-result / injected lines.
function promptText(o) {
  if (!o || o.type !== 'user' || o.isMeta || o.isSidechain) return null;
  const c = o.message && o.message.content;
  const text = typeof c === 'string' ? c
    : Array.isArray(c) ? c.filter((p) => p.type === 'text').map((p) => p.text).join(' ')
    : '';
  if (!text.trim() || /^\s*<[a-z-]+>/.test(text)) return null;
  return text;
}

// tail: last chunk of the file (title records are re-appended, latest wins); head: first chunk.
function extractTitle(head, tail) {
  const lines = tail.split('\n').reverse().map(parse);
  const custom = lines.find((o) => o && o.type === 'custom-title' && o.customTitle);
  if (custom) return oneLine(custom.customTitle);
  const ai = lines.find((o) => o && o.type === 'ai-title' && o.aiTitle);
  if (ai) return oneLine(ai.aiTitle);
  for (const line of head.split('\n')) {
    const t = promptText(parse(line));
    if (t) return oneLine(t);
  }
  return 'Untitled session';
}

async function readChunk(fh, size, position) {
  const buf = Buffer.alloc(Math.min(CHUNK, size));
  const { bytesRead } = await fh.read(buf, 0, buf.length, position);
  return buf.toString('utf8', 0, bytesRead);
}

async function titleOf(file) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const tail = await readChunk(fh, size, Math.max(0, size - CHUNK));
    const head = size <= CHUNK ? tail : await readChunk(fh, size, 0);
    return extractTitle(head, tail);
  } finally {
    await fh.close();
  }
}

// Session files of one project directory, newest first.
async function sessionFiles(dir) {
  let names;
  try { names = await fs.readdir(dir); } catch { return []; }
  const found = [];
  for (const name of names) {
    const id = name.slice(0, -'.jsonl'.length);
    if (!name.endsWith('.jsonl') || !UUID.test(id)) continue;
    try {
      const st = await fs.stat(path.join(dir, name));
      if (st.isFile()) found.push({ id, mtime: st.mtimeMs });
    } catch {}
  }
  return found.sort((a, b) => b.mtime - a.mtime);
}

const withTitles = (dir, list) => Promise.all(list.map(async (s) => {
  let title = 'Untitled session';
  try { title = await titleOf(path.join(dir, `${s.id}.jsonl`)); } catch {}
  return { id: s.id, title, mtime: s.mtime };
}));

async function listSessions(baseDir, cwd) {
  const dir = path.join(baseDir, encodePath(cwd));
  return withTitles(dir, (await sessionFiles(dir)).slice(0, MAX));
}

// First cwd recorded in a session's head chunk.
function cwdOf(head) {
  for (const line of head.split('\n')) {
    const o = parse(line);
    if (o && typeof o.cwd === 'string' && o.cwd) return o.cwd;
  }
  return null;
}

async function readHead(file) {
  const fh = await fs.open(file, 'r');
  try { return await readChunk(fh, CHUNK, 0); } finally { await fh.close(); }
}

// The directory name is lossy, so the real folder comes from inside its sessions.
// Returns { cwd } or { skip: 'ssh' | 'nocwd' | 'mismatch' | 'missing' }.
async function resolveProject(dir, name, files) {
  if (name.startsWith('ssh-')) return { skip: 'ssh' };
  let sawCwd = false;
  for (const s of files.slice(0, 5)) {
    let cwd = null;
    try { cwd = cwdOf(await readHead(path.join(dir, `${s.id}.jsonl`))); } catch {}
    if (!cwd) continue;
    sawCwd = true;
    if (encodePath(cwd) !== name) continue; // relocated session, or a long path Claude Code hashed
    try { if ((await fs.stat(cwd)).isDirectory()) return { cwd }; } catch {}
    return { skip: 'missing' };
  }
  return { skip: sawCwd ? 'mismatch' : 'nocwd' };
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

// Every project folder that still exists and has sessions, most recently used first.
async function scanProjects(baseDir, { maxProjects = 60, perProject = 30, limit = 8 } = {}) {
  const skipped = { ssh: 0, empty: 0, nocwd: 0, mismatch: 0, missing: 0 };
  let ents;
  try { ents = await fs.readdir(baseDir, { withFileTypes: true }); } catch { return { projects: [], skipped }; }
  const dirs = await mapLimit(ents.filter((e) => e.isDirectory()), limit, async (e) => {
    const dir = path.join(baseDir, e.name);
    return { dir, name: e.name, files: await sessionFiles(dir) };
  });
  const used = dirs.filter((d) => d.files.length || (skipped.empty++, false));
  used.sort((a, b) => b.files[0].mtime - a.files[0].mtime);
  const resolved = await mapLimit(used, limit, async (d) => ({ ...d, ...(await resolveProject(d.dir, d.name, d.files)) }));
  const ok = resolved.filter((d) => !d.skip || (skipped[d.skip]++, false)).slice(0, maxProjects);
  const projects = await mapLimit(ok, limit, async (d) => ({
    cwd: d.cwd,
    name: path.basename(d.cwd) || d.cwd,
    sessions: await withTitles(d.dir, d.files.slice(0, perProject)),
  }));
  return { projects, skipped };
}

exports.register = () => {
  const { ipcMain } = require('electron');
  const base = path.join(os.homedir(), '.claude', 'projects');
  ipcMain.handle('claude:listSessions', (_e, cwd) => (typeof cwd === 'string' && cwd ? listSessions(base, cwd) : []));
  ipcMain.handle('claude:listProjects', async () => (await scanProjects(base)).projects);
};

Object.assign(exports, { UUID, encodePath, extractTitle, listSessions, cwdOf, scanProjects });
