//! Port of test/pty.test.js, plus the rules of the Rust side (whole characters, one exit).
//! Written to run on Windows too: PowerShell understands the same commands.
use kyma_core::pty::{decode, find_on_path, start_dir, PtyManager};
use std::collections::HashMap;
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_secs(60);

#[derive(Debug)]
enum Event {
    Data(u32, String),
    Exit(u32),
}

struct Terminals {
    ptys: PtyManager,
    events: Receiver<Event>,
    out: HashMap<u32, String>,
    exits: Vec<u32>,
}

impl Terminals {
    fn new() -> Self {
        let (tx, events) = channel();
        let tx2 = tx.clone();
        let ptys = PtyManager::new(move |id, s| drop(tx.send(Event::Data(id, s))), move |id| drop(tx2.send(Event::Exit(id))));
        Terminals { ptys, events, out: HashMap::new(), exits: Vec::new() }
    }

    fn take(&mut self, e: Event) {
        match e {
            Event::Data(id, s) => {
                assert!(!self.exits.contains(&id), "output after the exit of {id}: {s:?}");
                // What xterm.js does by itself: ConPTY asks for the cursor position and waits.
                if s.contains("\x1b[6n") {
                    self.ptys.write(id, "\x1b[1;1R");
                }
                self.out.entry(id).or_default().push_str(&s);
            }
            Event::Exit(id) => {
                assert!(!self.exits.contains(&id), "second exit of {id}");
                self.exits.push(id);
            }
        }
    }

    fn until(&mut self, what: &str, done: impl Fn(&Self) -> bool) {
        let end = Instant::now() + LIMIT;
        while !done(self) {
            match self.events.recv_timeout(end.saturating_duration_since(Instant::now())) {
                Ok(e) => self.take(e),
                Err(_) => panic!("waited for {what}; output {:?}, exits {:?}", self.out, self.exits),
            }
        }
    }

    fn until_text(&mut self, id: u32, text: &str) {
        self.until(text, |t| t.out.get(&id).is_some_and(|o| o.contains(text)));
    }

    fn until_exit(&mut self, id: u32) {
        self.until("exit", |t| t.exits.contains(&id));
    }

    /// Ends the manager and checks that nothing more was sent. The channel closes only when
    /// every thread of every terminal is done, so no waiting time is needed.
    fn finish(self) -> Vec<u32> {
        let Terminals { ptys, events, mut exits, .. } = self;
        drop(ptys);
        let end = Instant::now() + LIMIT;
        loop {
            match events.recv_timeout(end.saturating_duration_since(Instant::now())) {
                Ok(Event::Exit(id)) => {
                    assert!(!exits.contains(&id), "second exit of {id}");
                    exits.push(id);
                }
                Ok(Event::Data(id, s)) => assert!(!exits.contains(&id), "output after the exit of {id}: {s:?}"),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return exits,
                Err(_) => panic!("terminals did not end"),
            }
        }
    }
}

#[test]
fn runs_a_command_and_exits_once() {
    let dir = tempfile::Builder::new().prefix("kyma-pty-").tempdir().unwrap();
    let mut t = Terminals::new();
    let id = t.ptys.create(dir.path().to_str(), 200, 24).unwrap();
    assert_eq!(id, 1);
    // Right after `create`, before the shell has printed anything.
    t.ptys.write(id, "echo kyma-$((40+2))\r");
    t.until_text(id, "kyma-42"); // the result, not the echo of the typed command
    t.ptys.write(id, "pwd\r");
    t.until_text(id, dir.path().file_name().unwrap().to_str().unwrap());
    t.ptys.write(id, "exit\r");
    t.until_exit(id);
    // The id is forgotten: these do nothing.
    t.ptys.write(id, "x");
    t.ptys.resize(id, 10, 10);
    t.ptys.kill(id);
    t.ptys.write(99, "x");
    assert_eq!(t.finish(), [1]);
}

#[test]
fn bad_cwd_falls_back_to_home_and_kill_leads_to_exit() {
    let mut t = Terminals::new();
    let id = t.ptys.create(Some("/definitely/not/here"), 80, 24).unwrap();
    t.ptys.write(id, "echo kyma-$((40+2))\r");
    t.until_text(id, "kyma-42");
    t.ptys.kill(id);
    t.until_exit(id);
    assert_eq!(t.finish(), [id]);
}

#[test]
fn start_folder() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("f");
    std::fs::write(&file, "").unwrap();
    let home = start_dir(None);
    assert_eq!(start_dir(dir.path().to_str()), dir.path());
    assert_eq!(start_dir(file.to_str()), home);
    assert_eq!(start_dir(Some("/definitely/not/here")), home);
    assert_eq!(start_dir(Some("")), home);
}

