---
title: "Agents and requirements"
description: "Check the executable, runtime and provider setup for each of the six built-in agents."
head:
  - tag: title
    content: "Requirements for the six built-in coding agents | ShipGang"
sidebar:
  order: 10
---

Set up one agent to start. Use Claude Code **2.1.347 or newer** in a terminal and Node.js **22.18 or newer** (**22.19** for Pi). [Check platform support](/docs/limits/#platform-coverage).

## Check what ShipGang can find

In `/shipgang`, choose **Settings → Diagnostics → CLIs**. ShipGang looks for command-line programs (CLIs) without running them. Check your login separately.

- **CLI found:** the executable is present. Check the account and [access profile](/docs/access/) separately.
- **Not on PATH:** check the environment Claude Code started in. ShipGang drops relative entries and project-local npm binary directories.
- **npx only:** ShipGang found `npx` but couldn’t find the agent’s own CLI. Codex and Pi can still start through `npx`.
- **Needs npx:** The launcher is missing. **Needs Node 22.19+** means Pi needs a newer Node.js version.
- **Custom**, **Attached** or **Unchecked:** inspect the [configuration](/docs/configuration/) yourself.

## How each agent starts

An adapter translates between ShipGang’s Agent Client Protocol (ACP) and a tool that uses a different interface.

**Grok Build** runs `grok agent stdio`. Use a configured Grok login or provider. The separate [`grok-ws` profile](/docs/configuration/#server-settings) connects to a local server that controls its own sandbox. Don’t use that profile on a shared computer.

**Antigravity** runs `agy acp` with prompts turned off by default. Its configured provider must support the requested mode. A missing mode can prevent startup even when the executable is present.

**Muse Code** runs `muse acp` with the sandbox disabled. ShipGang sets `MUSE_EXPERIMENTAL_ACP=on`. Check that your Muse account works in that CLI.

**Codex** uses your Codex login or configured gateway. ShipGang runs the `@agentclientprotocol/codex-acp` adapter at version 2.13.0 through `npx`. The adapter can use a different Codex version from the one you installed.

**Pi** uses your Pi provider settings. ShipGang requests `pi-acp` 0.0.36 and `@earendil-works/pi-coding-agent` 1.10.0 through `npx`. A separate global Pi installation isn’t required for this launch.

**OpenCode** runs `opencode acp` with your configured provider, agent and permission policy. ShipGang doesn’t add a sandbox.

If a CLI is present but won’t start, [check the launch](/docs/troubleshooting/) rather than granting more access.
