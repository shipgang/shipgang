# Changelog

## [0.6.2] - 2026-12-29

### Added

- An app can wait up to 30 minutes for a reply instead of five, and read a session’s limits before it asks.

### Changed

- While Claude answers an app’s question, ShipGang blocks every tool except reading and searching the project, in any permission mode. Files outside the project, common secret files and files your own Read rules deny are blocked too. Messages marked as work aren’t affected.
- If Claude is already working when a question arrives, the app is told at once that it’s busy.
- If you send Claude a message during an answer turn, that turn stops so Claude can work for you, and the app is told it’s busy.
- If a turn ends without a reply, the app is told at once instead of waiting for the time limit.
- A message whose question has already closed is dropped instead of starting a turn later.
- Messages and replies can be up to 8,000 characters, up from 4,000 and 2,000.
- App messages arrive in a clearly marked block, so their text can’t pass for ShipGang’s own instructions.

### Fixed

- A reply too long for the review dialog was dropped without asking. It is now printed in the chat first.
- Text from an agent’s question or error could look like a ShipGang status line.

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
