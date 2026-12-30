# Changelog

## [0.6.4] - 2026-12-30

`shipgang-contacts` is now 0.2.0 and needs a fresh start: update the plugin on every machine, delete `~/.shipgang-contacts` on the relay machine, start the relay and join the machines again.

### Added

- Many machines join one relay with one copied file, with no code for each. See “Many machines” in the docs.
- The Claude sessions on your joined machines keep shared notes for each other: what one saves, another finds when it needs it.
- Type `@@` in the prompt to see only sessions, without files.

### Changed

- A message between machines arrives at once, no longer up to 4 seconds later.
- A message for one terminal waits up to a day when its machine is asleep or off the network, instead of ending after about 40 seconds.
- The relay drops the text of a message once it is shown or has ended, instead of keeping it for a week.
- The relay lists thousands of sessions in milliseconds; with 10,000 it used to take over a second.

### Fixed

- Several terminals opened at once on a slow machine no longer get “Registry busy”.
- An app’s project search no longer fails or misses files it may read when there are very many hits, and it says when it did not search everything.
- Slash commands past the 64th of a session work.
- A machine with more than 512 Orca panes no longer shows its sessions twice.
- Local apps are no longer refused too early when their requests have different time limits.

### Security

- The contacts relay speaks TLS only, and every machine checks the relay’s key before it sends anything. Messages, notes and keys no longer cross a LAN as plain text, and another machine at the relay’s address gets nothing. The relay machine needs `openssl` once, and every machine needs `curl`.

## [0.6.3] - 2026-12-30

### Added

- Claude sessions on your own machines can message each other with the new `shipgang-contacts` plugin, which you install on its own. A small relay on your LAN or tailnet carries the messages, and you pick a session by typing `@` and its name.
- `/contacts` opens the Machines page, where a machine joins the relay, takes another name or leaves.
- For app builders: each question’s result now says whether the question reached a Claude turn (`entered`).

### Changed

- Replies to apps go straight to the app. Sharing a session or pairing an app is the approval, so there is no **Send reply** question and no Auto reply setting. If you had **This & future sessions** on, turn it on again after this update.
- A reply that contains text that looks like a secret is sent with that text masked instead of being refused. A question that contains one is no longer refused.
- Apps no longer have to wait 10 seconds between questions or stay under six a minute. A session still takes one at a time.
- The standalone transcript viewer catches up with a long log almost at once and keeps up with a busy agent. A 1 MiB log used to take about four seconds.
- ShipGang no longer keeps finished tool output in memory until the next task.
- Repeating a board change with the same `requestId` after a takeover returns the stored result instead of a stale error.
- When an agent’s answer links to X, Reddit, YouTube or a similar site, the result reminds Claude to read the transcript or ask that agent instead of opening a page that usually blocks it.
- A new session appears at the top of the Sessions list at once, and a session keeps its place when its turn ends.
- The pane is simpler. Each session is one line with its task, agent and state; a waiting row says **Answer** or **Permission** in place of its state. The Sessions footer is **New agent**, **Find terminal** and **Wider pane**. **All sessions** appears only when the rows don't fit, and now lists closed sessions with their transcript path.
- Return sends what you typed in a session's message box or a question's Reply. In New agent it opens the review step. Shift+Enter adds a line where the terminal supports it.
- The message box shows **Send to** the agent and **Via Claude** once you type. New agent sends your task as written by default; **Claude adds context** is still a choice. **Review before sending** shows the folder, access and cost before anything is sent. Opening an agent without a task to pick a model is under **Advanced**.
- Details shows only what the session screen doesn’t; **Copy path to full log** gives the transcript path.
- A question puts each choice on its own line. When a question takes one answer, clicking a choice fills the Reply. A long question says **Read more**.
- The permission screen names the agent and always shows its sandbox and folder; a pane too small for them only offers **Reject**. **Reject** no longer looks preselected. The Board’s permission review also shows the sandbox and folder.
- The Board has three tabs: Tasks, Inbox and Workers. File claims and a task's history open from the task. Alerts open from Inbox when they differ from the default. Plan roles opens from the Board. **Message Claude** is now **Post to Claude’s inbox**. **Review**, **Batch…** and the filters appear only when they apply.
- A failed or lost session sorts near the top of Sessions. A Claude background task opens a screen that stops it through `/tasks`. A Board worker opens its task.

