// GitHub accounts, repositories and clone through the gh CLI. The login itself happens in a terminal
// (device code flow run by gh). Tokens are read from gh only inside this process, handed to one child
// process through its environment, and never returned, stored, logged or put in an argument.
const { ipcMain } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const HOST = 'github.com';
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NOT_LOGGED_IN = /not logged in|gh auth login|authenticat|bad credentials|HTTP 401/i;
const PER_PAGE = 100;
const MAX_PAGES = 5; // 500 repositories per account
const TOKEN = /\b(gh[opsur]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})/g;

// Pure: turns one `gh api user --jq .login` run into the status the window shows.
function decide(err, stdout, stderr) {
  if (err && err.code === 'ENOENT') return { ok: true, installed: false, connected: false, user: null };
  const user = String(stdout || '').trim();
  if (!err && /^[A-Za-z0-9-]+$/.test(user)) return { ok: true, installed: true, connected: true, user };
  const msg = String(stderr || (err && err.message) || '').trim();
  if (NOT_LOGGED_IN.test(msg)) return { ok: true, installed: true, connected: false, user: null };
  return { ok: false, installed: true, connected: false, user: null, error: msg.split('\n')[0] || 'gh failed' };
}

// Pure: first line of a message with anything that looks like a GitHub token (and the given secrets) removed.
function scrub(msg, secrets = []) {
  let s = String(msg || '');
  for (const t of secrets) if (t) s = s.split(t).join('***');
  s = s.replace(TOKEN, '***');
  return s.trim().split('\n')[0].slice(0, 300) || 'failed';
}

// Pure: `gh auth status --json hosts` -> [{ user, active }] for github.com.
function parseAccounts(stdout) {
  const list = JSON.parse(stdout)?.hosts?.[HOST] || [];
  return list.filter((a) => LOGIN.test(a?.login || '')).map((a) => ({ user: a.login, active: a.active === true }));
}

// Pure: one page of the REST `user/repos` answer -> contract rows.
function mapRepos(page, account) {
  return (Array.isArray(page) ? page : []).filter((r) => validName(r?.full_name)).map((r) => ({
    nameWithOwner: r.full_name,
    account,
    isPrivate: !!r.private,
    updatedAt: r.pushed_at || r.updated_at || null,
    description: r.description || '',
  }));
}

// Pure: merges per-account lists, one row per repo (the owning account wins, else the first that sees it), newest first.
function mergeRepos(lists) {
  const byName = new Map();
  for (const r of lists.flat()) {
    const key = r.nameWithOwner.toLowerCase();
    const seen = byName.get(key);
    const owns = key.split('/')[0] === r.account.toLowerCase();
    if (!seen || (owns && key.split('/')[0] !== seen.account.toLowerCase())) byName.set(key, r);
  }
  return [...byName.values()].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

// Pure: strict owner/name, safe to use as a URL path and a folder name.
function validName(nwo) {
  if (typeof nwo !== 'string' || nwo.length > 140 || nwo.includes('..')) return false;
  const m = nwo.match(/^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.][A-Za-z0-9_.-]{0,99})$/);
  return !!m && m[2] !== '.';
}

// Pure: does a remote URL point at github.com/<nwo>?
function sameRepo(url, nwo) {
  const m = String(url || '').trim().match(/^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)(.+?)(?:\.git)?\/?$/i);
  return !!m && m[1].toLowerCase() === nwo.toLowerCase();
}

// Pure: the repo-local credential helper that answers for one account. It asks gh for that account's token each
// time git needs it, so nothing secret is stored and the active gh account does not matter.
function credentialHelper(user) {
  if (!LOGIN.test(user)) throw new Error('bad account');
  return `!f() { test "$1" = get || return 0; t=$(gh auth token --hostname ${HOST} --user ${user}) || return 0; echo username=${user}; echo "password=$t"; }; f`;
}

const REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

// Pure: the remote URL and the repository-local config that makes git authenticate as `account` for that URL only.
// git matches credential.<url>.* on the full path (no credential.useHttpPath needed), so each remote can use another
// account; the empty value first drops helpers from wider scopes (e.g. the keychain, or a host-wide one from clone).
function remoteConfig(nwo, account) {
  const url = `https://${HOST}/${nwo}.git`;
  const key = `credential.${url}.helper`;
  return { url, key, values: ['', credentialHelper(account)] };
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 30000, maxBuffer: 32 * 1024 * 1024, ...opts }, (err, stdout, stderr) => resolve({ err, stdout: String(stdout), stderr: String(stderr) }));
  });
}

const status = async () => {
  const { err, stdout, stderr } = await run('gh', ['api', 'user', '--jq', '.login'], { timeout: 10000 });
  return decide(err, stdout, stderr);
};

async function accounts() {
  const { err, stdout, stderr } = await run('gh', ['auth', 'status', '--hostname', HOST, '--json', 'hosts'], { timeout: 15000 });
  if (err && err.code === 'ENOENT') return { ok: false, accounts: [], error: 'GitHub CLI (gh) is not installed' };
  try {
    return { ok: true, accounts: parseAccounts(stdout), error: null };
  } catch {
    return { ok: false, accounts: [], error: scrub(stderr || err?.message || 'gh auth status failed') };
  }
}

