//! Port of `src/main/fs.js`: list a folder, read and write a text file.
use crate::paths::to_slash;
use serde::Serialize;
use std::cmp::Reverse;
use std::io;
use std::path::{Path, PathBuf};

/// Files larger than this are not opened as text.
pub const MAX_BYTES: u64 = 5 * 1024 * 1024;

const HIDDEN: [&str; 1] = [".DS_Store"];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DirEntry {
    pub name: String,
    /// Absolute, `/`-separated.
    pub path: String,
    #[serde(rename = "isDir")]
    pub is_dir: bool,
}

/// Folders first, then by name the way a person sorts: case-insensitive, `file2` before `file10`.
pub fn read_dir(dir: &str) -> Result<Vec<DirEntry>, String> {
    let fail = |e: io::Error| message(&e, dir);
    let base: PathBuf = Path::new(dir).components().collect(); // drops doubled and trailing separators
    let mut list = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(fail)? {
        let entry = entry.map_err(fail)?;
        let name = entry.file_name();
        let path = to_slash(base.join(&name));
        let name = name.to_string_lossy().into_owned();
        if HIDDEN.contains(&name.as_str()) {
            continue;
        }
        // The type of the entry itself: a symlink or junction to a folder is not a folder here.
        let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
        list.push(DirEntry { name, path, is_dir });
    }
    list.sort_by_cached_key(|e| (Reverse(e.is_dir), sort_key(&e.name), e.name.clone()));
    Ok(list)
}

/// Errors (as the message the window shows) for files over `MAX_BYTES` and for binary files.
pub fn read_file(path: &str) -> Result<String, String> {
    let fail = |e: io::Error| message(&e, path);
    let meta = std::fs::metadata(path).map_err(fail)?;
    if meta.is_dir() {
        return Err(format!("This is a folder, not a file: {path}"));
    }
    if meta.len() > MAX_BYTES {
        return Err(format!("File is too large to open ({:.1} MB, limit 5 MB).", meta.len() as f64 / 1048576.0));
    }
    let buf = std::fs::read(path).map_err(fail)?;
    if is_binary(&buf) {
        return Err("File looks binary and cannot be opened as text.".into());
    }
    Ok(String::from_utf8(buf).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

pub fn write_file(path: &str, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|e| message(&e, path))
}

/// A NUL byte in the first 8 KB is the same heuristic git uses for "binary".
pub(crate) fn is_binary(buf: &[u8]) -> bool {
    buf[..buf.len().min(8192)].contains(&0)
}

fn message(e: &io::Error, path: &str) -> String {
    match e.kind() {
        io::ErrorKind::NotFound => format!("No such file or folder: {path}"),
        io::ErrorKind::PermissionDenied => format!("Permission denied: {path}"),
        _ => format!("{e}: {path}"),
    }
}

/// One step of a name when sorting. The order of the variants is the order of the groups.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum SortPart {
    /// Position in `PUNCTUATION`.
    Punctuation(usize),
    /// A run of digits without leading zeros; the length first makes this compare by value.
    Number(usize, String),
    Letter(char),
}

// The order `localeCompare` gives ASCII punctuation, all of it before digits and letters.
const PUNCTUATION: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";

/// Compares like `localeCompare(..., { numeric: true, sensitivity: 'base' })` for the names
/// people give files: no difference between upper and lower case or between accented and plain
/// Latin and Greek letters; digits compare as numbers.
pub fn sort_key(name: &str) -> Vec<SortPart> {
    let mut key = Vec::with_capacity(name.len());
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_ascii_digit() {
            let mut run = String::from(c);
            while let Some(d) = chars.next_if(char::is_ascii_digit) {
                run.push(d);
            }
            let digits = run.trim_start_matches('0');
            key.push(SortPart::Number(digits.len(), digits.to_string()));
        } else if let Some(i) = PUNCTUATION.find(c) {
            key.push(SortPart::Punctuation(i));
        } else if !('\u{300}'..='\u{36f}').contains(&c) {
            // (combining accents, as macOS writes them, are skipped)
            key.extend(c.to_lowercase().map(|c| SortPart::Letter(base_letter(c))));
        }
    }
    key
}

fn base_letter(c: char) -> char {
    match c {
        'à'..='å' => 'a',
        'ç' => 'c',
        'è'..='ë' => 'e',
        'ì'..='ï' => 'i',
        'ñ' => 'n',
        'ò'..='ö' => 'o',
        'ù'..='ü' => 'u',
        'ý' | 'ÿ' => 'y',
        'ά' => 'α',
        'έ' => 'ε',
        'ή' => 'η',
        'ί' | 'ϊ' | 'ΐ' => 'ι',
        'ό' => 'ο',
        'ύ' | 'ϋ' | 'ΰ' => 'υ',
        'ώ' => 'ω',
        'ς' => 'σ',
        _ => c,
    }
}
