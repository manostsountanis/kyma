//! Port of `src/main/claude.js`: the Claude Code sessions saved under
//! `~/.claude/projects/<encoded cwd>/<uuid>.jsonl`.
use crate::paths::slash_str;
use serde::Serialize;
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::UNIX_EPOCH;

const CHUNK: u64 = 64 * 1024;
const MAX: usize = 100;
const THREADS: usize = 8;
const UNTITLED: &str = "Untitled session";

/// How many project folders `list_projects` returns, and sessions for each.
pub const MAX_PROJECTS: usize = 60;
pub const PER_PROJECT: usize = 30;

/// `~/.claude/projects`
pub fn projects_dir() -> PathBuf {
    crate::paths::home_dir().join(".claude").join("projects")
}

/// `[{ id, title, mtime }]` newest first, for the folder `cwd`. `[]` for an empty `cwd`.
pub fn list_sessions(base: &Path, cwd: &str) -> Value {
    if cwd.is_empty() {
        return json!([]);
    }
    let dir = base.join(encode_path(cwd));
    let mut files = session_files(&dir);
    files.truncate(MAX);
    json!(map_limit(&files, |s| with_title(&dir, s)))
}

/// `[{ cwd, name, sessions: [{ id, title, mtime }] }]` every project folder that still exists
/// and has saved sessions, most recent first. `cwd` is `/`-separated.
pub fn list_projects(base: &Path) -> Value {
    json!(scan_projects(base, MAX_PROJECTS, PER_PROJECT).projects)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Session {
    pub id: String,
    pub title: String,
    /// Milliseconds since the epoch.
    pub mtime: f64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Project {
    pub cwd: String,
    pub name: String,
    pub sessions: Vec<Session>,
}

/// Why project directories were left out, counted.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Skipped {
    pub ssh: usize,
    pub empty: usize,
    pub nocwd: usize,
    pub mismatch: usize,
    pub missing: usize,
}

#[derive(Debug, Default)]
pub struct Scan {
    pub projects: Vec<Project>,
    pub skipped: Skipped,
}

/// Claude Code turns every non-alphanumeric character of the cwd into `-` (two for a character
/// outside the basic plane, such as an emoji, because it works on UTF-16).
// shortcut: very long paths (>200 chars) get truncated+hashed by Claude Code; not handled, add a prefix match if it ever matters.
pub fn encode_path(cwd: &str) -> String {
    let mut out = String::with_capacity(cwd.len());
    for c in cwd.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else {
            out.push_str(&"--"[..c.len_utf16()]);
        }
    }
    out
}

/// Whether Claude Code keeps the sessions of `cwd` in the directory called `name`. The drive
/// letter of a Windows path is written in either case, so there case does not count.
pub fn encodes_to(cwd: &str, name: &str) -> bool {
    let b = cwd.as_bytes();
    let windows = (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':') || cwd.starts_with(r"\\");
    let encoded = encode_path(cwd);
    encoded == name || (windows && encoded.eq_ignore_ascii_case(name))
}

fn one_line(s: &str) -> String {
    let s = s.split(|c: char| c.is_whitespace() || c == '\u{feff}').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    if s.chars().count() > 80 {
        s.chars().take(79).chain(['…']).collect()
    } else {
        s
    }
}

fn parse(line: &str) -> Option<Value> {
    serde_json::from_str(line).ok() // chunk edges cut lines; skip them
}

// JavaScript truthiness of a field; a missing one is false.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// Text of a real typed prompt, or `None` for meta / slash-command / tool-result / injected lines.
pub fn prompt_text(o: &Value) -> Option<String> {
    if o["type"] != "user" || truthy(&o["isMeta"]) || truthy(&o["isSidechain"]) {
        return None;
    }
    let text = match &o["message"]["content"] {
        Value::String(s) => s.clone(),
        Value::Array(parts) => {
            let texts: Vec<&str> = parts.iter().filter(|p| p["type"] == "text").map(|p| p["text"].as_str().unwrap_or("")).collect();
            texts.join(" ")
        }
        _ => return None,
    };
    let start = text.trim_start();
    if start.is_empty() || starts_with_tag(start) {
        return None;
    }
    Some(text)
}

// `<command-name>` and the like: lines Claude Code wrote, not the person.
fn starts_with_tag(s: &str) -> bool {
    let Some((tag, _)) = s.strip_prefix('<').and_then(|r| r.split_once('>')) else { return false };
    !tag.is_empty() && tag.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
}

/// `tail`: last chunk of the file (title records are re-appended, latest wins); `head`: first chunk.
pub fn extract_title(head: &str, tail: &str) -> String {
    let title = |o: &Value, kind: &str, field: &str| -> Option<String> {
        let v = &o[field];
        (o["type"] == kind && truthy(v)).then(|| one_line(&v.as_str().map_or_else(|| v.to_string(), str::to_string)))
    };
    let mut ai = None;
    for o in tail.rsplit('\n').filter_map(parse) {
        if let Some(t) = title(&o, "custom-title", "customTitle") {
            return t;
        }
        ai = ai.or_else(|| title(&o, "ai-title", "aiTitle"));
    }
    ai.or_else(|| head.split('\n').filter_map(parse).find_map(|o| prompt_text(&o)).map(|t| one_line(&t)))
        .unwrap_or_else(|| UNTITLED.into())
}

/// First cwd recorded in a session's head chunk.
pub fn cwd_of(head: &str) -> Option<String> {
    head.split('\n').filter_map(parse).find_map(|o| o["cwd"].as_str().filter(|c| !c.is_empty()).map(str::to_string))
}

