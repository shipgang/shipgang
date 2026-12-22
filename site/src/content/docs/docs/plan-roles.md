---
title: "Plan roles and Map"
description: "Draft a team, launch one role at a time, and make sure a reviewer sees the right worktree."
sidebar:
  order: 8
---

Open **Sessions → Plan roles** or enter `/shipgang suggest`. You don’t need a board. You start each role yourself and pass the results to the next one.

## Compare two fixes

Use a trusted Git project with at least one commit. Claude background tasks must be available, and Builders can’t run in plan mode.

1. Enter a goal with a testable outcome, such as “Handle an empty input without changing the output for valid inputs.” Choose **Parallel Trials** under the templates. If you see a preview, choose **Edit team draft** or **Draft**.
2. Open **How to run** for the suggested order. Select **Variant A**, enable it if needed and edit the brief. Choose **Review**. Check the task, model, access and project on every page, including **Preview run** or **Review access** if offered. Confirm broader access or worktree edits only if you agree.
3. **Run #1** starts that role only and may cost money. Review and launch **Variant B** separately. Find Claude results in `/tasks` and ACP results in **Sessions**.
4. Inspect each diff and run the tests yourself. Paste the relevant findings from both attempts into **Judge**’s brief. Review and run Judge, then decide which changes to keep.

Both Builders use Claude background tasks. Each edits a new Git worktree at the reviewed HEAD. Uncommitted files aren’t included. Builders have file tools but no shell. The worktrees remain after the runs.

**Reviewing a patch?** Select that Builder’s worktree under **Workspace** on the next role for the same goal. Otherwise the reviewer sees the original project. A worktree isn’t a sandbox.

## Choose a different team

Choose **Build manually → Add role** to write the briefs yourself. For a paid draft, **Ask Claude to plan** sends the goal and candidate information to your main chat. Review the proposed roles before starting any of them.

Claude Inspectors get read and search tools. Only unmodified Grok and Codex profiles qualify as restricted ACP specialists. They decline permission requests rather than switching to full access. [Ordinary launches](/docs/access/) have different defaults.

## Find the running work

- `/shipgang map` shows Claude background tasks, managed agents and workers on the selected board. Open a member for details. If a launch is uncertain, check Map, **Sessions** and `/tasks` before risking a duplicate.
