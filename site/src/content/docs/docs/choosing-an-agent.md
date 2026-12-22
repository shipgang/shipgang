---
title: "Choose an agent and its access"
description: "Pick the agent, permission mode, sandbox and model for one task, or save access choices for later launches."
sidebar:
  order: 6
---

For a second opinion, choose [Grok or Codex in read-only mode](/docs/access/#choose-access-for-a-review). For edits, [give each writer a separate working copy](/docs/limits/#boundaries-you-still-control) or run them one at a time.

## Change one launch

In **Sessions → New agent**, choose the CLI, then open **Advanced** (**Access** in compact mode). Check the project and any **Sandbox** and **Permission** choices. Grok lets you choose both where it can write and when it asks. [Compare the defaults](/docs/access/).

**▲** marks elevated access. Check the whole policy, even on an unmarked row. Only select **I reviewed access** if you’re comfortable with what the agent can do. Reusing a session’s settings doesn’t copy its model or conversation.

Choose a delivery route:

- **Claude adds context** (default) asks Claude to brief the agent using the current conversation. Both models may incur charges.
- **Send as written** sends the task without asking Claude to add context. Include the question, constraints and expected output.
- **Edit in main chat → Edit draft** appends a request to your main input. It doesn’t launch or reserve a new agent.

## Choose a model before sending

Select **Model → CLI default** or **Choose model first…**. Review the idle launch and confirm **Start idle**. Startup can use the network. Your task stays in **Chat**.

Pick a model if the chooser opens, or look for **Manage → Change**. If **Change** is missing, you can’t switch models here. Return to **Chat** and send when ready. To change launch permissions, start a new session.

## Save access for future launches

Return to the Sessions list. Open **Settings → Launch defaults**, select a built-in profile, change its access, then choose **Review default… → Save default**. This affects future ordinary launches, including workers and `agent_new`, not running sessions or [restricted roles](/docs/plan-roles/).

If an agent isn’t listed, check for a [custom profile](/docs/configuration/). Pi and OpenCode don’t have ShipGang permission selectors.
