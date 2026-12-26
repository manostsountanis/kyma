//! Port of `src/main/git.js`: git through the system `git`. Every function returns the JSON
//! object described in `preload.js` (`{ ok, out, error, ... }`) and never panics on bad input.
use crate::{fs::MAX_BYTES, paths, proc};
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::LazyLock;
use std::thread;
use std::time::Duration;

const AUTH_HINT: &str = "Git could not authenticate. Run `gh auth login` in the terminal (or set up an SSH key), then try again.";
const TIME_LIMIT: Option<Duration> = Some(Duration::from_secs(5 * 60));
/// A push, pull or clone of a big repository legitimately takes longer than any fixed limit.
const NO_LIMIT: Option<Duration> = None;

macro_rules! regex {
    ($name:ident, $re:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($re).expect("valid pattern"));
    };
}
regex!(AUTH_FAILED, r"(?i)terminal prompts disabled|could not read (Username|Password)|Authentication failed|Permission denied \(publickey");
regex!(NOT_A_REPO, r"(?i)not a git repository");
regex!(DIVERGED, r"(?i)fast-forward|diverg");
regex!(CONFLICT, r"(?i)conflict");
regex!(NO_HEAD_VERSION, r"(?i)exists on disk, but not in|does not exist in|invalid object name 'HEAD'|bad revision 'HEAD");
regex!(CLONE_URL, r"^(?:https://[^/]+/.|ssh://[^/]+/.|[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+:[^/-])");
regex!(REMOTE_NAME, r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$");
regex!(GITHUB_URL, r"(?i)^(?:https://(?:[^@/]+@)?github\.com/|ssh://git@github\.com/|git@github\.com:)([A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+?)(?:\.git)?/?$");
regex!(HTTP_USERINFO, r"(?i)^(https?://)[^@/]*@");
regex!(URL_PASSWORD, r"(?i)^([a-z][a-z0-9+.-]*://)[^@/:]*:[^@/]*@");
regex!(REMOTE_LINE, r"^(\S+)\t(.+) \(push\)$");

// ---- Running git ----

struct Ran {
    ok: bool,
    /// stdout followed by stderr, trimmed: what the window shows.
    out: String,
    /// Only meaningful when `ok` is false.
    error: String,
    /// stdout alone, untouched: what the parsers read, so that a warning never ends up in a path.
    stdout: String,
}

impl Ran {
    fn failed(error: String) -> Ran {
        Ran { ok: false, out: String::new(), error, stdout: String::new() }
    }
    fn json(self) -> Value {
        let error = if self.ok { Value::Null } else { self.error.into() };
        json!({ "ok": self.ok, "out": self.out, "error": error })
    }
}

fn fail(error: impl Into<String>) -> Value {
    json!({ "ok": false, "out": "", "error": error.into() })
}

fn raw<S: AsRef<str>>(args: &[S], cwd: &str, limit: Option<Duration>) -> Result<proc::Output, String> {
    // Checked first: a missing folder and a missing git are the same "not found" error otherwise.
    if !Path::new(cwd).is_dir() {
        return Err(format!("Folder not found: {cwd}"));
    }
    let mut c = proc::command("git");
    c.args(args.iter().map(|a| a.as_ref()))
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0") // a missing credential fails instead of waiting for a prompt nobody can see
        .env("GIT_OPTIONAL_LOCKS", "0"); // status must not rewrite .git/index, or the watcher would see its own refresh and loop
    proc::run(&mut c, limit).map_err(|e| match e.kind() {
        io::ErrorKind::NotFound => "Git is not installed, or not on the PATH. Install it from https://git-scm.com and start Kyma again.".to_string(),
        _ => format!("Could not run git: {e}"),
    })
}

fn exec<S: AsRef<str>>(args: &[S], cwd: &str, limit: Option<Duration>) -> Ran {
    let o = match raw(args, cwd, limit) {
        Ok(o) => o,
        Err(e) => return Ran::failed(e),
    };
    let stdout = o.stdout_str();
    let out = format!("{stdout}{}", o.stderr_str()).trim().to_string();
    if o.ok() {
        return Ran { ok: true, out, error: String::new(), stdout };
    }
    let mut error = if o.timed_out {
        let minutes = limit.unwrap_or_default().as_secs() / 60;
        format!("Stopped: git {} took longer than {minutes} minutes.", args.iter().map(|a| a.as_ref()).find(|a| !a.starts_with('-')).unwrap_or(""))
    } else if out.is_empty() {
        format!("Command failed: git {}", args.iter().map(|a| a.as_ref()).collect::<Vec<_>>().join(" "))
    } else {
        out.clone()
    };
    if AUTH_FAILED.is_match(&error) {
        error = format!("{error}\n{AUTH_HINT}");
    }
    Ran { ok: false, out, error, stdout }
}

/// Runs `git <args>` in `cwd` with the default time limit. `{ ok, out, error }`.
pub fn run(args: &[&str], cwd: &str) -> Value {
    exec(args, cwd, TIME_LIMIT).json()
}

/// Windows refuses a command line over 32,767 characters, so a long file list goes to git in parts.
const MAX_PATH_CHARS: usize = 24_000;

/// Runs `git <args> -- <files>`, in several parts when the list is long. Stops at the first failure.
fn exec_paths(args: &[&str], files: &[String], cwd: &str) -> Ran {
    let mut all = Ran { ok: true, out: String::new(), error: String::new(), stdout: String::new() };
    let mut rest = files;
    while !rest.is_empty() {
        let mut size = 0;
        let fits = rest.iter().take_while(|f| { size += f.len() + 3; size <= MAX_PATH_CHARS }).count().max(1);
        let (part, later) = rest.split_at(fits);
        rest = later;
        let argv: Vec<&str> = args.iter().copied().chain(["--"]).chain(part.iter().map(String::as_str)).collect();
        let r = exec(&argv, cwd, TIME_LIMIT);
        if !r.ok {
            return r;
        }
        all.stdout.push_str(&r.stdout);
        if !r.out.is_empty() {
            if !all.out.is_empty() {
                all.out.push('\n');
            }
            all.out.push_str(&r.out);
        }
    }
    all
}

/// The repository's top folder, `/`-separated.
fn top_level(cwd: &str) -> Result<String, Ran> {
    let r = exec(&["rev-parse", "--show-toplevel"], cwd, TIME_LIMIT);
    if r.ok { Ok(paths::slash_str(r.stdout.trim_end_matches(['\r', '\n']))) } else { Err(r) }
}

// ---- Paths ----

/// Splits a path into its fixed prefix (`/`, `c:/`, `//server/share/`, or empty when relative)
/// and its parts, with `.` and `..` worked out. None for a drive without a folder (`C:x`),
/// whose meaning depends on state this code cannot see.
fn lexical(path: &str, windows: bool) -> Option<(String, Vec<String>)> {
    let mut path = path.to_string();
    let mut prefix = String::new();
    if windows {
        path = paths::slash_str(&path).replace('\\', "/");
        let b = path.as_bytes();
        if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
            if b.get(2) != Some(&b'/') {
                return None;
            }
            prefix = path[..3].to_ascii_lowercase();
            path = path[3..].to_string();
        } else if let Some(unc) = path.strip_prefix("//") {
            let mut it = unc.splitn(3, '/');
            prefix = format!("//{}/{}/", it.next()?, it.next()?).to_lowercase();
            path = it.next().unwrap_or("").to_string();
        }
    }
    if prefix.is_empty() && path.starts_with('/') {
        prefix = "/".into();
    }
    Some((prefix, split_parts(&path)))
}

