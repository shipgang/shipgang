---
title: "Board and workers"
description: "Create dependent tasks, run a dedicated worker, and review evidence before unlocking the next task."
sidebar:
  order: 7
---

Use **Board** when a result needs your sign-off before another task can begin. ShipGang stores the board locally. You can try it without starting an agent.

## Try a dependency

1. In `/shipgang`, open **Board**. Check the workspace, enter a name such as `retry-fix` and click **Create board**. Use **Open board** for an existing name.
2. Choose **+ Task**. Give it a title like “Reproduce the timeout”, a **Brief** and **Criteria** such as “Include the failing test and exact error”. Click **Create task**.
3. Create “Fix the timeout”. In **Wait for**, enter the first task’s number, for example `1`. Open the second task and choose **Watch ready once** for an Inbox notice.
4. If you did the work elsewhere, open the first task and choose **Add evidence → Submit evidence**. Compare the result with the criteria. Choose **Reject** to request changes or **Accept → Accept result** to sign off.

The second task becomes ready when all prerequisites are accepted. Submitting evidence or closing a worker doesn’t count. Outside an authorized batch, acceptance doesn’t start work.

## Give a task to a worker

1. In the session that opened the board for writing, choose **Workers** and pick an agent. Check the workspace and [access](/docs/access/). Leave **Team tools** off for a plain run.
2. Choose **Start worker**. Startup may use your account and network, but it doesn’t send the task. Wait for **Idle**.
3. Open a ready task with a brief and click **Assign** beside that worker. The **Owner** field alone is just a label.
4. Choose **Review run…** or **Review plain run…**. Read the exact prompt. The worker can use earlier tasks from that session. **Run once** starts one potentially paid turn with a 30-minute deadline.
5. Return to the task for questions, permissions and evidence. Inspect the actual changes before accepting.

**Team tools** can add worker mail, file claims and proposals. Pi supports plain runs only. File claims don’t prevent two workers from overwriting each other. [Separate their edits](/docs/limits/#boundaries-you-still-control) or run them one at a time.

## Authorize a short queue

**Batch…** lets you pick one to three tasks in order. Choose **Review batch…** and check every prompt. Granting the batch starts the first task immediately. The whole batch has 30 minutes from preview, not 30 minutes per task.

**Accepting a result can start the next paid turn.** Use **Pause batch** first to hold future turns. **Stop batch** also requests cancellation of the current one. Neither reverses changes.

## Leave or recover

Stop active runs, close workers in **Workers**, then choose **Leave board…**. Tasks and mail stay on disk until you [delete the board](/docs/files/#delete-a-board).

Only one server can write. If the owner has exited, reopen the board and review the takeover prompt. [Back up offline](/docs/files/#back-up-a-board) before upgrading an older board.

For an unknown run, check the worker, transcript and side effects before using **Resolve unknown run…**. Closing a worker alone doesn’t prove all work stopped.

### The project folder changed

Moving the project, cloning it again or remounting a drive can change the folder a board points to, even if the path looks the same.

1. Leave the board in other sessions. Open Claude Code in the project you want to use.
2. In **Board**, enter the existing name and choose **Open board**. If the workspace changed, choose **Review new folder…**.
3. Compare **Previous** and **Current**. Choose **Cancel** if you’re unsure. **Back up & attach** saves and checks a [private copy](/docs/files/#back-up-a-board) before changing the board. If the backup fails, the board stays unchanged.
4. Choose **Open board** again and review the takeover prompt. Tasks and mail stay with the board. Check file claims again before editing.

### Board creation stopped partway through

If you see `INCOMPLETE` after an interrupted first setup, choose **Create board** again with the same name. If the board held work before, stop and check your backup instead.
