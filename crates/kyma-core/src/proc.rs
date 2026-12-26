//! Running git, gh and other tools: an argument list, never a shell string; no console window
//! flashing up on Windows; an optional time limit.
use std::io::{self, Read};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

/// What a finished (or stopped) child process produced.
#[derive(Debug, Default)]
pub struct Output {
    /// Exit code; `None` when the process was killed.
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    /// The time limit passed and the process was killed.
    pub timed_out: bool,
}

impl Output {
    pub fn ok(&self) -> bool {
        self.code == Some(0)
    }
    pub fn stdout_str(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
    pub fn stderr_str(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }
}

/// A `Command` for `program` (found on PATH) that never opens a console window on Windows.
/// Add arguments, `current_dir` and `env` as usual, then pass it to `run`.
pub fn command(program: &str) -> Command {
    let mut c = Command::new(program);
    c.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

/// Runs the command to the end and collects its output. `timeout: None` waits for ever
/// (push, pull and clone of a big repository take as long as they take).
/// `Err` means the program could not be started; `ErrorKind::NotFound` = not installed.
pub fn run(cmd: &mut Command, timeout: Option<Duration>) -> io::Result<Output> {
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let (tx, rx) = mpsc::channel::<(bool, Vec<u8>)>();
    let mut readers = 0;
    let mut pipe = |is_out: bool, r: Option<Box<dyn Read + Send>>| {
        if let Some(mut r) = r {
            readers += 1;
            let tx = tx.clone();
            thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = r.read_to_end(&mut buf);
                let _ = tx.send((is_out, buf));
            });
        }
    };
    pipe(true, child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>));
    pipe(false, child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>));
    drop(tx);

    let mut out = Output::default();
    let deadline = timeout.map(|t| std::time::Instant::now() + t);
    let mut got = 0;
    while got < readers {
        let msg = match deadline {
            None => rx.recv().ok(),
            Some(d) => match rx.recv_timeout(d.saturating_duration_since(std::time::Instant::now())) {
                Ok(m) => Some(m),
                Err(mpsc::RecvTimeoutError::Disconnected) => None,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    out.timed_out = true;
                    let _ = child.kill();
                    // A grandchild may still hold the pipes open; do not wait for it for ever.
                    while got < readers {
                        match rx.recv_timeout(Duration::from_secs(2)) {
                            Ok((is_out, buf)) => { got += 1; if is_out { out.stdout = buf } else { out.stderr = buf } }
                            Err(_) => break,
                        }
                    }
                    let _ = child.wait();
                    return Ok(out);
                }
            },
        };
        match msg {
            Some((is_out, buf)) => { got += 1; if is_out { out.stdout = buf } else { out.stderr = buf } }
            None => break,
        }
    }
    out.code = child.wait()?.code();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_output_and_exit_code() {
        let mut c = command("git");
        c.arg("--version");
        let o = run(&mut c, Some(Duration::from_secs(30))).unwrap();
        assert!(o.ok() && o.stdout_str().starts_with("git version"));
    }

    #[test]
    fn missing_program_is_not_found() {
        let e = run(&mut command("kyma-no-such-program"), None).unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::NotFound);
    }
}
