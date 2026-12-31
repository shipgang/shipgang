---
title: "Commands"
description: "Open ShipGang views from Claude Code, check sharing, or follow a transcript from a shell."
head:
  - tag: title
    content: "Claude Code commands and transcript watcher | ShipGang"
sidebar:
  order: 11
---

Enter slash commands in the main Claude Code input, not in an agent’s **Task** field. The commands below use the interactive terminal. Replace words in angle brackets with your values.

## Open a view

- `/shipgang` opens [the pane](/docs/pane/). It can resume the current board.
- `/shipgang suggest` opens [Plan roles](/docs/plan-roles/). It doesn’t ask Claude to generate a proposal by itself.
- `/shipgang peers` searches [open terminals](/docs/terminals/). `/shipgang live` opens one-time listeners and managed agents.
- `/shipgang machines` opens the [Machines tab](/docs/machines/#the-machines-tab). `/shipgang join <address> <code> <pin>` [connects this machine](/docs/machines/#connect-your-machines) with the line from your host, and `/shipgang leave` disconnects it.
- `/shipgang setup` opens Auto-connect settings without editing files or sending invitations. Use `/shipgang setup <cli>` for `agy`, `codex`, `grok`, `muse`, `opencode` or `claude`.

## Check or change sharing

Prefer **Settings → App access** for a review of [who can ask](/docs/terminals/#let-an-app-ask-claude). These commands can change access directly:

- `/shipgang channels` reports interactive sharing here, not the one-way relay or the default for future chats.
- `/shipgang share <alias>` registers this session for the experimental one-way relay. It doesn’t pair an app. The receiving session’s message policy still applies.
- `/shipgang share <alias> --interactive --app <app> <code>` pairs an app using its generated command. Verify the request with the app first. Don’t paste a command from a stranger.
- `/shipgang unshare <app>` revokes one paired app. `/shipgang unshare` attempts to stop interactive sharing here and remove the tracked one-way share. Check the result. To disable future Local sharing, use **Stop all Local** in App access.

## Check the server or watch work

If you have the plugin directory, run these from its root in a shell:

```sh
node dist/server.mjs --check-agents
node dist/watch.mjs
```

The first command prints CLI availability in that shell’s environment and exits. The second follows the most recently started transcript and switches when a newer one starts. To stay on one log, use the watch command returned by `agent_new` or pass the quoted [transcript path](/docs/files/) to the watcher.
