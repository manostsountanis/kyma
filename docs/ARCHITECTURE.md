# Architecture

Kyma is an Electron app in plain JavaScript. There is no bundler and no framework: the window loads its scripts straight from `renderer/` and `node_modules/`.

## Layout

```
main.js            starts the window and registers the four main modules
preload.js         the contract: everything the window may ask the system to do
src/main/
  fs.js            open-folder dialog, read directory, read and write file
  git.js           clone, status, stage, unstage, commit, push, pull
  pty.js           shell processes for the terminal
  claude.js        lists saved Claude Code sessions for a folder
  github.js        GitHub account status, repository list and clone, through the gh CLI
build/             icon source and the packaging script
renderer/
  index.html       the window: title bar, rail, sidebar, editor, terminal
  app.js           wires the panels together
  bus.js           event bus and the current folder
  explorer.js      file tree
  editor.js        Monaco editor and file tabs
  git.js           Git panel
  terminal.js      xterm.js terminal tabs
  claude.js        Claude sessions panel
  toolbar.js       top bar: project, branch, New Session, Terminal, GitHub account
  repos.js         GitHub repositories list in the Git view
  *.css            styles.css holds the layout and colour variables; one file per panel
test/              one test file per main module, run with `npm test`
```

## The two rules

1. **The window touches the system only through `window.api`**, defined in `preload.js`. The window runs with context isolation and without Node access. Each main module exports `register(getWindow)` and owns the channels with its prefix (`fs:`, `git:`, `pty:`, `claude:`).
2. **Panels do not import each other.** They talk through `renderer/bus.js`.

| Event | Payload | Sent by | Used by |
|-------|---------|---------|---------|
| `folder` | path | app, git (after clone) | every panel |
| `file:open` | absolute path | explorer, git | editor |
| `file:saved` | absolute path | editor | git |
| `terminal:open` | `{ title, command, cwd? }` (cwd defaults to the open folder) | claude, toolbar | terminal |
| `claude:new` | none | toolbar | claude |
| `view` | view name | app | git, claude |
| `git:status` | the `git.status` result | git (after every refresh) | explorer, editor, toolbar |
| `diff:open` | `{ root, path }` | explorer, git | editor |

## Git

`src/main/git.js` runs the system `git` with an argument list, never a shell string. Every call resolves `{ ok, out, error }`.

- Clone accepts only `https://`, `ssh://`, `git@host:path` or an absolute path, and refuses anything starting with `-`.
- `GIT_TERMINAL_PROMPT=0` is set, so a missing login fails with a message that points to `gh auth login`.
- Stage and unstage run from the repository's top folder, because status paths are relative to it.
- Push goes to a chosen destination (`git:remotes` lists them). Pushing to the tracked remote is a plain `git push <remote>`; pushing anywhere else is `git push <remote> <branch>` and never changes what the branch tracks, so Pull keeps coming from the same place. `-u` is added only when the branch tracks nothing yet. The panel asks for confirmation before pushing to a repository other than the tracked one.
- Pull is `--ff-only`.

`git:diff` returns a file's text at HEAD and on disk; the editor shows the two in a read-only Monaco diff tab. The file tree marks changed files with a letter (M modified, A added, U untracked, D deleted, R renamed, ! conflict), and the letter opens the diff. Clean open tabs reload from disk when the window regains focus.

**Live changes.** `git:watch` watches the open folder (`fs.watch`, recursive, debounced to at most about one event a second, ignoring `node_modules` and most of `.git`) and sends `git:changed`; the git panel then refreshes status, which includes added and removed line counts per file from one `git diff --numstat HEAD`. Git runs with `GIT_OPTIONAL_LOCKS=0` so that reading status does not itself touch `.git/index` and retrigger the watcher. With Follow on, the file tree asks the editor to open the diff of the file that just changed, in the background: it never takes keyboard focus and never hides a tab with unsaved work.

Limit: when the open folder is a subfolder of the repository, `.git` is outside the watched folder, so a commit made in the terminal shows only at the next file change or window focus.

## Panels

`renderer/resize.js` runs before first paint and sets `--sidebar-w` and `--terminal-h` on the root element from saved sizes. The two splitters are `role="separator"` elements that can be dragged or moved with the arrow keys; double-click resets.

## GitHub

`src/main/github.js` talks to GitHub only through the `gh` CLI.

