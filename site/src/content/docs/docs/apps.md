---
title: "Pair an app with Claude"
description: "Let one app or every app on your account ask Claude, reuse a name across sessions and revoke access."
---

Pair one app with an open Claude Code session, or turn on Local sharing for every app running as your OS user. Both start off. Check saved choices in **Settings → App access**.

**Only share with apps you trust.** An app can request work that changes files. Each message can start a paid turn, and replies go straight to the app. Pairing records consent, but other programs running as you can also type into your terminal or answer the request for you.

## Pair one app

1. Enter `/shipgang pair` in Claude Code. To choose a name, use `/shipgang pair checkout` instead. Omit the `@`.
2. Ask from the app within five minutes. [Try the SDK example](/docs/sdk/).
3. Check the app’s name above the prompt. If the app shows a code, compare it in **Settings → App access** or on the [board](/docs/web/) before approving.
4. There or on the board, choose **Allow** to approve the app for this and later sessions, or **No** to decline. To use the keyboard, press Ctrl+X, then Tab, then Enter on **Allow**.

**Allow** works after a short pause. Each request expires after five minutes. A name holds up to eight apps, waiting requests included. Once you pair one, the session keeps listening.

## Let any app on this account ask

Open `/shipgang` and choose **Settings → App access → Any app on this account**. Review the scope before you confirm:

- **This session only** turns on Local sharing here.
- **This & future sessions** also shares new and resumed local terminal chats across projects.

Local sharing skips pairing. Claude sees the name the app supplied, marked “(unverified)”. Enter `/shipgang channels` to check who can ask here.

## Use the same name again

When a session starts listening, it uses the title you gave it or the project name. It adds a number if needed. A later `/rename` doesn’t change the name apps see.

A paired name belongs to the project, including its Git worktrees. The session can listen again on resume or after `/clear`. **A matching title alone never takes a saved name.** Only one session of a project can listen under that name at a time.

After the session closes, enter `/shipgang pair checkout` in another session of that project, substituting the saved name. You can also choose **Listen as** in **App access**. Paired apps don’t need approval again.

Claude’s `listen_as` tool can take a paired name but can’t approve an app. With automatic Local sharing on, Claude can also take a free name that any app on this account can use.

## Stop or revoke access

In **Settings → App access**, choose what to stop:

- **Stop here** stops sharing in this session immediately. The default stays the same. Restart sharing yourself from App access or with `/shipgang pair`. Claude’s `listen_as` can’t undo your choice. To switch between pairing and Local sharing, choose **Stop here** first. Use **‹ App access** to return to the sharing choices.
- With automatic Local sharing on, choose **Stop all Local** and confirm with **Stop all**. This also turns off the default. Paired apps keep their access.
- Select a paired app to revoke its access immediately, including for later sessions. If it’s marked **elsewhere**, revoke it in that session. The app can ask to pair again.
- Select a **Kept** name to forget it and its saved contact ID after you revoke its last app.

Stopping or revoking access can’t recall a reply or stop work already under way. See [sharing commands](/docs/commands/#check-or-change-sharing) for the command equivalents.

## What an app can do

Approving an app lets it choose either mode for each request:

- `answer` (default) limits the turn to reading and searching the project and replying. ShipGang blocks common secret files, files outside the project and files your **Read** rules deny. Claude can also draw on chat history. If Claude is working or your prompt is waiting, the app gets a busy result. Sending a new prompt interrupts the answer.
- `work` can join a running turn. Claude can edit files, run commands and change project configuration within the session’s permissions. A mode that skips prompts can let work proceed without asking. ShipGang asks Claude to leave its permissions and hooks alone but doesn’t enforce that instruction.

A session takes one app message at a time. An app can also send a notice that needs no reply. If a turn ends without a reply, ShipGang tells the app even if Claude did the work.

Messages and replies can each contain up to 8,000 characters. The default wait is five minutes, with a maximum of 30 minutes for a Claude session. [Check what replies can reveal](/docs/privacy/#what-if-sharing-is-on).
