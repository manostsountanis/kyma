# Kyma on Windows

**Status: experimental and not yet tested on a Windows PC.** Kyma is built and tested on macOS. The steps below are what it needs on Windows, followed by an honest list of what is known not to work yet. If you try it, expect rough edges.

## What to install

Open **PowerShell** and install the four tools with `winget` (built into Windows 10 and 11):

```powershell
winget install OpenJS.NodeJS.LTS
```

```powershell
winget install Git.Git
```

```powershell
winget install GitHub.cli
```

Then install Claude Code by following the official instructions at <https://claude.com/claude-code>.

Close PowerShell and open it again, so the new commands are found. Check them:

```powershell
node -v; git --version; gh --version; claude --version
```

## Get Kyma and run it

```powershell
git clone https://github.com/<your-account>/kyma.git
```

```powershell
cd kyma
```

```powershell
npm install
```

```powershell
npm start
```

Replace `<your-account>` with the GitHub account that holds the repository.

## Connect GitHub

In Kyma, press **Connect GitHub** at the top right. A terminal tab opens, shows a one-time code and opens your browser. Enter the code there. Do it a second time with **Switch account** to add another account; make sure the browser is signed in to that other account first.

You can do the same from PowerShell:

```powershell
gh auth login --hostname github.com --git-protocol https --web
```

## What is known not to work on Windows yet

| Area | Problem |
|------|---------|
| Folder and file names | The window splits paths on `/`. With Windows paths (`C:\...`) the project name, tab titles and terminal tab titles show the whole path. |
| Change marks in the file tree | Git reports paths with `/`, the tree uses `\`, so the M / U / A marks and the diff button do not line up with files. The Git panel list itself should still work. |
| Cloning from the repository list | The per-repository credential helper is a small `sh` script. It runs only if Git for Windows is installed with its bundled shell (the default). Untested. |
| Window title bar | The title bar style is the macOS one. On Windows the top of the window may look wrong or lack the usual buttons. |
| Terminal | Opens PowerShell. Copy and paste shortcuts are wired to Cmd, not Ctrl. |
| App build | `npm run dist` builds only the macOS `.app`. There is no `.exe` build yet; run with `npm start`. |
| Claude sessions | Listing relies on how Claude Code names its session folders. The rule was confirmed on macOS only. |

## What was already made Windows-safe

- `npm install` no longer runs a Mac-only command.
- The terminal starts PowerShell instead of a Unix shell.
- Kyma does not rewrite `PATH` on Windows.

## Helping finish Windows support

The remaining work is mostly path handling in `renderer/` (use the last path segment for either separator, and convert Git's `/` paths before comparing) plus a Windows target in `build/dist.mjs`. See [ARCHITECTURE.md](ARCHITECTURE.md) for where things live.
