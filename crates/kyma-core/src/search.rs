//! Port of `src/main/search.js`: go to file and find in files.
use crate::fs::is_binary;
use crate::{paths, proc};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

pub const MAX_FILES: usize = 20000;
pub const MAX_MATCHES: usize = 500;
const MAX_TEXT: usize = 200;
const MAX_SIZE: u64 = 1024 * 1024;
const SKIP: [&str; 2] = [".git", "node_modules"];
const TIME_LIMIT: Duration = Duration::from_secs(30);
const NO_FOLDER: &str = "No folder is open.";

/// `{ ok, files: [paths relative to root, `/`-separated], truncated, error }`
pub fn files(root: &str) -> Value {
    let fail = |error: &str| json!({ "ok": false, "files": [], "truncated": false, "error": error });
    if !paths::is_absolute(root) {
        return fail(NO_FOLDER);
    }
    let (files, truncated) = if is_repo(root) {
        match git_records(&["ls-files", "--cached", "--others", "--exclude-standard", "-z"], root, 0, MAX_FILES) {
            Ok((mut recs, truncated)) => {
                let mut seen = HashSet::new();
                recs.retain(|r| !r.is_empty() && seen.insert(r.clone())); // unmerged files are listed once per stage
                (recs, truncated)
            }
            Err(e) => return fail(&e),
        }
    } else {
        walk(Path::new(root), MAX_FILES)
    };
    json!({ "ok": true, "files": files, "truncated": truncated, "error": null })
}

/// `{ ok, matches: [{ path, line, text }], truncated, error }` literal, case-insensitive.
pub fn text(root: &str, query: &str) -> Value {
    let done = |matches: Vec<Value>, truncated: bool| json!({ "ok": true, "matches": matches, "truncated": truncated, "error": null });
    let fail = |error: &str| json!({ "ok": false, "matches": [], "truncated": false, "error": error });
    if js_trim(query).is_empty() {
        return done(vec![], false);
    }
    if !paths::is_absolute(root) {
        return fail(NO_FOLDER);
    }
    if is_repo(root) {
        // -z output is "path\0line\0text\n"; -e keeps a query that starts with "-" from being read as an option.
        let args = ["grep", "-n", "-I", "-i", "-F", "--untracked", "--no-color", "-z", "-e", query, "--"];
        return match git_records(&args, root, b'\n', MAX_MATCHES) {
            Ok((recs, truncated)) => done(recs.iter().filter_map(|r| grep_match(r)).collect(), truncated),
            Err(e) => fail(&e),
        };
    }
    let q = query.to_lowercase();
    let mut matches = Vec::new();
    for rel in walk(Path::new(root), MAX_FILES).0 {
        let file = Path::new(root).join(&rel);
        if !std::fs::metadata(&file).is_ok_and(|m| m.len() <= MAX_SIZE) {
            continue;
        }
        let Ok(buf) = std::fs::read(&file) else { continue };
        if is_binary(&buf) {
            continue;
        }
        let body = String::from_utf8_lossy(&buf);
        if !body.to_lowercase().contains(&q) {
            continue; // most files end here, without a look at each line
        }
        for (i, line) in body.split('\n').enumerate() {
            let line = line.strip_suffix('\r').unwrap_or(line);
            if !line.to_lowercase().contains(&q) {
                continue;
            }
            if matches.len() == MAX_MATCHES {
                return done(matches, true);
            }
            matches.push(json!({ "path": rel, "line": i + 1, "text": trim(line) }));
        }
    }
    done(matches, false)
}

/// Every file under `root` (`/`-separated relative paths), skipping .git, node_modules and
/// dot-directories, and whether `limit` cut the list. Symlinks are not followed.
pub fn walk(root: &Path, limit: usize) -> (Vec<String>, bool) {
    let mut files = Vec::new();
    let mut dirs = vec![String::new()];
    while let Some(rel) = dirs.pop() {
        let Ok(entries) = std::fs::read_dir(root.join(&rel)) else { continue };
        for e in entries.flatten() {
            let Ok(kind) = e.file_type() else { continue };
            let name = e.file_name();
            let name = name.to_string_lossy();
            let path = if rel.is_empty() { name.to_string() } else { format!("{rel}/{name}") };
            if kind.is_dir() {
                if !SKIP.contains(&&*name) && !name.starts_with('.') {
                    dirs.push(path);
                }
            } else if kind.is_file() {
                if files.len() == limit {
                    return (files, true);
                }
                files.push(path);
            }
        }
    }
    (files, false)
}

