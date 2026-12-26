//! Port of test/github.test.js, plus gh runs against a stand-in `gh` (no network, no login).
use kyma_core::github::*;
use serde_json::{json, Value};

fn failed() -> Failure {
    Failure::Failed("Command failed".into())
}

#[test]
fn gh_missing_is_installed_false() {
    assert_eq!(decide(Some(&Failure::NotInstalled), "", ""), json!({ "ok": true, "installed": false, "connected": false, "user": null }));
}

#[test]
fn login_printed_is_connected_with_that_user() {
    assert_eq!(decide(None, "octo-cat\n", ""), json!({ "ok": true, "installed": true, "connected": true, "user": "octo-cat" }));
}

#[test]
fn not_logged_in_is_connected_false_without_error() {
    let r = decide(Some(&failed()), "", "To get started with GitHub CLI, please run:  gh auth login\n");
    assert_eq!(r, json!({ "ok": true, "installed": true, "connected": false, "user": null }));
    assert_eq!(decide(Some(&failed()), "", "HTTP 401: Bad credentials")["connected"], false);
}

#[test]
fn other_failures_are_ok_false_with_first_stderr_line() {
    let r = decide(Some(&failed()), "", "error connecting to api.github.com\ncheck your internet connection");
    assert_eq!(r, json!({ "ok": false, "installed": true, "connected": false, "user": null, "error": "error connecting to api.github.com" }));
    assert_eq!(decide(Some(&failed()), "", "")["error"], "Command failed");
}

#[test]
fn odd_stdout_is_never_trusted_as_a_login() {
    assert_eq!(decide(None, "some <html> junk", "")["connected"], false);
    assert_eq!(decide(None, "", "")["error"], "gh failed");
}

#[test]
fn status_error_never_shows_a_token() {
    let t = format!("ghp_{}", "B".repeat(36));
    assert_eq!(decide(Some(&failed()), "", &format!("odd {t}"))["error"], "odd ***");
}