async function reposOf(user) {
  const t = await run('gh', ['auth', 'token', '--hostname', HOST, '--user', user], { timeout: 15000 });
  const token = t.stdout.trim();
  if (t.err || !token) return { error: scrub(t.stderr || 'no token for this account', [token]) };
  const env = { ...process.env, GH_TOKEN: token, GH_PROMPT_DISABLED: '1' };
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await run('gh', ['api', `user/repos?per_page=${PER_PAGE}&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`], { env });
    if (r.err) return { repos: out, error: scrub(r.stderr || r.err.message, [token]) };
    let rows;
    try { rows = JSON.parse(r.stdout); } catch { return { repos: out, error: 'unexpected answer from GitHub' }; }
    out.push(...mapRepos(rows, user));
    if (!Array.isArray(rows) || rows.length < PER_PAGE) break;
  }
  return { repos: out };
}

async function repos() {
  const a = await accounts();
  if (!a.ok) return { ok: false, repos: [], errors: [{ account: null, error: a.error }] };
  const results = await Promise.all(a.accounts.map((acc) => reposOf(acc.user)));
  const errors = results.map((r, i) => r.error && { account: a.accounts[i].user, error: r.error }).filter(Boolean);
  return { ok: !a.accounts.length || errors.length < a.accounts.length, repos: mergeRepos(results.map((r) => r.repos || [])), errors };
}

async function clone(nwo, account, parentDir) {
  const fail = (error) => ({ ok: false, out: '', path: null, existed: false, error });
  if (!validName(nwo)) return fail('Not a valid owner/name.');
  if (typeof parentDir !== 'string' || !path.isAbsolute(parentDir) || !fs.statSync(parentDir, { throwIfNoEntry: false })?.isDirectory()) return fail('The projects folder does not exist.');
  const a = await accounts();
  if (!a.accounts.some((x) => x.user === account)) return fail('That account is not logged in to gh.');
  const target = path.join(parentDir, nwo.split('/')[1]);
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

  if (fs.existsSync(target)) {
    const top = await run('git', ['-C', target, 'rev-parse', '--show-toplevel'], { env });
    const origin = await run('git', ['-C', target, 'remote', 'get-url', 'origin'], { env });
    const isRoot = !top.err && fs.realpathSync(top.stdout.trim()) === fs.realpathSync(target);
    if (isRoot && !origin.err && sameRepo(origin.stdout, nwo)) return { ok: true, out: '', path: target, existed: true, error: null };
    return fail(`${target} already exists and is not a clone of ${nwo}.`);
  }

  // An empty helper first clears helpers from system/global config (e.g. a keychain entry for the other account).
  const key = `credential.https://${HOST}.helper`;
  const r = await run('git', ['clone', '--config', `${key}=`, '--config', `${key}=${credentialHelper(account)}`, '--', `https://${HOST}/${nwo}.git`, target], { env, timeout: 10 * 60 * 1000 });
  const out = `${r.stdout}${r.stderr}`.replace(TOKEN, '***').trim();
  if (r.err) return { ok: false, out, path: null, existed: false, error: scrub(r.stderr.replace(/^Cloning into.*\n/, '') || r.err.message) };
  return { ok: true, out, path: target, existed: false, error: null };
}

async function addRemote(cwd, remoteName, nwo, account) {
  const fail = (error) => ({ ok: false, out: '', error });
  if (!validName(nwo)) return fail('Not a valid owner/name.');
  if (typeof remoteName !== 'string' || !REMOTE.test(remoteName)) return fail('Use a remote name of letters, digits, dot, dash or underscore.');
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return fail('Open a folder first.');
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const git = (...args) => run('git', ['-C', cwd, ...args], { env });
  if ((await git('rev-parse', '--show-toplevel')).err) return fail('This folder is not inside a git repository.');
  const names = (await git('remote')).stdout.split('\n');
  if (names.includes(remoteName)) return fail(`A remote named ${remoteName} already exists.`);
  const a = await accounts();
  if (!a.accounts.some((x) => x.user === account)) return fail('That account is not logged in to gh.');

  const { url, key, values } = remoteConfig(nwo, account);
  let r = await git('remote', 'add', '--', remoteName, url);
  if (!r.err) {
    await git('config', '--unset-all', key); // a leftover from an earlier remote for the same repository; fails harmlessly when absent
    for (const v of values) if (!r.err) r = await git('config', '--add', key, v);
    if (r.err) await git('remote', 'remove', remoteName);
  }
  if (r.err) return fail(scrub(r.stderr || r.err.message));
  return { ok: true, out: `Added ${remoteName} → ${nwo}, pushing as ${account}.`, error: null };
}

module.exports = { decide, scrub, parseAccounts, mapRepos, mergeRepos, validName, sameRepo, credentialHelper, remoteConfig, REMOTE };
module.exports.register = () => {
  ipcMain.handle('github:status', () => status());
  ipcMain.handle('github:accounts', () => accounts());
  ipcMain.handle('github:repos', () => repos());
  ipcMain.handle('github:addRemote', (_e, cwd, name, nwo, account) => addRemote(cwd, name, nwo, account));
  ipcMain.handle('github:clone', (_e, nwo, account, parentDir) => clone(nwo, account, parentDir));
};
Object.assign(module.exports, { accounts, repos, clone, addRemote }); // used by local checks, not by the window
