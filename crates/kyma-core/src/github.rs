//! Port of `src/main/github.js`: GitHub accounts, repositories and clone through the `gh`
//! CLI. A token is read from gh only inside this process, handed to one child process through
//! its environment, and never returned, stored, logged or put in an argument or error text.
use serde_json::Value;

/// `{ ok, installed, connected, user, error }`
pub fn status() -> Value { todo!() }
/// `{ ok, accounts: [{ user, active }], error }`
pub fn accounts() -> Value { todo!() }
/// `{ ok, repos: [{ nameWithOwner, account, isPrivate, updatedAt, description }], errors }`
pub fn repos() -> Value { todo!() }
/// `{ ok, out, error }`
pub fn add_remote(_cwd: &str, _remote_name: &str, _name_with_owner: &str, _account: &str) -> Value { todo!() }
/// `{ ok, out, path, existed, error }`
pub fn clone(_name_with_owner: &str, _account: &str, _parent_dir: &str) -> Value { todo!() }