#[test]
fn parse_accounts_keeps_github_logins_with_their_active_flag() {
    let j = json!({ "hosts": {
        "github.com": [
            { "login": "alice", "active": true, "state": "success" },
            { "login": "bob-2", "active": false, "state": "failure" },
            { "login": "-bad", "active": false },
            { "active": true }, null,
        ],
        "ghe.io": [{ "login": "x", "active": true }],
    } });
    let want = vec![Account { user: "alice".into(), active: true }, Account { user: "bob-2".into(), active: false }];
    assert_eq!(parse_accounts(&j.to_string()).unwrap(), want);
    assert_eq!(parse_accounts(r#"{"hosts":{}}"#).unwrap(), vec![]);
    assert_eq!(parse_accounts("[]").unwrap(), vec![]);
    assert!(parse_accounts("not json").is_err());
    assert!(parse_accounts(r#"{"hosts":{"github.com":{"a":1}}}"#).is_err());
}

#[test]
fn map_repos_maps_rest_rows_to_the_contract_and_drops_odd_names() {
    let rows = json!([
        { "full_name": "alice/app", "private": true, "pushed_at": "2026-01-02T00:00:00Z", "updated_at": "2025-01-01T00:00:00Z", "description": null, "extra": 1 },
        { "full_name": "../evil", "private": false },
        { "private": false },
    ]);
    let want = json!([{ "nameWithOwner": "alice/app", "account": "alice", "isPrivate": true, "updatedAt": "2026-01-02T00:00:00Z", "description": "" }]);
    assert_eq!(serde_json::to_value(map_repos(&rows, "alice")).unwrap(), want);
    assert_eq!(map_repos(&json!({ "message": "x" }), "alice"), vec![]);
    let old = map_repos(&json!([{ "full_name": "a/b", "pushed_at": null, "updated_at": "2025" }, { "full_name": "a/c" }]), "a");
    assert_eq!((old[0].updated_at.as_deref(), old[1].updated_at.as_deref()), (Some("2025"), None));
}

#[test]
fn merge_repos_de_duplicates_prefers_the_owner_sorts_newest_first() {
    let r = |nwo: &str, account: &str, at: &str| Repo {
        name_with_owner: nwo.into(),
        account: account.into(),
        is_private: false,
        updated_at: (!at.is_empty()).then(|| at.into()),
        description: String::new(),
    };
    let merged = merge_repos(vec![
        vec![r("x/never", "alice", ""), r("Bob/shared", "alice", "2026-03-01"), r("org/tool", "alice", "2026-01-01"), r("alice/a", "alice", "2026-02-01")],
        vec![r("bob/shared", "bob", "2026-03-01"), r("org/tool", "bob", "2026-01-01"), r("alice/a", "bob", "2026-02-01")],
    ]);
    let got: Vec<_> = merged.iter().map(|x| format!("{}@{}", x.name_with_owner, x.account)).collect();
    assert_eq!(got, ["bob/shared@bob", "alice/a@alice", "org/tool@alice", "x/never@alice"]);
}

#[test]
fn valid_name_accepts_owner_name_only() {
    for ok in ["a/b", "octo-cat/my.repo_1", "A1/.github", "x/y-"] {
        assert!(valid_name(ok), "{ok}");
    }
    for bad in ["-a/b", "x/-y", "a/..", "a/.", "a/b/c", "a", "a/b..c", "a b/c", "a/b c", "a/b;rm", "https://github.com/a/b", "", "a_b/c", "a/b\n", r"a/b\c", "a/é"] {
        assert!(!valid_name(bad), "{bad}");
    }
}

#[test]
fn same_repo_matches_the_usual_remote_forms() {
    for u in ["https://github.com/a/b.git", "https://github.com/A/B", "https://u@github.com/a/b.git\n", "git@github.com:a/b.git", "ssh://git@github.com/a/b"] {
        assert!(same_repo(u, "a/b"), "{u}");
    }
    for u in ["https://github.com/a/bc.git", "https://gitlab.com/a/b.git", "", "https://github.com/x/a/b"] {
        assert!(!same_repo(u, "a/b"), "{u}");
    }
}

#[test]
fn scrub_removes_tokens_and_keeps_one_line() {
    let t = format!("gho_{}", "A".repeat(36));
    assert_eq!(scrub(&format!("HTTP 401 for {t}\nmore"), &[]), "HTTP 401 for ***");
    assert_eq!(scrub("secret-value leaked", &["secret-value", ""]), "*** leaked");
    assert_eq!(scrub(&format!("github_pat_{}", "x".repeat(30)), &[]), "***");
    assert_eq!(scrub("", &[]), "failed");
    assert_eq!(scrub(&format!("é{t}"), &[]), "é***");
    assert_eq!(scrub(&"é".repeat(400), &[]).chars().count(), 300);
}

#[test]
fn credential_helper_names_the_account_and_refuses_odd_logins() {
    // Letter for letter what the Mac app writes, so either app can work with the other's clones.
    assert_eq!(
        credential_helper("bob-2").unwrap(),
        "!f() { test \"$1\" = get || return 0; t=$(gh auth token --hostname github.com --user bob-2) || return 0; echo username=bob-2; echo \"password=$t\"; }; f"
    );
    for bad in ["bob; rm -rf ~", "", "-x", "a\n", "$(id)"] {
        assert!(credential_helper(bad).is_err(), "{bad}");
    }
}

#[test]
fn remote_config_scopes_the_helper_to_that_repository_url_reset_first() {
    let c = remote_config("Bob-2/my.repo", "bob-2").unwrap();
    assert_eq!(c.url, "https://github.com/Bob-2/my.repo.git");
    assert_eq!(c.key, "credential.https://github.com/Bob-2/my.repo.git.helper");
    assert_eq!(c.values, [String::new(), credential_helper("bob-2").unwrap()]);
    assert!(remote_config("a/b", "x;y").is_err());
}

#[test]
fn valid_remote_accepts_plain_remote_names_only() {
    for ok in ["origin", "bob-2", "a.b_c", "X1"] {
        assert!(valid_remote(ok), "{ok}");
    }
    for bad in ["-f", "--mirror", "", "a b", "a/b", ".x", &"a".repeat(41), "a\nb", "a\n"] {
        assert!(!valid_remote(bad), "{bad}");
    }
}

fn error(v: &Value) -> &str {
    assert_eq!(v["ok"], false, "{v}");
    v["error"].as_str().unwrap()
}

#[test]
fn add_remote_refuses_bad_input_before_touching_git() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path().to_str().unwrap();
    assert!(error(&add_remote(d, "x", "../evil", "a")).contains("owner/name"));
    assert!(error(&add_remote(d, "-f", "a/b", "a")).contains("remote name"));
    assert!(error(&add_remote("relative", "x", "a/b", "a")).contains("Open a folder"));
    assert!(error(&add_remote(d, "x", "a/b", "a")).contains("not inside a git repository"));
}

#[test]
fn clone_refuses_bad_input() {
    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("missing");
    let r = clone("../evil", "a", dir.path().to_str().unwrap());
    assert_eq!(r, json!({ "ok": false, "out": "", "path": null, "existed": false, "error": "Not a valid owner/name." }));
    assert!(error(&clone("a/b", "a", "relative")).contains("projects folder"));
    assert!(error(&clone("a/b", "a", missing.to_str().unwrap())).contains("projects folder"));
}

/// Whole runs against a stand-in `gh`, a shell script in a temp folder. It must be first on
/// PATH, so each case runs in its own process: this test program again, with one hidden test.
#[cfg(unix)]
mod with_stand_in_gh {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    use std::process::{Command, Stdio};

    // Prints a token per account; `api` checks it came in the environment and logs its arguments.
    const GH: &str = r#"#!/bin/sh
echo "$*" >> "$KYMA_T/args.log"
tok() { echo "gho_$1AAAAAAAAAAAAAAAAAAAAAAAAAAAA"; }
case "$1 $2" in
  "auth status") echo '{"hosts":{"github.com":[{"login":"alice","active":true},{"login":"bob","active":false},{"login":"carol","active":false}]}}'; exit 1;;
  "auth token") case "$6" in carol) echo "no oauth token for carol" >&2; exit 1;; *) tok "$6";; esac;;
  "api user") echo alice;;
  "api user/repos"*)
    if [ "$GH_TOKEN" = "$(tok alice)" ] && [ "$GH_PROMPT_DISABLED" = 1 ]; then echo '[{"full_name":"alice/app","private":true,"pushed_at":"2026"}]'
    else echo "HTTP 500 for $GH_TOKEN" >&2; exit 1; fi;;
