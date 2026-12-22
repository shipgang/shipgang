---
title: "Files on disk"
description: "Find a transcript or role report, back up a board, and identify which settings live outside the project."
head:
  - tag: title
    content: "Find transcripts, boards and settings | ShipGang"
sidebar:
  order: 14
---

Open the agent in **Sessions** and choose **Activity → Copy transcript path**. In a narrow pane, **Activity** is **Log**. Open that file in a viewer that follows changes, or use the [transcript watcher](/docs/commands/). For a recently closed session, try **Sessions → More → History**. It lists up to 20 closures on this server, not every log on disk.

Logs can contain your prompt, agent text, questions, answers, commands, output and diffs the agent reports. Redaction can miss sensitive information. Inspect the file before sharing even a small excerpt.

If ShipGang can’t write the transcript header, the session won’t start. If a write fails later, the session continues. Tool results, the session’s **Activity** tab and **History** mark the transcript as incomplete. The next successful write marks the gap in the file. Check the actual changes rather than relying on a partial log.

## Delete a transcript

Copy its path first. When the work is done, choose **Manage → Close… → Close session**. Check the path and delete that one `.log` file with your file manager. This leaves separate copies, such as reports or backups, untouched.

On macOS and Linux, ShipGang creates the transcript directory with owner-only access (`0700`) and new logs with owner read/write access (`0600`). Other programs running as you can read them.

## ShipGang home

These paths are relative to `~/.shipgang` unless you set [`SHIPGANG_HOME`](/docs/configuration/).

- `transcripts/` contains managed session logs ending in `.log`. Closing a session keeps its log.
- `reports/` holds optional role results as Markdown files named by UUID. Look for **Copy report path** in **Chat** or **Files** when a report is available.
- `teams/<board>/board.sqlite` holds the board, not the project files. Leaving the board doesn’t delete it.
- `access/defaults.json` stores saved launch permissions. Keep the directory private (0700) and the file owner-only (0600). Use **Settings → Launch defaults** to change it.
- `agents.json` is optional. It defines or overrides agent profiles.

## Back up a board

Finish runs and close workers. Stop all readers and writers before copying the whole board directory, including any recovery journal. Keep permissions intact and put the backup somewhere private outside the repository. Don’t copy only the SQLite file. If you see **Upgrade & take over**, back up first: older versions can’t reopen the upgraded board.

When you [attach a board to a different folder](/docs/board/#the-project-folder-changed), ShipGang saves a verified copy named `before-attach-<id>.sqlite` beside `board.sqlite`. The copy has owner-only permissions (`0600`). Deleting the folder also deletes that copy.

## Delete a board

1. Finish active runs, close workers and leave the board in every session.
2. [Back up the whole board folder](#back-up-a-board) somewhere private outside ShipGang home.
3. In your file manager, open `teams/` under [ShipGang home](#shipgang-home). Check the board name and delete only that board’s folder. For example, to remove `retry-fix`, delete `teams/retry-fix/`, not `teams/`.

This removes the board’s tasks, mail and local backups, not the project files.

## Outside ShipGang home

The pane uses `~/.shipgang-panel` to verify short-lived actions. Local app channels use `~/.shipgang-v1`, terminal helpers use `~/.shipgang-live`, and the one-way relay uses `~/.shipgang-peers`. Changing `SHIPGANG_HOME` doesn’t relocate these. Manage access in [App access](/docs/terminals/#let-an-app-ask-claude) rather than removing files from a running session.

Auto-connect rules can edit the receiving CLI’s global instructions. Read the exact path in the preview. If you edit an existing file through setup, ShipGang keeps a private `.bak` copy beside it.

Agents may also write to the project and their own configuration directories. A [Builder worktree](/docs/plan-roles/) remains for you to inspect.