/// Leading `..` parts are kept: only the caller knows what they climb out of.
fn split_parts(path: &str) -> Vec<String> {
    let mut parts: Vec<String> = Vec::new();
    for p in path.split('/') {
        match p {
            "" | "." => {}
            ".." if parts.last().is_some_and(|l| l != "..") => {
                parts.pop();
            }
            _ => parts.push(p.to_string()),
        }
    }
    parts
}

/// `rel` resolved against `root` by text alone (the file may not exist), as a `/`-separated path
/// relative to `root`; None unless it lies strictly inside. `windows` selects the path rules:
/// both separators, drive letters and network shares compared without regard to case.
pub fn inside(root: &str, rel: &str, windows: bool) -> Option<String> {
    let (root_prefix, root_parts) = lexical(root, windows)?;
    let (prefix, parts) = lexical(rel, windows)?;
    let full = if prefix.is_empty() {
        split_parts(&[root_parts.join("/"), parts.join("/")].join("/"))
    } else if prefix == root_prefix || (windows && prefix == "/") {
        parts // absolute, or from the top of the root's drive
    } else {
        return None;
    };
    let below = full.strip_prefix(root_parts.as_slice())?;
    if below.is_empty() || below[0] == ".." { None } else { Some(below.join("/")) }
}

// ---- Clone ----

