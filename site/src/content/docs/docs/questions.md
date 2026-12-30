---
title: "Common questions"
description: "Short answers about privacy, cost, platforms, safety, other tools and removal before you install ShipGang."
head:
  - tag: title
    content: "Is ShipGang safe, and who pays? Common questions | ShipGang"
sidebar:
  order: 18
---

## Does ShipGang upload my code?

Not to us. ShipGang has no analytics and no server of its own. It runs on your machine and keeps [transcripts on your disk](/docs/files/).

The agents are different. Each one can send your prompt, files it reads and command output to its own model provider, just as when you run it yourself. [See who receives what](/docs/privacy/).

## Who pays, and can I use my subscription?

ShipGang is free and has no account. It starts each agent with the login or API key you already set up for that agent, and that account is charged. Your Claude plan pays only for Claude’s own work.

If a subscription works in the agent’s own CLI, ShipGang uses the same login. The provider decides whether your plan covers use through another tool, so check its terms. [What can cost money](/docs/costs/).

## How much context does it use?

Little, until an agent replies. With Claude Code 2.1.355 and its default tool search, the plugin added about 1,100 characters to Claude’s first request. Claude then loads the definition of each tool it needs. With tool search off, all of them load at once, about 15,000 characters.

What costs more is the answers. Claude reads each reply, and one long reply can add up to about 30,000 characters. Ask agents for short reports. The rest stays in the transcript.

## Why not open a second terminal?

If you only need another CLI now and then, a second terminal is fine. ShipGang helps when you want to:

- let Claude write the brief, send it and read the answer
- see questions and permission requests from several agents in one place
- plan roles, or track tasks that depend on each other
- keep a transcript of every session

## How is it different from Claude’s subagents?

Claude Code’s own subagents and agent teams run Claude. ShipGang runs other companies’ agents, such as Codex or Grok, with their own models and accounts. Use a [Claude Code subagent](https://code.claude.com/docs/en/sub-agents) when Claude is enough. Use ShipGang when you want a second opinion from a different model.

## Is it safe to let these agents loose?

Not by default. **Antigravity, Muse Code and Codex start with full access:** they can change files outside the project, run commands and use the network without asking. Pi can also act without asking.

ShipGang launches those three in modes that send it no permission requests, so waiting for a prompt won’t protect you. Start with Codex set to `read-only`, in a project you can restore. [Compare access](/docs/access/) or [stop Claude from launching agents](/docs/mcp-tools/#control-what-claude-can-do).

## Can two agents work on the same files?

They can, and they can overwrite each other. ShipGang doesn’t lock files. Let one agent write at a time, or give each its own Git worktree. [Plan roles](/docs/plan-roles/) can create worktrees for Claude Builders.

## Does it work on Windows, in VS Code or in the desktop app?

ShipGang is built for Claude Code in a terminal on macOS or Linux. Most testing has been on macOS.

- **Windows:** not supported natively. We haven’t checked WSL.
- **VS Code:** we haven’t tested the Claude Code extension’s own panel. Try the integrated terminal instead. If clicks don’t reach the pane there, use the keyboard.
- **Claude desktop app:** not tested.

[Platform details](/docs/limits/#platform-coverage).

## What happens when I close Claude Code?

ShipGang stops the agents it started. You can’t reopen those sessions, but their transcripts stay on disk. File changes stay too. Closing only the pane leaves agents running.

If Claude Code or its server is killed by force, programs an agent started may keep running. [How to stop or close a session](/docs/sessions/#stop-or-close).

## An agent seems stuck. Should I send again?

Check first, because the first request may still be running and you could pay twice. Open the session and look for a question or permission request. [Steps for an unclear result](/docs/troubleshooting/#did-my-task-start).

## Can other apps control my Claude session?

Only if you turn on sharing. It starts off. Once it’s on, an app can ask questions or send work to that session, and it gets each reply without asking you again. Any app running under your account can do this with Local sharing, so use it only if you trust them all. [What an app can do](/docs/terminals/#let-an-app-ask-claude).

## How do I remove everything?

1. Turn off any rules in **Settings → Auto-connect rules** and stop sharing in **Settings → App access**. Auto-connect rules live in other CLIs’ instruction files, so removing the plugin doesn’t remove them.
2. Close your sessions and save any reports, transcripts or [boards](/docs/files/#back-up-a-board) you want to keep.
3. Uninstall ShipGang in `/plugin`, then restart Claude Code.
4. To delete its data, remove `~/.shipgang`, `~/.shipgang-panel`, `~/.shipgang-v1`, `~/.shipgang-live` and `~/.shipgang-peers`. If you set `SHIPGANG_HOME`, delete that folder’s ShipGang data too. This can’t be undone.

Your agents, their logins and their own files stay in place.

## Does the GPL affect my project?

No. Using ShipGang doesn’t change the licence of your code. If you share a modified ShipGang, you must also share its source under GPL-3.0.
