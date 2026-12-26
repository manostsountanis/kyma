//! Port of `src/main/shell.js`: open a local preview address in the default browser. Only
//! localhost addresses, so a compromised page or terminal output can never make Kyma open an
//! arbitrary site or scheme.
use serde_json::{json, Value};
use url::Url;

/// Only http(s) on localhost, 127.0.0.1, [::1] or *.localhost.
pub fn is_local_url(url: &str) -> bool {
    local_url(url).is_some()
}

/// The parsed address, or `None` if it is not one that may be opened.
fn local_url(url: &str) -> Option<Url> {
    let u = Url::parse(url).ok()?;
    let host = u.host_str()?;
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]") || host.ends_with(".localhost");
    (matches!(u.scheme(), "http" | "https") && local).then_some(u)
}

/// `{ ok, error }`. Refuses anything `is_local_url` refuses.
pub fn open_external(url: &str) -> Value {
    let Some(u) = local_url(url) else {
        return json!({ "ok": false, "error": "Only http(s) addresses on localhost can be opened." });
    };
    // Detached: does not wait for the browser, only briefly for the program that starts it.
    match open::that_detached(u.as_str()) {
        Ok(()) => json!({ "ok": true, "error": null }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}
