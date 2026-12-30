---
title: "MCP tools"
description: "Follow a Claude delegation through the ShipGang MCP tools, including waits, questions, handoffs and lost connections."
head:
  - tag: title
    content: "MCP tools for delegation and permission rules | ShipGang"
sidebar:
  order: 13
---

Claude delegates through Model Context Protocol (MCP) tools. To manage agents yourself, open [Sessions](/docs/sessions/).

## Control what Claude can do

In Claude Code, open [`/permissions`](https://code.claude.com/docs/en/permissions#manage-permissions). Add each [MCP tool name](https://code.claude.com/docs/en/permissions#mcp) below to **Deny** to block that action, or **Ask** to request confirmation in Manual mode.

- `mcp__plugin_shipgang_shipgang__agent_new` starts a session.
- `mcp__plugin_shipgang_shipgang__agent_send` sends work, including to an existing session.
- `mcp__plugin_shipgang_shipgang__agent_reply` answers questions and permission requests on turns Claude started.

To keep replies in your hands, deny `agent_reply` using its full name above and [answer in the pane](/docs/sessions/). To block Claude from calling **all** ShipGang tools, deny `mcp__plugin_shipgang_shipgang__*`. Check the active rules in `/permissions`.

These rules cover only Claude’s calls to the named tools. **Direct pane actions don’t go through those rules.** If you choose **Claude adds context**, Claude’s subsequent tool calls do. The rules don’t restrict shell commands or [actions inside an agent](/docs/access/). Avoid modes that skip prompts. [Installed mods can affect enforcement](https://code.claude.com/docs/en/permissions#precedence-among-rules-hooks-and-mods).

## Start or find a session

The local ShipGang **server** lists only the sessions it manages. A **?** marks an optional parameter.

| Tool | Parameters | Returns | When to use |
| --- | --- | --- | --- |
| `agent_check` | None | CLI availability | Find installed tools. Check login separately. |
| `agent_list` | `detail`?, `manager`? | Configured agents and live sessions | Recover a session ID or preview activity. |
| `agent_new` | `cwd`, `agent`?, `sandbox`? | Session ID, access, log path and watch command | Start a fresh session without sending a task. |

For `agent_list`, `detail` takes an exact session ID. Previewing a reply leaves it available for the next wait. The pane uses `manager` to select a view.

For `agent_new`, set `cwd` to an existing project’s absolute path. ShipGang rejects the filesystem root, your home and its parents. The default agent is `grok`. Claude can request a Grok `sandbox`. Built-in Codex uses your [saved permission mode](/docs/access/#when-claude-starts-an-agent) or full access if you haven’t saved one.

## Run one turn

A **turn** starts when an agent receives a task. For `session`, use the full session ID. For ordinary sessions, a prefix or suffix of at least six characters must be unique across both live and closed sessions. If the server reaches its session history limit, only full IDs work.

In a **handoff**, you ask Claude to brief an existing agent from the pane. Claude gets a reference starting with `shipgang:` for that session. Claude must use the exact reference for one send and keep it unchanged for waits and replies. If delivery is uncertain, don’t retry or substitute another ID.

| Tool | Parameters | Returns | When to use |
| --- | --- | --- | --- |
| `agent_send` | `session`, `text`, `label`?, `wait_ms`? | Status and output so far | Send a self-contained task once. |
| `agent_wait` | `session`, `wait_ms`? | Status and new output | Keep waiting on `running`. |
| `agent_reply` | `session`, `answer`, `wait_ms`? | Status and new output | Answer a pending request on a turn Claude started. |
| `agent_cancel` | `session` | Turn status and any output | Request a stop and decline pending requests. |
| `agent_close` | `session` | Session ID and log path | End the session and keep the transcript. |

An agent can ignore `agent_cancel`. If the result says the turn is still running, use `agent_wait` to keep waiting or `agent_close` to end the session and stop the agent process. An agent that ShipGang reaches through a `url`, such as `grok-ws`, has no process for it to stop: `agent_close` disconnects, and work on that server can go on.

Keep `label` non-sensitive. It’s a display title, not part of the prompt. `wait_ms` defaults to 120,000 milliseconds, with a maximum of 600,000. Use `0` to return immediately. A timeout doesn’t cancel the turn.

- **`running`:** Wait. Don’t send the task again.
- **`needs_input`:** Follow the question’s answer format. Only you can answer a turn sent directly from the pane.
- **`done`:** Read the answer and verify the work.
- **`failed` or `lost`:** Check the transcript and partial changes. Work may have happened before the connection dropped. A stalled cancellation can reset the connection. Whether you can resume depends on the agent.

## Work with a board

[Open a board](/docs/board/) first. The **owner** is the ShipGang server that can write to it. Read `current` in the `team_read` result for the board name, `epoch` (changes on takeover or when you attach the board to another folder) and `revision` (the version to use for a change). A `cursor` marks the last event you’ve read.

| Tool | Parameters | Returns | When to use |
| --- | --- | --- | --- |
| `team_read` | `tab`, `offset`?, optional filters | Board details and a page of data | Read without marking messages as seen. |
| `team_change` | `board`, `epoch`, `revision`, `requestId`, `action` | Revision and whether the request was a repeat | Plan, assign, message or submit evidence. |
| `team_wait` | `board`, `epoch`, `cursor`, `timeout_ms` | Later events, updated cursor and unread count | Follow events on the server that owns the board, without starting a model turn. |

- **Read:** Choose `board`, `inbox`, `feed`, `rules`, `workers` or `claims` for `tab`. If `more` is true, use `next` as the next page’s `offset`.
- **Change:** Use a fresh unique ID (UUID) as `requestId` for each change. Reuse it only for an exact repeat. Even after takeover, an exact repeat returns the original revision without applying the change again. Claude can’t use this tool to run a worker or approve its own result.
- **Wait:** Start at cursor `0` or pass the cursor from the previous wait. Set `timeout_ms` from 0 to 30,000 milliseconds.
