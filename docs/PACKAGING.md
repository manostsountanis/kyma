# Packaging Kyma as a Mac app

## Build

```sh
npm install      # once, if node_modules is missing
npm run dist
```

The app is written to `dist/Kyma-darwin-arm64/Kyma.app` (Apple Silicon only). `npm run dist` runs `build/dist.mjs`, which:

- packages the app with `@electron/packager` (name Kyma, bundle id `app.kyma.workspace`, version from `package.json`, category Developer Tools, icon `build/icon.icns`);
- copies only `main.js`, `preload.js`, `renderer/`, `src/` and the runtime packages (monaco-editor, xterm, node-pty and their dependencies). `dist/`, `test/`, `docs/`, `build/` and dev tools stay out;
- leaves the code unpacked (no asar), because the window loads monaco and xterm from `node_modules` by file path and node-pty's `spawn-helper` must stay a real executable file;
- ad-hoc signs the result and checks the signature.

The bundle is about 350 MB, most of it Electron itself.

## Install

Drag `Kyma.app` from `dist/Kyma-darwin-arm64/` into `/Applications`. Rebuild and drag again to update.

## Icon

The icon source is `build/icon.svg`. After editing it run:

```sh
npm run icon
```

This renders the SVG with a hidden Electron window and writes `build/icon.png` and `build/icon.icns`. Run `npm run dist` afterwards to put the new icon in the app.

## Signing limit

There is no Apple Developer ID, so the app is only ad-hoc signed. It runs on the Mac that built it. On another Mac, Gatekeeper blocks it as from an unidentified developer; that user can allow it once under System Settings > Privacy & Security > Open Anyway, or run `xattr -dr com.apple.quarantine /Applications/Kyma.app`. To ship it to other people without that warning, it has to be signed with a Developer ID certificate and notarised by Apple (`@electron/packager` supports both through its `osxSign` and `osxNotarize` options).
