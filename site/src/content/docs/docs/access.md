---
title: "What each agent can touch"
description: "Compare default permissions and sandboxes before granting an agent access to a real project."
---

:::caution[Full access by default]
Antigravity, Muse Code and Codex can write outside the project, run commands and use the network without asking. Don’t launch them under an account that can read files you can’t share.
:::

A **sandbox** can limit where an agent writes, and a **permission** mode what it may do and when it asks. [Choose either for a launch](/docs/choosing-an-agent/).

| Agent | Access by default | Asks first? | ShipGang sandbox |
| --- | --- | --- | --- |
| Grok | Can write in the project, run commands and use the network | Grok checks and may ask | Yes, `workspace` |
| Antigravity | Full access: can write outside the project, run commands and use the network | No | No |
| Muse Code | Full access: can write outside the project, run commands and use the network | No | No |
| Codex | Full access: can write outside the project, run commands and use the network | No | No |
| Pi | Can edit files and run commands. ShipGang sets no project or network limits. | Can act without asking | No |
| OpenCode | OpenCode controls edits and commands. ShipGang sets no project or network limits. | Depends on your settings | No |

[Board workers](/docs/board/) get the same defaults. The project folder alone doesn’t confine an agent, and [two agents can overwrite each other’s edits](/docs/limits/#boundaries-you-still-control).

## When Claude starts an agent

Claude can start an agent without showing you **New agent**. The agent gets your [saved access](/docs/choosing-an-agent/#save-access-for-future-launches), so built-in Codex has full access until you save another. Claude can’t choose a permission mode, and gets Grok’s `off` sandbox only if you saved it. [Custom profiles](/docs/configuration/#agent-profiles) use their own settings. To confirm or block launches, [set Claude Code’s tool permissions](/docs/mcp-tools/#control-what-claude-can-do).

## Choose access for a review

Only Grok and Codex offer read-only, on the review of **New agent**.

| Agent | Where to set it | Writes | Reads and network |
| --- | --- | --- | --- |
| Grok | **SANDBOX → read-only** | Temporary files can still be writable | Reads allowed. Network possible on macOS. |
| Codex | **PERMISSION → read-only** | Codex controls write restrictions | Check Codex settings. ShipGang can’t guarantee isolation. |
| Antigravity | **PERMISSION → default** | Antigravity’s rules apply | No ShipGang sandbox |
| Muse Code | **PERMISSION → denyUnmatched** | Denies actions outside its rules | Sandbox stays off |
| Pi and OpenCode | Agent’s own settings | Tools may write | No ShipGang sandbox |

To prevent reads or network access, use an isolated environment with those limits. Don’t test Grok’s write protection in a temporary directory.

Grok’s `strict` sandbox limits reads but allows project writes, and `off` removes it. Grok’s `auto` permission checks actions; `always-approve` runs tools without asking. Antigravity’s `auto` and Muse Code’s `allowAll` skip prompts. Antigravity’s `accept-edits` and `plan`, and Muse Code’s `onRequest` and `promptUnmatched`, add no sandbox either. [Plan roles](/docs/plan-roles/#what-a-role-can-do) restrict Grok and Codex in their own way.

If access is unclear, cancel the launch and check the agent’s settings, tools, plugins and [provider configuration](/docs/privacy/). An agent may have acted without any [permission request](/docs/sessions/).
