use kyma_core::claude::{
    base_name, cwd_of, encode_path, encodes_to, extract_title, list_projects, list_sessions, scan_projects, Skipped, MAX_PROJECTS, PER_PROJECT,
};
use kyma_core::paths::to_slash;
use serde_json::{json, Value};
use std::fs::{self, File};
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};
use tempfile::tempdir;

const ID1: &str = "11111111-1111-4111-8111-111111111111";
const ID2: &str = "22222222-2222-4222-8222-222222222222";
const ID3: &str = "33333333-3333-4333-8333-333333333333";

fn jsonl(rows: &[Value]) -> String {
    rows.iter().map(|r| format!("{r}\n")).collect()
}

fn user(content: impl Into<Value>) -> Value {
    json!({ "type": "user", "message": { "role": "user", "content": content.into() } })
}

fn user_in(content: &str, cwd: &str) -> Value {
    let mut o = user(content);
    o["cwd"] = cwd.into();
    o
}

fn write_at(file: &Path, body: impl AsRef<[u8]>, seconds: u64) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, body).unwrap();
    File::options().write(true).open(file).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(seconds)).unwrap();
}

#[test]
fn encode_path_replaces_every_non_alphanumeric_char() {
    assert_eq!(encode_path("/Users/me"), "-Users-me");
    assert_eq!(encode_path("/Users/me/My Project.v2/a_b"), "-Users-me-My-Project-v2-a-b");
    assert_eq!(encode_path("/é/😀"), "-----"); // an emoji is two UTF-16 units
}

#[test]
fn windows_paths_encode_the_same_with_either_separator() {
    assert_eq!(encode_path(r"C:\Users\me\proj"), "C--Users-me-proj");
    assert_eq!(encode_path("C:/Users/me/proj"), "C--Users-me-proj");
    assert!(encodes_to(r"c:\Users\me\proj", "C--Users-me-proj"));
    assert!(!encodes_to(r"C:\Users\me\other", "C--Users-me-proj"));
    assert!(encodes_to("/Users/me", "-Users-me") && !encodes_to("/users/me", "-Users-me")); // elsewhere case counts
}

#[test]
fn base_names() {
    for (cwd, name) in [("/home/me/proj", "proj"), ("C:/Users/me/My proj", "My proj"), ("/home/me/", "me"), ("C:/", "C:/"), ("/", "/")] {
        assert_eq!(base_name(cwd), name, "{cwd}");
    }
}

#[test]
fn extract_title_prefers_custom_then_ai_then_first_real_prompt() {
    let custom = jsonl(&[
        json!({ "type": "custom-title", "customTitle": "old" }),
        json!({ "type": "ai-title", "aiTitle": "ai" }),
        json!({ "type": "custom-title", "customTitle": "new" }),
    ]);
    assert_eq!(extract_title(&custom, &custom), "new");
    let ai = jsonl(&[user("hello"), json!({ "type": "ai-title", "aiTitle": "Fix login bug" })]);
    assert_eq!(extract_title(&ai, &ai), "Fix login bug");
    // A custom title wins also when an ai title comes after it.
    let both = jsonl(&[json!({ "type": "custom-title", "customTitle": "mine" }), json!({ "type": "ai-title", "aiTitle": "ai" })]);
    assert_eq!(extract_title("", &both), "mine");

    let mut meta = user("injected");
    meta["isMeta"] = true.into();
    let head = jsonl(&[
        json!({ "type": "file-history-snapshot" }),
        user("<command-name>/clear</command-name>"),
        meta,
        user(json!([{ "type": "tool_result", "content": "x" }])),
        user(json!([{ "type": "image" }, { "type": "text", "text": "Add a\n  dark mode toggle" }])),
        user("second prompt"),
    ]);
    assert_eq!(extract_title(&head, ""), "Add a dark mode toggle");
    assert_eq!(extract_title("{\"broken", ""), "Untitled session");
    assert_eq!(extract_title("null\n[1]\n3\n\"x\"\n", "null\n[]\n"), "Untitled session");
}

#[test]
fn long_titles_are_cut_at_80_characters() {
    let title = |s: String| extract_title(&jsonl(&[user(s)]), "");
    assert_eq!(title("x".repeat(200)), format!("{}…", "x".repeat(79)));
    assert_eq!(title("λ".repeat(81)), format!("{}…", "λ".repeat(79)));
    assert_eq!(title("λ".repeat(80)), "λ".repeat(80));
}

#[test]
fn list_sessions_newest_first_uuid_names_only_missing_dir_is_empty() {
    let base = tempdir().unwrap();
    let cwd = "/tmp/some project";
    let dir = base.path().join(encode_path(cwd));
    let file = |id: &str| dir.join(format!("{id}.jsonl"));
    write_at(&file(ID1), jsonl(&[user("older one")]), 1000);
    let big = jsonl(&[user("first")]) + &"x".repeat(200 * 1024) + "\n" + &jsonl(&[json!({ "type": "ai-title", "aiTitle": "Big file" })]);
    write_at(&file(ID2), big, 3000);
    write_at(&file(ID3), "", 2000);
    write_at(&dir.join("agent-abc.jsonl"), jsonl(&[user("nope")]), 1000);
    fs::create_dir(dir.join(ID1)).unwrap(); // Claude Code keeps per-session subdirs next to the files

    let list = list_sessions(base.path(), cwd);
    let got: Vec<_> = list.as_array().unwrap().iter().map(|s| (s["id"].as_str().unwrap(), s["title"].as_str().unwrap())).collect();
    assert_eq!(got, [(ID2, "Big file"), (ID3, "Untitled session"), (ID1, "older one")]);
    assert_eq!(list[0]["mtime"].as_f64(), Some(3000.0 * 1000.0));
    assert_eq!(list_sessions(base.path(), "/nope"), json!([]));
    assert_eq!(list_sessions(base.path(), ""), json!([]));
}

