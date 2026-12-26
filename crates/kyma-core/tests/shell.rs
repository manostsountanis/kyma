use kyma_core::shell::{is_local_url, open_external};
use serde_json::json;

const REFUSED: [&str; 14] = [
    "https://example.com",
    "http://localhost.evil.com",
    "http://127.0.0.2",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "http://evil.com@example.com",
    "http://localhost@example.com",
    "ftp://localhost",
    "localhost:3000",
    "",
    // Windows: a program, a share and a protocol handler
    r"C:\Windows\System32\calc.exe",
    r"\\server\share\x.exe",
    "file://localhost/C:/Windows/System32/calc.exe",
    "ms-settings://localhost",
];

#[test]
fn is_local_url_allows_http_on_loopback_names_only() {
    for u in [
        "http://localhost:5173/",
        "https://localhost",
        "http://127.0.0.1:8080/a?b=1",
        "http://[::1]:3000/",
        "http://app.localhost:4321",
        "HTTP://LOCALHOST:3000",
    ] {
        assert!(is_local_url(u), "{u}");
    }
    for u in REFUSED {
        assert!(!is_local_url(u), "{u}");
    }
}

#[test]
fn open_external_refuses_other_addresses() {
    for u in REFUSED {
        assert_eq!(open_external(u), json!({ "ok": false, "error": "Only http(s) addresses on localhost can be opened." }));
    }
}
