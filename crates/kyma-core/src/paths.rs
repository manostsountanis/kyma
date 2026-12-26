//! Path helpers shared by every module.
use std::path::{Path, PathBuf};

/// The form in which a path crosses to the window: `/` separators on every system, and no
/// `\\?\` prefix. The window splits paths on `/` and compares them with git's output, which
/// also uses `/` on Windows. Windows itself, git and PowerShell accept `/` in paths.
pub fn to_slash(p: impl AsRef<Path>) -> String {
    slash_str(&p.as_ref().to_string_lossy())
}

/// `to_slash` for text that is already a string (for example a `cwd` read from a file).
pub fn slash_str(s: &str) -> String {
    if !cfg!(windows) && !looks_windows(s) {
        return s.to_string();
    }
    let s = s.strip_prefix(r"\\?\UNC\").map(|r| format!(r"\\{r}")).unwrap_or_else(|| s.strip_prefix(r"\\?\").unwrap_or(s).to_string());
    s.replace('\\', "/")
}

// `C:\...` or `\\server\...`: a Windows path even when this code runs elsewhere (tests).
fn looks_windows(s: &str) -> bool {
    let b = s.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\') || s.starts_with(r"\\")
}

/// Absolute on this system, or a Windows drive / UNC path written with either separator.
pub fn is_absolute(s: &str) -> bool {
    let b = s.as_bytes();
    Path::new(s).is_absolute()
        || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/'))
        || s.starts_with(r"\\")
        || (cfg!(windows) && s.starts_with("//"))
}

/// The user's home folder.
pub fn home_dir() -> PathBuf {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_paths_become_slashed() {
        assert_eq!(slash_str(r"C:\Users\me\proj"), "C:/Users/me/proj");
        assert_eq!(slash_str(r"\\?\C:\Users\me"), "C:/Users/me");
        assert_eq!(slash_str(r"\\?\UNC\server\share\x"), "//server/share/x");
        assert_eq!(slash_str("C:/already/fine"), "C:/already/fine");
    }

    #[cfg(not(windows))]
    #[test]
    fn unix_paths_are_untouched() {
        assert_eq!(slash_str("/home/me/a\\b"), "/home/me/a\\b");
    }

    #[test]
    fn absolute_accepts_both_separators() {
        assert!(is_absolute("C:/x") && is_absolute(r"C:\x") && is_absolute(r"\\srv\share"));
        assert!(!is_absolute("x/y") && !is_absolute("") && !is_absolute("C:"));
    }
}
