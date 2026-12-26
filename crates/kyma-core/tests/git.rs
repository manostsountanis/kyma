//! Port of `test/git.test.js`, plus the Windows path rules. Real git in temp folders, no network.
use kyma_core::git;
use kyma_core::paths::to_slash;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::OnceLock;
use tempfile::TempDir;

/// A temp folder, deleted when it goes out of scope. Also shuts out this machine's git settings.
struct Tmp {
    _dir: TempDir,
    path: String,
}

fn tmp() -> Tmp {
    static CONFIG: OnceLock<TempDir> = OnceLock::new();
    CONFIG.get_or_init(|| {
        let d = TempDir::new().unwrap();
        let file = d.path().join("gitconfig");
        fs::write(&file, "").unwrap();
        std::env::set_var("GIT_CONFIG_GLOBAL", &file);
        std::env::set_var("GIT_CONFIG_NOSYSTEM", "1");
        d
    });
    let dir = TempDir::new().unwrap();
    let path = to_slash(dir.path().canonicalize().unwrap());
    Tmp { _dir: dir, path }
}

fn ok(r: Value) -> Value {
    assert_eq!(r["ok"], true, "{}", r["error"]);
    assert_eq!(r["error"], Value::Null);
    r
}
fn refused(r: Value) -> String {
    assert_eq!(r["ok"], false, "{r}");
    r["error"].as_str().expect("an error message").to_string()
}
fn run(args: &[&str], cwd: &str) -> String {
    ok(git::run(args, cwd))["out"].as_str().unwrap().to_string()
}
fn list(paths: &[&str]) -> Vec<String> {
    paths.iter().map(|p| p.to_string()).collect()
}
fn stage(cwd: &str, paths: &[&str]) {
    ok(git::stage(cwd, &list(paths)));
}
fn identity(cwd: &str) {
    for (k, v) in [("user.email", "t@t"), ("user.name", "T"), ("commit.gpgsign", "false")] {
        run(&["config", k, v], cwd);
    }
}
fn init(dir: &str) {
    run(&["init", "-q", "-b", "main"], dir);
    identity(dir);
}
fn init_bare(dir: &str) {
    fs::create_dir_all(dir).unwrap();
    run(&["init", "-q", "--bare", "-b", "main"], dir);
}
fn write(dir: &str, file: &str, text: impl AsRef<[u8]>) {
    fs::write(Path::new(dir).join(file), text).unwrap();
}
fn exists(dir: &str, file: &str) -> bool {
    Path::new(dir).join(file).exists()
}
fn read(dir: &str, file: &str) -> String {
    fs::read_to_string(Path::new(dir).join(file)).unwrap()
}
/// path -> [state, added, deleted]
fn counts(s: &Value) -> Value {
    let one = |f: &Value| {
        let state = format!("{}{}", f["index"].as_str().unwrap(), f["worktree"].as_str().unwrap());
        (f["path"].as_str().unwrap().to_string(), json!([state, f["added"], f["deleted"]]))
    };
    json!(s["files"].as_array().unwrap().iter().map(one).collect::<BTreeMap<_, _>>())
}
fn changed(dir: &str) -> Vec<String> {
    counts(&ok(git::status(dir))).as_object().unwrap().keys().cloned().collect()
}

#[test]
fn valid_clone_url() {
    for u in ["https://github.com/a/b.git", "ssh://git@host/a/b", "git@github.com:a/b.git", "/tmp/repo.git", "C:/repos/x.git", r"C:\repos\x.git"] {
        // `/tmp/x` has no drive, so Windows does not call it absolute.
        assert!(git::valid_clone_url(u) || (cfg!(windows) && u.starts_with('/')), "{u}");
    }
    for u in ["", "-u", "--upload-pack=x", "http://x/y", "ext::sh -c x", "file:///x", "git@host:-oProxy", "relative/path", "/", "https://x/a b"] {
        assert!(!git::valid_clone_url(u), "{u}");
    }
}

