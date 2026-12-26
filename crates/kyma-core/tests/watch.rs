//! The watcher cases of `test/git.test.js`, plus real file changes in a temp folder.
use kyma_core::watch::{should_trigger, Watcher};
use serde_json::{json, Value};
use std::fs;
use std::sync::mpsc::{channel, Receiver};
use std::thread::sleep;
use std::time::{Duration, Instant};
use tempfile::TempDir;

const SOON: Duration = Duration::from_secs(5);
const QUIET: Duration = Duration::from_millis(900); // well past the 400 ms debounce

fn watcher() -> (Watcher, Receiver<()>) {
    let (tx, rx) = channel();
    let w = Watcher::new(move || {
        let _ = tx.send(());
    });
    (w, rx)
}
fn ok(r: Value) {
    assert_eq!(r, json!({ "ok": true, "out": "", "error": null }));
}
fn path(d: &TempDir) -> &str {
    d.path().to_str().unwrap()
}

#[test]
fn which_changes_matter() {
    assert!(should_trigger(None));
    for p in ["a.js", "src/x/y.ts", ".git/index", ".git/HEAD", ".git/refs/heads/main", ".git/packed-refs", ".gitignore", r"src\x.ts", r".git\index", r".git\refs\heads\main"] {
        assert!(should_trigger(Some(p)), "{p}");
    }
    for p in ["node_modules/a/b.js", "web/node_modules/x", ".git/objects/ab/cd", ".git/index.lock", ".git/logs/HEAD", ".git/refs/heads/main.lock", ".git/FETCH_HEAD", ".git", r"web\node_modules\x", r".git\objects\ab", r".git\index.lock"] {
        assert!(!should_trigger(Some(p)), "{p}");
    }
}

#[test]
fn reports_a_write_but_not_in_node_modules() {
    let d = TempDir::new().unwrap();
    fs::create_dir_all(d.path().join("node_modules/x")).unwrap();
    fs::create_dir(d.path().join("src")).unwrap();
    let (w, rx) = watcher();
    ok(w.watch(Some(path(&d))));

    fs::write(d.path().join("node_modules/x/a.js"), "1").unwrap();
    assert!(rx.recv_timeout(QUIET).is_err(), "node_modules is ignored");
    fs::write(d.path().join("src/a.js"), "1").unwrap();
    rx.recv_timeout(SOON).expect("a write in a subfolder is reported");
    assert!(rx.recv_timeout(QUIET).is_err(), "one write, one report");

    // Reading is not a change: git reads .git/index at every refresh.
    fs::read(d.path().join("src/a.js")).unwrap();
    assert!(rx.recv_timeout(QUIET).is_err(), "reading is not reported");

    w.stop();
    fs::write(d.path().join("src/b.js"), "1").unwrap();
    assert!(rx.recv_timeout(QUIET).is_err(), "nothing after stop");
}

#[test]
fn a_steady_stream_is_reported_about_once_a_second() {
    let d = TempDir::new().unwrap();
    let (w, rx) = watcher();
    ok(w.watch(Some(path(&d))));
    let start = Instant::now();
    let mut i = 0;
    while start.elapsed() < Duration::from_millis(2600) {
        fs::write(d.path().join("log.txt"), i.to_string()).unwrap();
        i += 1;
        sleep(Duration::from_millis(20));
    }
    let n = rx.try_iter().count();
    assert!((1..=3).contains(&n), "{n} reports in 2.6 s");
}

#[test]
fn watching_another_folder_replaces_the_first() {
    let (a, b) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let (w, rx) = watcher();
    ok(w.watch(Some(path(&a))));
    ok(w.watch(Some(path(&b))));
    fs::write(a.path().join("x"), "1").unwrap();
    assert!(rx.recv_timeout(QUIET).is_err());
    fs::write(b.path().join("x"), "1").unwrap();
    rx.recv_timeout(SOON).unwrap();
}

#[test]
fn survives_a_bad_or_vanished_folder() {
    let d = TempDir::new().unwrap();
    let (w, rx) = watcher();
    let missing = w.watch(d.path().join("missing").to_str());
    assert!(missing["ok"] == false && missing["error"].is_string());
    assert_eq!(w.watch(Some("relative")), json!({ "ok": false, "out": "", "error": "Invalid folder." }));
    ok(w.watch(Some(path(&d))));
    fs::remove_dir_all(d.path()).unwrap();
    assert!(rx.recv_timeout(QUIET).is_err(), "stops quietly");
    ok(w.watch(None));
}

/// The callback lives in the watcher and its background thread; once it is gone, so are they.
#[test]
fn dropping_the_watcher_ends_the_background_thread() {
    let d = TempDir::new().unwrap();
    let (w, rx) = watcher();
    ok(w.watch(Some(path(&d))));
    fs::write(d.path().join("x"), "1").unwrap(); // a report is pending when the watcher goes
    sleep(Duration::from_millis(100));
    drop(w);
    assert!(matches!(rx.recv_timeout(SOON), Err(std::sync::mpsc::RecvTimeoutError::Disconnected)));
}
