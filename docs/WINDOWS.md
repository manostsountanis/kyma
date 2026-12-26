# Kyma on Windows

**Status: new, and not yet tried on a real Windows PC.** The Windows app is the same window as the Mac app on top of a small Rust program ([Tauri](https://tauri.app)) instead of Electron. The build plan is in [PLAN-WINDOWS.md](PLAN-WINDOWS.md). If you try it, expect rough edges; the list at the end says what nobody has checked yet.

## What to install

Kyma runs these tools; it does not include them. Open **PowerShell** and install the first two with `winget` (built into Windows 10 and 11):

```powershell
winget install --id Git.Git --exact
```

```powershell
winget install --id GitHub.cli --exact
```

Then install Claude Code by following the official instructions at <https://claude.com/claude-code>.

Kyma also needs **WebView2**, the part of Microsoft Edge that shows the window. Windows 10 and 11 normally have it already. If it is missing, the installer downloads it.

Optional: Node.js, if your projects use `npm`; Python, for the Preview of plain HTML folders.

Close PowerShell and open it again, so the new commands are found. Check them:

```powershell
git --version; gh --version; claude --version
```

If Kyma was open while you installed something, close it and open it again too.

## Get the installer

GitHub builds the app on every push:

1. Open the repository on GitHub and press **Actions**.
2. Choose the **Windows** workflow on the left, then the newest run with a green mark.
3. Under **Artifacts**, download **Kyma-installer**. It is a zip with `Kyma_0.1.0_x64-setup.exe` inside. You must be signed in to GitHub to download it.
4. Run the setup file. It has no questions to answer: it shows a progress bar, installs for your user only (no administrator rights), puts Kyma in the Start menu and on the desktop, and starts it.

The other artifact, **kyma-exe**, is the plain program without an installer. It needs WebView2 to be there already.

The installer is not signed, so Windows shows "Windows protected your PC". Press **More info**, then **Run anyway**, only if you downloaded it from your own repository.

## Connect GitHub

In Kyma, press **Connect GitHub** at the top right. A terminal tab opens, shows a one-time code and opens your browser. Enter the code there. Do it a second time with **Switch account** to add another account; make sure the browser is signed in to that other account first.

## What is different from the Mac

- Ctrl takes the place of Cmd: Ctrl+S saves, Ctrl+P goes to a file, Ctrl+Shift+F finds in files.
- The terminal runs PowerShell 7 when it is installed, else Windows PowerShell.
- In the terminal, Ctrl+V and Ctrl+Shift+V paste. Ctrl+C copies when text is selected, else it interrupts the running command. Ctrl+Shift+C only ever copies.
- Paths are shown with `/` (`C:/Users/me/project`). Windows, git and PowerShell accept that form.
- Kyma starts Claude with `cmd /c claude` and suggests `npm.cmd run ...`. In PowerShell, plain `npm` (and `claude`, when installed through npm) is a script that Windows refuses to run by default.

## Known limits

- Windows PowerShell 5.1 has no `&&`. A Preview or Deploy command you type yourself with `&&` in it fails there. Install PowerShell 7 (`winget install --id Microsoft.PowerShell --exact`) or put the steps in a `package.json` script.
- A project on a network share (`//server/share/...`) opens, but Claude does not start in it: `cmd` cannot work in such a folder. Map the share to a drive letter first.
- The Preview of a plain HTML folder runs `python`. Without Python, type another command in the Preview box.
- When a whole drive (`C:/`) is the open folder, change marks do not show in the file tree. Open the project folder itself.

## Build from source

You need, besides the tools above:

- Node.js 20 or newer: `winget install --id OpenJS.NodeJS.LTS --exact`
- Rust: `winget install --id Rustlang.Rustup --exact`
- The Microsoft C++ build tools, with the "Desktop development with C++" part: `winget install --id Microsoft.VisualStudio.2022.BuildTools --exact`, then choose that part in the Visual Studio Installer.

Get the code. Replace `<your-account>` with the GitHub account that holds the repository:

```powershell
git clone https://github.com/<your-account>/kyma.git
```

```powershell
cd kyma
```

Install the editor and terminal files. `--ignore-scripts` skips parts that only the Mac app needs:

```powershell
npm.cmd ci --ignore-scripts
```

Run it without installing:

```powershell
npm.cmd run tauri -- dev --no-dev-server
```

Build the installer:

```powershell
npm.cmd run tauri build
```

The results are `target/release/kyma.exe` and `target/release/bundle/nsis/Kyma_0.1.0_x64-setup.exe`.

The tests of the system code run with `cargo test -p kyma-core`.

## Not yet tried on a real PC

Written and checked as far as possible on another system. Nobody has yet seen these work on Windows:

- Installing, starting and uninstalling the app.
- The terminal: starting PowerShell, colours, resizing, copy and paste, and full-screen programs such as Claude.
- Starting and resuming a Claude session, and the list of saved sessions.
- Connect GitHub, cloning from the repository list, and pushing as a second account.
- The folder dialog, and live updates when files change on disk.
- Preview finding the address of a server in the terminal's output, and opening it in the browser.
- Typing in the terminal with a Greek or other non-Latin keyboard layout.
- Screens with scaling above 100 %, and long paths (over 260 characters).
