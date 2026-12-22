---
title: "Costs"
description: "Identify which actions can use paid accounts and how to avoid paying twice for an uncertain request."
head:
  - tag: title
    content: "Which agent actions can cost money? | ShipGang"
sidebar:
  order: 17
---

ShipGang is free. Each agent uses the account you configured for it. Your provider or gateway bills that account for any paid usage. Don’t assume your Claude Code plan covers other agents.

## What can start a paid turn?

- **Send as written** or **Send direct** uses the selected agent. **Claude adds context** or **Via Claude** can use both Claude and that agent.
- **Ask Claude to plan** and **Ask Claude** in setup can use the main chat even if you never run a role. Each role you launch can cost more.
- **Run once** sends one worker prompt. In an approved [batch](/docs/board/), accepting a result or resuming the queue can start another turn. A turn limit isn’t a spending cap.
- Messages, invitations and questions from [local apps](/docs/terminals/) can start work in a receiving session. You may pay even if you never reply.

Typing a task, editing a manual plan and checking **Diagnostics → CLIs** don’t start a model turn. Starting an idle agent or worker is different: a vendor process starts and can use the network and your account.

## Read usage carefully

In **Sessions → More**, open **Context & log** or **Usage**. The main chat estimate, when available, isn’t a combined bill. Agents may omit token counts. Even zero reported tokens aren’t proof of zero cost.

## Avoid a second charge

A timeout can mean the caller stopped waiting while work continued. Check **Sessions** and the [transcript](/docs/files/) or the destination terminal. Don’t resend just because a receipt is missing. Closing the pane doesn’t cancel the turn. [Stopping it](/docs/sessions/) can’t undo earlier usage.
