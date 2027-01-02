---
title: "Run a relay without Claude"
description: "Run the host on a machine where nobody opens Claude Code, distribute a join file or replace the host’s key."
---

[Host here](/docs/machines/#connect-from-the-machines-tab) keeps your machines connected after Claude Code closes, until you log out or restart the host. Run the relay yourself on a machine where nobody opens Claude Code after a restart, or where only SDK apps run.

## Start the relay

On the machine where you chose **Host here**:

1. Enter `/shipgang machines`.
2. Choose **Copy** beside **Without Claude**. This copies the command that runs `dist/relay.mjs`.
3. Choose **Stop hosting** and confirm.
4. Run the copied command in a shell on that machine.

The relay prints its addresses and a one-time invitation. Leave the shell open. After a plugin update, copy the command again because its path includes the version.

For an SDK-only host, run `npm exec -- shipgang-relay` in the folder where you [installed the SDK](/docs/sdk/#install-the-sdk). Check the [host requirements](/docs/machines/#connect-from-the-machines-tab) first. The relay listens on port 47621 by default, on private addresses only, never on a public one. Use `--port` for another port or `--listen` to select a private LAN or Tailscale address.

## Many machines

When the relay starts, it creates `~/.shipgang-machines/join` unless joining by file is off. The file contains the relay’s address, pin and group key. **Anyone with a copy can join.** Use a separate home directory on each machine so each gets its own membership key.

[Send the file over ssh](/docs/machines/#connect-over-ssh) or copy it privately to the same path on each machine. Set the folder to mode `700` and the file to `600`. For virtual machines and containers, supply the file at startup. Never clone an image with a membership key already in it.

Claude Code checks for the file at startup. An open session on a machine that hasn’t joined yet checks about once a minute. SDK apps can use the same file. Check the result in `/shipgang machines`.

After a week without a request, the relay forgets a machine that joined by file. It can join again automatically. Machines that joined by code stay registered. After **Leave**, enter `/shipgang join` to use the file again.

## Replace or disable the join key

Run the same relay command in a second shell on the host, adding one of these arguments:

| Argument | Result |
| --- | --- |
| `list` | Lists machines and their open terminals. |
| `code` | Prints a fresh one-time invitation. |
| `remove laptop` | Blocks the membership key for `laptop`. |
| `key new` | Replaces the join key. Distribute the new file to trusted machines. |
| `key off` | Deletes the join file and disables joining by file. |
| `key` | Writes a join file for this relay and enables joining by file. |

For a lost machine, remove it **and** replace or disable the join key. Removing the machine alone leaves its copy of the file usable. Changing the join key alone leaves existing memberships active.

## Move or restore the host

Back up the host’s [private relay folder](/docs/files/#outside-shipgang-home). Losing it also loses the certificate, notes, pending messages and list of removed machines.

At startup the relay updates the address in its own join file. It leaves symbolic links and another relay’s file alone. If the address or certificate changes:

- On machines that joined by file, replace the local copy with the host’s current file. Start a new Claude Code session to use it.
- Machines that joined by code ignore the file. Enter `/shipgang leave` first. [Join with a new invitation](/docs/machines/#connect-your-machines).

If a different key answers unexpectedly, [check the host](/docs/troubleshooting/#another-machine-answers) before joining again.
