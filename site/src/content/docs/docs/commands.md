---
title: "Commands"
description: "Open ShipGang views from Claude Code, check sharing, or follow a transcript from a shell."
head:
  - tag: title
    content: "Claude Code commands and transcript watcher | ShipGang"
---

Enter these in the main Claude Code input, not in an agent’s task field. Words in angle brackets stand for your values.

## Open a view

- `/shipgang` opens [the pane](/docs/pane/), and can resume the current board.
- `/shipgang web` opens the [sessions board](/docs/web/) in a browser.
- `/shipgang suggest` opens [Plan roles](/docs/plan-roles/) without asking Claude for a proposal.
- `/shipgang peers` searches [open terminals](/docs/terminals/). `/shipgang live` lists terminals waiting for one message, and your managed agents.
- `/shipgang machines` opens the [Machines tab](/docs/machines/#the-machines-tab). `/shipgang join <invite>` connects this machine with the [invite line](/docs/machines/#if-the-other-machine-doesnt-appear) from another machine’s board.
- `/shipgang leave` disconnects this machine without asking first. **On the host, it ends the group for everyone.** Each of the other machines needs a new invitation. To [pause instead](/docs/machines/#pause-hosting-or-leave), choose **Stop hosting** in **Machines**.
- `/shipgang add <ssh-name> …` on the host, or `/shipgang join <ssh-name>` on the other machine, [connects over ssh](/docs/machines/#connect-over-ssh). `/shipgang join` alone uses the local join file, or searches Tailscale without one.
- `/shipgang setup` opens Auto-connect settings, editing nothing. `/shipgang setup <cli>` takes `agy`, `codex`, `grok`, `muse`, `opencode` or `claude`.

## Check or change sharing

**Settings → App access** shows [who can ask](/docs/apps/) before you change it. These commands change access directly:

- `/shipgang pair` listens for an app to pair, and `/shipgang pair <name>` under a new or saved name. A new app still needs **Allow**. [Ask from your app](/docs/sdk/).
- `/shipgang channels` reports interactive sharing in this session only.
- `/shipgang share <alias>` registers this session for the experimental one-way relay, under the receiver’s message policy. It pairs no app.
- `/shipgang share <name> --interactive --app <app> [<code>]` allows that app’s pairing request, or the one with that code. Without one, the session listens as that name for 5 minutes so the app can ask again. Check the request with the app first, and never run one a stranger sends.
- `/shipgang unshare <app>` revokes one paired app. `/shipgang unshare` tries to stop interactive sharing and the one-way share here; check the result. **Stop all Local** in **App access** turns off Local sharing for future sessions.

## Check the server or watch work

`agent_new` returns a watch command with the full path of `dist/watch.mjs`. From the folder holding that `dist/`, run in a shell:

```sh
node dist/server.mjs --check-agents
node dist/watch.mjs
```

The first prints CLI availability in that shell’s environment. The second follows the newest [transcript](/docs/files/), switching when a newer one starts. Pass a log’s path to stay on it, or part of a file name to follow the newest log whose name contains it.