#[test]
fn list_sessions_finds_a_windows_folder_and_stops_at_100() {
    let base = tempdir().unwrap();
    let dir = base.path().join("C--Users-me-proj");
    for i in 0..105u64 {
        write_at(&dir.join(format!("{i:08x}-1111-4111-8111-111111111111.jsonl")), jsonl(&[user(format!("prompt {i}"))]), 1000 + i);
    }
    let list = list_sessions(base.path(), "C:/Users/me/proj");
    let titles: Vec<_> = list.as_array().unwrap().iter().map(|s| s["title"].as_str().unwrap().to_string()).collect();
    assert_eq!(titles, (5..105).rev().map(|i| format!("prompt {i}")).collect::<Vec<_>>());
}

#[test]
fn a_chunk_may_start_inside_a_character() {
    let base = tempdir().unwrap();
    let tail = jsonl(&[json!({ "type": "custom-title", "customTitle": "Τίτλος" })]);
    for (i, pad) in ["", "x"].iter().enumerate() {
        // One of the two lengths makes the last 64 KB begin in the middle of a two-byte letter.
        let body = "λ".repeat(64 * 1024) + pad + "\n" + &tail;
        write_at(&base.path().join("-p").join(format!("{i}{}.jsonl", &ID1[1..])), body, 1000);
    }
    let list = list_sessions(base.path(), "/p");
    assert_eq!(list.as_array().unwrap().len(), 2);
    assert!(list.as_array().unwrap().iter().all(|s| s["title"] == "Τίτλος"), "{list}");
}

#[test]
fn cwd_of_returns_the_first_cwd_in_the_head_chunk() {
    let head = jsonl(&[json!({ "type": "file-history-snapshot" }), user_in("a", "/x/one"), user_in("b", "/x/two")]);
    assert_eq!(cwd_of(&head).as_deref(), Some("/x/one"));
    assert_eq!(cwd_of(&(jsonl(&[user("a")]) + "{\"cwd\":\"/cut")), None);
}

#[test]
fn scan_projects_real_folders_only_newest_first() {
    let base = tempdir().unwrap();
    let live_dir = tempfile::Builder::new().prefix("kyma-proj ").tempdir().unwrap();
    let older_dir = tempfile::Builder::new().prefix("kyma-proj2_").tempdir().unwrap();
    // As Claude Code writes it: with the system's own separators.
    let (live, older) = (live_dir.path().to_str().unwrap(), older_dir.path().to_str().unwrap());
    let write = |dir: &str, id: &str, rows: &[Value], t| write_at(&base.path().join(dir).join(format!("{id}.jsonl")), jsonl(rows), t);
    write(&encode_path(live), ID1, &[json!({ "type": "file-history-snapshot" }), user_in("alpha", live)], 5000);
    write(&encode_path(live), ID2, &[user_in("beta", live)], 6000);
    write(&encode_path(older), ID3, &[user_in("gamma", older)], 4000);
    write("-gone-away", ID1, &[user_in("x", "/gone/away")], 9000); // folder deleted
    write(&format!("ssh-{ID2}"), ID1, &[user_in("x", live)], 9000);
    write("-somewhere-else", ID1, &[user_in("x", live)], 9000); // relocated: cwd does not encode to the dir
    write("-no-cwd", ID1, &[user("x")], 9000);
    fs::create_dir(base.path().join("-empty")).unwrap();

    let scan = scan_projects(base.path(), MAX_PROJECTS, PER_PROJECT);
    let got: Vec<_> = scan
        .projects
        .iter()
        .map(|p| (p.cwd.clone(), p.name.clone(), p.sessions.iter().map(|s| s.title.as_str()).collect::<Vec<_>>()))
        .collect();
    let name = |p: &Path| p.file_name().unwrap().to_str().unwrap().to_string();
    assert_eq!(
        got,
        [
            (to_slash(live), name(live_dir.path()), vec!["beta", "alpha"]),
            (to_slash(older), name(older_dir.path()), vec!["gamma"]),
        ]
    );
    assert_eq!(scan.skipped, Skipped { ssh: 1, empty: 1, nocwd: 1, mismatch: 1, missing: 1 });

    let one = scan_projects(base.path(), 1, 1).projects;
    assert_eq!((one.len(), one[0].sessions.len()), (1, 1));

    let list = list_projects(base.path());
    assert_eq!(list[1]["cwd"], to_slash(older));
    assert_eq!(list[1]["sessions"], json!([{ "id": ID3, "title": "gamma", "mtime": 4000.0 * 1000.0 }]));
    assert_eq!(list_projects(&base.path().join("nope")), json!([]));
}
