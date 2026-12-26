# Kyma for Windows, in Rust: build plan

Kyma 0.1 is an Electron app made for macOS ([PLAN.md](PLAN.md)). This plan builds the Windows version with a Rust backend, so that it starts fast, uses little memory and ships as one small `.exe`.

## What changes and what stays

| | Mac app (stays as it is) | Windows app (this plan) |
|---|---|---|
| Shell around the window | Electron (bundles Chromium and Node, about 350 MB) | Tauri 2 (uses the WebView2 already in Windows 10 and 11; the app is a few MB plus the editor files) |
| System code | `src/main/*.js` in Node | `crates/kyma-core` in Rust |
| Window | `renderer/` | the same `renderer/` files, unchanged in behaviour on the Mac |
| Editor and terminal view | Monaco, xterm.js | the same |
| Terminal process | node-pty | ConPTY through the `portable-pty` crate |
| File watcher | `fs.watch` | the `notify` crate |

The window keeps talking to `window.api` exactly as `preload.js` defines it. On Windows a small script (`renderer/tauri-api.js`) provides the same `window.api` on top of Tauri's commands and events. No panel knows which of the two it runs on.

## Decisions

- **Tauri 2, not a fully native Rust interface.** Rewriting Monaco and xterm.js in a native toolkit would take months and give a worse editor. What made Kyma heavy was Electron; that is what is replaced.
- **One path form: `/` everywhere.** Every path the Rust side hands to the window uses `/`, also on Windows (`C:/Users/me/project`). Windows, git and PowerShell all accept it, and git already answers that way. This removes the whole class of path bugs listed in [WINDOWS.md](WINDOWS.md) without touching the panels.
- **Logic and GUI are separate crates.** `kyma-core` has no GUI dependency, so its tests run anywhere with `cargo test`, including on Linux and in CI. `src-tauri` is a thin layer: one command per `preload.js` entry, each calling one `kyma-core` function on a background thread, so the window never waits on git or the disk.
- **Same rules as the Mac app.** git and gh are run with argument lists, never a shell string. Tokens never leave the process. Clone URLs, remote names and paths get the same checks. Only localhost addresses open in the browser.
- **Windows habits.** The standard Windows title bar; Ctrl in place of Cmd; PowerShell 7 (`pwsh`) when installed, else Windows PowerShell; no console window flashing when git runs.
- **Speed settings.** Release build with full LTO, one codegen unit and `panic = "abort"`. Status and line counts run in parallel. Session lists read only the first and last 64 KB of each file, several files at a time.

## Layout

```
Cargo.toml                 workspace and release profile
crates/kyma-core/src/
  paths.rs  proc.rs        shared: path form, running a tool with a time limit
  fs.rs search.rs shell.rs claude.rs
  git.rs watch.rs
  github.rs pty.rs
crates/kyma-core/tests/    the tests of test/*.test.js, ported
src-tauri/                 the Windows app: commands, window, icons, installer settings
renderer/tauri-api.js      window.api for Tauri
build/web.mjs              gathers renderer/ + Monaco + xterm into web/ for Tauri
.github/workflows/windows.yml   tests on Windows and builds the installer
```

## How the work is split

The plan and the shared skeleton (workspace, `paths`, `proc`, and the signature of every public function) are written first. Four parts are then built in parallel, each owning its own files:

| Part | Files |
|------|-------|
| A. Files, search, browser, Claude sessions | `fs.rs`, `search.rs`, `shell.rs`, `claude.rs` and their tests |
| B. Git and the watcher | `git.rs`, `watch.rs` and their tests |
| C. GitHub and the terminal | `github.rs`, `pty.rs` and their tests |
| D. The app | `src-tauri/`, `renderer/tauri-api.js`, `build/web.mjs`, the Windows changes in `renderer/`, the Windows workflow, docs |

After the four parts are merged: cross-compile for Windows, run the whole test set, start the app once under a test display to see the window talk to the Rust side, and let the Windows workflow build and test on a real Windows machine.

## Done means

- `cargo test -p kyma-core` passes on Linux and on Windows (CI).
- The Windows workflow produces `Kyma_0.1.0_x64-setup.exe`.
- `npm test` and the Mac app are unaffected.
- [WINDOWS.md](WINDOWS.md) says how to install and build, and lists honestly what was not tried on a real PC.

## Left out on purpose

- Code signing of the Windows installer (needs a certificate).
- Moving the Mac app from Electron to Tauri. The Rust core would serve it too; it is a separate step.
- Auto-update.
