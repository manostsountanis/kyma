# Kyma

A small Mac code workspace: files, a code editor, Git, a terminal and your saved Claude Code sessions in one window.

![Kyma window](docs/screenshot.png)

## What it does

- **Files and editor.** Open a folder, browse it as a tree, edit files in tabs, save with Cmd+S.
- **Changes, live.** While Claude (or anything else) edits files, a Changes list above the file tree shows each changed file with its added and removed line counts, and the editor opens the diff of the file being changed. A Follow button turns the automatic opening off.
- **Resizable panels.** Drag the edge of the sidebar or the line above the terminal; sizes are remembered.
- **Git.** Clone a repository by URL, see the branch and changed files, stage, commit, pull and push.
- **Choose where Push goes.** Pick the destination repository next to Push, or add any of your GitHub repositories as a new destination; each one pushes as the account it belongs to.
- **Preview before deploy.** A Preview button runs the project on a local server (`npm run dev`/`start`/`serve`/`preview`, a plain static server for folders with an `index.html`, or a command you type once) and opens the localhost address in your browser, so you check changes before publishing.
- **Deploy.** A Deploy button under Push runs the project's deploy command (`npm run deploy` when `package.json` has one, or a command you type once per project) in a terminal tab, after you confirm.
- **Search.** Go to file with Cmd+P and find text in all files with Cmd+Shift+F. Respects `.gitignore`.
- **Branches.** Click the branch name in the toolbar to switch branch or create a new one.
- **Discard changes.** Each changed file has a button that throws its uncommitted changes away, after you confirm.
- **Recent projects.** The project button lists the last folders you opened.
- **GitHub.** Connect with a one-time device code. Your repositories, from every account you are logged in to, are listed in the Git view and clone with one click.
- **Terminal.** Real shell tabs inside the window, started in the open folder.
- **Claude sessions, by project.** Every saved session is listed under the project it belongs to. Resuming one opens that project and starts Claude in its folder, so a session never ends up in the wrong place.

## Requirements

- macOS, or Windows 10/11 with the separate Windows app, which is new and not yet tried on a real PC: see [docs/WINDOWS.md](docs/WINDOWS.md)
- Node.js 20 or newer
- `git` and the [GitHub CLI](https://cli.github.com) `gh` (Kyma's Connect GitHub button runs its login for you)
- [Claude Code](https://claude.com/claude-code) installed as `claude`, for the Claude panel

## Run

```bash
npm install
```

```bash
npm start
```

## Test

```bash
npm test
```

The tests cover the file, git, terminal and session code without opening the app. They use temporary folders and no network.

## How it works, briefly

- Git actions run the `git` already on your Mac, and GitHub goes through the `gh` CLI. Kyma never stores, logs or displays a token; to list repositories it passes each account's token from `gh` to `gh` in memory.
- Claude Code saves every session under `~/.claude/projects/`. Kyma lists the sessions of the open folder from there and resumes one with `claude --resume <id>`. It does not copy or change them.

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The build plan and what was left out on purpose are in [docs/PLAN.md](docs/PLAN.md).

## Known limits

- Pull is fast-forward only. A diverged branch fails with a message; resolve it in the terminal.
- Cmd+S saves only while the editor has focus.
- Open terminals stay in their folder when you open another folder; new tabs use the new one.
- The `.app` is ad-hoc signed: it runs on the Mac that built it, and other Macs block it until it is signed with an Apple Developer ID.

## Build the app

```bash
npm run dist
```

The result is `dist/Kyma-darwin-arm64/Kyma.app`. Details in [docs/PACKAGING.md](docs/PACKAGING.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: [SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE). The software Kyma is built on is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Kyma is an independent project. It works with Claude Code, Git and the GitHub CLI, which you install separately, and it is not affiliated with or endorsed by Anthropic or GitHub.
