---
title: "Choose an agent and its access"
description: "Pick the agent, access, delivery route and model for one task, or save access for later launches."
---

Choose the agent, access and model for one launch in **Sessions → New agent**, or save access for later launches in **Settings → Launch defaults**. For edits, [give each writer its own working copy](/docs/limits/#boundaries-you-still-control).

## Change one launch

1. In **Sessions → New agent**, choose the agent under **To**. **Advanced** holds the project, a name and the model.
2. Type the task and press Enter. Nothing is sent yet; going back to **Sessions** keeps the task.
3. On **Review task**, choose the access under **SANDBOX** and **PERMISSION**, or under **Access** and **Done** in a small pane. Grok has both, Pi and OpenCode neither. [Compare the defaults](/docs/access/).
4. Read the policy line under the choices, marked **▲** or not, and select **I reviewed access** only if you accept it.
5. **Send as written** sends only your task, so include the question, constraints and expected output. **Claude adds context** has Claude brief the agent from this conversation, using both models.
6. Choose **Send to** or **Ask Claude to brief** your agent.

For a second opinion, choose `read-only` under **SANDBOX** for Grok or **PERMISSION** for Codex. [Read-only differs](/docs/access/#choose-access-for-a-review) between them.

## Choose a model before sending

Under **Advanced**, choose **Open to choose** beside **Model**, check the project and access, and choose **Open … without sending**. Opening an agent may cost money; your task stays in **Chat**. Pick a model if the chooser opens, or use **Details → Change**. Without **Change**, the model is fixed.

## Save access for future launches

Open **Settings → Launch defaults**, select a built-in agent, change its access and choose **Save default**, or **Review default… → Save default** for elevated access. It applies to later launches from **New agent**, to board workers and to agents Claude starts, not to running sessions or [plan roles](/docs/plan-roles/).

Claude can’t choose a mode for built-in Codex, which starts with full access. For Claude to start it read-only, open **Launch defaults → codex**, choose `read-only` and **Save default · codex · read-only**.

A [custom profile](/docs/configuration/) has no saved access.
