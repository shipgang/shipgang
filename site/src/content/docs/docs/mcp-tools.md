---
title: "MCP tools"
description: "Control what Claude can do through ShipGang, and follow a delegation through its MCP tools."
head:
  - tag: title
    content: "MCP tools for delegation and permission rules | ShipGang"
---

Claude delegates through ShipGang’s Model Context Protocol (MCP) tools. Limit those calls, or look up what each tool does. To manage agents yourself, use [Sessions](/docs/sessions/).

## Control what Claude can do

In Claude Code, open [`/permissions`](https://code.claude.com/docs/en/permissions#manage-permissions). Add a [tool name](https://code.claude.com/docs/en/permissions#mcp) to **Deny** to block it, or to **Ask** to confirm each call.

- `mcp__plugin_shipgang_shipgang__agent_new` starts a session.
- `mcp__plugin_shipgang_shipgang__agent_send` sends work, also to an existing session.
- `mcp__plugin_shipgang_shipgang__agent_reply` answers questions and permission requests on turns Claude started. Deny it to keep replies in your hands, and [answer in the pane](/docs/sessions/).
- `mcp__plugin_shipgang_shipgang__*` covers every ShipGang tool.

The rules cover only Claude’s calls. **Direct pane actions don’t go through them**, but Claude’s calls after **Claude adds context** do. They don’t restrict shell commands or [actions inside an agent](/docs/access/).

## Start or find a session

**?** marks an optional parameter. The server lists only the sessions it manages.

| Tool | Parameters | Returns |
| --- | --- | --- |
| `agent_check` | None | Which agent CLIs are installed. It doesn’t check logins. |
| `agent_list` | `detail`?, `manager`? | Configured agents and live sessions. `detail`, an exact session ID, previews activity and leaves the reply for the next wait. `manager` is for the pane. |
| `agent_new` | `cwd`, `agent`?, `sandbox`? | A new session’s ID, access, log path and watch command. No task is sent. |

For `agent_new`, `cwd` is an existing project’s absolute path, not the filesystem root, your home or a parent of it. The default agent is `grok`, and the session gets your [saved access](/docs/access/#when-claude-starts-an-agent).

## Run one turn

A **turn** starts when an agent receives a task. `session` takes the full session ID, or a prefix or suffix of at least six characters, hyphens not counted, that matches one live session and no closed one. Once the server’s list of closed sessions is full, only full IDs work.

In a **handoff**, you ask Claude from the pane to brief an existing agent. Claude gets a `shipgang:` reference for one send, and uses it unchanged for waits and replies. It expires after 15 minutes, or when you revoke it in **Details**. If delivery is uncertain, Claude mustn’t retry with another ID.

| Tool | Parameters | Returns |
| --- | --- | --- |
| `agent_send` | `session`, `text`, `label`?, `wait_ms`? | Status and output so far. Send a self-contained task once. |
| `agent_wait` | `session`, `wait_ms`? | Status and new output. |
| `agent_reply` | `session`, `answer`, `wait_ms`? | Status and new output, after answering a request on a turn Claude started. |
| `agent_cancel` | `session` | Turn status and any output. Asks the agent to stop and declines pending requests. |
| `agent_close` | `session` | Session ID and log path. Ends the session and keeps the transcript. |

`label` is a display title, not sent to the agent. `wait_ms` defaults to 120,000 milliseconds, at most 600,000, and `0` returns at once; a timeout doesn’t cancel the turn. If an agent ignores `agent_cancel`, `agent_close` stops its process, or only disconnects from a `url` agent such as `grok-ws`.

| Status | What to do |
| --- | --- |
| `running` | Wait. Don’t send the task again. |
| `needs_input` | Answer in the question’s format. Only you can answer a turn sent directly from the pane. |
| `done` | Read the answer and verify the work. |
| `failed` or `lost` | Check the transcript and partial changes. Whether you can resume depends on the agent. |

## Work with a board

[Open a board](/docs/board/) first. Only its **owner**, one ShipGang server, can change it. `current` in the `team_read` result holds the board name, its `epoch`, which changes on takeover or a new folder, and its `revision`.

| Tool | Parameters | Returns |
| --- | --- | --- |
| `team_read` | `tab`, `offset`?, optional filters | Board details and a page of `board`, `inbox`, `feed`, `rules`, `workers` or `claims`. If `more` is true, pass `next` as `offset`. Messages stay unread. |
| `team_change` | `board`, `epoch`, `revision`, `requestId`, `action` | The new revision, and whether the request was a repeat. Plans, assigns, messages or submits evidence. |
| `team_wait` | `board`, `epoch`, `cursor`, `timeout_ms` | Later events, the new cursor and the unread count, on the owner’s server. No model turn starts. |

Give each change a fresh UUID as `requestId`. Sent again with the same ID, a change returns its original revision and isn’t applied twice, even after takeover. A change with an old `epoch` or `revision` fails with `STALE`: read the board again before deciding. Claude can’t run a worker or approve its own result. `team_wait` starts at cursor `0` and waits 0 to 30,000 milliseconds.
