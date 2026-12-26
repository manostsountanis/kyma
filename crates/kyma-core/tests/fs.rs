use kyma_core::fs::{read_dir, read_file, sort_key, write_file, DirEntry, MAX_BYTES};
use kyma_core::paths::to_slash;
use std::fs;
use tempfile::tempdir;

fn names(list: &[DirEntry]) -> Vec<&str> {
    list.iter().map(|e| e.name.as_str()).collect()
}

#[test]
fn read_dir_lists_dirs_first_alphabetical_hides_ds_store() {
    let d = tempdir().unwrap();
    for f in ["b.txt", "A.md", ".DS_Store", ".env"] {
        fs::write(d.path().join(f), "x").unwrap();
    }
    for f in ["zdir", "node_modules", ".git"] {
        fs::create_dir(d.path().join(f)).unwrap();
    }
    let list = read_dir(d.path().to_str().unwrap()).unwrap();
    assert_eq!(names(&list), [".git", "node_modules", "zdir", ".env", "A.md", "b.txt"]);
    assert_eq!(list[0], DirEntry { name: ".git".into(), path: format!("{}/.git", to_slash(d.path())), is_dir: true });
    assert_eq!(serde_json::to_value(&list[0]).unwrap()["isDir"], true);
}

#[test]
fn read_dir_takes_and_returns_slashed_paths() {
    let d = tempdir().unwrap();
    fs::create_dir(d.path().join("sub")).unwrap();
    fs::write(d.path().join("sub/a.txt"), "x").unwrap();
    let sub = format!("{}/sub", to_slash(d.path()));
    let want = format!("{sub}/a.txt");
    assert_eq!(read_dir(&sub).unwrap()[0].path, want);
    assert_eq!(read_dir(&format!("{sub}/")).unwrap()[0].path, want);
    if cfg!(windows) {
        assert_eq!(read_dir(&sub.replace('/', "\\")).unwrap()[0].path, want);
    }
}

// The expected order is what localeCompare gives in Node for the same names.
#[test]
fn names_sort_like_locale_compare() {
    let want = [
        "_x", ".env", "(a)", "étá", "etf", "file", "File 1", "file_2", "file-1", "file.txt", "file1", "file2", "file10", "files", "Zoo", "αβ",
        "Άλφα", "βσς", "ωμέγα", "Ώρα",
    ];
    let mut got = want;
    got.reverse();
    got.sort_by_key(|n| sort_key(n));
    assert_eq!(got, want);
    assert_eq!(sort_key("File01"), sort_key("file1"));
    assert!(sort_key("a99999999999999999999998") < sort_key("a99999999999999999999999"));
}

#[cfg(unix)]
#[test]
fn a_symlink_to_a_folder_is_not_a_folder() {
    let d = tempdir().unwrap();
    fs::create_dir(d.path().join("real")).unwrap();
    std::os::unix::fs::symlink(d.path().join("real"), d.path().join("link")).unwrap();
    let list = read_dir(d.path().to_str().unwrap()).unwrap();
    assert_eq!(list.iter().map(|e| (e.name.as_str(), e.is_dir)).collect::<Vec<_>>(), [("real", true), ("link", false)]);
}

#[test]
fn write_file_then_read_file_round_trips_utf8() {
    let d = tempdir().unwrap();
    let f = to_slash(d.path().join("a.txt"));
    write_file(&f, "γεια σου\r\n").unwrap();
    assert_eq!(read_file(&f).unwrap(), "γεια σου\r\n");
}

#[test]
fn read_file_rejects_binary_and_oversized_files() {
    let d = tempdir().unwrap();
    let path = |n: &str| to_slash(d.path().join(n));
    fs::write(path("bin"), [0x89, 0x50, 0x00, 0x47]).unwrap();
    assert_eq!(read_file(&path("bin")).unwrap_err(), "File looks binary and cannot be opened as text.");
    fs::write(path("big"), vec![b'a'; MAX_BYTES as usize + 1]).unwrap();
    assert_eq!(read_file(&path("big")).unwrap_err(), "File is too large to open (5.0 MB, limit 5 MB).");
    fs::write(path("limit"), vec![b'a'; MAX_BYTES as usize]).unwrap();
    assert!(read_file(&path("limit")).is_ok());
    let mut late = vec![b'a'; 8192];
    late.push(0);
    fs::write(path("late-nul"), late).unwrap();
    assert!(read_file(&path("late-nul")).is_ok());
}

#[test]
fn invalid_utf8_is_replaced() {
    let d = tempdir().unwrap();
    let f = to_slash(d.path().join("latin1.txt"));
    fs::write(&f, b"caf\xe9!").unwrap();
    assert_eq!(read_file(&f).unwrap(), "caf\u{fffd}!");
}

#[test]
fn missing_files_and_folders_give_a_readable_message() {
    let d = tempdir().unwrap();
    let gone = to_slash(d.path().join("gone"));
    let want = format!("No such file or folder: {gone}");
    assert_eq!(read_dir(&gone).unwrap_err(), want);
    assert_eq!(read_file(&gone).unwrap_err(), want);
    assert_eq!(write_file(&format!("{gone}/x"), "").unwrap_err(), format!("{want}/x"));
    assert!(read_file(&to_slash(d.path())).unwrap_err().contains("folder"));
}
