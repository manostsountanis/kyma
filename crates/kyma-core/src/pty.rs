//! Port of `src/main/pty.js`: shell processes for the terminal tabs (ConPTY on Windows).

pub struct PtyManager {
    // fields are the implementer's
}

impl PtyManager {
    /// `on_data(id, text)` and `on_exit(id)` are called from background threads.
    /// `text` is always whole UTF-8 characters, also when a character is split between reads.
    pub fn new(_on_data: impl Fn(u32, String) + Send + Sync + 'static, _on_exit: impl Fn(u32) + Send + Sync + 'static) -> Self {
        todo!()
    }

    /// Starts the user's shell in `cwd` (the home folder when `cwd` is missing or not a
    /// folder) and returns its id.
    pub fn create(&self, _cwd: Option<&str>, _cols: u16, _rows: u16) -> Result<u32, String> {
        todo!()
    }

    pub fn write(&self, _id: u32, _data: &str) {
        todo!()
    }

    pub fn resize(&self, _id: u32, _cols: u16, _rows: u16) {
        todo!()
    }

    pub fn kill(&self, _id: u32) {
        todo!()
    }

    pub fn kill_all(&self) {
        todo!()
    }
}
