//! Port of the folder watcher at the end of `src/main/git.js`: one watched folder at a time,
//! debounced, quiet about changes that cannot alter the git status.
use serde_json::Value;

/// `rel` is relative to the watched folder, with either separator; `None` = the system did
/// not say which file changed.
pub fn should_trigger(_rel: Option<&str>) -> bool {
    todo!()
}

pub struct Watcher {
    // fields are the implementer's
}

impl Watcher {
    /// `on_change` is called (from a background thread) at most about once a second while
    /// files keep changing.
    pub fn new(_on_change: impl Fn() + Send + Sync + 'static) -> Self {
        todo!()
    }

    /// Watches `dir` in place of any folder watched before; `None` stops. `{ ok, out, error }`.
    pub fn watch(&self, _dir: Option<&str>) -> Value {
        todo!()
    }

    pub fn stop(&self) {
        todo!()
    }
}
