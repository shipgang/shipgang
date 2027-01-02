---
title: "Troubleshooting"
description: "Recover a missing pane or server, diagnose an agent that won’t start, and check an unconfirmed action safely."
head:
  - tag: title
    content: "Fix a missing pane or an agent that won’t start | ShipGang"
---

Check whether a task started before trying again. For a connection problem, open `/shipgang machines` and match the message below.

## Did my task start?

If you see **Outcome unknown** or **Delivery unknown**, don’t send again yet. You could pay twice.

1. Search **Sessions → All sessions** for the agent or project.
2. Check **Chat** for the task and any reply. If Claude prepared the brief, check the main chat too.
3. For **Running**, wait. For **Answer** or **Permission**, [review the request](/docs/sessions/).
4. If you’re still unsure, check the [full log](/docs/files/), actual file changes and running commands.

On a board, check the original task and its evidence before repeating **Run** or **Accept**. Use **Check receipt** when available.

## Claude Code is too old

Check [the required versions](/docs/install/#what-you-need). Update Claude Code before installing ShipGang.

Restart Claude Code after the update. Check that ShipGang appears in `/plugin`.

## Node.js is too old

If you see “ShipGang needs Node.js”, install a [supported version](/docs/install/#what-you-need). Put it first on `PATH` for the process that launches Claude Code.

Restart Claude Code. Check **Settings → Diagnostics** again.

## Send asks for chmod 700

Check that `~/.shipgang-panel` is a directory you own. If ShipGang asks for `chmod 700`, run `chmod 700 ~/.shipgang-panel`.

If the message says you don’t own the directory, inspect the path before removing anything. ShipGang can recreate the directory.

## The pane won’t open

Check that ShipGang is enabled in `/plugin`. If the command name conflicts, rename or disable the other `/shipgang` command. Enter `/reload-plugins`.

For **Pane waiting for space**, enlarge the terminal. If clicks don’t reach Claude Code, use [the keyboard](/docs/pane/).

## /shipgang is an unknown command

Check `claude plugin list` in a shell for the installed plugin and marketplace. If it lists the retired `shipgang-contacts` plugin, use its full name to remove it:

```text
claude plugin uninstall shipgang-contacts@<marketplace>
```

Replace `<marketplace>` with the listed marketplace. Start a new session. A connector that depends on the retired plugin needs an update from its author.

## ShipGang unavailable or unsupported protocol

1. Open **Settings → Diagnostics**. For **Previous read pending**, wait for the check to finish.
2. Choose **Retry** to refresh the status.
3. Look for `plugin:shipgang:shipgang` in `/mcp`. Avoid adding a second server manually.
4. Let running agents finish before [updating the plugin](/docs/install/#update-or-remove-the-plugin).
5. If the server is still unavailable after `/reload-plugins`, reconnect it in `/mcp`. [Reconnecting ends its sessions](/docs/sessions/#stop-or-close).

## Another machine doesn’t appear on the board

[Check why](/docs/machines/#if-the-other-machine-doesnt-appear), or connect it with the invite line from **Add a machine with an invite**.

## Host does not answer

Open **Machines** on the host. If you chose **Host here**, or pressed **Invite** or **Add a machine with an invite** on the board, keep an interactive Claude Code session open there. If you started the relay in a shell, check that it’s still running.

Check that both machines can reach the same private network. “This machine has neither a Tailscale nor a LAN address now” means the host needs a private network connection. If the address changed, [update the other machines](/docs/relay/#move-or-restore-the-host).

If the message names `curl`, install a version that supports `--pinnedpubkey`. Reopen the terminal. ShipGang won’t send messages through a client that ignores the key check.

## Connection refused

In **Machines**, **connection refused** means the relay rejected the key in `~/.shipgang-machines/join`. Copy the [current join file](/docs/relay/#many-machines) from the host.

Enter `/shipgang join` on the affected machine. Check for **connected** in **Machines**.

## This machine was removed from the relay

The relay no longer accepts this machine’s membership key. Check with the host before trying to rejoin.

If you still want this machine connected, [use a new invite line](/docs/machines/#if-the-other-machine-doesnt-appear). A machine that joined by file can use `/shipgang join` with the current file.

## Another machine answers

If you see “Another machine answers at …, with a key that is not the relay’s”, the key at that address differs from the one you saved. The relay command can report “Another key answers on port” for the same mismatch. ShipGang sends no message to that machine.

Check the address. Confirm which relay is running. Don’t accept a replacement key until you confirm the change on the host. If the host lost its certificate, [join the restored relay](/docs/relay/#move-or-restore-the-host).

## Codex has no read-only option

Cancel the launch. Check **Settings → Diagnostics → CLIs** and your [agent configuration](/docs/configuration/#server-settings) for a custom `codex` profile.

**Restoring built-in Codex can restore full access.** Finish active work first. Back up the configured agent file before removing only the `codex` entry under `agents`. Restart Claude Code. [Check access](/docs/choosing-an-agent/) before sending. If `read-only` is still missing, leave the session unopened.

## A CLI is found but the launch fails

Check the [agent requirements](/docs/agents/), login and project folder. Don’t grant more access to clear an error.

- For Codex or Pi, check whether `npx` can download the adapter. If the download times out, increase [`SHIPGANG_START_TIMEOUT_MS`](/docs/configuration/#server-settings).
- For an invalid `access/defaults.json`, check [file permissions](/docs/files/#shipgang-home). Restore a trusted backup. Removing the file restores [built-in access](/docs/access/), which is full access for Antigravity, Muse Code and Codex.
- If Antigravity did not offer Auto, check its signed-in profile and OS sandbox support.
- If the Grok sandbox failed on Linux, check Bubblewrap and user namespace support.
- If the model is unavailable, look for **Change** in **Details**.

## A private socket path is too long

“Private socket path exceeds 100 bytes” includes the home directory, [channel folder](/docs/files/#outside-shipgang-home) and socket filename. Some characters need several bytes.

Use a shorter home directory path. Changing `SHIPGANG_HOME` doesn’t move these sockets.

## A local question got no answer

Check `/shipgang channels` in the receiving session. Confirm that `claude` is on the `PATH` inherited by Claude Code. A shell alias alone won’t work.

A busy result can mean the session couldn’t start an [answer turn](/docs/apps/#what-an-app-can-do). An app can also get this result if ShipGang can’t find `claude`. Check the receiving terminal before sending anything else.

## A session looks stuck

- **Answer** or **Permission**: [open the request](/docs/sessions/). For a worker, check the board task.
- **Reserved for one send**: check the main chat. To release the session, choose **Details → Revoke handoff**.
- **Stop unknown**: choose **Check**. Only **Retry Stop** sends another cancellation. Check for changes and surviving processes.
- If a terminal invitation is unconfirmed, check the receiving terminal. Don’t paste another invitation or switch routes.

If you can reproduce the problem with sample data, [report it](/docs/contributing/).
