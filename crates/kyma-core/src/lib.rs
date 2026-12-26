//! Everything Kyma asks the system to do, with no GUI code, so it is tested on its own.
//! The contract (argument and result shapes) is `preload.js`; each module here is the Rust
//! port of the `src/main/*.js` file of the same name. See docs/PLAN-WINDOWS.md.
//!
//! Two rules for every module:
//! 1. Every path handed back to the window uses `/` (see `paths::to_slash`), also on Windows.
//!    Paths coming in may use either separator.
//! 2. Child processes are started through `proc::command`, never through a shell string.

pub mod claude;
pub mod fs;
pub mod git;
pub mod github;
pub mod paths;
pub mod proc;
pub mod pty;
pub mod search;
pub mod shell;
pub mod watch;
