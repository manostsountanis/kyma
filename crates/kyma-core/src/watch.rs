//! Port of the folder watcher at the end of `src/main/git.js`: one watched folder at a time,
//! debounced, quiet about changes that cannot alter the git status.
use crate::paths;
use notify::{Config, Event, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher as _};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

const DEBOUNCE: Duration = Duration::from_millis(400);
const MAX_WAIT: Duration = Duration::from_millis(1000); // a steady stream of writes still reports about once a second

/// `rel` is relative to the watched folder, with either separator; `None` = the system did
/// not say which file changed.
pub fn should_trigger(rel: Option<&str>) -> bool {
    let Some(rel) = rel else { return true };
    let parts: Vec<&str> = rel.split(['/', '\\']).collect();
    if parts.contains(&"node_modules") {
        return false;
    }
    let Some(g) = parts.iter().position(|p| *p == ".git") else { return true };
    match &parts[g + 1..] {
        [.., last] if last.ends_with(".lock") => false,
        ["refs", ..] | ["index" | "HEAD" | "packed-refs"] => true,
        _ => false,
    }
}

enum Msg {
    Changed,
    /// Stopped by the caller, or the watched folder is gone.
    Stop,
}

/// One watched folder. The background thread owns the system watcher, so when the thread ends,
/// for whatever reason, the watching ends with it.
struct Session {
    stopped: Arc<AtomicBool>,
    tx: Sender<Msg>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst); // also cancels a report that is already due
        let _ = self.tx.send(Msg::Stop);
    }
}

type OnChange = Arc<dyn Fn() + Send + Sync>;

pub struct Watcher {
    on_change: OnChange,
    session: Mutex<Option<Session>>,
}

impl Watcher {
    /// `on_change` is called (from a background thread) at most about once a second while
    /// files keep changing.
    pub fn new(on_change: impl Fn() + Send + Sync + 'static) -> Self {
        Watcher { on_change: Arc::new(on_change), session: Mutex::new(None) }
    }

    fn session(&self) -> MutexGuard<'_, Option<Session>> {
        self.session.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Watches `dir` in place of any folder watched before; `None` stops. `{ ok, out, error }`.
    pub fn watch(&self, dir: Option<&str>) -> Value {
        let mut session = self.session();
        *session = None;
        let error = match dir {
            None => None,
            Some(d) if !paths::is_absolute(d) => Some("Invalid folder.".to_string()),
            Some(d) => match start(Path::new(d), self.on_change.clone()) {
                Ok(s) => {
                    *session = Some(s);
                    None
                }
                Err(e) => Some(e),
            },
        };
        json!({ "ok": error.is_none(), "out": "", "error": error })
    }

    pub fn stop(&self) {
        *self.session() = None;
    }
}

fn start(dir: &Path, on_change: OnChange) -> Result<Session, String> {
    let (tx, rx) = mpsc::channel();
    let handler = {
        let (tx, dir) = (tx.clone(), dir.to_path_buf());
        // Only sends: this runs on the system watcher's own thread, which must never wait for us.
        move |event: notify::Result<Event>| {
            if let Some(msg) = classify(&dir, event) {
                let _ = tx.send(msg);
            }
        }
    };
    // CORE leaves out "file was opened": git reading .git/index would otherwise count as a change,
    // and every refresh would cause the next one.
    let config = Config::default().with_event_kinds(EventKindMask::CORE).with_follow_symlinks(false);
    let mut watcher = RecommendedWatcher::new(handler, config).map_err(|e| e.to_string())?;
    watcher.watch(dir, RecursiveMode::Recursive).map_err(|e| match e.kind {
        notify::ErrorKind::PathNotFound => format!("Folder not found: {}", paths::to_slash(dir)),
        _ => e.to_string(),
    })?;
    let stopped = Arc::new(AtomicBool::new(false));
    let flag = stopped.clone();
    thread::Builder::new()
        .name("kyma-watch".into())
        .spawn(move || {
            debounce(&rx, || {
                if !flag.load(Ordering::SeqCst) {
                    on_change();
                }
            });
            drop(watcher);
        })
        .map_err(|e| e.to_string())?;
    Ok(Session { stopped, tx })
}

/// What an event means for the debounce thread; None = nothing.
fn classify(dir: &Path, event: notify::Result<Event>) -> Option<Msg> {
    let Ok(event) = event else {
        // The folder was deleted, or the system lost track of what changed.
        return Some(if dir.is_dir() { Msg::Changed } else { Msg::Stop });
    };
    let about_dir = |p: &PathBuf| p == dir;
    if event.paths.iter().any(about_dir) && (event.kind.is_remove() || !dir.exists()) {
        return Some(Msg::Stop);
    }
    let rel = |p: &PathBuf| p.strip_prefix(dir).ok().map(|r| r.to_string_lossy().into_owned());
    let relevant = event.paths.is_empty() || event.paths.iter().any(|p| should_trigger(rel(p).as_deref()));
    relevant.then_some(Msg::Changed)
}

/// Calls `report` once changes pause for `DEBOUNCE`, or `MAX_WAIT` after the first unreported
/// one. Sleeps without waking while nothing changes. Returns at `Stop`.
fn debounce(rx: &Receiver<Msg>, report: impl Fn()) {
    let mut pending: Option<(Instant, Instant)> = None; // (first unreported change, when to report)
    loop {
        let msg = match pending {
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some((_, due)) => match due.saturating_duration_since(Instant::now()) {
                // Not left to recv_timeout, which would keep handing out queued events first.
                Duration::ZERO => Err(RecvTimeoutError::Timeout),
                left => rx.recv_timeout(left),
            },
        };
        match msg {
            Ok(Msg::Changed) => {
                let now = Instant::now();
                let first = pending.map_or(now, |(first, _)| first);
                pending = Some((first, (now + DEBOUNCE).min(first + MAX_WAIT)));
            }
            Err(RecvTimeoutError::Timeout) => {
                pending = None;
                report();
            }
            Ok(Msg::Stop) | Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}
