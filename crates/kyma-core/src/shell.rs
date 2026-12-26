//! Port of `src/main/shell.js`: open a local preview address in the default browser.
use serde_json::Value;

/// Only http(s) on localhost, 127.0.0.1, [::1] or *.localhost.
pub fn is_local_url(_url: &str) -> bool {
    todo!()
}

/// `{ ok, error }`. Refuses anything `is_local_url` refuses.
pub fn open_external(_url: &str) -> Value {
    todo!()
}
