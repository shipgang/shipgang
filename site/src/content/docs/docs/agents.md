---
title: "Agents and requirements"
description: "Check the executable, runtime and provider setup for each of the six built-in agents."
head:
  - tag: title
    content: "Requirements for the six built-in coding agents | ShipGang"
---

Set up one agent to start: open its link in [the table below](#how-each-agent-starts), install its CLI and log in. Codex and Pi start through `npx`, but still need a login or provider of their own. ShipGang also needs the [versions on the install page](/docs/install/#what-you-need). [Check platform support](/docs/limits/#platform-coverage).

## Check what ShipGang can find

In `/shipgang`, choose **Settings → Diagnostics → CLIs**. ShipGang looks for each CLI on `PATH` without running it or checking your login.

| Result | Meaning |
| --- | --- |
| **CLI found** | An executable file that, like its folder, not every user can change. |
| **Not on PATH** | Check the environment Claude Code started in. Relative entries and project-local npm binary folders don’t count. |
| **npx only** | No agent CLI, but `npx` is there. Codex and Pi start through `npx`. |
| **Needs npx** | The launcher is missing. |
| **Needs Node 22.19+** | Pi needs a newer Node.js. |
| **Unchecked** | Every user can change the program or its folder, it couldn’t be read, or `PATH` has more than 128 entries. |
| **Custom · unchecked**, **Attached · unchecked** | A [custom profile](/docs/configuration/#agent-profiles): inspect it yourself. |

## How each agent starts

Each agent gets only [some of your environment variables](/docs/configuration/#what-a-local-agent-inherits), so a provider key set only in your shell may not reach it.

| Agent | What ShipGang runs | What it uses |
| --- | --- | --- |
| [Grok Build](https://docs.grok.com/build/overview) | `grok agent stdio` | Your Grok login or provider. The separate [`grok-ws` profile](/docs/configuration/#agent-profiles) connects to a Grok server you started. |
| [Antigravity](https://antigravity.google/docs/install/?tab=cli) | `agy acp --dangerously-skip-permissions`, in `auto` mode | Your Antigravity provider. Nothing is asked. |
| [Muse Code](https://dev.meta.ai/docs/muse-code) | `muse acp --disable-sandbox` with `MUSE_EXPERIMENTAL_ACP=on` | Your Muse account. |
| [Codex](https://developers.openai.com/codex/cli) | The `@agentclientprotocol/codex-acp` adapter 2.13.0, through `npx` | Your Codex login or gateway. The adapter can use another Codex version than yours. |
| [Pi](https://pi.dev) | `pi-acp` 0.0.36 with `@earendil-works/pi-coding-agent` 1.10.0, through `npx` | Your Pi provider settings. No global Pi install is needed. |
| [OpenCode](https://opencode.ai/docs/) | `opencode acp` with `OPENCODE_DISABLE_CLAUDE_CODE` and `OPENCODE_DISABLE_AUTOUPDATE` set | Your provider, agent and permission policy. No ShipGang sandbox. |

For Antigravity, Muse Code and Codex, ShipGang selects the permission mode you chose, and the session doesn’t start if the agent doesn’t offer it. If a found CLI won’t start, [check the launch](/docs/troubleshooting/) rather than granting more access.
