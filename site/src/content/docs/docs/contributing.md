---
title: "Report a problem"
description: "Report a bug, a documentation error or a security issue, or ask for a new agent, without sharing private work."
head:
  - tag: title
    content: "Report a bug or suggest an agent | ShipGang"
---

Open a [GitHub issue](https://github.com/shipgang/shipgang/issues) for a bug, a documentation error or a new agent. To change the code, see [Contributing](https://github.com/shipgang/shipgang/blob/main/CONTRIBUTING.md).

## Report a security issue

Email [security@shipgang.dev](mailto:security@shipgang.dev) privately. Include the affected version, the impact and steps to reproduce with sample data. Don’t post details in a public issue.

## Report a bug

Start with a small example someone else can run without your account or private repository.

1. Note the operating system, terminal, Claude Code, Node.js, ShipGang and agent versions. Say whether the pane was docked beside chat or above the prompt.
2. List the exact controls you used, the access mode, what you expected and the last message you saw. For connection problems, include the status from **Settings → Diagnostics** and whether **CLIs** found the executable.
3. Separate what you observed from what you inferred. For example, “The pane showed Queued and I saw no reply” is more useful than “The recipient never got it.” Don’t repeat a paid or uncertain send for a report.
4. Replace real projects with sample data such as `/work/checkout`. Remove names, session IDs, account details, private paths and unrelated messages. Never include credentials, pairing codes, join lines, invitation text or whole transcripts. Check screenshots and [log excerpts](/docs/files/) yourself, because redaction can miss secrets.

## Suggest a correction or an agent

For a documentation fix, include the page, the sentence and what your version shows instead. For a new agent, name the CLI and version, and link its public Agent Client Protocol documentation if there is one. Describe the task you’d give it and the access it would need.
