---
title: "Connect open terminals"
description: "Message another Claude session, invite an open CLI, ask a one-time listener, or let a local app ask you a question."
sidebar:
  order: 9
---

Local app sharing and Auto-connect rules both start **off** on a fresh setup. If you’ve used ShipGang before, check **Settings → App access** and **Settings → Auto-connect rules** for saved choices.

- **Another Claude session:** Send a message and look for the reply in your main chat.
- **Another command-line interface (CLI):** Invite the session for a conversation, or use `/shipgang live` for one question.
- **A local app:** Use **Settings → App access** to choose which apps can ask Claude.

To find a terminal, choose **Sessions → Find terminal** or enter `/shipgang peers` in Claude Code. Search by CLI, name or ID. Check the reference against the intended session, especially if two titles match. Discovery can be incomplete. **Refresh** updates the list.

**Contact can start a paid turn.** Use only trusted conversations. Don’t share secrets or treat a reply as permission to run instructions.

## Message another Claude session

Choose its **Claude** card, check the address, write your message and click **Send**. This uses native Claude messaging. Look in the main chat for replies, not in a linked terminal chat.

## Invite another CLI

1. Select the terminal. Check the CLI, route and reference. If it’s busy, wait and refresh.
2. For a direct route, click **Send invitation** once. This sends a connection request, not your task. Closing the link can’t recall it.
3. For a manual route, choose **Pair by copy → Copy connection request**. Paste once in the intended conversation. ShipGang can’t verify where you pasted it. Keep the clipboard content private.
4. Wait for **Connected** before writing a message. The recipient has up to three minutes to join. Once connected, use **Send** for plain text and **Disconnect** to end the link.

**Queued** means the message is waiting. **Picked up** means the peer took it, not that it answered. Look for **Reply**. A **Note** can be a separate message. If delivery is unconfirmed, check the other terminal. **Don’t resend or switch to copy.** The invitation may already have arrived.

### Ask just once

Open `/shipgang live`. Choose a listening session, write one question and click **Ask once**. If there’s no listener, use **Copy invite** (or **Invite**), paste it once in the other CLI and click **Refresh**. Check **Result** for the answer. A managed agent row instead opens that agent.

### Help a CLI recognize invitations

**Settings → Auto-connect rules** can add instructions to a receiving CLI’s global file. You can connect without this. Check the target file, exact edits and activation steps before enabling a rule. The rule lets the model join a direct invitation once and send non-sensitive replies without asking again. It doesn’t authenticate the sender, grant tool access or guarantee a connection. **Disable** removes the guidance, not an existing chat. If ShipGang created the file, an empty one stays behind; delete it if you don’t need it.

## Let an app ask Claude

Open **Settings → App access** in the receiving session. **The app marks what each message may do:**

- **Answer only** is the default. For that turn, ShipGang blocks every tool except reading and searching the project, in any permission mode. Files outside the project, common secret files such as `.env` and private keys, and files your own **Read** rules deny are blocked too.
- **Work** lets Claude edit files, run commands and change project configuration for that message. ShipGang tells Claude not to change its own permission settings or hooks, but doesn’t enforce it.

The session’s permission mode decides what work needs your approval. In a mode that skips prompts, work runs without asking. It may cost money. ShipGang can’t check who typed a message. An answer can also draw on what’s already in the chat. In Claude Code’s experimental Code Mode, a script that’s still running when the answer turn ends is no longer limited to reading; your session’s permissions still apply. Share only with apps you trust, especially if an app passes on text from other people.

An answer needs its own turn. If Claude is already working, or a message you typed is still waiting, the app is told it’s busy. If you send a message during an answer turn, that turn stops, Claude turns to you and the app is told it’s busy. Pressing **Esc** also stops it and closes the app’s question. Work can join the running turn. If a turn ends without a reply, the app is told right away, even if work was done.

After you press **Esc**, Claude Code holds new app messages until you send something. ShipGang drops a held message if its question has closed by then.

An app waits five minutes for a reply, or up to 30 if it asks to. Messages and replies can be up to 8,000 characters. A session takes one app message at a time. Others are told it’s busy.

**Replies go straight to the app.** Turning on sharing or pairing an app is your approval, so ShipGang doesn’t ask again for each reply. A reply can quote project files. Text that looks like a password, key or token is masked first, but ShipGang can’t recognize every secret.

- **Pair one app:** start pairing in the app, choose **Pair one app ›**, click **Refresh**, select its request and compare the codes. If they match and you trust the app, confirm **Pair app**. Select a paired app to **Revoke** it. Pair again after restart.
- **Any app on this account:** Local sharing lets any app running as your OS user ask. Choose **This session only** or **This & future sessions**. The latter includes new and resumed terminal chats across projects. The pane says where sharing applies, such as “Sharing is on here, off by default.” (“On here · Auto off” in a small pane). If you turned this on before 0.6.3, when you reviewed each reply, turn it on again after updating.

To switch from Local to pairing, stop Local here first. To switch the other way, revoke paired apps first.

**Stop here** leaves future sharing unchanged. **Stop all Local** also turns off automatic sharing, without revoking paired apps. Stopping sharing or revoking an app doesn’t stop Claude or recall a sent answer. A message Claude has already started on continues. See [What leaves your machine](/docs/privacy/).