/// One `path\0line\0text` record of `git grep -z`; `None` if it is not one.
pub fn grep_match(rec: &str) -> Option<Value> {
    let mut parts = rec.splitn(3, '\0');
    let (path, line, text) = (parts.next()?, parts.next()?, parts.next()?);
    Some(json!({ "path": path, "line": line.parse::<u64>().ok()?, "text": trim(text) }))
}

// JavaScript's trim() also removes a byte order mark, which many Windows files start with.
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

// shortcut: shows the first 200 characters of the line, so a match far into a long line is cut off; center on the match if that matters.
fn trim(s: &str) -> String {
    js_trim(s).chars().take(MAX_TEXT).collect()
}

fn is_repo(root: &str) -> bool {
    git_records(&["rev-parse", "--is-inside-work-tree"], root, b'\n', 1).is_ok_and(|(recs, _)| recs.first().is_some_and(|r| r == "true"))
}

fn stop(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

/// Runs git and collects records split by `sep`, stopping (and killing git) once `limit` records
/// are in, so a query matching most of a huge repo never buffers all of git's output.
/// `Ok((records, truncated))`, or the message to show.
fn git_records(args: &[&str], cwd: &str, sep: u8, limit: usize) -> Result<(Vec<String>, bool), String> {
    let mut child = proc::command("git")
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run git: {e}"))?;

    // The pipes are read on threads so that the time limit holds even when git prints nothing.
    // Dropping `out` ends the first thread at its next chunk.
    let (out_tx, out) = mpsc::sync_channel::<Vec<u8>>(4);
    let (err_tx, err) = mpsc::channel::<Vec<u8>>();
    if let Some(mut pipe) = child.stdout.take() {
        thread::spawn(move || {
            let mut buf = vec![0; 64 * 1024];
            loop {
                match pipe.read(&mut buf) {
                    Ok(n) if n > 0 => {
                        if out_tx.send(buf[..n].to_vec()).is_err() {
                            return;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    _ => return,
                }
            }
        });
    }
    if let Some(mut pipe) = child.stderr.take() {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            let _ = err_tx.send(buf);
        });
    }

    let deadline = Instant::now() + TIME_LIMIT;
    let left = || deadline.saturating_duration_since(Instant::now());
    let too_slow = |child: &mut Child| {
        stop(child);
        Err(format!("git was stopped after {} seconds.", TIME_LIMIT.as_secs()))
    };
    let mut recs = Vec::new();
    let mut rest = Vec::new(); // the record still being received
    loop {
        let chunk = match out.recv_timeout(left()) {
            Ok(chunk) => chunk,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => return too_slow(&mut child),
        };
        let mut parts = chunk.split(|&b| b == sep);
        rest.extend_from_slice(parts.next().unwrap_or_default());
        for next in parts {
            if recs.len() == limit {
                stop(&mut child);
                return Ok((recs, true));
            }
            recs.push(String::from_utf8_lossy(&rest).into_owned());
            rest.clear();
            rest.extend_from_slice(next);
        }
    }
    let err = match err.recv_timeout(left()) {
        Err(mpsc::RecvTimeoutError::Timeout) => return too_slow(&mut child),
        r => r.unwrap_or_default(),
    };
    let code = child.wait().map_err(|e| e.to_string())?.code();
    if !rest.is_empty() {
        recs.push(String::from_utf8_lossy(&rest).into_owned());
    }
    // git grep exits 1 for "no matches"
    if code == Some(0) || (code == Some(1) && err.is_empty()) {
        return Ok((recs, false));
    }
    let err = String::from_utf8_lossy(&err);
    Err(match (err.trim(), code) {
        ("", Some(code)) => format!("git exited with {code}"),
        ("", None) => "git was stopped.".into(),
        (text, _) => text.into(),
    })
}
