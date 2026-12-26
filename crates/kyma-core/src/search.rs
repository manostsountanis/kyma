//! Port of `src/main/search.js`: go to file and find in files.
use serde_json::Value;

/// `{ ok, files: [paths relative to root, `/`-separated], truncated, error }`
pub fn files(_root: &str) -> Value {
    todo!()
}

/// `{ ok, matches: [{ path, line, text }], truncated, error }` literal, case-insensitive.
pub fn text(_root: &str, _query: &str) -> Value {
    todo!()
}
