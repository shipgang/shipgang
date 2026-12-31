---
title: "Troubleshooting"
description: "Recover a missing pane or server, diagnose an agent that won’t start, and check an unconfirmed action safely."
head:
  - tag: title
    content: "Fix a missing pane or an agent that won’t start | ShipGang"
sidebar:
  order: 18
---

## Did my task start?

If you clicked **Send** and saw **Outcome unknown** or **Delivery unknown**, don’t send again. You could pay twice.

1. Open **Sessions → All sessions**. Search for the agent and project. Open the matching card and check **Chat** for your prompt and any reply.
2. Choose **Details → Copy path to full log** and open the [log file](/docs/files/). If Claude wrote the brief, check the main chat too.
3. If the status is **Running**, wait. For **Question** or **Permission**, [answer the request](/docs/sessions/). If you still can’t tell what happened, inspect the project and any running commands before deciding whether to retry.

For **Run** or **Accept** on a board, check the original task and its evidence first. Accepting work in a batch can start the next task.

## Claude Code is too old

Claude Code versions 2.1.323 through 2.1.353 refuse installation with `needs Claude Code >=2.1.354`. Earlier versions may let you install the plugin even though it won’t work properly.

Run `claude update` in your shell. Restart Claude Code and [check the installation](/docs/install/).

## Node.js is too old

The server stops with `ShipGang needs Node.js 22.18 or newer`, and **Diagnostics** shows the same line. Install Node.js 22.18 or newer (22.19 for Pi), put it first on `PATH` for the process that launches Claude Code, then restart Claude Code.

## Send asks for chmod 700

`~/.shipgang-panel` must be a folder only you can open. Run `chmod 700 ~/.shipgang-panel` and send again. If the pane says it isn’t a private folder you own, remove it. ShipGang creates a new one.

## The pane won’t open

Check [availability and requirements](/docs/install/). If you have the plugin, make sure it’s enabled in `/plugin`.

- **Command conflict:** Rename or disable the other `/shipgang` command and run `/reload-plugins`.
- **Pane waiting for space:** Enlarge the terminal.
- **Clicks do nothing:** Check that your terminal forwards mouse clicks to Claude Code, or use the keyboard: press Ctrl+X then Tab to move into the pane.

## /shipgang is an unknown command

An old `shipgang-contacts` plugin from another marketplace is still installed, and Claude Code doesn’t load ShipGang beside it. `claude plugin list` shows that marketplace after the `@`. In your shell, run:

```text
claude plugin uninstall shipgang-contacts@<marketplace>
```

Then start a new session. A connector that still depends on `shipgang-contacts` doesn’t load either until its author updates it.

## ShipGang unavailable or unsupported protocol

1. Open **Settings → Diagnostics** or the **Diagnostics** link on the error. A last-known count isn’t live. For **Previous read pending**, let Claude Code finish the previous check. **Retry** checks status again.
2. Check `/mcp` for the ShipGang server. `/reload-plugins` updates the UI only.
3. **Finish active work and collect results first.** Reconnecting in `/mcp` drops that server’s sessions. After an upgrade, reconnect the ShipGang server and check Diagnostics again.

## Codex has no read-only option

In **New agent**, choose **codex → Review before sending** and look under **Permission** (**Access** in a compact pane). If `read-only` is missing, cancel the launch.

Check **Settings → Diagnostics → CLIs**. If Codex shows **Custom**, the [agent configuration](/docs/configuration/#server-settings) overrides the built-in profile.

**Restoring built-in Codex can restore full access.** Finish active work and back up `~/.shipgang/agents.json` or the configured agent file. Remove only the `codex` entry under `agents`. Restart Claude Code and choose `read-only` before sending.

If the option is still missing, leave the session unopened. Check for mismatched plugin and server versions.

## A CLI is found but the launch fails

Check the [agent requirements](/docs/agents/), login, project folder and permission mode. Don’t grant more access to clear an error.

- **Codex or Pi:** Check that `npx` can download the adapter. If the download times out, increase [`SHIPGANG_START_TIMEOUT_MS`](/docs/configuration/#server-settings).
- **Antigravity didn’t offer Auto:** Check the signed-in profile and OS sandbox support.
- **Grok sandbox failed on Linux:** Check Bubblewrap and user namespace support.
- **Invalid `access/defaults.json`:** Check [ownership and permissions](/docs/files/) and restore a trusted backup. Removing the file restores the built-in defaults, including full access for Codex.
- **Model changed:** Open the session, choose **Details → Change** and select an available model.

## A private socket path is too long

Live chat and local app sharing need a socket path of at most **100 bytes**. That includes the full home directory path, the [channel directory](/docs/files/#outside-shipgang-home) and the socket filename. Some characters take more than one byte.

Use a shorter home directory path. ShipGang follows home directory symlinks before measuring, so a shorter link won’t help. Changing `SHIPGANG_HOME` doesn’t move these sockets.

## A local question got no answer

A refusal can mean the recipient declined or the question couldn’t be delivered. In the receiving terminal, check that `claude` is on `PATH` for the process that launched Claude Code. A shell alias alone won’t work. If the outcome is unknown, check the receiving session before sending anything else.

## A session looks stuck

- **Waiting for input:** open the card and [answer the request](/docs/sessions/). For a worker, open the task on its board.
- **Reserved for Claude:** check the main chat. If you won’t use the handoff, choose **Details → Revoke handoff**.
- **Stop unknown:** choose **Check**. Only **Retry Stop** sends another cancellation. Check for changes and surviving processes yourself.
- **Unconfirmed terminal message:** inspect the receiving terminal. Don’t paste another invitation or send by a different route.
- **Missing board receipt:** use **Check receipt** when offered. Verify the original task or message on the original board before making another change.

If you can reproduce the problem with sample data, [prepare a report](/docs/contributing/).
