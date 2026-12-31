---
title: "What each agent can touch"
description: "Compare default permissions and sandboxes before granting an agent access to a real project."
sidebar:
  order: 15
---

:::caution[Full access by default]
Antigravity, Muse Code and Codex can write outside the project, run commands and use the network without asking. Don’t launch them under an account that can read files you can’t share.
:::

A **sandbox** can limit where an agent writes files. A permission prompt asks whether to allow one action.

| Agent | Access by default | Asks first? | ShipGang sandbox |
| --- | --- | --- | --- |
| Grok | Can write in the project, run commands and use the network | Grok checks and may ask | Yes, `workspace` |
| Antigravity | Full access: can write outside the project, run commands and use the network | No | No |
| Muse Code | Full access: can write outside the project, run commands and use the network | No | No |
| Codex | Full access: can write outside the project, run commands and use the network | No | No |
| Pi | Can edit files and run commands. ShipGang sets no project or network limits. | Can act without asking | No |
| OpenCode | OpenCode controls edits and commands. ShipGang sets no project or network limits. | Depends on your settings | No |

These defaults also apply to [board workers](/docs/board/), sessions dedicated to board tasks. Check **Review** before confirming a launch. The project folder alone won’t confine the agent. [Two agents can overwrite each other’s edits.](/docs/limits/#boundaries-you-still-control)

## When Claude starts an agent

Claude can start a session from chat without showing you the **New agent** form. To require confirmation or block launches, sends or replies, [set Claude Code’s tool permissions](/docs/mcp-tools/#control-what-claude-can-do).

**Built-in Codex starts with full access unless you save a different default.** In the pane, go to **Settings → Launch defaults → codex**, choose `read-only`, then **Save default · codex · read-only**. Claude’s `agent_new` uses that setting. It can’t select a Codex mode from your prompt. Existing sessions keep their original access.

For Grok, Claude can request a different sandbox from the saved one. It can only request `off` if you already saved `off`. [Custom profiles](/docs/configuration/#agent-profiles) use their own settings.

## Choose access for a review

In **Sessions → New agent**, select the agent, then **Review before sending**: the review shows its **Sandbox** and **Permission** choices. In a compact pane, choose **Access** there. A **profile** is the setup used to start an agent. **Permission** controls what it may do or when it asks.

| Agent | Where to set it | Writes | Reads and network |
| --- | --- | --- | --- |
| Grok | **Sandbox → read-only** | Temporary files can still be writable | Reads allowed. Network possible on macOS. |
| Codex | **Permission → read-only** | Codex controls write restrictions | Check Codex settings. ShipGang can’t guarantee isolation. |
| Antigravity | **Permission → default** | Antigravity’s rules apply | No ShipGang sandbox |
| Muse Code | **Permission → denyUnmatched** | Denies actions outside its rules | Sandbox stays off |
| Pi and OpenCode | Agent’s own settings | Tools may write | No ShipGang sandbox |

Only Grok and Codex offer a built-in read-only choice here. If you must prevent reads or network access, use an isolated environment with those limits in place. Don’t test Grok’s write protection in a temporary directory. Its `strict` sandbox limits reads but allows project writes. `off` removes the sandbox. Keep `auto` for Grok to check actions. With `always-approve`, tools can run without asking.

Antigravity’s `auto` and Muse Code’s `allowAll` skip prompts. Antigravity also offers `accept-edits` and `plan`. Muse can ask for unmatched actions with `promptUnmatched`. None of these settings adds a sandbox.

## Plan roles

In [Plan roles](/docs/plan-roles/), Grok and Codex work as specialists with restricted access. Grok uses the read-only sandbox and Codex uses read-only mode. ShipGang declines their requests for permission to use tools. An ordinary session can have broader access.

Claude Inspectors can read and search files. Claude Builders can also edit and write files in a separate Git worktree, a second working copy of the project. They can’t run shell commands. Worktrees share your account.

## When access is unclear

Cancel the launch. Check the agent’s settings, tools, plugins and [provider configuration](/docs/privacy/). An agent may have acted even if you saw no [permission request](/docs/sessions/).
