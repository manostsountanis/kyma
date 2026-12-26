//! Port of `src/main/pty.js`: shell processes for the terminal tabs (ConPTY on Windows).
//!
//! Two threads per terminal. The reader hands output to `on_data`. The waiter waits for the
//! shell to end, closes the pty, lets the reader finish and then calls `on_exit`.
use crate::paths;
use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

const READ_BUFFER: usize = 32 * 1024;
/// After the shell has ended, a terminal that is still held open (by a program left in the
/// background) is given up when it prints nothing for `QUIET`, and after `LINGER` in any case.
const QUIET: Duration = Duration::from_secs(1);
const LINGER: Duration = Duration::from_secs(10);

/// The terminals of the window. On Windows ConPTY first asks where the cursor is (`ESC[6n`)
/// and shows nothing until it is answered, so the very first `on_data` text must reach the
/// terminal view too, even if it comes before the view has learnt the id from `create`.
pub struct PtyManager {
    shared: Arc<Shared>,
    last_id: AtomicU32,
}

struct Shared {
    ptys: Mutex<HashMap<u32, Arc<Pty>>>,
    on_data: Box<dyn Fn(u32, String) + Send + Sync>,
    on_exit: Box<dyn Fn(u32) + Send + Sync>,
}

struct Pty {
    writer: Mutex<Box<dyn Write + Send>>,
    /// `None` once the shell has ended. Dropping it is what closes a ConPTY.
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    /// `None` once the shell has ended, so its process id is never signalled after that.
    killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    output: Mutex<Output>,
}

/// Held while `on_data` runs, so nothing can follow `on_exit`.
#[derive(Default)]
struct Output {
    closed: bool,
    chunks: u64,
}

/// A panic in a callback must not take the other terminals down with it.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Pty {
    /// Asks the shell to end; false when it already has.
    fn signal(&self) -> bool {
        match lock(&self.killer).as_mut() {
            Some(k) => {
                let _ = k.kill(); // it may have just ended; the result is not reliable on Windows either
                true
            }
            None => false,
        }
    }

    fn kill(self: Arc<Self>) {
        if !self.signal() || cfg!(windows) {
            return; // on Windows the process is gone for certain
        }
        // Elsewhere this is a hang-up signal. When it reaches bash just before it starts to wait
        // for a key, bash only takes note of it and goes on waiting; a repeat wakes it up.
        let _ = thread::Builder::new().name("pty-kill".into()).spawn(move || {
            for ms in [250, 500, 1000, 2000] {
                thread::sleep(Duration::from_millis(ms));
                if !self.signal() {
                    return;
                }
            }
        });
    }
}

impl Shared {
    fn get(&self, id: u32) -> Option<Arc<Pty>> {
        lock(&self.ptys).get(&id).cloned()
    }
}

impl PtyManager {
    /// `on_data(id, text)` and `on_exit(id)` are called from background threads.
    /// `text` is always whole UTF-8 characters, also when a character is split between reads.
    pub fn new(on_data: impl Fn(u32, String) + Send + Sync + 'static, on_exit: impl Fn(u32) + Send + Sync + 'static) -> Self {
        let shared = Shared { ptys: Mutex::default(), on_data: Box::new(on_data), on_exit: Box::new(on_exit) };
        PtyManager { shared: Arc::new(shared), last_id: AtomicU32::new(0) }
    }

    /// Starts the user's shell in `cwd` (the home folder when `cwd` is missing or not a
    /// folder) and returns its id.
    pub fn create(&self, cwd: Option<&str>, cols: u16, rows: u16) -> Result<u32, String> {
        let failed = |e: &dyn std::fmt::Display| format!("Could not start the terminal: {e}");
        let size = size(cols, rows).unwrap_or_default();
        let pair = native_pty_system().openpty(size).map_err(|e| failed(&e))?;
        let reader = pair.master.try_clone_reader().map_err(|e| failed(&e))?;
        let writer = pair.master.take_writer().map_err(|e| failed(&e))?;
        let child = pair.slave.spawn_command(shell_command(cwd)).map_err(|e| failed(&e))?;
        drop(pair.slave); // the shell has its own; ours would keep the terminal open after it ends

        let id = self.last_id.fetch_add(1, Ordering::Relaxed) + 1;
        let pty = Arc::new(Pty {
            writer: Mutex::new(writer),
            master: Mutex::new(Some(pair.master)),
            killer: Mutex::new(Some(child.clone_killer())),
            output: Mutex::default(),
        });
        lock(&self.shared.ptys).insert(id, pty.clone());

        let (done, finished) = mpsc::channel();
        let spawn = |name: &str, f: Box<dyn FnOnce() + Send>| thread::Builder::new().name(format!("{name}-{id}")).spawn(f);
        let (shared, p) = (self.shared.clone(), pty.clone());
        let started = spawn("pty-read", Box::new(move || read_loop(id, reader, &p, &shared, done))).and_then(|_| {
            let (shared, p) = (self.shared.clone(), pty.clone());
            spawn("pty-wait", Box::new(move || wait_loop(id, child, &p, &shared, finished)))
        });
        if let Err(e) = started {
            pty.clone().kill();
            lock(&pty.output).closed = true;
            lock(&self.shared.ptys).remove(&id);
            return Err(failed(&e));
        }
        Ok(id)
    }

