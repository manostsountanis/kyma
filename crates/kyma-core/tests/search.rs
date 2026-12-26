use kyma_core::paths::to_slash;
use kyma_core::search::{files, grep_match, text, walk, MAX_MATCHES};
use serde_json::{json, Value};
use std::fs;
use std::process::Command;
use tempfile::{tempdir, TempDir};

const FILES: [(&str, &str); 5] = [
    ("src/app.js", "const x = A.B(1);\nnothing here\n"),
    ("README.md", "call a.b( here\n"),
    ("node_modules/dep/index.js", "a.b(\n"),
    (".cache/x.txt", "a.b(\n"),
    ("aXb(.txt", "aXb( is not a literal match\n"),
];

fn tree(list: &[(&str, &str)]) -> (TempDir, String) {
    let d = tempdir().unwrap();
    for (p, body) in list {
        let f = d.path().join(p);
        fs::create_dir_all(f.parent().unwrap()).unwrap();
        fs::write(f, body).unwrap();
    }
    let root = to_slash(d.path());
    (d, root)
}

fn git(root: &str, args: &[&str]) {
    assert!(Command::new("git").args(args).current_dir(root).status().unwrap().success());
}

fn init(root: &str) {
    git(root, &["init", "-q"]);
    git(root, &["config", "user.name", "Test"]);
    git(root, &["config", "user.email", "test@example.com"]);
}

fn assert_ok(r: &Value) {
    assert!(r["ok"] == true && r["error"].is_null(), "{r}");
}

fn sorted_files(r: &Value) -> Vec<String> {
    let mut v: Vec<String> = serde_json::from_value(r["files"].clone()).unwrap();
    v.sort();
    v
}

fn sorted_places(r: &Value) -> Vec<String> {
    let mut v: Vec<_> = r["matches"].as_array().unwrap().iter().map(|m| format!("{}:{}", m["path"].as_str().unwrap(), m["line"])).collect();
    v.sort();
    v
}

#[test]
fn non_repo_files_skip_node_modules_and_dot_directories() {
    let (_d, root) = tree(&FILES);
    let r = files(&root);
    assert_ok(&r);
    assert_eq!(sorted_files(&r), ["README.md", "aXb(.txt", "src/app.js"]);
    assert_eq!(r["truncated"], false);
}

#[test]
fn non_repo_literal_case_insensitive_text_search() {
    let (_d, root) = tree(&FILES);
    let mut r = text(&root, "a.b(");
    assert_ok(&r);
    r["matches"].as_array_mut().unwrap().sort_by_key(|m| m["path"].to_string());
    assert_eq!(
        r["matches"],
        json!([
            { "path": "README.md", "line": 1, "text": "call a.b( here" },
            { "path": "src/app.js", "line": 1, "text": "const x = A.B(1);" },
        ])
    );
}

#[test]
fn repo_gitignored_files_excluded_untracked_included() {
    let mut list = FILES.to_vec();
    list.extend([(".gitignore", "node_modules\nsecret.txt\n"), ("secret.txt", "a.b(\n")]);
    let (_d, root) = tree(&list);
    init(&root);
    git(&root, &["add", "src/app.js"]);
    let f = files(&root);
    assert_ok(&f);
    assert_eq!(sorted_files(&f), [".cache/x.txt", ".gitignore", "README.md", "aXb(.txt", "src/app.js"]);
    let t = text(&root, "A.b(");
    assert_ok(&t);
    assert_eq!(sorted_places(&t), [".cache/x.txt:1", "README.md:1", "src/app.js:1"]);
    let app = t["matches"].as_array().unwrap().iter().find(|m| m["path"] == "src/app.js").unwrap();
    assert_eq!(app["text"], "const x = A.B(1);");
}

#[test]
fn repo_no_matches_and_a_query_starting_with_a_dash() {
    let (_d, root) = tree(&[("a.txt", "x --force y\n")]);
    init(&root);
    assert_eq!(text(&root, "zzz-none"), json!({ "ok": true, "matches": [], "truncated": false, "error": null }));
    let r = text(&root, "--force");
    assert_eq!(r["matches"], json!([{ "path": "a.txt", "line": 1, "text": "x --force y" }]));
}

