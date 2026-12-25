# Changelog

## [0.6.1] - 2026-12-25

### Changed

- A local app you share a session with can mark a message as work. Claude may then change the current project, including its configuration, within the session’s permission mode. Claude’s own permission settings and hooks are excluded. If you turned on Local for future sessions, this applies there too.
- Without that mark, a message stays answer-only. Claude may now read the project’s files to answer.
- A message from an app appears directly in the chat, labelled as not typed in the terminal, instead of through a separate read step.

## [0.6.0] - 2026-12-23

First public release of ShipGang.

### Added

- A Claude Code terminal pane (`/shipgang`) to launch agents, follow their transcripts, answer questions and review permission requests.
- Built-in profiles for Grok Build, Antigravity, Muse Code, Codex, Pi and OpenCode, with CLI diagnostics and per-agent launch defaults.
- MCP tools for Claude to delegate tasks, check progress and send follow-ups.
- Role planning and local task boards with dependencies, dedicated workers, evidence review and batches of up to three tasks.
- Terminal discovery, invitations and optional local app sharing.
