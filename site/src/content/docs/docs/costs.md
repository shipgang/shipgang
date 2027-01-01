---
title: "Costs"
description: "Identify which actions can use paid accounts, and how to read the usage agents report."
head:
  - tag: title
    content: "Which agent actions can cost money? | ShipGang"
---

ShipGang is free. Each agent uses the account you configured for it, and your provider or gateway bills that account for any paid usage. Don’t assume your Claude Code plan covers other agents.

## Actions that can start a paid turn

- **Send as written** or **Send to** uses the selected agent. **Claude adds context** or **Via Claude** can use both Claude and that agent.
- **Ask Claude to plan** in Plan roles and **Ask Claude (paid turn)** in Auto-connect setup use the main chat, even if you never run a role. Each role you launch can cost more.
- **Run once** sends one worker prompt. In an approved [batch](/docs/board/), accepting a result or resuming the queue can start another turn. A turn limit isn’t a spending cap.
- Messages, invitations and questions from [apps](/docs/apps/) can start work in a receiving session. You may pay even if you never reply.

Typing a task, editing a plan and checking **Diagnostics → CLIs** don’t start a model turn. Starting an idle agent or worker does start a vendor process, which can use the network and your account.

## Read usage carefully

Agent results show token counts, and board runs show usage, only when the agent reports them. Zero reported tokens aren’t proof of zero cost.

A missing answer doesn’t mean the work stopped, and stopping a turn can’t undo earlier usage. [Check whether it started](/docs/troubleshooting/#did-my-task-start) before you send it again.
