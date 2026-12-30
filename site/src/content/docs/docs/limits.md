---
title: "Known limits"
description: "Check platform coverage, session lifetime and what the pane can and cannot verify."
head:
  - tag: title
    content: "Platform support and what the pane can see | ShipGang"
sidebar:
  order: 19
---

ShipGang 0.6.4 is early. Use a trusted local account and a project you can recover.

## Platform coverage

Most vendor tests ran on macOS. Some adapter and worker tests ran on Linux, including checks without vendor logins. Check the [Linux requirements](/docs/install/#linux-requirements) for boards, terminal discovery and messaging.

ShipGang doesn’t support sharing one home directory (`HOME`) across machines, including virtual machines.

**Native Windows:** The board requires macOS or Linux for locking. Managed launches require a project path starting with `/`, so a Windows drive path won’t work. We haven’t verified WSL.

## What the pane can see

- Managed sessions belong to one running server. Reconnecting loses that roster. [All sessions](/docs/files/) isn’t a way to resume a closed session.
- A transcript records what reaches ShipGang. **Files** is agent-reported, not a filesystem audit. Check the actual diff and tests before accepting work.
- [Terminal discovery](/docs/terminals/) depends on the host, CLI and route. A missing card doesn’t prove a session is closed. An invitation or queued message doesn’t prove someone read it.
- Model choices, usage and resume support vary. An interrupted turn may have changed files before the connection failed.

## Boundaries you still control

Two agents in the same folder can overwrite each other’s edits. [Board claims](/docs/board/) don’t lock files. Run one writer at a time or give each a separate Git worktree. Worktrees still share your account and credentials.

To block Claude from sending work or answering an agent, [set tool permissions](/docs/mcp-tools/#control-what-claude-can-do). Check the agent’s own [access](/docs/access/) separately.

Pairing is experimental. Don’t enable [Local sharing](/docs/terminals/#let-an-app-ask-claude) if you don’t trust every app running under your account.

When an outcome is unclear, [check before retrying](/docs/troubleshooting/).