    /// Sends keys to the shell, in the order of the calls. Waits while the program in the
    /// terminal does not take its input, so a very long paste can block the caller.
    pub fn write(&self, id: u32, data: &str) {
        if let Some(p) = self.shared.get(id) {
            let mut w = lock(&p.writer);
            let _ = w.write_all(data.as_bytes()).and_then(|()| w.flush());
        }
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) {
        if let (Some(p), Some(size)) = (self.shared.get(id), size(cols, rows)) {
            if let Some(m) = lock(&p.master).as_ref() {
                let _ = m.resize(size); // the shell may have just ended
            }
        }
    }

    /// Ends the shell; `on_exit` follows as when it ends by itself.
    pub fn kill(&self, id: u32) {
        if let Some(p) = self.shared.get(id) {
            p.kill();
        }
    }

    /// For when the app closes.
    pub fn kill_all(&self) {
        let all: Vec<_> = lock(&self.shared.ptys).values().cloned().collect();
        all.into_iter().for_each(Pty::kill);
    }
}

impl Drop for PtyManager {
    fn drop(&mut self) {
        self.kill_all();
    }
}

/// `None` for a size no terminal can have. ConPTY counts in signed 16-bit numbers.
fn size(cols: u16, rows: u16) -> Option<PtySize> {
    let max = i16::MAX as u16;
    (cols > 0 && rows > 0).then(|| PtySize { cols: cols.min(max), rows: rows.min(max), ..PtySize::default() })
}

fn read_loop(id: u32, mut reader: Box<dyn Read + Send>, pty: &Pty, shared: &Shared, _done: mpsc::Sender<()>) {
    // `_done` is dropped when this function ends, which wakes the waiter.
    let emit = |text: String| {
        let mut out = lock(&pty.output);
        if !out.closed && !text.is_empty() {
            (shared.on_data)(id, text);
        }
        out.chunks += 1;
        !out.closed
    };
    let mut buf = vec![0; READ_BUFFER];
    let mut pending = Vec::new();
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if !emit(decode(&mut pending, &buf[..n])) {
                    return;
                }
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(_) => break, // the pty is closed
        }
    }
    emit(String::from_utf8_lossy(&pending).into_owned());
}

fn wait_loop(id: u32, mut child: Box<dyn Child + Send + Sync>, pty: &Pty, shared: &Shared, reader_done: mpsc::Receiver<()>) {
    let _ = child.wait();
    *lock(&pty.killer) = None;

    // Closing a ConPTY makes it send the rest of its output and then end the reader's file.
    // On older Windows versions the call returns only when that is done, so it gets its own
    // thread; the reader goes on meanwhile.
    let master = lock(&pty.master).take();
    let _ = thread::Builder::new().name(format!("pty-close-{id}")).spawn(move || drop(master));

    let ended = Instant::now();
    let mut seen = lock(&pty.output).chunks;
    while let Err(mpsc::RecvTimeoutError::Timeout) = reader_done.recv_timeout(QUIET) {
        let chunks = lock(&pty.output).chunks;
        if chunks == seen || ended.elapsed() > LINGER {
            break;
        }
        seen = chunks;
    }

    lock(&pty.output).closed = true;
    lock(&shared.ptys).remove(&id);
    (shared.on_exit)(id);
}

/// Pure: the text of `pending` + `chunk`. An incomplete character at the end stays in
/// `pending` for the next call; bytes that can never be valid become U+FFFD.
pub fn decode(pending: &mut Vec<u8>, chunk: &[u8]) -> String {
    pending.extend_from_slice(chunk);
    let mut text = String::with_capacity(pending.len());
    let mut at = 0;
    loop {
        match std::str::from_utf8(&pending[at..]) {
            Ok(s) => {
                text.push_str(s);
                pending.clear();
                return text;
            }
            Err(e) => {
                let good = at + e.valid_up_to();
                text.push_str(&String::from_utf8_lossy(&pending[at..good]));
                at = good;
                let Some(bad) = e.error_len() else {
                    pending.drain(..at);
                    return text;
                };
                text.push(char::REPLACEMENT_CHARACTER);
                at += bad;
            }
        }
    }
}

/// The folder a new shell starts in.
pub fn start_dir(cwd: Option<&str>) -> PathBuf {
    let dir = cwd.map(PathBuf::from).filter(|d| d.is_dir()).unwrap_or_else(paths::home_dir);
    if cfg!(windows) {
        // Paths come with `/`; the shell shows this one in its prompt.
        return PathBuf::from(dir.to_string_lossy().replace('/', "\\"));
    }
    dir
}

/// Pure but for looking at the disk: the full path of `program` in a PATH-like list.
pub fn find_on_path(program: &str, path: Option<OsString>) -> Option<PathBuf> {
    std::env::split_paths(&path?).filter(|d| d.is_absolute()).map(|d| d.join(program)).find(|p| p.is_file())
}

fn shell() -> (OsString, &'static str) {
    if cfg!(windows) {
        let pwsh = find_on_path("pwsh.exe", std::env::var_os("PATH"));
        return (pwsh.map_or("powershell.exe".into(), PathBuf::into_os_string), "-NoLogo");
    }
    let fallback = || ["/bin/zsh", "/bin/bash"].into_iter().find(|s| Path::new(s).exists()).unwrap_or("/bin/sh").into();
    // A login shell, so an app started from the desktop still gets the user's PATH.
    (std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(fallback), "-l")
}

fn shell_command(cwd: Option<&str>) -> CommandBuilder {
    let (program, arg) = shell();
    let mut cmd = CommandBuilder::new(program);
    cmd.arg(arg);
    cmd.cwd(start_dir(cwd));
    // The builder starts from the registry's variables on Windows; use this process's own.
    cmd.env_clear();
    for (k, v) in std::env::vars_os() {
        cmd.env(k, v);
    }
    cmd.env("TERM", "xterm-256color");
    cmd
}