- **Connect.** The toolbar button opens a terminal running `gh auth login --web`: gh prints a one-time device code and opens the browser. Kyma is not part of that exchange.
- **Repository list.** For each account gh is logged in to, the main process asks gh for that account's token (`gh auth token --user`), passes it to one `gh api user/repos` call through the `GH_TOKEN` environment variable, and drops it. The token never reaches the window, a file, a log, a command-line argument or an error message. Up to 500 repositories per account are listed, merged and de-duplicated.
- **Clone from the list.** The clone is made over plain https with a repository-local credential helper that asks gh for that account's token whenever git needs it. Later `git push` and `git pull` therefore keep using the same account, even when it is not gh's active one. No token is stored in the repository.

- **Push destinations.** `github:addRemote` adds a GitHub repository as a remote and writes a credential helper scoped to that repository's exact address (`credential.https://github.com/<owner>/<name>.git.helper`), so each remote authenticates as its own account even when two remotes belong to different accounts. The match is on the exact address including `.git`; a remote typed by hand without it falls back to the host-wide or keychain login.

## Terminal

`src/main/pty.js` starts the user's login shell with `node-pty`; `renderer/terminal.js` shows it with xterm.js. The `postinstall` script in `package.json` makes node-pty's `spawn-helper` executable, which a fresh install leaves unset; without it no shell can start.

In `index.html` the xterm scripts must load before Monaco's `loader.js`. Loaded after it, xterm registers as an AMD module and `Terminal` never becomes a global.

## Claude sessions

Claude Code stores each session as `~/.claude/projects/<encoded folder>/<session id>.jsonl`. The encoded folder is the path with every character other than letters and digits replaced by `-`.

`src/main/claude.js` lists the 100 newest sessions of the open folder and reads only the first and last 64 KB of each file to find a title: the newest custom title, else the newest generated title, else the first user message. The panel resumes a session by asking the terminal to run `claude --resume <id>`; the id is checked against a UUID pattern in both the main module and the panel, because it is typed into a shell.

**Sessions stay with their project.** `claude --resume` only finds a session when Claude starts in the folder the session belongs to, so Kyma always passes that folder to the terminal:

- The panel shows the open project first, then every other project that still exists on disk and has saved sessions (`claude:listProjects`, up to 60 projects and 30 sessions each). A project's real folder is read from the `cwd` field inside its session files, because the directory name alone cannot be decoded back.
- Resuming a session of another project first makes that project the open folder, then starts the terminal there.
- A new session always starts in the open folder. With no folder open, Kyma asks for one instead of starting Claude in the home folder.
- If the session is already open in a terminal tab, that tab is focused instead of opening a second one.

Session titles are kept in memory only and are never written to Kyma's own storage.

Sessions run over SSH or later moved to another folder are stored elsewhere and are not listed.

## Windows

The Windows app shows the same `renderer/` inside Tauri 2 (WebView2), with the system code in Rust. The plan is in [PLAN-WINDOWS.md](PLAN-WINDOWS.md); installing and building is in [WINDOWS.md](WINDOWS.md).

```
crates/kyma-core/        the Rust counterpart of src/main/*.js, without any GUI code
src-tauri/               the window, and one command per preload.js entry
renderer/tauri-api.js    window.api on top of Tauri; does nothing in the Electron app
build/web.mjs            copies renderer/, Monaco and xterm into web/app/, which Tauri embeds
```

- **Contract.** `preload.js` stays the one description of `window.api`. An entry `git:createBranch` is the command `git_create_branch` in `src-tauri/src/commands.rs`. The events keep their names: `pty:data`, `pty:exit`, `git:changed`.
- **Paths** reach the window with `/` on Windows too, so panels never handle a backslash.
- **Order of keystrokes.** Commands run on background threads. `tauri-api.js` sends the next write of a terminal only when the previous one has returned, and joins what was typed meanwhile.
- **Early output.** A shell may print before `pty.create` has returned its id. `tauri-api.js` holds that output until the terminal panel knows the id.
- **Platform differences** in panels go through `isWin` in `bus.js` and the `win` class on `<html>`. The `tauri` class marks the native title bar.
- **Confirmation dialogs.** Tauri's dialog plugin replaces `window.confirm` with one that returns a promise, which would count as "yes" everywhere. `src-tauri/src/main.rs` keeps the original; do not remove that.
- **Content-Security-Policy.** `build/web.mjs` adds Tauri's own channel to `connect-src` in the copy only, and stops if the result differs from the policy in `tauri.conf.json`.

## Not done yet

- Signing with an Apple Developer ID and notarisation. The `.app` is ad-hoc signed; see [PACKAGING.md](PACKAGING.md).
- Deleted files have no row in the file tree; they show only in the Git panel.
