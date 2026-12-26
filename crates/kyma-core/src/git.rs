//! Port of `src/main/git.js`: git through the system `git`. Every function returns the JSON
//! object described in `preload.js` (`{ ok, out, error, ... }`) and never panics on bad input.
use serde_json::Value;

pub fn clone(_url: &str, _parent_dir: &str) -> Value { todo!() }
pub fn status(_cwd: &str) -> Value { todo!() }
pub fn stage(_cwd: &str, _paths: &[String]) -> Value { todo!() }
pub fn unstage(_cwd: &str, _paths: &[String]) -> Value { todo!() }
pub fn commit(_cwd: &str, _message: &str) -> Value { todo!() }
/// `remote: None` = the remote the branch tracks, else `origin`.
pub fn push(_cwd: &str, _remote: Option<&str>) -> Value { todo!() }
pub fn remotes(_cwd: &str) -> Value { todo!() }
pub fn pull(_cwd: &str) -> Value { todo!() }
pub fn branches(_cwd: &str) -> Value { todo!() }
pub fn checkout(_cwd: &str, _name: &str) -> Value { todo!() }
pub fn create_branch(_cwd: &str, _name: &str) -> Value { todo!() }
pub fn discard(_cwd: &str, _paths: &[String]) -> Value { todo!() }
/// `rel` is relative to the repository root.
pub fn diff(_cwd: &str, _rel: &str) -> Value { todo!() }
