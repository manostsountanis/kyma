//! Port of `src/main/github.js`: GitHub accounts, repositories and clone through the `gh`
//! CLI. A token is read from gh only inside this process, handed to one child process through
//! its environment, and never returned, stored, logged or put in an argument or error text.
//! For that reason a `Command` is never formatted with `{:?}` here: that prints its environment.
use crate::{paths, proc};
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::OsStr;
use std::io;
use std::path::Path;
use std::sync::LazyLock;
use std::time::Duration;

const HOST: &str = "github.com";
const PER_PAGE: usize = 100;
const MAX_PAGES: usize = 5; // 500 repositories per account
const DEFAULT_LIMIT: Option<Duration> = Some(Duration::from_secs(30));

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("fixed pattern")
}

static LOGIN: LazyLock<Regex> = LazyLock::new(|| re(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}$"));
static NOT_LOGGED_IN: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)not logged in|gh auth login|authenticat|bad credentials|HTTP 401"));
// An ASCII word boundary, as in JavaScript: with a Unicode one a token right after an accented letter would be missed.
static TOKEN: LazyLock<Regex> = LazyLock::new(|| re(r"(?-u:\b)(gh[opsur]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})"));
static NAME: LazyLock<Regex> = LazyLock::new(|| re(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/([A-Za-z0-9_.][A-Za-z0-9_.-]{0,99})$"));
static REMOTE: LazyLock<Regex> = LazyLock::new(|| re(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$"));
static GITHUB_URL: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^(?:https://(?:[^@/]+@)?github\.com/|ssh://git@github\.com/|git@github\.com:)(.+?)(?:\.git)?/?$"));

/// Why a gh or git run did not succeed.
#[derive(Debug, Clone, PartialEq)]
pub enum Failure {
    /// The program is not on this computer.
    NotInstalled,
    /// It could not start, exited with an error or ran out of time. Holds the message to show when stderr is empty.
    Failed(String),
}

impl Failure {
    fn message(&self) -> &str {
        match self {
            Failure::NotInstalled => "The program is not installed",
            Failure::Failed(m) => m,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Account {
    pub user: String,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    pub name_with_owner: String,
    pub account: String,
    pub is_private: bool,
    pub updated_at: Option<String>,
    pub description: String,
}

/// A remote URL and the repository-local config that makes git authenticate as one account for it.
#[derive(Debug, Clone, PartialEq)]
pub struct RemoteConfig {
    pub url: String,
    pub key: String,
    pub values: [String; 2],
}

fn first_line(s: &str) -> &str {
    s.trim().split('\n').next().unwrap_or("").trim_end()
}

fn redact(s: &str) -> String {
    TOKEN.replace_all(s, "***").into_owned()
}

/// The first text that is not empty.
fn or<'a>(a: &'a str, b: &'a str) -> &'a str {
    if a.is_empty() { b } else { a }
}

/// Pure: turns one `gh api user --jq .login` run into the status the window shows.
pub fn decide(err: Option<&Failure>, stdout: &str, stderr: &str) -> Value {
    if err == Some(&Failure::NotInstalled) {
        return json!({ "ok": true, "installed": false, "connected": false, "user": null });
    }
    let user = stdout.trim();
    if err.is_none() && !user.is_empty() && user.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return json!({ "ok": true, "installed": true, "connected": true, "user": user });
    }
    let msg = redact(or(stderr, err.map_or("", Failure::message)));
    if NOT_LOGGED_IN.is_match(&msg) {
        return json!({ "ok": true, "installed": true, "connected": false, "user": null });
    }
    json!({ "ok": false, "installed": true, "connected": false, "user": null, "error": or(first_line(&msg), "gh failed") })
}

/// Pure: first line of a message with anything that looks like a GitHub token (and the given secrets) removed.
pub fn scrub(msg: &str, secrets: &[&str]) -> String {
    let mut s = msg.to_string();
    for t in secrets.iter().filter(|t| !t.is_empty()) {
        s = s.replace(t, "***");
    }
    let line: String = first_line(&redact(&s)).chars().take(300).collect();
    or(&line, "failed").to_string()
}

/// Pure: `gh auth status --json hosts` -> the accounts on github.com.
pub fn parse_accounts(stdout: &str) -> Result<Vec<Account>, String> {
    let unexpected = || "unexpected answer from gh".to_string();
    let v: Value = serde_json::from_str(stdout).map_err(|_| unexpected())?;
    let list = match &v["hosts"][HOST] {
        Value::Null => return Ok(Vec::new()),
        Value::Array(list) => list,
        _ => return Err(unexpected()),
    };
    Ok(list
        .iter()
        .filter_map(|a| {
            let user = a["login"].as_str().filter(|l| LOGIN.is_match(l))?;
            Some(Account { user: user.to_string(), active: a["active"] == true })
        })
        .collect())
}

/// Pure: one page of the REST `user/repos` answer -> contract rows.
pub fn map_repos(page: &Value, account: &str) -> Vec<Repo> {
    let text = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(str::to_string);
    page.as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let name = r["full_name"].as_str().filter(|n| valid_name(n))?;
            Some(Repo {
                name_with_owner: name.to_string(),
                account: account.to_string(),
                is_private: r["private"] == true,
                updated_at: text(&r["pushed_at"]).or_else(|| text(&r["updated_at"])),
                description: text(&r["description"]).unwrap_or_default(),
            })
        })
        .collect()
}

/// Pure: merges per-account lists, one row per repo (the owning account wins, else the first that sees it), newest first.
pub fn merge_repos(lists: Vec<Vec<Repo>>) -> Vec<Repo> {
    let mut rows: Vec<Repo> = Vec::new();
    let mut by_name: HashMap<String, usize> = HashMap::new();
    for r in lists.into_iter().flatten() {
        let key = r.name_with_owner.to_lowercase();
        let owned_by = |account: &str| key.split('/').next() == Some(account.to_lowercase().as_str());
        match by_name.get(&key) {
            None => {
                by_name.insert(key, rows.len());
                rows.push(r);
            }
            Some(&i) if owned_by(&r.account) && !owned_by(&rows[i].account) => rows[i] = r,
            Some(_) => {}
        }
    }
    rows.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    rows
}

/// Pure: strict owner/name, safe to use as a URL path and a folder name.
pub fn valid_name(nwo: &str) -> bool {
    nwo.len() <= 140 && !nwo.contains("..") && NAME.captures(nwo).is_some_and(|m| &m[1] != ".")
}

/// Pure: a plain remote name, which git cannot take for an option.
pub fn valid_remote(name: &str) -> bool {
    REMOTE.is_match(name)
}

/// Pure: does a remote URL point at github.com/<nwo>?
pub fn same_repo(url: &str, nwo: &str) -> bool {
    GITHUB_URL.captures(url.trim()).is_some_and(|m| m[1].eq_ignore_ascii_case(nwo))
}

/// Pure: the repo-local credential helper that answers for one account. It asks gh for that account's token each
/// time git needs it, so nothing secret is stored and the active gh account does not matter. git runs it with `sh`,
/// on Windows with the one that comes with Git for Windows.
pub fn credential_helper(user: &str) -> Result<String, String> {
    if !LOGIN.is_match(user) {
        return Err("bad account".into());
    }
    Ok(format!(
        r#"!f() {{ test "$1" = get || return 0; t=$(gh auth token --hostname {HOST} --user {user}) || return 0; echo username={user}; echo "password=$t"; }}; f"#
    ))
}

/// Pure: the remote URL and the repository-local config that makes git authenticate as `account` for that URL only.
/// git matches credential.<url>.* on the full path (no credential.useHttpPath needed), so each remote can use another
/// account; the empty value first drops helpers from wider scopes (e.g. the keychain, or a host-wide one from clone).
pub fn remote_config(nwo: &str, account: &str) -> Result<RemoteConfig, String> {
    let url = format!("https://{HOST}/{nwo}.git");
    let key = format!("credential.{url}.helper");
    Ok(RemoteConfig { url, key, values: [String::new(), credential_helper(account)?] })
}

struct Run {
    err: Option<Failure>,
    stdout: String,
    stderr: String,
}

impl Run {
    /// What went wrong: stderr, else the general message.
    fn problem(&self) -> &str {
        or(&self.stderr, self.err.as_ref().map_or("", Failure::message))
    }
}

/// `env` is where a token goes; it is not part of any message built here.
fn run<S: AsRef<OsStr>>(program: &str, args: &[S], env: &[(&str, &str)], limit: Option<Duration>) -> Run {
    let mut cmd = proc::command(program);
    cmd.args(args).envs(env.iter().copied());
    match proc::run(&mut cmd, limit) {
        Ok(o) => {
            let err = (!o.ok()).then(|| {
                let args: Vec<_> = args.iter().map(|a| a.as_ref().to_string_lossy()).collect();
                Failure::Failed(format!("Command failed: {program} {}", args.join(" ")))
            });
            Run { err, stdout: o.stdout_str(), stderr: o.stderr_str() }
        }
        Err(e) => {
            let err = if e.kind() == io::ErrorKind::NotFound { Failure::NotInstalled } else { Failure::Failed(format!("{program}: {e}")) };
            Run { err: Some(err), stdout: String::new(), stderr: String::new() }
        }
    }
}

fn gh(args: &[&str], seconds: u64) -> Run {
    run("gh", args, &[], Some(Duration::from_secs(seconds)))
}

fn git(args: &[&str], limit: Option<Duration>) -> Run {
    run("git", args, &[("GIT_TERMINAL_PROMPT", "0")], limit)
}

/// `{ ok, installed, connected, user, error }`
pub fn status() -> Value {
    let r = gh(&["api", "user", "--jq", ".login"], 10);
    decide(r.err.as_ref(), &r.stdout, &r.stderr)
}

fn list_accounts() -> Result<Vec<Account>, String> {
    let r = gh(&["auth", "status", "--hostname", HOST, "--json", "hosts"], 15);
    if r.err == Some(Failure::NotInstalled) {
        return Err("GitHub CLI (gh) is not installed".into());
    }
    // The exit code is not looked at: gh also fails when only one of the accounts has a problem.
    parse_accounts(&r.stdout).map_err(|_| scrub(or(r.problem(), "gh auth status failed"), &[]))
}

fn logged_in(account: &str) -> bool {
    list_accounts().is_ok_and(|list| list.iter().any(|a| a.user == account))
}

/// `{ ok, accounts: [{ user, active }], error }`
pub fn accounts() -> Value {
    match list_accounts() {
        Ok(list) => json!({ "ok": true, "accounts": list, "error": null }),
        Err(e) => json!({ "ok": false, "accounts": [], "error": e }),
    }
}

/// The repositories one account sees (those read before a failure, if any) and the failure.
fn repos_of(user: &str) -> (Vec<Repo>, Option<String>) {
    let t = gh(&["auth", "token", "--hostname", HOST, "--user", user], 15);
    let token = t.stdout.trim();
    if t.err.is_some() || token.is_empty() {
        return (Vec::new(), Some(scrub(or(&t.stderr, "no token for this account"), &[token])));
    }
    let env = [("GH_TOKEN", token), ("GH_PROMPT_DISABLED", "1")];
    let mut out = Vec::new();
    for page in 1..=MAX_PAGES {
        let url = format!("user/repos?per_page={PER_PAGE}&page={page}&sort=pushed&affiliation=owner,collaborator,organization_member");
        let r = run("gh", &["api", &url], &env, DEFAULT_LIMIT);
        if r.err.is_some() {
            return (out, Some(scrub(r.problem(), &[token])));
        }
        let Ok(rows) = serde_json::from_str::<Value>(&r.stdout) else {
            return (out, Some("unexpected answer from GitHub".into()));
        };
        out.extend(map_repos(&rows, user));
        if rows.as_array().is_none_or(|a| a.len() < PER_PAGE) {
            break;
        }
    }
    (out, None)
}

/// `{ ok, repos: [{ nameWithOwner, account, isPrivate, updatedAt, description }], errors }`
pub fn repos() -> Value {
    let accounts = match list_accounts() {
        Ok(a) => a,
        Err(e) => return json!({ "ok": false, "repos": [], "errors": [{ "account": null, "error": e }] }),
    };
    let results: Vec<_> = std::thread::scope(|s| {
        let running: Vec<_> = accounts.iter().map(|a| s.spawn(|| repos_of(&a.user))).collect();
        running.into_iter().map(|t| t.join().unwrap_or_else(|_| (Vec::new(), Some("failed".into())))).collect()
    });
    let mut errors = Vec::new();
    let mut lists = Vec::new();
    for (a, (list, error)) in accounts.iter().zip(results) {
        lists.push(list);
        if let Some(error) = error {
            errors.push(json!({ "account": a.user, "error": error }));
        }
    }
    json!({ "ok": accounts.is_empty() || errors.len() < accounts.len(), "repos": merge_repos(lists), "errors": errors })
}

/// `{ ok, out, error }`
pub fn add_remote(cwd: &str, remote_name: &str, name_with_owner: &str, account: &str) -> Value {
    match try_add_remote(cwd, remote_name, name_with_owner, account) {
        Ok(out) => json!({ "ok": true, "out": out, "error": null }),
        Err(error) => json!({ "ok": false, "out": "", "error": error }),
    }
}

fn try_add_remote(cwd: &str, name: &str, nwo: &str, account: &str) -> Result<String, String> {
    if !valid_name(nwo) {
        return Err("Not a valid owner/name.".into());
    }
    if !valid_remote(name) {
        return Err("Use a remote name of letters, digits, dot, dash or underscore.".into());
    }
    if !paths::is_absolute(cwd) {
        return Err("Open a folder first.".into());
    }
    let git = |args: &[&str]| git(&[&["-C", cwd], args].concat(), DEFAULT_LIMIT);
    if git(&["rev-parse", "--show-toplevel"]).err.is_some() {
        return Err("This folder is not inside a git repository.".into());
    }
    if git(&["remote"]).stdout.lines().any(|n| n == name) {
        return Err(format!("A remote named {name} already exists."));
    }
    if !logged_in(account) {
        return Err("That account is not logged in to gh.".into());
    }

    let RemoteConfig { url, key, values } = remote_config(nwo, account)?;
    let check = |r: Run| if r.err.is_some() { Err(scrub(r.problem(), &[])) } else { Ok(()) };
    check(git(&["remote", "add", "--", name, &url]))?;
    git(&["config", "--unset-all", &key]); // a leftover from an earlier remote for the same repository; fails harmlessly when absent
    for v in &values {
        if let Err(e) = check(git(&["config", "--add", &key, v])) {
            git(&["remote", "remove", name]);
            return Err(e);
        }
    }
    Ok(format!("Added {name} → {nwo}, pushing as {account}."))
}

/// `{ ok, out, path, existed, error }`
pub fn clone(name_with_owner: &str, account: &str, parent_dir: &str) -> Value {
    let (nwo, parent) = (name_with_owner, Path::new(parent_dir));
    let fail = |out: &str, error: &str| json!({ "ok": false, "out": out, "path": null, "existed": false, "error": error });
    if !valid_name(nwo) {
        return fail("", "Not a valid owner/name.");
    }
    if !paths::is_absolute(parent_dir) || !parent.is_dir() {
        return fail("", "The projects folder does not exist.");
    }
    let (true, Ok(helper)) = (logged_in(account), credential_helper(account)) else {
        return fail("", "That account is not logged in to gh.");
    };
    let folder = parent.join(nwo.rsplit('/').next().unwrap_or(nwo));
    let target = paths::to_slash(&folder);

    if folder.exists() {
        let top = git(&["-C", &target, "rev-parse", "--show-toplevel"], DEFAULT_LIMIT);
        let origin = git(&["-C", &target, "remote", "get-url", "origin"], DEFAULT_LIMIT);
        let real = |p: &str| std::fs::canonicalize(p).ok();
        // Only trailing line ends are removed: a folder name may end in a space.
        let is_root = top.err.is_none() && real(&target).is_some_and(|t| real(top.stdout.trim_end_matches(['\r', '\n'])) == Some(t));
        if is_root && origin.err.is_none() && same_repo(&origin.stdout, nwo) {
            return json!({ "ok": true, "out": "", "path": target, "existed": true, "error": null });
        }
        return fail("", &format!("{target} already exists and is not a clone of {nwo}."));
    }

    // An empty helper first clears helpers from system/global config (e.g. a keychain entry for the other account).
    let key = format!("credential.https://{HOST}.helper");
    let (reset, set) = (format!("{key}="), format!("{key}={helper}"));
    let url = format!("https://{HOST}/{nwo}.git");
    let r = git(&["clone", "--config", &reset, "--config", &set, "--", &url, &target], None);
    let out = redact(&format!("{}{}", r.stdout, r.stderr)).trim().to_string();
    if let Some(err) = &r.err {
        let said = match r.stderr.split_once('\n') {
            Some((first, rest)) if first.starts_with("Cloning into") => rest,
            _ => &r.stderr,
        };
        return fail(&out, &scrub(or(said, err.message()), &[]));
    }
    json!({ "ok": true, "out": out, "path": target, "existed": false, "error": null })
}
