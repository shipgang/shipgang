---
title: "Connect open terminals"
description: "Message another Claude session, invite an open CLI, ask a one-time listener, or let a local app ask you a question."
sidebar:
  order: 9
---

Local app sharing, Auto reply and Auto-connect rules all start **off** on a fresh setup. If you’ve used ShipGang before, check **Settings → App access** and **Settings → Auto-connect rules** for saved choices.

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

**Settings → Auto-connect rules** can add instructions to a receiving CLI’s global file. You can connect without this. Check the target file, exact edits and activation steps before enabling a rule. The rule lets the model join a direct invitation once and send non-sensitive replies without asking again. It doesn’t authenticate the sender, grant tool access or guarantee a connection. **Disable** removes the guidance, not an existing chat.

## Let an app ask Claude

Open **Settings → App access** in the receiving session. **The app marks what each message may do:**

- **Answer only** is the default. ShipGang tells Claude to read the project if needed, but change nothing.
- **Work** lets Claude edit files, run commands and change project configuration for that message, but not Claude’s own permission settings or hooks.

These are instructions to Claude, not a sandbox, and ShipGang can’t check who typed the message. The session’s permission mode still decides what needs your approval. In a mode that skips prompts, work runs without asking. It can start before you review the reply and may cost money. Share only with apps you trust, especially if an app passes on text from other people.

- **Pair one app:** start pairing in the app, click **Refresh**, select its request and compare the codes. If they match and you trust the app, confirm **Pair app**. Choose **Keep private** or **Send reply** for each answer. Select a paired app to **Revoke** it. Pair again after restart.
- **Any app on this account:** Local sharing lets any app running as your OS user ask. Choose **This session only** or **This & future sessions**. The latter includes new and resumed terminal chats across projects. Check **Here** and **New** separately.

Local replies normally need review. If you enable **Auto reply** for the session, **the app chooses which questions skip review** by marking them. Unmarked questions still ask. A reply sent this way can quote project files. Reloading keeps this setting. `/clear` resets it.

To switch from Local to pairing, stop Local here first. To switch the other way, revoke paired apps first.

**Stop here** leaves future sharing unchanged. **Stop all Local** also turns off automatic sharing, without revoking paired apps. Stopping sharing or revoking an app doesn’t stop Claude or recall a sent answer. A message that has already arrived can still start work. See [What leaves your machine](/docs/privacy/).
