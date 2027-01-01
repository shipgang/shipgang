# Security

## Report a vulnerability

Email [security@shipgang.dev](mailto:security@shipgang.dev). Don’t open a public issue or pull request with vulnerability details.

Include the affected versions, operating system, agent and access mode, what happened and the impact. Use a minimal example with sample data. Remove credentials, private paths, invitation text, pairing codes and join lines. Don’t attach full transcripts.

## Trust model

**ShipGang is not a sandbox.** It starts other agents under your operating system account. With the built-in defaults, Antigravity, Muse Code and Codex can write outside the project, run commands and use the network without asking. Pi and OpenCode run without a ShipGang sandbox. Review [agent access](https://shipgang.dev/docs/access/) before launching a session.

- **Claude and the pane have separate controls.** [Claude Code permission rules](https://shipgang.dev/docs/mcp-tools/#control-what-claude-can-do) can limit Claude’s calls to ShipGang tools. They don’t govern direct pane actions or what an agent does after launch. When Claude delegates, Claude can also answer [permission requests](https://shipgang.dev/docs/sessions/#answer-a-request).
- **A working directory isn’t a security boundary.** Worktrees separate edits, not credentials. Use a separate OS account or isolated environment for work that must not reach your other files. Read-only access doesn’t make it safe to share secrets.
- **Providers may receive private data.** Prompts, file contents and command output can reach Claude or another agent’s provider. Check [what leaves your machine](https://shipgang.dev/docs/privacy/).
- **Local files can be sensitive.** Closing a session leaves its transcript on disk. Other processes running as you can read it. Inspect [logs and reports](https://shipgang.dev/docs/files/) before sharing excerpts.
- **Local sharing is off by default.** Enabling it lets apps on your account ask Claude to read or change the current project, within the session’s permissions. Replies go back to the app without asking you again. Only enable [sharing](https://shipgang.dev/docs/apps/) if you trust those apps.
- **The relay host reads every message** between your machines. See [what it can read](https://shipgang.dev/docs/privacy/).
