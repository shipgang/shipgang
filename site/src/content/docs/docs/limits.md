---
title: "Known limits"
description: "Check platform coverage, session lifetime and what the pane can and cannot verify."
head:
  - tag: title
    content: "Platform support and what the pane can see | ShipGang"
---

Check whether ShipGang can run in your terminal and what you need to verify yourself. Use a project you can restore.

## Platform coverage

Use Claude Code in a terminal on macOS or Linux. Check the [Linux requirements](/docs/install/#linux-requirements) for boards, discovery and messaging. Give each machine its own home directory, including virtual machines.

Boards require macOS or Linux for locking. Managed launches require a project path starting with `/`, which excludes native Windows drive paths. We haven’t verified WSL, the VS Code extension’s panel or the desktop app. In VS Code, try the integrated terminal.

We’ve connected machines with an invitation between Linux containers and between two boards on one Mac, not yet between separate computers on a LAN or tailnet. If yours don’t find each other, [use an invite line](/docs/machines/#if-the-other-machine-doesnt-appear).

## What the pane can see

- **Files** shows changes the agent reported. Check the actual diff and tests before accepting work. An interrupted turn can leave edits behind.
- [Transcripts](/docs/files/) record what reaches ShipGang. A log can’t reopen a closed session. Model choices, usage reporting and resume support vary by agent.
- [Terminal discovery](/docs/terminals/) can miss an open conversation. A queued message doesn’t prove anyone read it.

## Boundaries you still control

Agents in the same folder can overwrite each other’s edits. [Board claims](/docs/board/) don’t lock files. Use one writer at a time or give each writer a separate Git worktree. Worktrees still share your account and credentials.

To block Claude from sending work or answering an agent, [set tool permissions](/docs/mcp-tools/#control-what-claude-can-do). Check the agent’s own [access](/docs/access/) separately.