pub fn valid_clone_url(url: &str) -> bool {
    if url.is_empty() || url.starts_with('-') || url.contains(char::is_whitespace) {
        return false;
    }
    CLONE_URL.is_match(url) || (paths::is_absolute(url) && url.len() > 1)
}

/// The folder name a clone of `url` gets.
pub fn repo_name(url: &str) -> Option<String> {
    let name = url.trim_end_matches(['/', '\\']).rsplit(['/', '\\', ':']).next()?;
    let name = name.strip_suffix(".git").unwrap_or(name);
    (!name.is_empty() && name != "." && name != ".." && !name.starts_with('-')).then(|| name.to_string())
}

pub fn clone(url: &str, parent_dir: &str) -> Value {
    let fail = |error: String| json!({ "ok": false, "out": "", "path": null, "error": error });
    if !valid_clone_url(url) {
        return fail("Use an https://, ssh://, git@host:path URL or an absolute local path.".into());
    }
    let Some(name) = repo_name(url) else {
        return fail("Could not work out a folder name from that URL.".into());
    };
    if !paths::is_absolute(parent_dir) {
        return fail("Choose a folder to clone into.".into());
    }
    let target = paths::to_slash(Path::new(parent_dir).join(name));
    if Path::new(&target).exists() {
        return fail(format!("{target} already exists."));
    }
    let mut r = exec(&["clone", "--", url, &target], parent_dir, NO_LIMIT).json();
    r["path"] = if r["ok"] == true { target.into() } else { Value::Null };
    r
}

