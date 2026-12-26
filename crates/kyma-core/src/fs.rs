//! Port of `src/main/fs.js`: list a folder, read and write a text file.
use serde::Serialize;

/// Files larger than this are not opened as text.
pub const MAX_BYTES: u64 = 5 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DirEntry {
    pub name: String,
    /// Absolute, `/`-separated.
    pub path: String,
    #[serde(rename = "isDir")]
    pub is_dir: bool,
}

/// Folders first, then by name the way a person sorts: case-insensitive, `file2` before `file10`.
pub fn read_dir(_dir: &str) -> Result<Vec<DirEntry>, String> {
    todo!()
}

/// Errors (as the message the window shows) for files over `MAX_BYTES` and for binary files.
pub fn read_file(_path: &str) -> Result<String, String> {
    todo!()
}

pub fn write_file(_path: &str, _text: &str) -> Result<(), String> {
    todo!()
}