esac
"#;

    fn git(dir: &Path, args: &[&str]) -> String {
        let o = Command::new("git").arg("-C").arg(dir).args(args).stderr(Stdio::inherit()).output().unwrap();
        assert!(o.status.success(), "git {args:?}");
        String::from_utf8(o.stdout).unwrap()
    }

    /// Runs the hidden test `name` with the stand-in gh and returns the temp folder.
    fn case(name: &str, path: Option<&str>, env: &[(&str, &str)]) -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        let bin = t.path().join("bin");
        fs::create_dir(&bin).unwrap();
        fs::write(bin.join("gh"), GH).unwrap();
        fs::set_permissions(bin.join("gh"), fs::Permissions::from_mode(0o755)).unwrap();
        let path = path.map(String::from).unwrap_or_else(|| format!("{}:{}", bin.display(), std::env::var("PATH").unwrap()));
        let out = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &format!("with_stand_in_gh::{name}"), "--ignored", "--nocapture"])
            .env("PATH", path)
            .env("KYMA_T", t.path())
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .envs(env.iter().copied())
            .output()
            .unwrap();
        let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        assert!(out.status.success() && text.contains("1 passed"), "{text}");
        assert!(!text.contains("gho_"), "a token was printed");
        t
    }

    fn here() -> std::path::PathBuf {
        fs::canonicalize(std::env::var("KYMA_T").expect("run by its parent test")).unwrap()
    }

    #[test]
    fn repos_keep_tokens_out_of_everything() {
        let t = case("child_repos", None, &[]);
        let args = fs::read_to_string(t.path().join("args.log")).unwrap();
        assert!(args.contains("api user/repos?per_page=100&page=1&sort=pushed&affiliation=owner,collaborator,organization_member"), "{args}");
        assert!(!args.contains("gho_"), "{args}");
    }

    #[test]
    #[ignore = "run by its parent test"]
    fn child_repos() {
        assert_eq!(status()["user"], "alice");
        assert_eq!(accounts()["accounts"][1], json!({ "user": "bob", "active": false }));
        let r = repos();
        assert!(!r.to_string().contains("gho_"));
        assert_eq!(
            r,
            json!({
                "ok": true,
                "repos": [{ "nameWithOwner": "alice/app", "account": "alice", "isPrivate": true, "updatedAt": "2026", "description": "" }],
                "errors": [{ "account": "bob", "error": "HTTP 500 for ***" }, { "account": "carol", "error": "no oauth token for carol" }],
            })
        );
    }

    #[test]
    fn gh_not_installed() {
        case("child_no_gh", Some("/nonexistent"), &[]);
    }

    #[test]
    #[ignore = "run by its parent test"]
    fn child_no_gh() {
        assert_eq!(status(), json!({ "ok": true, "installed": false, "connected": false, "user": null }));
        let e = "GitHub CLI (gh) is not installed";
        assert_eq!(accounts(), json!({ "ok": false, "accounts": [], "error": e }));
        assert_eq!(repos(), json!({ "ok": false, "repos": [], "errors": [{ "account": null, "error": e }] }));
    }

    #[test]
    fn add_remote_writes_a_helper_for_that_account() {
        case("child_add_remote", None, &[]);
    }

    #[test]
    #[ignore = "run by its parent test"]
    fn child_add_remote() {
        let dir = here().join("work");
        fs::create_dir(&dir).unwrap();
        git(&dir, &["init", "-q"]);
        let d = dir.to_str().unwrap();
        assert!(error(&add_remote(d, "two", "bob/app", "mallory")).contains("not logged in"));
        assert_eq!(add_remote(d, "two", "bob/app", "bob"), json!({ "ok": true, "out": "Added two → bob/app, pushing as bob.", "error": null }));
        let c = remote_config("bob/app", "bob").unwrap();
        assert_eq!(git(&dir, &["remote", "get-url", "two"]).trim(), c.url);
        assert_eq!(git(&dir, &["config", "--get-all", &c.key]), format!("\n{}\n", c.values[1]));
        assert!(error(&add_remote(d, "two", "bob/app", "bob")).contains("already exists"));
        // git itself gets bob's login from the helper.
        let ask = format!("printf 'url={}\\n\\n' | git credential fill", c.url);
        let o = Command::new("sh").args(["-c", &ask]).current_dir(&dir).output().unwrap();
        let answer = String::from_utf8_lossy(&o.stdout);
        assert!(answer.contains("username=bob\n") && answer.contains("password=gho_bobA"));
    }

    #[test]
    fn clone_makes_a_folder_and_then_finds_it() {
        // github.com addresses are read from a local folder instead.
        let src = tempfile::tempdir().unwrap();
        let repo = src.path().join("alice/app.git");
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "--bare"]);
        let key = format!("url.file://{}/.insteadOf", src.path().display());
        let t = case("child_clone", None, &[("GIT_CONFIG_COUNT", "1"), ("GIT_CONFIG_KEY_0", &key), ("GIT_CONFIG_VALUE_0", "https://github.com/")]);
        let app = t.path().join("app");
        assert_eq!(git(&app, &["config", "remote.origin.url"]).trim(), "https://github.com/alice/app.git");
        assert!(git(&app, &["config", "--get-all", "credential.https://github.com.helper"]).contains("--user alice)"));
    }

    #[test]
    #[ignore = "run by its parent test"]
    fn child_clone() {
        let dir = here();
        let d = dir.to_str().unwrap();
        assert!(error(&clone("alice/app", "mallory", d)).contains("not logged in"));
        let gone = clone("alice/gone", "alice", d);
        assert!(!error(&gone).starts_with("Cloning into"), "{gone}");
        assert_eq!((&gone["path"], &gone["existed"]), (&Value::Null, &json!(false)));
        let r = clone("alice/app", "alice", d);
        assert_eq!((&r["ok"], &r["existed"], &r["error"]), (&json!(true), &json!(false), &Value::Null), "{r}");
        assert_eq!(r["path"], format!("{d}/app"));

        // Without the redirect git reports the real address again, as on a user's computer.
        std::env::remove_var("GIT_CONFIG_COUNT");
        let again = clone("Alice/app", "alice", d);
        assert_eq!(again, json!({ "ok": true, "out": "", "path": format!("{d}/app"), "existed": true, "error": null }));
        assert!(error(&clone("bob/app", "bob", d)).ends_with("already exists and is not a clone of bob/app."));
        fs::create_dir(dir.join("plain")).unwrap();
        assert!(error(&clone("bob/plain", "bob", d)).ends_with("/plain already exists and is not a clone of bob/plain."));
    }
}