#[test]
fn repo_name() {
    let name = |u| git::repo_name(u);
    assert_eq!(name("https://github.com/a/kyma.git").as_deref(), Some("kyma"));
    assert_eq!(name("git@github.com:a/kyma.git").as_deref(), Some("kyma"));
    assert_eq!(name("/tmp/x/bare.git/").as_deref(), Some("bare"));
    assert_eq!(name(r"C:\repos\bare.git\").as_deref(), Some("bare"));
    assert_eq!(name("https://host/.."), None);
    assert_eq!(name("C:/"), None);
}

#[test]
fn inside_the_repository() {
    let inside = |root, rel| git::inside(root, rel, false);
    assert_eq!(inside("/repo", "a/b.txt").as_deref(), Some("a/b.txt"));
    assert_eq!(inside("/repo", "./a//x/../b.txt").as_deref(), Some("a/b.txt"));
    assert_eq!(inside("/repo", "../repo/a").as_deref(), Some("a"));
    assert_eq!(inside("/repo", "/repo/a").as_deref(), Some("a"));
    assert_eq!(inside("/repo", r"a\b").as_deref(), Some(r"a\b"), "a backslash is an ordinary character outside Windows");
    for bad in ["../x", "a/../../x", "../repo2/x", "", ".", "a/..", "/etc/passwd", "/repo", "/repository/x"] {
        assert_eq!(inside("/repo", bad), None, "{bad}");
    }
}

#[test]
fn inside_the_repository_on_windows() {
    let inside = |root, rel| git::inside(root, rel, true);
    assert_eq!(inside("C:/repo", r"c:\repo\x").as_deref(), Some("x"));
    assert_eq!(inside(r"c:\repo", "C:/repo/sub/x").as_deref(), Some("sub/x"));
    assert_eq!(inside("C:/repo", r"\\?\C:\repo\x").as_deref(), Some("x"));
    assert_eq!(inside("C:/repo", r"sub\..\a\b.txt").as_deref(), Some("a/b.txt"));
    assert_eq!(inside("C:/", "x").as_deref(), Some("x"));
    assert_eq!(inside("//Server/share/repo", r"\\server\share\repo\x").as_deref(), Some("x"));
    for bad in [r"..\..\x", r"..\x", r"a\..\..\x", "a/..\\../x", r"C:\repo", r"C:\repo2\x", r"D:\repo\x", "D:x", "C:x", r"\Windows\x", "/x", r"\\server\share\x", ""] {
        assert_eq!(inside("C:/repo", bad), None, "{bad}");
    }
    assert_eq!(inside("//server/share/repo", r"..\..\..\..\other\repo\x"), None);
}

#[test]
fn parse_status() {
    let raw = [
        "# branch.oid abc", "# branch.head main", "# branch.upstream origin/main", "# branch.ab +2 -1",
        "1 M. N... 100644 100644 100644 h1 h2 a file.js",
        "2 R. N... 100644 100644 100644 h1 h2 R100 new.js", "old.js",
        "u UU N... 100644 100644 100644 100644 h1 h2 h3 c.js",
        "? untracked.txt", "",
    ].join("\0");
    let r = git::parse_status(&raw);
    assert_eq!((r.branch.as_str(), r.upstream.as_deref(), r.ahead, r.behind), ("main", Some("origin/main"), 2, 1));
    let files: Vec<_> = r.files.iter().map(|f| (f.path.as_str(), f.index.as_str(), f.worktree.as_str())).collect();
    assert_eq!(files, [("a file.js", "M", "."), ("new.js", "R", "."), ("c.js", "U", "U"), ("untracked.txt", "?", "?")]);
    // Nonsense is skipped, not a panic.
    assert!(git::parse_status("1\x001 \x002 é\0u é x\0?\0# branch.ab\0# branch.ab x y").files.is_empty());
}

#[test]
fn parse_numstat() {
    let raw = ["3\t1\ta file.js", "-\t-\tbin.dat", "2\t0\t", "old.js", "new.js", "0\t4\tgone.txt", ""].join("\0") + "warning: noise";
    let expected = [("a file.js", Some((3, 1))), ("bin.dat", None), ("new.js", Some((2, 0))), ("gone.txt", Some((0, 4)))];
    assert_eq!(git::parse_numstat(&raw), expected.map(|(p, c)| (p.to_string(), c)));
    assert!(git::parse_numstat("1\t2\t\0old").is_empty());
}

#[test]
fn not_a_repo() {
    let dir = tmp();
    assert_eq!(git::status(&dir.path), json!({ "ok": true, "isRepo": false, "out": "", "error": null }));
}

#[test]
fn bad_input_is_an_error_not_a_panic() {
    let dir = tmp();
    let missing = format!("{}/missing", dir.path);
    for cwd in [missing.as_str(), "", "\0"] {
        assert!(refused(git::status(cwd)).contains("Folder not found"));
        assert_eq!(git::remotes(cwd)["ok"], false);
        assert_eq!(git::branches(cwd)["ok"], false);
        assert_eq!(git::pull(cwd)["ok"], false);
        assert_eq!(git::push(cwd, None)["ok"], false);
        assert_eq!(git::diff(cwd, "a")["ok"], false);
    }
    init(&dir.path);
    refused(git::commit(&dir.path, "a\0b"));
    assert!(refused(git::stage(&dir.path, &[])).contains("No files given"));
    refused(git::unstage(&dir.path, &list(&["a", ""])));
}

#[test]
fn init_status_stage_unstage_commit() {
    let t = tmp();
    let dir = t.path.as_str();
    init(dir);
    write(dir, "-dash.txt", "x");
    let s = ok(git::status(dir));
    assert_eq!(s["files"], json!([{ "path": "-dash.txt", "index": "?", "worktree": "?", "added": 1, "deleted": 0 }]));
    assert_eq!(s["root"], dir);
    assert_eq!(s["isRepo"], true);

    let index = || ok(git::status(dir))["files"][0]["index"].clone();
    stage(dir, &["-dash.txt"]);
    assert_eq!(index(), "A");
    ok(git::unstage(dir, &list(&["-dash.txt"])));
    assert_eq!(index(), "?");
    stage(dir, &["-dash.txt"]);

    refused(git::commit(dir, "  "));
    ok(git::commit(dir, "first"));
    let s = ok(git::status(dir));
    assert_eq!(s["files"], json!([]));
    assert_eq!(s["branch"], "main");
    assert_eq!(s["upstream"], Value::Null);
}

#[test]
fn a_file_list_longer_than_a_windows_command_line() {
    let t = tmp();
    let dir = t.path.as_str();
    init(dir);
    let files: Vec<String> = (0..400).map(|i| format!("{}{i}.txt", "long-name-".repeat(9))).collect();
    files.iter().for_each(|f| write(dir, f, "x\n"));
    ok(git::stage(dir, &files));
    let s = ok(git::status(dir));
    let all = s["files"].as_array().unwrap();
    assert!(all.len() == 400 && all.iter().all(|f| f["index"] == "A" && f["added"] == 1));
    ok(git::discard(dir, &files));
    assert!(changed(dir).is_empty() && !exists(dir, &files[399]));
}

#[test]
fn clone_from_local_bare_repo_then_push() {
    let t = tmp();
    let base = t.path.as_str();
    let bare = format!("{base}/origin.git");
    init_bare(&bare);

    let parent = format!("{base}/work");
    fs::create_dir(&parent).unwrap();
    let c = ok(git::clone(&bare, &parent));
    let path = c["path"].as_str().unwrap();
    assert_eq!(path, format!("{parent}/origin"));
    let again = git::clone(&bare, &parent);
    assert_eq!(again["path"], Value::Null);
    assert!(refused(again).contains("already exists"));
    refused(git::clone("--upload-pack=touch /tmp/pwn", &parent));
    assert!(refused(git::clone(&bare, "relative")).contains("Choose a folder"));
    let gone = git::clone(&format!("{base}/no-such.git"), &parent);
    assert_eq!(gone["path"], Value::Null);
    refused(gone);

    identity(path);
    write(path, "a.txt", "a");
    stage(path, &["a.txt"]);
    ok(git::commit(path, "a"));
    ok(git::push(path, None));
    assert!(run(&["log", "--oneline", "main"], &bare).ends_with('a'));
    ok(git::pull(path));

    run(&["switch", "-q", "-c", "feature"], path);
    assert_eq!(git::status(path)["upstream"], Value::Null);
    ok(git::push(path, None)); // no upstream: pushes with -u origin feature
    let s = ok(git::status(path));
    assert_eq!(s["upstream"], "origin/feature");
    assert_eq!(s["ahead"], 0);
}

#[test]
fn diff_modified_new_deleted_refused_paths() {
    let t = tmp();
    let dir = t.path.as_str();
    let texts = |original: &str, modified: &str| json!({ "ok": true, "original": original, "modified": modified, "error": null });
    init(dir);
    assert_eq!(git::diff(dir, "none.txt"), texts("", ""), "no commits yet");
    fs::create_dir(format!("{dir}/sub")).unwrap();
    write(dir, "sub/mod.txt", "old\n");
    write(dir, "gone.txt", "bye\n");
    write(dir, "crlf.txt", "  one\r\ntwo\r\n\r\n");
    stage(dir, &["sub/mod.txt", "gone.txt", "crlf.txt"]);
    ok(git::commit(dir, "first"));
    write(dir, "sub/mod.txt", "new\n");
    write(dir, "new.txt", "hi\n");
    write(dir, "crlf.txt", "one\r\n");
    fs::remove_file(format!("{dir}/gone.txt")).unwrap();

    let sub = format!("{dir}/sub"); // relative to the root even when asked from a subfolder
    assert_eq!(git::diff(&sub, "sub/mod.txt"), texts("old\n", "new\n"));
    assert_eq!(git::diff(dir, "new.txt"), texts("", "hi\n"));
    assert_eq!(git::diff(dir, "gone.txt"), texts("bye\n", ""));
    assert_eq!(git::diff(dir, "crlf.txt"), texts("  one\r\ntwo\r\n\r\n", "one\r\n"), "text is returned unchanged");

    write(dir, "bin.dat", [1, 0, 2]);
    assert!(refused(git::diff(dir, "bin.dat")).contains("binary"));
    for p in ["../x", "-p", "/etc/passwd", "", "sub/../../x", r"C:\x"] {
        refused(git::diff(dir, p));
    }
    refused(git::diff(&tmp().path, "a"));
}

#[test]
fn diff_refuses_files_over_the_limit() {
    let t = tmp();
    let dir = t.path.as_str();
    init(dir);
    write(dir, "big.txt", "x\n".repeat(3 * 1024 * 1024));
    assert_eq!(refused(git::diff(dir, "big.txt")), "File is too large to open (6.0 MB, limit 5 MB).");
    stage(dir, &["big.txt"]);
    ok(git::commit(dir, "big"));
    write(dir, "big.txt", "small now\n");
    assert_eq!(refused(git::diff(dir, "big.txt")), "The HEAD version is too large to show (limit 5 MB).");
}

#[test]
fn status_line_counts_no_commits_yet() {
    let t = tmp();
    let dir = t.path.as_str();
    init(dir);
    write(dir, "staged.txt", "a\nb\n");
    write(dir, "new.txt", "x\ny\nz"); // no final newline still counts
    stage(dir, &["staged.txt"]);
    assert_eq!(counts(&ok(git::status(dir))), json!({ "staged.txt": ["A.", 2, 0], "new.txt": ["??", 3, 0] }));
}

#[test]
fn status_line_counts() {
    let t = tmp();
    let dir = t.path.as_str();
    init(dir);
    fs::create_dir(format!("{dir}/sub")).unwrap();
    write(dir, "sub/mod.txt", "1\n2\n3\n");
    write(dir, "gone.txt", "a\nb\n");
    write(dir, "old name.txt", "same\ncontent\nhere\n");
    write(dir, "bin.dat", [1, 0, 2]);
    stage(dir, &["."]);
    ok(git::commit(dir, "first"));

    write(dir, "sub/mod.txt", "1\nTWO\n3\n4\n");
    fs::remove_file(format!("{dir}/gone.txt")).unwrap();
    run(&["mv", "old name.txt", "new name.txt"], dir);
    write(dir, "bin.dat", [1, 0, 3]);
    write(dir, "fresh.js", "one\ntwo\n");
    write(dir, "fresh.bin", [0, 1]);
    write(dir, "big.txt", "x\n".repeat(600 * 1024));

    assert_eq!(counts(&ok(git::status(&format!("{dir}/sub")))), json!({
        "bin.dat": [".M", null, null],
        "gone.txt": [".D", 0, 2],
        "new name.txt": ["R.", 0, 0],
        "sub/mod.txt": [".M", 2, 1],
        "big.txt": ["??", null, null],
        "fresh.bin": ["??", null, null],
        "fresh.js": ["??", 2, 0],
    }));
}

#[test]
fn counts_only_the_first_thousand_untracked_files() {
    let t = tmp();
    init(&t.path);
    (0..1005).for_each(|i| write(&t.path, &format!("f{i}"), "x\n"));
    let s = ok(git::status(&t.path));
    let files = s["files"].as_array().unwrap();
    assert_eq!(files.len(), 1005);
    assert_eq!(files.iter().filter(|f| f["added"] == 1 && f["deleted"] == 0).count(), 1000);
    assert!(files[1000..].iter().all(|f| f["added"].is_null() && f["deleted"].is_null()));
}

#[test]
fn github_repo_strip_userinfo_parse_remotes() {
    for u in ["https://github.com/o/n.git", "https://github.com/o/n", "https://x:tok@github.com/o/n.git", "git@github.com:o/n.git", "ssh://git@github.com/o/n.git", "ssh://git@github.com/o/n/"] {
        assert_eq!(git::github_repo(u).as_deref(), Some("o/n"), "{u}");
    }
    for u in ["https://gitlab.com/o/n.git", "/tmp/bare.git", "https://github.com/o/n/extra", "https://github.com/o", ""] {
        assert_eq!(git::github_repo(u), None, "{u}");
    }
    assert_eq!(git::strip_userinfo("https://user:secret@github.com/o/n.git"), "https://github.com/o/n.git");
    assert_eq!(git::strip_userinfo("https://ghp_token@github.com/o/n.git"), "https://github.com/o/n.git");
    assert_eq!(git::strip_userinfo("ssh://git:pw@host/x"), "ssh://host/x");
    assert_eq!(git::strip_userinfo("ssh://git@github.com/o/n"), "ssh://git@github.com/o/n");
    let raw = "origin\thttps://u:p@github.com/o/n.git (fetch)\norigin\thttps://u:p@github.com/o/n.git (push)\nbak\t/tmp/b.git (fetch)\nbak\t/tmp/b.git (push)";
    assert_eq!(json!(git::parse_remotes(raw)), json!([{ "name": "origin", "url": "https://github.com/o/n.git", "repo": "o/n" }, { "name": "bak", "url": "/tmp/b.git", "repo": null }]));
}

#[test]
fn push_to_a_chosen_remote_keeps_the_tracked_upstream() {
    let t = tmp();
    let base = t.path.as_str();
    let (a, b, dir) = (&format!("{base}/a.git"), &format!("{base}/b.git"), &format!("{base}/w"));
    init_bare(a);
    init_bare(b);
    fs::create_dir(dir).unwrap();
    init(dir);
    assert_eq!(git::remotes(dir), json!({ "ok": true, "remotes": [], "current": null, "error": null }));
    assert!(refused(git::push(dir, None)).contains("no remote named origin"));
    run(&["remote", "add", "origin", a], dir);
    run(&["remote", "add", "backup", b], dir);
    write(dir, "x.txt", "x");
    stage(dir, &["x.txt"]);
    ok(git::commit(dir, "x"));

    ok(git::push(dir, Some("backup"))); // first push: sets the upstream to where it went
    assert_eq!(git::status(dir)["upstream"], "backup/main");
    assert_eq!(git::remotes(dir)["current"], "backup");

    write(dir, "y.txt", "y");
    stage(dir, &["y.txt"]);
    ok(git::commit(dir, "y"));
    ok(git::push(dir, Some("origin"))); // not the tracked remote: upstream stays
    assert_eq!(git::status(dir)["upstream"], "backup/main");
    let log = |repo: &str| run(&["log", "--format=%s", "main"], repo);
    assert_eq!(log(a), "y\nx");
    assert_eq!(log(b), "x");
    ok(git::push(dir, None)); // default: the tracked remote
    assert_eq!(log(b), "y\nx");

    for bad in ["nope", "-f", "--mirror", "../a", "a b", ""] {
        refused(git::push(dir, Some(bad)));
    }
    run(&["checkout", "-q", "--detach"], dir);
    assert!(refused(git::push(dir, Some("origin"))).contains("Not on a branch"));
    assert_eq!(refused(git::push(&tmp().path, None)), "Not a git repository.");
}

#[test]
fn branches_create_branch_checkout() {
    let t = tmp();
    let base = t.path.as_str();
    let (bare, dir) = (&format!("{base}/o.git"), &format!("{base}/w"));
    init_bare(bare);
    fs::create_dir(dir).unwrap();
    init(dir);
    write(dir, "a.txt", "a");
    stage(dir, &["a.txt"]);
    ok(git::commit(dir, "a"));
    run(&["remote", "add", "origin", bare], dir);
    run(&["push", "-q", "origin", "main", "main:remote-only"], dir);
    run(&["remote", "set-head", "origin", "main"], dir);

    for bad in ["-x", "", "  ", " -x"] {
        assert_eq!(refused(git::create_branch(dir, bad)), "Invalid branch name.");
    }
    ok(git::create_branch(dir, "feature"));
    assert_eq!(git::branches(dir), json!({
        "ok": true, "current": "feature", "error": null,
        "branches": [{ "name": "feature", "remote": false }, { "name": "main", "remote": false }, { "name": "remote-only", "remote": true }],
    }));

    ok(git::checkout(dir, "main"));
    assert_eq!(git::status(dir)["branch"], "main");
    ok(git::checkout(dir, "remote-only")); // creates the local tracking branch
    let s = ok(git::status(dir));
    assert_eq!(s["branch"], "remote-only");
    assert_eq!(s["upstream"], "origin/remote-only");
    refused(git::checkout(dir, "-f"));
    refused(git::checkout(dir, "nope"));
    refused(git::branches(&tmp().path));
}

#[test]
fn discard_tracked_staged_new_untracked() {
    let t = tmp();
    let dir = t.path.as_str();
    init(dir);
    fs::create_dir(format!("{dir}/sub")).unwrap();
    // `[k]eep.txt` as a pattern matches keep.txt; unlike `*.txt` it is also a legal name on Windows.
    let glob = "[k]eep.txt";
    for f in ["mod.txt", "keep.txt", "gone.txt", glob, "sub/deep.txt"] {
        write(dir, f, "old\n");
    }
    stage(dir, &["."]);
    ok(git::commit(dir, "first"));

    write(dir, "mod.txt", "new\n");
    stage(dir, &["mod.txt"]);
    write(dir, "mod.txt", "newer\n"); // staged and unstaged changes
    fs::remove_file(format!("{dir}/gone.txt")).unwrap();
    write(dir, "keep.txt", "dirty\n");
    write(dir, glob, "dirty\n");
    write(dir, "sub/staged-new.txt", "x\n");
    stage(dir, &["sub/staged-new.txt"]);
    write(dir, "sub/staged-new.txt", "y\n");
    write(dir, "untracked.txt", "u\n");
    write(dir, "other-new.txt", "u\n");

    ok(git::discard(&format!("{dir}/sub"), &list(&["mod.txt", "gone.txt", "sub/staged-new.txt", "untracked.txt"])));
    assert_eq!(read(dir, "mod.txt"), "old\n");
    assert_eq!(read(dir, "gone.txt"), "old\n");
    assert!(!exists(dir, "sub/staged-new.txt"));
    assert!(!exists(dir, "untracked.txt"));
    assert_eq!(counts(&ok(git::status(dir))), json!({ glob: [".M", 1, 1], "keep.txt": [".M", 1, 1], "other-new.txt": ["??", 1, 0] }));

    ok(git::discard(dir, &list(&[glob]))); // literal: does not match keep.txt
    assert_eq!(changed(dir), ["keep.txt", "other-new.txt"]);

    // Another spelling of a tracked file is still that tracked file: restored, not deleted.
    let other = if cfg!(windows) { r"sub\deep.txt" } else { "./sub//deep.txt" };
    write(dir, "sub/deep.txt", "dirty\n");
    ok(git::discard(dir, &list(&[other])));
    assert_eq!(read(dir, "sub/deep.txt"), "old\n");

    refused(git::discard(dir, &[]));
    for bad in ["../x", "/etc/passwd", "", ".", r"C:\x"] {
        refused(git::discard(dir, &list(&[bad])));
    }
    refused(git::discard(dir, &list(&["sub"]))); // a folder is never deleted
    assert!(exists(dir, "sub/deep.txt"));
}

#[test]
fn discard_with_no_commits_yet() {
    let t = tmp();
    let dir = t.path.as_str();
    init(dir);
    write(dir, "a.txt", "a");
    write(dir, "b.txt", "b");
    stage(dir, &["a.txt"]);
    ok(git::discard(dir, &list(&["a.txt"])));
    assert!(!exists(dir, "a.txt"));
    assert_eq!(changed(dir), ["b.txt"]);
}

#[test]
fn pull_rebases_diverged_branches_and_undoes_a_conflict() {
    let (bare, ta, tb) = (tmp(), tmp(), tmp());
    init_bare(&bare.path);
    let clone = |parent: &str| {
        let path = ok(git::clone(&bare.path, parent))["path"].as_str().unwrap().to_string();
        identity(&path);
        path
    };
    let commit = |dir: &str, file: &str, text: &str, m: &str| {
        write(dir, file, text);
        run(&["add", "-A"], dir);
        ok(git::commit(dir, m));
    };
    let a = &clone(&ta.path);
    commit(a, "f.txt", "base\n", "base");
    ok(git::push(a, None));
    let b = &clone(&tb.path);
    commit(a, "a.txt", "a\n", "from a");
    ok(git::push(a, None));
    commit(b, "b.txt", "b\n", "from b");
    ok(git::pull(b)); // different files: rebased
    assert_eq!(run(&["log", "--format=%s"], b), "from b\nfrom a\nbase");
    ok(git::push(b, None));

    commit(b, "f.txt", "b side\n", "b edits f");
    ok(git::push(b, None));
    commit(a, "f.txt", "a side\n", "a edits f");
    let head = run(&["rev-parse", "HEAD"], a);
    assert!(refused(git::pull(a)).contains("same lines"));
    assert_eq!(run(&["rev-parse", "HEAD"], a), head);
    assert_eq!(ok(git::status(a))["files"], json!([])); // not left mid-rebase
}