#[test]
fn an_unmerged_file_is_listed_once() {
    let (_d, root) = tree(&[("a.txt", "base\n")]);
    init(&root);
    git(&root, &["add", "."]);
    git(&root, &["-c", "commit.gpgsign=false", "commit", "-qm", "base"]);
    git(&root, &["checkout", "-qb", "other"]);
    fs::write(format!("{root}/a.txt"), "other\n").unwrap();
    git(&root, &["-c", "commit.gpgsign=false", "commit", "-qam", "other"]);
    git(&root, &["checkout", "-q", "-"]);
    fs::write(format!("{root}/a.txt"), "mine\n").unwrap();
    git(&root, &["-c", "commit.gpgsign=false", "commit", "-qam", "mine"]);
    let merge = Command::new("git").args(["merge", "-q", "other"]).current_dir(&root).output().unwrap();
    assert!(!merge.status.success());
    assert_eq!(files(&root)["files"], json!(["a.txt"]));
}

#[test]
fn empty_query() {
    let (_d, root) = tree(&[]);
    assert_eq!(text(&root, "   "), json!({ "ok": true, "matches": [], "truncated": false, "error": null }));
}

#[test]
fn bad_input_is_an_error_not_a_panic() {
    for root in ["", "relative/path"] {
        assert_eq!(files(root), json!({ "ok": false, "files": [], "truncated": false, "error": "No folder is open." }));
        assert_eq!(text(root, "x"), json!({ "ok": false, "matches": [], "truncated": false, "error": "No folder is open." }));
    }
    let (_d, root) = tree(&[("a.txt", "x\n")]);
    init(&root);
    let r = text(&root, "x\0y"); // cannot be passed to a program
    assert_eq!(r["ok"], false);
    assert!(r["error"].is_string());
}

#[test]
fn truncation() {
    let body = "hit\n".repeat(MAX_MATCHES + 5);
    let (_d, plain) = tree(&[("a.txt", &body)]);
    let r = text(&plain, "HIT");
    assert_eq!(r["matches"].as_array().unwrap().len(), MAX_MATCHES);
    assert_eq!(r["truncated"], true);

    let (_d, repo) = tree(&[("a.txt", &body)]);
    init(&repo);
    let r = text(&repo, "hit");
    assert_ok(&r);
    assert_eq!(r["matches"].as_array().unwrap().len(), MAX_MATCHES);
    assert_eq!(r["truncated"], true);

    // Exactly at the limit nothing was cut.
    fs::write(format!("{repo}/a.txt"), "hit\n".repeat(MAX_MATCHES)).unwrap();
    let r = text(&repo, "hit");
    assert_eq!(r["matches"].as_array().unwrap().len(), MAX_MATCHES);
    assert_eq!(r["truncated"], false);

    let (d, _) = tree(&[("a", ""), ("b", ""), ("c", "")]);
    let (list, truncated) = walk(d.path(), 2);
    assert_eq!((list.len(), truncated), (2, true));
}

#[test]
fn records_split_across_reads_stay_whole() {
    let line = format!("{} hit ένα", "x".repeat(5000));
    let (_d, root) = tree(&[("μακρύ.txt", &format!("{line}\n").repeat(200))]);
    init(&root);
    let r = text(&root, "hit");
    assert_ok(&r);
    let m = r["matches"].as_array().unwrap();
    assert_eq!(m.len(), 200);
    assert!(m.iter().enumerate().all(|(i, m)| m["path"] == "μακρύ.txt" && m["line"] == i + 1 && m["text"].as_str().unwrap().len() == 200));
}

#[test]
fn windows_line_ends_and_byte_order_mark_are_not_shown() {
    let list = [("a.txt", "\u{feff}hit one\r\nno\r\n\thit two\r\n")];
    let want = json!([{ "path": "a.txt", "line": 1, "text": "hit one" }, { "path": "a.txt", "line": 3, "text": "hit two" }]);
    let (_d, plain) = tree(&list);
    assert_eq!(text(&plain, "HIT")["matches"], want);
    let (_d, repo) = tree(&list);
    init(&repo);
    assert_eq!(text(&repo, "HIT")["matches"], want);
}

#[test]
fn grep_records() {
    assert_eq!(grep_match("a/b.txt\x0012\0  x \0 y\r"), Some(json!({ "path": "a/b.txt", "line": 12, "text": "x \0 y" })));
    assert_eq!(grep_match("Binary file x matches"), None);
    let long = grep_match(&format!("a\x001\0{}", "é".repeat(300))).unwrap();
    assert_eq!(long["text"].as_str().unwrap().chars().count(), 200);
}

#[test]
fn large_and_binary_files_are_not_searched() {
    let (d, root) = tree(&[("small.txt", "hit\n")]);
    fs::write(d.path().join("large.txt"), "hit\n".repeat(300 * 1024)).unwrap();
    fs::write(d.path().join("bin"), b"hit\0hit\n").unwrap();
    assert_eq!(sorted_places(&text(&root, "hit")), ["small.txt:1"]);
}
