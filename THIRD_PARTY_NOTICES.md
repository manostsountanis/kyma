# Third-party notices

Kyma's own code is under the MIT License (see [LICENSE](LICENSE)). The built app also contains the software below. Each package ships its full license text inside its own folder, which is copied unchanged into the app under `Contents/Resources/app/node_modules/`.

| Software | License | Source |
|----------|---------|--------|
| Electron | MIT | <https://github.com/electron/electron> |
| Chromium and its bundled components (inside Electron) | BSD-style and others; full list in `LICENSES.chromium.html` inside the app | <https://www.chromium.org> |
| Monaco Editor | MIT | <https://github.com/microsoft/monaco-editor> |
| @vscode/diff (bundled with Monaco) | MIT | <https://github.com/microsoft/vscode-diff> |
| marked (bundled with Monaco) | MIT | <https://github.com/markedjs/marked> |
| DOMPurify (bundled with Monaco) | MPL-2.0 OR Apache-2.0 | <https://github.com/cure53/DOMPurify> |
| xterm.js (`@xterm/xterm`, `@xterm/addon-fit`) | MIT | <https://github.com/xtermjs/xterm.js> |
| node-pty | MIT | <https://github.com/microsoft/node-pty> |
| node-addon-api | MIT | <https://github.com/nodejs/node-addon-api> |

## Windows app

The Windows app contains no Electron, Chromium, node-pty or node-addon-api. It contains Monaco Editor (with the packages bundled in it) and xterm.js from the list above, and these main Rust crates. The full list, with versions, is in `Cargo.lock`.

| Software | License | Source |
|----------|---------|--------|
| Tauri (`tauri`, `tauri-plugin-dialog`) | MIT OR Apache-2.0 | <https://github.com/tauri-apps/tauri> |
| wry | MIT OR Apache-2.0 | <https://github.com/tauri-apps/wry> |
| tao | Apache-2.0 | <https://github.com/tauri-apps/tao> |
| rfd | MIT | <https://github.com/PolyMeilex/rfd> |
| webview2-com | MIT | <https://github.com/wravery/webview2-rs> |
| windows-rs | MIT OR Apache-2.0 | <https://github.com/microsoft/windows-rs> |
| portable-pty | MIT | <https://github.com/wezterm/wezterm> |
| notify | CC0-1.0 | <https://github.com/notify-rs/notify> |
| open | MIT | <https://github.com/Byron/open-rs> |
| regex | MIT OR Apache-2.0 | <https://github.com/rust-lang/regex> |
| serde, serde_json | MIT OR Apache-2.0 | <https://github.com/serde-rs/serde> |
| url | MIT OR Apache-2.0 | <https://github.com/servo/rust-url> |
| tokio | MIT | <https://github.com/tokio-rs/tokio> |

## Tools

Used only to build the app, not included in it: `@electron/packager` (BSD-2-Clause), `@tauri-apps/cli` and `tauri-build` (MIT OR Apache-2.0).

Kyma runs these tools when they are installed on your computer, but does not include them: Git, the GitHub CLI (`gh`) and Claude Code.
