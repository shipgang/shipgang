---
title: "Plan roles"
description: "Draft a team, launch one role at a time, and make sure a reviewer sees the right worktree."
---

Plan roles run a small team on one goal, such as two fixes and a judge. Open **Board → Plan roles** or enter `/shipgang suggest`; no board is needed. You start each role yourself and pass its results on.

## Compare two fixes

Use a trusted Git project with at least one commit, outside plan mode, with Claude background tasks available.

1. Enter a goal with a testable outcome, such as “Handle an empty input without changing the output for valid inputs.”
2. Choose the **Parallel Trials** template, then **Draft ›** or **Edit team draft ›**. **How to run ›** shows the order.
3. Select **Variant A**, enable it if needed, and edit its brief.
4. Choose **Review Variant A ›**.
5. Choose **Preview run ›**, or the **Review … access ›** button the page offers. Check the task, model, access and project, and confirm broader access only if you agree.
6. Choose **Run #1**. It starts Variant A only and may cost money.
7. Launch **Variant B** the same way, with **Run #2**. Claude results are in `/tasks`, ACP results in **Sessions**.
8. Inspect each diff and run the tests yourself.
9. Paste the findings from both into **Judge**’s brief, then run Judge the same way and decide what to keep.

Each Builder is a Claude background task editing a new Git worktree at the reviewed HEAD, without your uncommitted files. Worktrees remain after the run. For a reviewer to see a Builder’s patch, choose **Use** with that Builder’s worktree under **WORKSPACE**. A worktree isn’t a sandbox.

## Choose a different team

Edit a template’s roles, or write one with **+ Add role**. **CLIs ›** shows which agents are installed. **Ask Claude to plan** sends the goal and candidates to the main chat, which may cost money; review its roles before starting any.

## What a role can do

Claude Inspectors read and search files; Claude Builders also edit files in their worktree. Neither has a shell. Grok and Codex run as restricted specialists, in the `read-only` sandbox and `read-only` mode, and ShipGang declines their permission requests. Only unmodified built-in profiles qualify, and [saved access](/docs/access/) doesn’t apply.

## Find the running work

**Sessions** lists Claude background tasks, managed agents and workers; open a background task and choose **Stop or view in /tasks** to manage it. If a launch is uncertain, check **Sessions** and `/tasks` before launching again.
