# Kyma: build plan

Kyma is a small Mac code workspace: a file tree, a code editor, a Git panel, a terminal and the saved Claude Code sessions of the open folder, in one window. It is an original app with its own name and look.

## Goals for v0.1

| Area | What it does |
|------|--------------|
| Files | Open a folder, browse it as a tree, open files in tabs, edit, save with Cmd+S |
| Git | Clone a repository by URL, see branch and changed files, stage, commit, pull, push |
| Terminal | Real shell tabs inside the window, started in the open folder |
| Claude | Start `claude` in a terminal tab; list the saved sessions of the open folder and resume any of them |

## Decisions

- **Electron, plain JavaScript, no bundler, no framework.** The editor (Monaco) and terminal (xterm.js) are loaded straight from `node_modules`. Nothing to build; `npm start` runs it.
- **Git through the system `git`.** Kyma runs the `git` already on the Mac, so authentication is whatever already works there (`gh auth login`, credential helper, SSH keys). Kyma never sees or stores a token.
- **Claude sessions are not copied.** Claude Code already saves every session under `~/.claude/projects/<project>/`. Kyma reads that folder to list them and resumes one with `claude --resume <id>` in a terminal tab.
- **One contract file.** `preload.js` is the complete list of what the window may ask the system to do. Panels talk to each other only through `renderer/bus.js`.

## How the work was split

The plan and the shared skeleton (window, contract, layout, event bus) were written first. Four parts were then built in parallel, each owning its own files:

| Part | Files |
|------|-------|
| Files and editor | `src/main/fs.js`, `renderer/explorer.js`, `renderer/editor.js`, `renderer/files.css` |
| Git | `src/main/git.js`, `renderer/git.js`, `renderer/git.css` |
| Terminal | `src/main/pty.js`, `renderer/terminal.js`, `renderer/terminal.css` |
| Claude sessions | `src/main/claude.js`, `renderer/claude.js`, `renderer/claude.css` |

Each part has a test in `test/` that runs without the app (`npm test`).

## Left out of v0.1 on purpose

- Search across files, extensions, settings screen, debugger
- Branch switching, diffs, merge conflict tools, GitHub pull requests
- A packaged `.app` with icon and signing (runs with `npm start` for now)
- Windows and Linux