### Removed

- Map and the `/shipgang map` command. Sessions shows the same states, and `/tasks` stops Claude background tasks.
- **Draft** in the message box and **Edit in main chat** in New agent. **Via Claude** still hands the task to Claude for the open session.
- **Context & log**, **Quick launch**, History (closed sessions are in **All sessions**) and the filter buttons in **All sessions**; search still finds by name, CLI, project or ID.
- **Build manually** and the template author links in Plan roles. Each template can still add and remove roles.
- The Owner and Priority fields on Board tasks. Existing values are kept and still read.

### Fixed

- Typing `/shipgang` and pressing Enter right after launch opens the pane. It could run a ShipGang skill instead. The three skills no longer show in the `/` menu; Claude still uses them.
- A pane opened while ShipGang is still starting says Starting… instead of ShipGang unavailable.
- Enter presses the ShipGang button you moved to with the arrow keys or Tab. It used to do nothing outside a text field.
- A shortened session ID that also matches a closed session is refused. It could reach another open session with a similar ID. Full IDs were always safe.
- Opening an agent from Live sessions no longer discards a task you are typing in New agent.
- Starting an agent no longer shows Session closed or replaced when an older refresh lands late.
- A Plan roles specialist the server refused to start, for example for a missing folder, now reads Not started instead of Outcome unknown.
- An unanswered Ask once or an expired copied invitation no longer hides Pair by copy and Copy invite for every CLI. Only that session stays marked for checking.
- After you attach a board to a new project folder and take it over, receipt lookup finds what was saved under the new owner.
- ShipGang masks more credentials in transcripts and replies, including Basic authentication, cookies, curl passwords, Slack webhooks and GitLab, Hugging Face and Stripe tokens.

## [0.6.2] - 2026-12-29

### Added

- An app can wait up to 30 minutes for a reply instead of five, and read a session’s limits before it asks.

### Changed

- While Claude answers an app’s question, ShipGang blocks every tool except reading and searching the project, in any permission mode. Files outside the project, common secret files and files your own Read rules deny are blocked too. Messages marked as work aren’t affected.
- If Claude is already working when a question arrives, the app is told at once that it’s busy.
- If you send Claude a message during an answer turn, that turn stops so Claude can work for you, and the app is told it’s busy.
- If a turn ends without a reply, the app is told at once instead of waiting for the time limit.
- A message whose question has already closed is dropped instead of starting a turn later.
- Messages and replies can be up to 8,000 characters, up from 4,000 and 2,000.
- App messages arrive in a clearly marked block, so their text can’t pass for ShipGang’s own instructions.

### Fixed

- A reply too long for the review dialog was dropped without asking. It is now printed in the chat first.
- Text from an agent’s question or error could look like a ShipGang status line.

## [0.6.1] - 2026-12-25

### Changed

- A local app you share a session with can mark a message as work. Claude may then change the current project, including its configuration, within the session’s permission mode. Claude’s own permission settings and hooks are excluded. If you turned on Local for future sessions, this applies there too.
- Without that mark, a message stays answer-only. Claude may now read the project’s files to answer.
- A message from an app appears directly in the chat, labelled as not typed in the terminal, instead of through a separate read step.

## [0.6.0] - 2026-12-23

First public release of ShipGang.

### Added

- A Claude Code terminal pane (`/shipgang`) to launch agents, follow their transcripts, answer questions and review permission requests.
- Built-in profiles for Grok Build, Antigravity, Muse Code, Codex, Pi and OpenCode, with CLI diagnostics and per-agent launch defaults.
- MCP tools for Claude to delegate tasks, check progress and send follow-ups.
- Role planning and local task boards with dependencies, dedicated workers, evidence review and batches of up to three tasks.
- Terminal discovery, invitations and optional local app sharing.
