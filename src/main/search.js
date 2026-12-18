// Go to file and find in files. Every handler resolves { ok, ..., error } and never rejects.
const { spawn } = require('child_process');
const fs = require('fs/promises');
const path = require('path');

const MAX_FILES = 20000;
const MAX_MATCHES = 500;
const MAX_TEXT = 200;
const MAX_SIZE = 1024 * 1024;
const SKIP = new Set(['.git', 'node_modules']);

// Same environment as git.js: no prompts, no optional locks, and a PATH that finds Homebrew's git.
const ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  PATH: process.platform === 'win32' ? process.env.PATH : [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':'),
};

// Runs git and collects records split by `sep`, stopping (and killing git) once `limit` records are in,
// so a query matching most of a huge repo never buffers all of git's output.
function gitRecords(args, cwd, sep, limit) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn('git', args, { cwd, env: ENV }); } catch (err) { return resolve({ ok: false, error: err.message }); }
    const recs = [];
    let rest = '', err = '', done = false;
    const timer = setTimeout(() => child.kill(), 30000);
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (done) return;
      const parts = (rest + chunk).split(sep);
      rest = parts.pop();
      for (const p of parts) {
        if (recs.length === limit) { child.kill(); return finish({ ok: true, recs, truncated: true }); }
        recs.push(p);
      }
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish({ ok: false, error: e.message }));
    child.on('close', (code) => {
      if (rest) recs.push(rest);
      if (code === 0 || (code === 1 && !err)) finish({ ok: true, recs, truncated: false }); // git grep exits 1 for "no matches"
      else finish({ ok: false, error: err.trim() || `git exited with ${code}` });
    });
  });
}

async function isRepo(root) {
  const r = await gitRecords(['rev-parse', '--is-inside-work-tree'], root, '\n', 1);
  return r.ok && r.recs[0] === 'true';
}

// Every file under root (relative paths), skipping .git, node_modules and dot-directories. Symlinks are not followed.
async function walk(root, limit) {
  const files = [];
  const dirs = [''];
  while (dirs.length) {
    const rel = dirs.pop();
    let entries;
    try { entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP.has(e.name) && !e.name.startsWith('.')) dirs.push(p); }
      else if (e.isFile()) {
        if (files.length === limit) return { files, truncated: true };
        files.push(p);
      }
    }
  }
  return { files, truncated: false };
}

async function files(root) {
  try {
    if (typeof root !== 'string' || !path.isAbsolute(root)) return { ok: false, files: [], truncated: false, error: 'No folder is open.' };
    if (await isRepo(root)) {
      const r = await gitRecords(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], root, '\0', MAX_FILES);
      if (!r.ok) return { ok: false, files: [], truncated: false, error: r.error };
      return { ok: true, files: [...new Set(r.recs.filter(Boolean))], truncated: r.truncated, error: null }; // unmerged files are listed once per stage
    }
    return { ok: true, ...(await walk(root, MAX_FILES)), error: null };
  } catch (err) {
    return { ok: false, files: [], truncated: false, error: err.message };
  }
}

// shortcut: shows the first 200 characters of the line, so a match far into a long line is cut off; center on the match if that matters.
const trim = (s) => s.trim().slice(0, MAX_TEXT);

async function text(root, query) {
  try {
    if (typeof query !== 'string' || !query.trim()) return { ok: true, matches: [], truncated: false, error: null };
    if (typeof root !== 'string' || !path.isAbsolute(root)) return { ok: false, matches: [], truncated: false, error: 'No folder is open.' };
    if (await isRepo(root)) {
      // -z output is "path\0line\0text\n"; -e keeps a query that starts with "-" from being read as an option.
      const r = await gitRecords(['grep', '-n', '-I', '-i', '-F', '--untracked', '--no-color', '-z', '-e', query, '--'], root, '\n', MAX_MATCHES);
      if (!r.ok) return { ok: false, matches: [], truncated: false, error: r.error };
      const matches = [];
      for (const rec of r.recs) {
        const a = rec.indexOf('\0'), b = rec.indexOf('\0', a + 1);
        if (a < 0 || b < 0) continue;
        matches.push({ path: rec.slice(0, a), line: +rec.slice(a + 1, b), text: trim(rec.slice(b + 1)) });
      }
      return { ok: true, matches, truncated: r.truncated, error: null };
    }
    const q = query.toLowerCase();
    const { files: list } = await walk(root, MAX_FILES);
    const matches = [];
    for (const rel of list) {
      const file = path.join(root, rel);
      let buf;
      try {
        if ((await fs.stat(file)).size > MAX_SIZE) continue;
        buf = await fs.readFile(file);
      } catch { continue; }
      if (buf.subarray(0, 8192).includes(0)) continue; // binary, same test as fs.js
      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].toLowerCase().includes(q)) continue;
        if (matches.length === MAX_MATCHES) return { ok: true, matches, truncated: true, error: null };
        matches.push({ path: rel, line: i + 1, text: trim(lines[i]) });
      }
    }
    return { ok: true, matches, truncated: false, error: null };
  } catch (err) {
    return { ok: false, matches: [], truncated: false, error: err.message };
  }
}

function register() {
  const { ipcMain } = require('electron');
  ipcMain.handle('search:files', (_e, root) => files(root));
  ipcMain.handle('search:text', (_e, root, query) => text(root, query));
}

module.exports = { register, files, text, walk, MAX_FILES, MAX_MATCHES };