// Up to CHUNK bytes from `position`. Either end can fall inside a line or a character.
fn read_chunk(f: &mut File, position: u64) -> io::Result<String> {
    f.seek(SeekFrom::Start(position))?;
    let mut buf = Vec::new();
    f.take(CHUNK).read_to_end(&mut buf)?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn title_of(file: &Path) -> io::Result<String> {
    let mut f = File::open(file)?;
    let size = f.metadata()?.len();
    let tail = read_chunk(&mut f, size.saturating_sub(CHUNK))?;
    if size <= CHUNK {
        return Ok(extract_title(&tail, &tail));
    }
    let head = read_chunk(&mut f, 0)?;
    Ok(extract_title(&head, &tail))
}

fn session_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.jsonl"))
}

struct SessionFile {
    id: String,
    mtime: f64,
}

fn with_title(dir: &Path, s: &SessionFile) -> Session {
    let title = title_of(&session_path(dir, &s.id)).unwrap_or_else(|_| UNTITLED.into());
    Session { id: s.id.clone(), title, mtime: s.mtime }
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => matches!(b, b'0'..=b'9' | b'a'..=b'f'),
        })
}

fn mtime_ms(meta: &fs::Metadata) -> f64 {
    match meta.modified().map(|t| t.duration_since(UNIX_EPOCH)) {
        Ok(Ok(d)) => d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6,
        _ => 0.0,
    }
}

// Session files of one project directory, newest first.
fn session_files(dir: &Path) -> Vec<SessionFile> {
    let Ok(entries) = fs::read_dir(dir) else { return vec![] };
    let mut found = Vec::new();
    for e in entries.flatten() {
        let name = e.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_suffix(".jsonl")).filter(|id| is_uuid(id)) else { continue };
        // Not e.metadata(): on Windows that is the directory's copy, which is stale while Claude Code has the file open.
        if let Ok(meta) = fs::metadata(e.path()) {
            if meta.is_file() {
                found.push(SessionFile { id: id.to_string(), mtime: mtime_ms(&meta) });
            }
        }
    }
    found.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
    found
}

enum Skip {
    Ssh,
    NoCwd,
    Mismatch,
    Missing,
}

// The directory name is lossy, so the real folder comes from inside its sessions.
fn resolve_project(d: &ProjectDir) -> Result<String, Skip> {
    if d.name.starts_with("ssh-") {
        return Err(Skip::Ssh);
    }
    let mut saw_cwd = false;
    for s in d.files.iter().take(5) {
        let head = File::open(session_path(&d.dir, &s.id)).and_then(|mut f| read_chunk(&mut f, 0));
        let Some(cwd) = head.ok().and_then(|h| cwd_of(&h)) else { continue };
        saw_cwd = true;
        if !encodes_to(&cwd, &d.name) {
            continue; // relocated session, or a long path Claude Code hashed
        }
        return if Path::new(&cwd).is_dir() { Ok(cwd) } else { Err(Skip::Missing) };
    }
    Err(if saw_cwd { Skip::Mismatch } else { Skip::NoCwd })
}

/// The last segment of a `/`-separated path, or the whole of it for `/` and `C:/`.
pub fn base_name(cwd: &str) -> &str {
    match cwd.trim_end_matches('/').rsplit_once('/') {
        Some((_, name)) if !name.is_empty() => name,
        _ => cwd,
    }
}

// Runs `f` on every item, a few at a time, and keeps the order.
fn map_limit<T: Sync, R: Send>(items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let workers = THREADS.min(items.len());
    if workers < 2 {
        return items.iter().map(f).collect();
    }
    let next = AtomicUsize::new(0);
    let work = || {
        let mut done = Vec::new();
        loop {
            let i = next.fetch_add(1, Ordering::Relaxed);
            let Some(item) = items.get(i) else { break };
            done.push((i, f(item)));
        }
        done
    };
    let mut all: Vec<(usize, R)> = thread::scope(|s| {
        let handles: Vec<_> = (0..workers).map(|_| s.spawn(work)).collect();
        handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    all.sort_by_key(|(i, _)| *i);
    all.into_iter().map(|(_, r)| r).collect()
}

struct ProjectDir {
    dir: PathBuf,
    name: String,
    files: Vec<SessionFile>,
}

/// Every project folder that still exists and has sessions, most recently used first.
pub fn scan_projects(base: &Path, max_projects: usize, per_project: usize) -> Scan {
    let mut skipped = Skipped::default();
    let Ok(entries) = fs::read_dir(base) else { return Scan::default() };
    let dirs: Vec<_> = entries.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path()).collect();
    let mut used = map_limit(&dirs, |dir| ProjectDir {
        name: dir.file_name().unwrap_or_default().to_string_lossy().into_owned(),
        files: session_files(dir),
        dir: dir.clone(),
    });
    let total = used.len();
    used.retain(|d| !d.files.is_empty());
    skipped.empty = total - used.len();
    used.sort_by(|a, b| b.files[0].mtime.total_cmp(&a.files[0].mtime));

    let mut live = Vec::new();
    for (d, resolved) in used.iter().zip(map_limit(&used, resolve_project)) {
        match resolved {
            Ok(cwd) => live.push((d, slash_str(&cwd))),
            Err(Skip::Ssh) => skipped.ssh += 1,
            Err(Skip::NoCwd) => skipped.nocwd += 1,
            Err(Skip::Mismatch) => skipped.mismatch += 1,
            Err(Skip::Missing) => skipped.missing += 1,
        }
    }
    live.truncate(max_projects);
    let projects = map_limit(&live, |(d, cwd)| Project {
        cwd: cwd.clone(),
        name: base_name(cwd).to_string(),
        sessions: d.files.iter().take(per_project).map(|s| with_title(&d.dir, s)).collect(),
    });
    Scan { projects, skipped }
}
