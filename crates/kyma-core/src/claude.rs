//! Port of `src/main/claude.js`: the Claude Code sessions saved under `~/.claude/projects`.
use serde_json::Value;
use std::path::{Path, PathBuf};

/// `~/.claude/projects`
pub fn projects_dir() -> PathBuf {
    crate::paths::home_dir().join(".claude").join("projects")
}

/// `[{ id, title, mtime }]` newest first, for the folder `cwd`. `[]` for an empty `cwd`.
pub fn list_sessions(_base: &Path, _cwd: &str) -> Value {
    todo!()
}

/// `[{ cwd, name, sessions: [{ id, title, mtime }] }]` every project folder that still exists
/// and has saved sessions, most recent first. `cwd` is `/`-separated.
pub fn list_projects(_base: &Path) -> Value {
    todo!()
}
