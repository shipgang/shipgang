---
title: "What leaves your machine"
description: "Trace a task from the pane to a CLI, a model provider or another session, and check what stays on disk."
sidebar:
  order: 16
---

- **On your machine:** ShipGang coordinates agents locally and keeps [transcripts on disk](/docs/files/). We found no automatic upload of your project or transcripts to a ShipGang service in the plugin code.
- **At your providers:** Claude, the other agent’s provider or both may see prompts, answers, file contents and command output. What they retain depends on the service and your account.
- **Sharing starts off:** Local app sharing, Auto reply and Auto-connect rules each require setup. Once you enable sharing, a local app can trigger a Claude request before you approve the reply.

## Does ShipGang upload anything on its own?

We found no ShipGang analytics endpoint or automatic project or transcript uploads to a ShipGang service in the plugin code. The six standard agent profiles start local processes. The server talks to Claude Code and those processes over standard input and output.

Opening Sessions can scan for local conversations. This can read names, IDs and status, inspect local process metadata, query the Codex control socket and run local Muse or Orca discovery commands. It doesn’t send a task or invitation. **Diagnostics → CLIs** checks executable paths without running vendor commands.

We reviewed the plugin code. We didn’t monitor network traffic from Claude Code, agents, dependencies or other plugins. They may make requests even during startup. Codex and Pi launches can download packages through `npx`. A custom [WebSocket profile](/docs/configuration/) sends session data to the server you choose, which may be remote. The built-in `grok-ws` address is on this machine.

## Who receives the task?

- **Send as written** passes your text to the chosen agent. ShipGang also supplies the project path when opening the session. It doesn’t attach the main chat history. The agent can still use its own history, instructions and [accessible files](/docs/access/). Direct doesn’t hide the session from Claude: an `agent_list` detail request can return activity and reply excerpts.
- **Claude adds context** submits the task to the main chat and asks Claude to select relevant context for a brief. The brief goes to the other agent. Its response, tool summaries, questions and transcript path can return to Claude as tool results.
- **Board workers** receive the reviewed prompt and may reuse earlier tasks in the same session. Team tools can expose messages and assignment details during a run. Claude can read selected board data through [MCP tools](/docs/mcp-tools/).
- **Planning and setup help** can start Claude turns. A planning request includes your goal and available candidates. Setup help includes CLI rule status and discovery counts. These requests run in your existing chat.

## Which account does an agent use?

**Grok** uses its local configuration and can receive Grok or xAI credentials from the server environment. Enabled Claude plugins can still load in Grok. **Antigravity** and **Muse** use their own CLI setup. **Codex** uses its login, API configuration or gateway. **Pi** and **OpenCode** use the providers you configured in those tools.

ShipGang passes [selected environment variables](/docs/configuration/#what-a-local-agent-inherits). Without a sandbox, an agent can read files your OS account can read, including configuration outside the project.

We can’t verify exactly what each version forwards to a provider. Check the provider’s retention and training policies for your account before sending private work.

## What if sharing is on?

A [terminal invitation](/docs/terminals/) includes a connection ticket. A manual request also includes a helper path. A recipient may pass that text and later messages to its model. Don’t post invitations or clipboard contents.

An app question can start Claude through a local relay. The message goes into the chat labelled as coming from an app. Only a paired app is named. With Local, the label says “local app (unverified)”. Claude can read and search the project to answer, except files that commonly hold secrets. If the app asks for work, Claude can also change the project within the session’s permissions. Keeping the answer private doesn’t undo that turn or its changes. Work that has started can continue after the app stops waiting. Paired replies require review. With **Local** and **Auto reply** enabled, any app on your OS account can mark a question for release without review.

If you enable Auto-connect, a receiving CLI can join a direct invitation and return plain text without another prompt from you. That’s separate from Local app sharing.

Keep [logs and reports](/docs/files/) private, use a trusted account and turn off sharing you no longer need.

If ShipGang shared data you didn’t authorize, [report it privately](/docs/contributing/#report-a-security-issue).
