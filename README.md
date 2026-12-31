# ShipGang

ShipGang is a Claude Code plugin that runs other coding agents in the same terminal. Ask Codex to investigate a failing test while you work with Claude. Follow the transcript, answer questions and send follow-ups in the `/shipgang` pane, or ask Claude to delegate from chat.

![Claude Code with the ShipGang pane: the request “Avengers or Dune: which should we watch? See what X, Reddit, Threads and YouTube say.”, Claude’s answer, Dune: Part Three, with a line from each site, and four finished sessions run by agy, Muse, Codex and Grok.](assets/readme-hero.webp)

ShipGang is free. Agents use your configured accounts and [can incur charges](https://shipgang.dev/docs/costs/).

> [!WARNING]
> **Antigravity, Muse Code and Codex start with full access.** They can write outside the project, run commands and use the network without asking. Use a trusted account and a project you can restore.

## Install

You’ll need Claude Code 2.1.354 or newer in a terminal, Node.js 22.18 or newer (22.19 for Pi) and [one configured agent](https://shipgang.dev/docs/agents/).

In Claude Code, run:

```text
/plugin marketplace add shipgang/shipgang
/plugin install shipgang@shipgang
```

Restart Claude Code. In `/mcp`, check that `plugin:shipgang:shipgang` is connected. [Installation help](https://shipgang.dev/docs/install/)

ShipGang also lets Claude sessions on your own machines message each other: choose **Host here** in the **Machines** tab on one, and paste the line it gives on the others. [Your machines](https://shipgang.dev/docs/machines/)

## Try a read-only task

Use a project with a `README.md` and a Codex login or gateway. You’ll need `npx`, which may download the Codex adapter.

1. Enter `/shipgang`. Choose **Sessions → New agent → codex**.
2. In **Task**, enter: “Read README.md. Quote the line that says how to run tests, or tell me if it’s missing. Don’t run commands or edit files.”
3. Keep **Send as written** selected and click **Review before sending**. Check **Project** and set **Permission** to `read-only` (in a compact pane, choose **Access** first). **Don’t send unless `● read-only` is marked under Permission** (**Access · read-only** in a compact pane). Click **Send to codex** (**Send task** in a compact pane).
4. Compare the reply in **Chat** with the README. Choose **Details → Close session… → Close session** when you’re done.

[First task walkthrough and compact controls](https://shipgang.dev/docs/first-task/)

## Default access

These are the built-in launch settings. Saved defaults and custom profiles can change them.

| Agent | What it can do by default | Asks first? |
| --- | --- | --- |
| Grok Build | Write in the project, run commands and use the network (`workspace` sandbox) | Grok checks and may ask |
| Antigravity (`agy`) | Full access, no sandbox | No |
| Muse Code | Full access, no sandbox | No |
| Codex | Full access, no sandbox | No |
| Pi | Edit files and run commands without a ShipGang sandbox | Can act without asking |
| OpenCode | Follows your OpenCode policy, without a ShipGang sandbox | Depends on your settings |

You can review requests an agent sends, not every action it takes. When Claude delegates, Claude can also answer supported requests. [Compare access modes](https://shipgang.dev/docs/access/) and [control what Claude can delegate](https://shipgang.dev/docs/mcp-tools/#control-what-claude-can-do).

![Sample request: OpenCode asks to run npm test -- card-form. Reject it, or allow it once.](assets/readme-permission.webp)

## Limits

[ShipGang 0.6.5](CHANGELOG.md) is early. Most agent testing has been on macOS. Boards require macOS or Linux. Native Windows drive paths don’t work for managed launches. WSL is unverified.

Agents in the same folder can overwrite each other’s work. Give each writer a separate worktree and check the actual diff. Session history isn’t a backup or a way to resume a closed session.

[Documentation](https://shipgang.dev/docs/) · [Known limits](https://shipgang.dev/docs/limits/) · [Privacy](https://shipgang.dev/docs/privacy/)

## Contribute

ShipGang is licensed under [GPL-3.0-only](LICENSE). See [Contributing](CONTRIBUTING.md) to run the checks or suggest a change. Report [security issues](SECURITY.md) privately to [security@shipgang.dev](mailto:security@shipgang.dev).