#[test]
fn several_terminals_and_drop_ends_them_all() {
    let mut t = Terminals::new();
    let ids: Vec<u32> = (0..3).map(|_| t.ptys.create(None, 80, 24).unwrap()).collect();
    assert_eq!(ids, [1, 2, 3]);
    for id in &ids {
        t.ptys.write(*id, &format!("echo kyma-{id}-$((40+2))\r"));
    }
    for id in &ids {
        t.until_text(*id, &format!("kyma-{id}-42"));
    }
    t.ptys.kill(2);
    t.until_exit(2);
    let mut exits = t.finish();
    exits.sort();
    assert_eq!(exits, [1, 2, 3]);
}

#[cfg(unix)]
#[test]
fn resize_reaches_the_shell_and_odd_sizes_do_no_harm() {
    let mut t = Terminals::new();
    let id = t.ptys.create(None, 0, 0).unwrap(); // becomes 80 x 24
    t.ptys.write(id, "echo size-$(stty size)\r");
    t.until_text(id, "size-24 80");
    t.ptys.resize(id, 0, 5);
    t.ptys.resize(id, 101, 33);
    t.ptys.write(id, "echo size-$(stty size)\r");
    t.until_text(id, "size-33 101");
}

#[cfg(unix)]
#[test]
fn last_output_before_exit_is_not_lost() {
    let mut t = Terminals::new();
    // Wide enough that the typed command is not wrapped, which would upset the count below.
    let id = t.ptys.create(None, 500, 24).unwrap();
    t.ptys.write(id, "exec sh -c 'i=0; while [ $i -lt 20000 ]; do echo line-é-$i; i=$((i+1)); done; echo the-$((1+1))-end'\r");
    t.until_exit(id);
    let out = &t.out[&id];
    assert!(out.contains("line-é-19999\r\nthe-2-end"), "ends in {:?}", out.chars().rev().take(80).collect::<Vec<_>>());
    assert_eq!(out.matches("line-é-").count(), 20000 + out.matches("line-é-$i").count());
}

#[cfg(unix)]
#[test]
fn a_program_left_in_the_background_does_not_hold_back_the_exit() {
    let mut t = Terminals::new();
    let id = t.ptys.create(None, 80, 24).unwrap();
    // It ignores the hang-up and keeps the terminal open after the shell has ended.
    t.ptys.write(id, "exec sh -c 'trap \"\" HUP; sleep 30 & echo left-$((1+1))'\r");
    let start = Instant::now();
    t.until_exit(id);
    assert!(t.out[&id].contains("left-2"));
    assert!(start.elapsed() < Duration::from_secs(25), "waited for the background program");
}

#[test]
fn a_character_split_between_reads_stays_whole() {
    let text = "a€b".as_bytes(); // the euro sign is 3 bytes
    for cut in 0..=text.len() {
        let mut pending = Vec::new();
        let first = decode(&mut pending, &text[..cut]);
        assert_eq!(first, ["", "a", "a", "a", "a€", "a€b"][cut], "cut at {cut}");
        assert_eq!(first + &decode(&mut pending, &text[cut..]), "a€b", "cut at {cut}");
        assert!(pending.is_empty());
    }
    // One byte at a time, up to 4-byte characters.
    let mut pending = Vec::new();
    let all: String = "é€😀!".bytes().map(|b| decode(&mut pending, &[b])).collect();
    assert_eq!(all, "é€😀!");
}

#[test]
fn bytes_that_are_never_valid_become_replacement_characters() {
    let bytes = b"ok\xff\xe2\x82x\xc3(\xf0\x9f\x98\x80\x80";
    let want = String::from_utf8_lossy(bytes);
    for cut in 0..=bytes.len() {
        let mut pending = Vec::new();
        let got = decode(&mut pending, &bytes[..cut]) + &decode(&mut pending, &bytes[cut..]);
        assert_eq!(got, want, "cut at {cut}");
        assert!(pending.is_empty());
    }
}

#[test]
fn finds_a_program_on_a_path_list() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    std::fs::create_dir(a.path().join("pwsh.exe")).unwrap(); // a folder does not count
    std::fs::write(b.path().join("pwsh.exe"), "").unwrap();
    let list = std::env::join_paths([a.path(), b.path()]).unwrap();
    assert_eq!(find_on_path("pwsh.exe", Some(list.clone())), Some(b.path().join("pwsh.exe")));
    assert_eq!(find_on_path("nope.exe", Some(list)), None);
    assert_eq!(find_on_path("pwsh.exe", None), None);
}

#[test]
fn kill_works_at_any_moment() {
    // At once, while the shell starts, and right after a command, when bash can miss one signal.
    let mut t = Terminals::new();
    for i in 0..30 {
        let id = t.ptys.create(None, 80, 24).unwrap();
        if i % 3 > 0 {
            t.ptys.write(id, "echo kyma-$((40+2))\r");
            t.until_text(id, if i % 3 == 1 { "kyma" } else { "kyma-42" });
        }
        t.ptys.kill(id);
        t.until_exit(id);
    }
}
