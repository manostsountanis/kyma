//! One command per entry of `preload.js` (`git:createBranch` there is `git_create_branch`
//! here), each calling one `kyma-core` function on a background thread, so the window never
//! waits for git, gh or the disk. `renderer/tauri-api.js` is the other side.
use kyma_core::{claude, fs, git, github, paths, pty::PtyManager, search, shell, watch::Watcher};
use serde_json::Value;
use tauri::ipc::Invoke;
use tauri::{AppHandle, Manager, WebviewWindow, Wry};
use tauri_plugin_dialog::DialogExt;

/// The blocking pool grows as needed, so a long clone does not hold up the other calls.
async fn background<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// Commands that only pass their arguments on.
macro_rules! commands {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty = $call:expr;)*) => {$(
        #[tauri::command]
        async fn $name($($arg: $ty),*) -> Result<$ret, String> {
            background(move || $call).await
        }
    )*};
}

commands! {
    git_clone(url: String, parent_dir: String) -> Value = git::clone(&url, &parent_dir);
    git_status(cwd: String) -> Value = git::status(&cwd);
    git_stage(cwd: String, paths: Vec<String>) -> Value = git::stage(&cwd, &paths);
    git_unstage(cwd: String, paths: Vec<String>) -> Value = git::unstage(&cwd, &paths);
    git_commit(cwd: String, message: String) -> Value = git::commit(&cwd, &message);
    git_push(cwd: String, remote: Option<String>) -> Value = git::push(&cwd, remote.as_deref());
    git_remotes(cwd: String) -> Value = git::remotes(&cwd);
    git_pull(cwd: String) -> Value = git::pull(&cwd);
    git_branches(cwd: String) -> Value = git::branches(&cwd);
    git_checkout(cwd: String, name: String) -> Value = git::checkout(&cwd, &name);
    git_create_branch(cwd: String, name: String) -> Value = git::create_branch(&cwd, &name);
    git_discard(cwd: String, paths: Vec<String>) -> Value = git::discard(&cwd, &paths);
    git_diff(cwd: String, rel: String) -> Value = git::diff(&cwd, &rel);
    git_watch(app: AppHandle, dir: Option<String>) -> Value = app.state::<Watcher>().watch(dir.as_deref());

    github_status() -> Value = github::status();
    github_accounts() -> Value = github::accounts();
    github_repos() -> Value = github::repos();
    github_add_remote(cwd: String, remote_name: String, name_with_owner: String, account: String) -> Value =
        github::add_remote(&cwd, &remote_name, &name_with_owner, &account);
    github_clone(name_with_owner: String, account: String, parent_dir: String) -> Value =
        github::clone(&name_with_owner, &account, &parent_dir);

    search_files(root: String) -> Value = search::files(&root);
    search_text(root: String, query: String) -> Value = search::text(&root, &query);

    shell_open_external(url: String) -> Value = shell::open_external(&url);

    claude_list_sessions(cwd: String) -> Value = claude::list_sessions(&claude::projects_dir(), &cwd);
    claude_list_projects() -> Value = claude::list_projects(&claude::projects_dir());

    // The window sends the next write (or resize) of a terminal only after the previous one
    // has returned, so two of them can never overtake each other here.
    pty_write(app: AppHandle, id: u32, data: String) -> () = app.state::<PtyManager>().write(id, &data);
    pty_resize(app: AppHandle, id: u32, cols: u16, rows: u16) -> () = app.state::<PtyManager>().resize(id, cols, rows);
    pty_kill(app: AppHandle, id: u32) -> () = app.state::<PtyManager>().kill(id);
}

// These can fail with a message of their own, so they are written out.

#[tauri::command]
async fn fs_open_folder_dialog(window: WebviewWindow) -> Result<Option<String>, String> {
    let picked = background(move || window.dialog().file().set_parent(&window).blocking_pick_folder()).await?;
    picked.map(|p| p.into_path().map(paths::to_slash).map_err(|e| e.to_string())).transpose()
}

#[tauri::command]
async fn fs_read_dir(path: String) -> Result<Vec<fs::DirEntry>, String> {
    background(move || fs::read_dir(&path)).await?
}

#[tauri::command]
async fn fs_read_file(path: String) -> Result<String, String> {
    background(move || fs::read_file(&path)).await?
}

#[tauri::command]
async fn fs_write_file(path: String, text: String) -> Result<(), String> {
    background(move || fs::write_file(&path, &text)).await?
}

#[tauri::command]
async fn pty_create(app: AppHandle, cwd: Option<String>, cols: Option<u16>, rows: Option<u16>) -> Result<u32, String> {
    background(move || app.state::<PtyManager>().create(cwd.as_deref(), cols.unwrap_or(80), rows.unwrap_or(24))).await?
}

pub fn handler() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        fs_open_folder_dialog,
        fs_read_dir,
        fs_read_file,
        fs_write_file,
        git_clone,
        git_status,
        git_stage,
        git_unstage,
        git_commit,
        git_push,
        git_remotes,
        git_pull,
        git_watch,
        git_branches,
        git_checkout,
        git_create_branch,
        git_discard,
        git_diff,
        github_status,
        github_accounts,
        github_repos,
        github_add_remote,
        github_clone,
        pty_create,
        pty_write,
        pty_resize,
        pty_kill,
        search_files,
        search_text,
        shell_open_external,
        claude_list_sessions,
        claude_list_projects,
    ]
}
