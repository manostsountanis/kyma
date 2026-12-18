# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use GitHub's private reporting instead: on the repository page, open **Security → Report a vulnerability**. Describe what you found and how to reproduce it. You should get an answer within a week.

## What Kyma does with your data

- **Tokens.** Kyma never stores, logs or displays a GitHub token. To list repositories and to authenticate pushes it asks the `gh` CLI for an account's token, in memory, for one command at a time.
- **Claude sessions.** Kyma reads the session files Claude Code keeps under `~/.claude/projects/` to list their titles. It does not copy, upload or change them, and it does not write titles to its own storage.
- **Network.** Kyma itself makes no network requests. Git, `gh` and Claude Code, which it runs for you, do.
- **The window.** The window runs without Node access, behind a fixed list of allowed calls (`preload.js`) and a Content Security Policy that blocks remote scripts.

## Things to know

- The terminal is a real shell with your full permissions. Commands you run there, and commands a Claude session runs, act as you.
- The Deploy button runs the command shown in its field. For a project you did not write, read that command (and the project's `package.json` script) before confirming.
- The app is ad-hoc signed, not signed with an Apple Developer ID. Build it yourself from source if you want to be sure what you are running.
