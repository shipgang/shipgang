---
title: "Connect open terminals"
description: "Find another Claude session, invite an open CLI to chat or ask it one question."
---

Enter `/shipgang peers` or choose **Sessions → Find terminal** to contact a conversation that’s already open. Search by name, CLI or ID. Check the reference before sending, especially when titles match. **Refresh** repeats the search.

A message can start a paid turn. Keep invitations private. A reply doesn’t grant permission to run commands.

## Message another Claude session

Choose its **Claude** card and check the address. Write your message, then choose **Send**. Replies appear in the main chat.

For a session on another machine, [connect your machines](/docs/machines/) first.

## Invite another CLI

Select the terminal. If it’s busy, wait for it to finish before refreshing. Follow the route on its card:

- For a direct invitation, choose **Send invitation** once. This sends a connection request without your task.
- For a manual invitation, choose **Pair by copy → Copy connection request**. Paste it once in the intended conversation. ShipGang can’t verify where you pasted it.

The recipient has three minutes to join. Once you see **Connected**, choose **Send** to exchange plain text. **Disconnect** ends the link. Closing a link can’t recall an invitation.

**Queued** means the message is waiting. **Picked up** means the other side took it. Look for **Reply** for the answer. A **Note** can be a separate message. [Delivery unconfirmed?](/docs/troubleshooting/#a-session-looks-stuck)

### Ask just once

1. Enter `/shipgang live`.
2. If no listener appears, choose **Copy invite**. Paste the invitation once in the other CLI. The list updates automatically.
3. Choose the listener. A managed agent row opens that agent instead.
4. Write your question.
5. Choose **Ask once**. The answer appears under **Result**.

### Help a CLI recognize invitations

Auto-connect is optional and starts off. In **Settings → Auto-connect rules**, review the receiving CLI’s global instruction file, [the edits and backup](/docs/files/#outside-shipgang-home) and when the rule takes effect.

The rule lets the model join a direct invitation once and send non-sensitive replies without asking again. It can’t authenticate the sender, grant tool access or guarantee a connection.

**Disable** removes the guidance. Existing chats stay open. If the file is empty afterward, you can delete it.

## Let an app ask Claude

Use [App access](/docs/apps/) to pair one app or let all apps on your account ask.
