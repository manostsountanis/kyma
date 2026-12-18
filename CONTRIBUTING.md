# Contributing

Thanks for wanting to help. Kyma is small on purpose, so the bar for adding things is "does it earn its place".

## Set up

```bash
npm install
```

```bash
npm start
```

```bash
npm test
```

## How the code is organised

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first. The two rules that keep it simple:

1. The window talks to the system only through `window.api`, defined in `preload.js`.
2. Panels do not import each other; they talk through `renderer/bus.js`.

## Before you open a pull request

- `npm test` passes, and new logic in `src/main/` comes with a test.
- No new dependency for something a few lines can do.
- No framework and no bundler.
- Git and GitHub commands are run with argument lists, never as a shell string, and nothing may store, log or display a token.
- Controls are real buttons and inputs with labels, and work from the keyboard.
- Say in the pull request what you tested by hand, and on which system.

## Good first areas

- Windows support: see [docs/WINDOWS.md](docs/WINDOWS.md) for the list of known gaps.
- Search across files, and quick open by file name.
- Switching and creating branches.

## Reporting bugs

Open an issue with what you did, what you expected and what happened, plus your macOS version. For security problems, see [SECURITY.md](SECURITY.md) instead.