// ---- Status ----

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FileStatus {
    pub path: String,
    pub index: String,
    pub worktree: String,
    /// Line counts against HEAD; None for a binary (or very large) file.
    pub added: Option<u64>,
    pub deleted: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Status {
    pub branch: String,
    pub upstream: Option<String>,
    pub ahead: u64,
    pub behind: u64,
    pub files: Vec<FileStatus>,
}

/// Parses `git status --porcelain=v2 --branch -z --untracked-files=all` (line counts stay None).
pub fn parse_status(raw: &str) -> Status {
    let mut r = Status::default();
    let mut file = |path: &str, index: &str, worktree: &str| {
        r.files.push(FileStatus { path: path.into(), index: index.into(), worktree: worktree.into(), added: None, deleted: None })
    };
    let mut parts = raw.split('\0');
    while let Some(line) = parts.next() {
        if let Some(b) = line.strip_prefix("# branch.head ") {
            r.branch = b.into();
        } else if let Some(u) = line.strip_prefix("# branch.upstream ") {
            r.upstream = Some(u.into());
        } else if let Some((a, b)) = line.strip_prefix("# branch.ab ").and_then(|ab| ab.split_once(' ')) {
            r.ahead = a.trim_start_matches('+').parse().unwrap_or(0);
            r.behind = b.trim_start_matches('-').parse().unwrap_or(0);
        } else if let Some(path) = line.strip_prefix("? ") {
            file(path, "?", "?");
        } else {
            let fields = match line.as_bytes().first() {
                Some(b'1') => 8,
                Some(b'2') => 9,
                Some(b'u') => 10,
                _ => continue,
            };
            // The path is what follows the fixed fields, and may itself contain spaces.
            let f: Vec<&str> = line.splitn(fields + 1, ' ').collect();
            if let (Some(path), Some((x, y))) = (f.get(fields), f.get(1).and_then(|xy| xy.split_at_checked(1))) {
                file(path, x, y);
            }
            if fields == 9 {
                parts.next(); // rename/copy: the original path follows as its own NUL-terminated entry
            }
        }
    }
    r
}

/// Parses `git diff --numstat -z` into `(path, (added, deleted))`; None = binary.
/// A rename is `a\td\t\0old\0new\0`, so the counts belong to the new path.
pub fn parse_numstat(raw: &str) -> Vec<(String, Option<(u64, u64)>)> {
    let mut counts = Vec::new();
    let mut parts = raw.split('\0');
    while let Some(part) = parts.next() {
        let mut f = part.splitn(3, '\t');
        let (Some(a), Some(d), Some(mut file)) = (f.next(), f.next(), f.next()) else { continue };
        let number = |s: &str| if s == "-" { Some(None) } else { s.parse::<u64>().ok().map(Some) };
        let (Some(added), Some(deleted)) = (number(a), number(d)) else { continue };
        if file.is_empty() {
            match parts.nth(1) {
                Some(new) => file = new,
                None => break,
            }
        }
        counts.push((file.to_string(), added.zip(deleted)));
    }
    counts
}

const COUNT_LIMIT: u64 = 1024 * 1024;
const UNTRACKED_COUNT_MAX: usize = 1000; // shortcut: later untracked files get null counts; raise if anyone has more new files at once

fn is_binary(buf: &[u8]) -> bool {
    buf[..buf.len().min(8192)].contains(&0)
}

/// Lines in a new file, counted the way git counts them; None for large or binary files.
fn count_lines(file: &Path) -> Option<u64> {
    let st = std::fs::metadata(file).ok()?;
    if !st.is_file() || st.len() > COUNT_LIMIT {
        return None;
    }
    let buf = std::fs::read(file).ok()?;
    if is_binary(&buf) {
        return None;
    }
    let n = buf.iter().filter(|b| **b == b'\n').count() as u64;
    Some(if buf.last().is_some_and(|b| *b != b'\n') { n + 1 } else { n })
}

/// Fills in the counts of the untracked files, several files at a time.
fn count_untracked(root: &str, files: &mut [FileStatus]) {
    let todo: Vec<usize> = (0..files.len()).filter(|&i| files[i].index == "?").take(UNTRACKED_COUNT_MAX).collect();
    if todo.is_empty() {
        return;
    }
    let workers = thread::available_parallelism().map_or(4, |n| n.get()).min(8).min(todo.len().div_ceil(8));
    let next = AtomicUsize::new(0);
    let counted: Vec<(usize, Option<u64>)> = {
        let files = &*files;
        let work = || {
            let mut done = Vec::new();
            while let Some(&i) = todo.get(next.fetch_add(1, Ordering::Relaxed)) {
                done.push((i, count_lines(&Path::new(root).join(&files[i].path))));
            }
            done
        };
        thread::scope(|s| {
            let others: Vec<_> = (1..workers).map(|_| s.spawn(work)).collect();
            let mut all = work();
            for h in others {
                all.extend(h.join().unwrap_or_default());
            }
            all
        })
    };
    for (i, n) in counted {
        files[i].added = n;
        files[i].deleted = n.map(|_| 0);
    }
}

pub fn status(cwd: &str) -> Value {
    let root = match top_level(cwd) {
        Ok(root) => root,
        Err(r) if NOT_A_REPO.is_match(&r.error) => return json!({ "ok": true, "isRepo": false, "out": "", "error": null }),
        Err(r) => return r.json(),
    };
    let numstat = |base: &str| exec(&["diff", "--numstat", "-z", "--no-ext-diff", base, "--"], &root, TIME_LIMIT);
    let (s, n) = thread::scope(|sc| {
        let n = sc.spawn(|| numstat("HEAD"));
        let s = exec(&["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], cwd, TIME_LIMIT);
        (s, n.join().unwrap_or_else(|_| Ran::failed(String::new())))
    });
    if !s.ok {
        return s.json();
    }
    let mut diff = if n.ok { n.stdout } else { String::new() };
    if !n.ok && s.stdout.contains("# branch.oid (initial)") {
        // No commits yet: compare with the empty tree instead of HEAD.
        let empty = exec(&["hash-object", "-t", "tree", "--stdin"], &root, TIME_LIMIT);
        if empty.ok {
            diff = numstat(empty.stdout.trim()).stdout;
        }
    }
    let counts: HashMap<_, _> = parse_numstat(&diff).into_iter().collect();
    let mut r = parse_status(&s.stdout);
    for f in r.files.iter_mut().filter(|f| f.index != "?") {
        if let Some(&Some((added, deleted))) = counts.get(&f.path) {
            f.added = Some(added);
            f.deleted = Some(deleted);
        }
    }
    count_untracked(&root, &mut r.files);
    json!({
        "ok": true, "isRepo": true, "root": root, "branch": r.branch, "upstream": r.upstream,
        "ahead": r.ahead, "behind": r.behind, "files": r.files, "out": "", "error": null,
    })
}

// ---- Stage, unstage, commit ----

/// Status paths are relative to the repo root, so path commands run there, not in a subfolder.
fn in_root(cwd: &str, args: &[&str], files: &[String]) -> Value {
    if files.is_empty() || files.iter().any(String::is_empty) {
        return fail("No files given.");
    }
    match top_level(cwd) {
        Ok(root) => exec_paths(args, files, &root).json(),
        Err(r) => r.json(),
    }
}

pub fn stage(cwd: &str, paths: &[String]) -> Value {
    in_root(cwd, &["add", "-A"], paths)
}

pub fn unstage(cwd: &str, paths: &[String]) -> Value {
    in_root(cwd, &["reset", "-q"], paths)
}

pub fn commit(cwd: &str, message: &str) -> Value {
    if message.trim().is_empty() {
        return fail("Write a commit message first.");
    }
    run(&["commit", "-m", message], cwd)
}

// ---- Remotes, push, pull ----

/// `owner/name` for a github.com remote URL (https, ssh or scp form).
pub fn github_repo(url: &str) -> Option<String> {
    GITHUB_URL.captures(url.trim()).map(|m| m[1].to_string())
}

/// Drops credentials from a URL: any userinfo on http(s) (a token can be the user name), user:pass elsewhere.
pub fn strip_userinfo(url: &str) -> String {
    URL_PASSWORD.replace(&HTTP_USERINFO.replace(url, "$1"), "$1").into_owned()
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Remote {
    pub name: String,
    pub url: String,
    pub repo: Option<String>,
}

/// Parses `git remote -v`, using the push URLs.
pub fn parse_remotes(raw: &str) -> Vec<Remote> {
    raw.lines()
        .filter_map(|l| REMOTE_LINE.captures(l))
        .map(|m| Remote { name: m[1].to_string(), url: strip_userinfo(&m[2]), repo: github_repo(&m[2]) })
        .collect()
}

/// The current branch (None when detached) and the remote it tracks.
fn tracking(cwd: &str) -> (Option<String>, Option<String>) {
    let line = |args: &[&str]| {
        let r = exec(args, cwd, TIME_LIMIT);
        let out = r.stdout.trim();
        (r.ok && !out.is_empty()).then(|| out.to_string())
    };
    let branch = line(&["symbolic-ref", "--short", "-q", "HEAD"]);
    let remote = branch.as_ref().and_then(|b| line(&["config", "--get", &format!("branch.{b}.remote")]));
    (branch, remote)
}

/// `git remote -v` and `tracking`, at the same time.
fn remotes_and_tracking(cwd: &str) -> (Ran, (Option<String>, Option<String>)) {
    thread::scope(|s| {
        let t = s.spawn(|| tracking(cwd));
        let r = exec(&["remote", "-v"], cwd, TIME_LIMIT);
        (r, t.join().unwrap_or_default())
    })
}

pub fn remotes(cwd: &str) -> Value {
    let (r, (_, tracked)) = remotes_and_tracking(cwd);
    if !r.ok {
        return json!({ "ok": false, "remotes": [], "current": null, "error": r.error });
    }
    let list = parse_remotes(&r.stdout);
    let current = tracked.filter(|t| list.iter().any(|x| x.name == *t));
    json!({ "ok": true, "remotes": list, "current": current, "error": null })
}

/// `remote: None` = the remote the branch tracks, else `origin`.
pub fn push(cwd: &str, remote: Option<&str>) -> Value {
    if let Err(r) = top_level(cwd) {
        return fail(if NOT_A_REPO.is_match(&r.error) { "Not a git repository.".into() } else { r.error });
    }
    let (list, (branch, tracked)) = remotes_and_tracking(cwd);
    let Some(branch) = branch else { return fail("Not on a branch.") };
    if remote.is_some_and(|r| !REMOTE_NAME.is_match(r)) {
        return fail("Invalid remote name.");
    }
    let target = remote.or(tracked.as_deref()).unwrap_or("origin");
    if !parse_remotes(&list.stdout).iter().any(|x| x.name == target) {
        return fail(format!("This repository has no remote named {target}."));
    }
    // -u only when nothing is tracked yet: pushing to a second repository must not change where Pull comes from.
    let args = match tracked.as_deref() {
        Some(t) if t == target => vec!["push", target],
        Some(_) => vec!["push", target, &branch],
        None => vec!["push", "-u", target, &branch],
    };
    exec(&args, cwd, NO_LIMIT).json()
}

/// Fast-forward when possible. When both sides have new commits, replay the local ones on top of the
/// remote ones; if they touch the same lines, undo that and say so instead of leaving a half-done rebase.
pub fn pull(cwd: &str) -> Value {
    let r = exec(&["pull", "--ff-only"], cwd, NO_LIMIT);
    if r.ok || !DIVERGED.is_match(&r.error) {
        return r.json();
    }
    let rb = exec(&["pull", "--rebase"], cwd, NO_LIMIT);
    if rb.ok || !CONFLICT.is_match(&rb.error) {
        return rb.json(); // when it failed, e.g. uncommitted changes: git refused before starting
    }
    exec(&["rebase", "--abort"], cwd, TIME_LIMIT);
    json!({
        "ok": false, "out": rb.out,
        "error": "Pull stopped: your commits and the new commits on the remote change the same lines. Nothing was changed. Ask Claude in the terminal to merge them, or resolve it with git.",
    })
}

// ---- Branches ----

pub fn branches(cwd: &str) -> Value {
    let r = exec(&["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"], cwd, TIME_LIMIT);
    if !r.ok {
        return json!({ "ok": false, "current": null, "branches": [], "error": r.error });
    }
    let local: Vec<&str> = r.stdout.lines().filter_map(|l| l.strip_prefix("refs/heads/")).collect();
    let mut seen: HashSet<&str> = local.iter().copied().chain(["HEAD"]).collect();
    // shortcut: assumes remote names without '/', which is what `git remote add` users nearly always pick
    let remote = r.stdout.lines().filter_map(|l| l.strip_prefix("refs/remotes/")?.split_once('/')).map(|(_, name)| name).filter(|n| seen.insert(n));
    let mut list: Vec<Value> = local.iter().map(|n| json!({ "name": n, "remote": false })).collect();
    list.extend(remote.map(|n| json!({ "name": n, "remote": true })));
    json!({ "ok": true, "current": tracking(cwd).0, "branches": list, "error": null })
}

fn bad_name(name: &str) -> bool {
    let name = name.trim();
    name.is_empty() || name.starts_with('-')
}

/// `git switch` creates the tracking branch for a remote-only name and refuses to overwrite local changes.
pub fn checkout(cwd: &str, name: &str) -> Value {
    if bad_name(name) { fail("Invalid branch name.") } else { run(&["switch", name], cwd) }
}

pub fn create_branch(cwd: &str, name: &str) -> Value {
    if bad_name(name) { fail("Invalid branch name.") } else { run(&["switch", "-c", name.trim()], cwd) }
}

// ---- Discard ----

/// Tracked files go back to HEAD; files HEAD does not have are unstaged and deleted. Only the given paths are touched.
pub fn discard(cwd: &str, paths: &[String]) -> Value {
    if paths.is_empty() || paths.iter().any(|p| p.is_empty() || paths::is_absolute(p)) {
        return fail("No files given.");
    }
    let root = match top_level(cwd) {
        Ok(root) => root,
        Err(r) => return r.json(),
    };
    // In git's own form from here on: a tracked `sub\a.txt` or `./a.txt` must be recognised as
    // tracked below, because what is not tracked gets deleted.
    let Some(files) = paths.iter().map(|p| inside(&root, p, cfg!(windows))).collect::<Option<Vec<_>>>() else {
        return fail("Path is outside the repository.");
    };
    // --literal-pathspecs: a file named `*.js` must not match every .js file.
    let lit = |args: &[&str], files: &[String]| exec_paths(&[&["--literal-pathspecs"], args].concat(), files, &root);
    let in_head = lit(&["ls-tree", "-r", "--name-only", "-z", "HEAD"], &files);
    // It fails when there are no commits: then nothing is tracked. After any other failure, deleting would be a guess.
    if !in_head.ok && exec(&["rev-parse", "--verify", "-q", "HEAD"], &root, TIME_LIMIT).ok {
        return in_head.json();
    }
    let tracked: HashSet<&str> = if in_head.ok { in_head.stdout.split('\0').collect() } else { HashSet::new() };
    let (old, fresh): (Vec<String>, Vec<String>) = files.into_iter().partition(|p| tracked.contains(p.as_str()));
    let restored = lit(&["restore", "--source=HEAD", "--staged", "--worktree"], &old);
    if !restored.ok {
        return restored.json();
    }
    let removed = lit(&["rm", "--cached", "-f", "-q", "--ignore-unmatch"], &fresh);
    if !removed.ok {
        return removed.json();
    }
    for p in &fresh {
        match std::fs::remove_file(Path::new(&root).join(p)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return fail(format!("Could not delete {p}: {e}")),
            _ => {}
        }
    }
    json!({ "ok": true, "out": restored.out, "error": null })
}

// ---- Diff ----

const BINARY: &str = "File looks binary; there is no text diff to show.";

/// The file's bytes at HEAD, exactly as stored; empty when HEAD does not have it.
fn show_head(rel: &str, root: &str) -> Result<Vec<u8>, String> {
    let o = raw(&["show", &format!("HEAD:{rel}")], root, Some(Duration::from_secs(30)))?;
    if o.timed_out {
        return Err("Stopped: git show took longer than 30 seconds.".into());
    }
    if o.ok() {
        return if o.stdout.len() as u64 > MAX_BYTES { Err("The HEAD version is too large to show (limit 5 MB).".into()) } else { Ok(o.stdout) };
    }
    let error = o.stderr_str().trim().to_string();
    if NO_HEAD_VERSION.is_match(&error) {
        return Ok(Vec::new()); // a new file, or a repo with no commits yet
    }
    Err(if error.is_empty() { "git show failed.".into() } else { error })
}

/// The file's bytes on disk; empty when it was deleted.
fn read_disk(file: &Path) -> Result<Vec<u8>, String> {
    let read = || {
        let size = std::fs::metadata(file)?.len();
        if size > MAX_BYTES {
            return Err(io::Error::other(format!("File is too large to open ({:.1} MB, limit 5 MB).", size as f64 / 1_048_576.0)));
        }
        std::fs::read(file)
    };
    read().or_else(|e| if e.kind() == io::ErrorKind::NotFound { Ok(Vec::new()) } else { Err(e.to_string()) })
}

/// `rel` is relative to the repository root.
pub fn diff(cwd: &str, rel: &str) -> Value {
    let texts = || -> Result<(String, String), String> {
        if rel.is_empty() || rel.starts_with('-') || paths::is_absolute(rel) {
            return Err("Invalid path.".into());
        }
        let root = top_level(cwd).map_err(|r| r.error)?;
        let rel = inside(&root, rel, cfg!(windows)).ok_or("Path is outside the repository.")?;
        let text = |buf: Vec<u8>| if is_binary(&buf) { Err(BINARY.to_string()) } else { Ok(String::from_utf8_lossy(&buf).into_owned()) };
        Ok((text(show_head(&rel, &root)?)?, text(read_disk(&Path::new(&root).join(&rel))?)?))
    };
    match texts() {
        Ok((original, modified)) => json!({ "ok": true, "original": original, "modified": modified, "error": null }),
        Err(error) => json!({ "ok": false, "original": "", "modified": "", "error": error }),
    }
}
