# ShipGang

ShipGang is a Claude Code plugin that runs other coding agents in the same terminal. Ask Codex to investigate a failing test while you work with Claude. Follow the transcript, answer questions and send follow-ups in the `/shipgang` pane, or ask Claude to delegate from chat.

![Claude Code with the ShipGang pane: the request “Avengers or Dune: which should we watch? See what X, Reddit, Threads and YouTube say.”, Claude’s answer, Dune: Part Three, with a line from each site, and four finished sessions run by agy, Muse, Codex and Grok.](assets/readme-hero.webp)

ShipGang is free. Agents use your configured accounts and [can incur charges](https://shipgang.dev/docs/costs/).

> [!WARNING]
> **Antigravity, Muse Code and Codex start with full access.** They can write outside the project, run commands and use the network without asking. [Check what each agent can touch](https://shipgang.dev/docs/access/).

## Install

You need Claude Code 2.1.354 or newer in a terminal, Git, Node.js 22.18 or newer (22.19 for Pi) and, to delegate, [one configured agent](https://shipgang.dev/docs/agents/).

Run these lines one at a time in Claude Code. Choose **Install for you** when prompted.

```text
/plugin marketplace add shipgang/shipgang
/plugin install shipgang@shipgang
```

Then [send your first task](https://shipgang.dev/docs/first-task/). [Install and update](https://shipgang.dev/docs/install/) has the details. You can also [ask Claude from your own app](https://shipgang.dev/docs/sdk/) or [connect your own machines](https://shipgang.dev/docs/machines/).

Run `/shipgang web` to see [local sessions and recent messages](https://shipgang.dev/docs/web/) in your browser.

## What you review

You see the requests an agent sends, though an agent can also act without asking. When Claude delegates, Claude can answer them too: [control what Claude can do](https://shipgang.dev/docs/mcp-tools/#control-what-claude-can-do).

![Sample request: OpenCode asks to run npm test -- card-form. Reject it, or allow it once.](assets/readme-permission.webp)

## Limits

[ShipGang 0.9.0](CHANGELOG.md) is early. Boards need macOS or Linux. Agents in the same folder can overwrite each other’s work, so give each writer its own worktree. [Known limits](https://shipgang.dev/docs/limits/) lists the rest.

[Documentation](https://shipgang.dev/docs/) · [Privacy](https://shipgang.dev/docs/privacy/)

## Contribute

ShipGang is licensed under [GPL-3.0-only](LICENSE), except `sdk/` and `src/relay/`: the `@shipgang/sdk` package, and the relay it ships as `shipgang-relay`, are [Apache-2.0](sdk/LICENSE). See [Contributing](CONTRIBUTING.md) to run the checks or suggest a change. Report [security issues](SECURITY.md) privately to [security@shipgang.dev](mailto:security@shipgang.dev).
