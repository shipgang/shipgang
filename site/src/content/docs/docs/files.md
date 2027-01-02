---
title: "Files on disk"
description: "Find a transcript or role report, back up a board, and identify which settings live outside the project."
head:
  - tag: title
    content: "Find transcripts, boards and settings | ShipGang"
---

Find a transcript in **Sessions**. Select the agent and choose **Details → Copy path to full log**. Use a viewer that follows changes or the [transcript watcher](/docs/commands/).

For a closed session, open **Sessions → All sessions**. Select the closed row and choose **Copy transcript path**. The list holds the last 20 closures on this server.

Logs can include prompts, answers, commands, output and diffs. Inspect excerpts before sharing. If ShipGang can’t write the header, the launch fails. A later write failure leaves the session running. **Transcript incomplete** warns of missing output. The next successful write marks the gap.

## Delete a transcript

1. Copy the transcript path.
2. When the session is idle, choose **Details → Close session…**.
3. Confirm with **Close session**.
4. Check the path before deleting that `.log` file. Reports and backups stay in place.

## ShipGang home

These paths are relative to `~/.shipgang` unless you set [`SHIPGANG_HOME`](/docs/configuration/).

| Path | Contents | Where to look |
| --- | --- | --- |
| `transcripts/` | Managed session logs | **Details → Copy path to full log** |
| `reports/` | Optional Markdown role reports | **Details → Copy report path** |
| `teams/<board>/board.sqlite` | Board data | [Board](/docs/board/) |
| `access/defaults.json` | Saved launch permissions | **Settings → Launch defaults** |
| `agents.json` | Optional agent profiles | [Configuration](/docs/configuration/) |
| `v1/live/` | What each open session shows on the board: its work and its last hour of **Talk** | [The board](/docs/web/) |

ShipGang creates private transcript directories (`0700`) and logs (`0600`). Keep `access/` at `0700` and `defaults.json` at `0600`.

The files in `v1/live/` are private too. For messages with other machines they hold the first 200 characters, with what looks like a credential masked. When a session closes, its **Talk** and contacts stay there so that `claude --resume` can bring them back. The first session you start more than an hour later deletes them. [What you asked it, its tool calls and its answer](/docs/privacy/#what-the-board-shows-of-a-session) aren’t kept: they go when the session closes or you enter `/clear`. If Claude Code was killed, the next session you start removes them.

## Back up a board

Finish active runs and close the workers. Stop every reader and writer. Copy the entire board folder, including any recovery journal, to a private location outside the repository. Preserve its permissions.

[Attaching a board to another folder](/docs/board/#the-project-folder-changed) saves a verified copy named `before-attach-<id>.sqlite` beside `board.sqlite`. Deleting the folder deletes this backup too.

## Delete a board

1. [Back up the board](#back-up-a-board) outside ShipGang home.
2. Leave the board in every session.
3. Verify the board name under `teams/`.
4. Delete only its folder, for example `teams/retry-fix/`. This removes tasks, mail and local backups. Project files stay in place.

## Outside ShipGang home

Changing `SHIPGANG_HOME` doesn’t move these folders. Keep them private. In particular, `~/.shipgang-v1` and `~/.shipgang/v1` are different folders.

| Folder | Contents |
| --- | --- |
| `~/.shipgang-panel` | Short-lived pane actions |
| `~/.shipgang-v1` | Claude session sockets and app listeners |
| `~/.shipgang/v1` | SDK sockets, pairing keys and machine memberships |
| `~/.shipgang-live` | Terminal conversations and invitations |
| `~/.shipgang-peers` | One-way message relay files |
| `~/.shipgang-machines` | [Machine name](/docs/machines/#rename-this-machine) in `~/.shipgang-machines/name`, hosting choice, join file, relay key and certificate, notes and waiting messages |

Claude Code also keeps session activity and sharing markers under `plugins/store/shipgang-machines` in its configuration directory. Manage [app access](/docs/apps/) and [machine sharing](/docs/machines/) before removing data.

[Auto-connect](/docs/terminals/#help-a-cli-recognize-invitations) edits the CLI’s global instructions at the path in the preview. When it replaces an existing file, it keeps a hidden `.shipgang-<uuid>.bak` beside it with the same permissions.

Agents can write to the project and their own configuration folders. [Builder worktrees](/docs/plan-roles/) remain for inspection.
