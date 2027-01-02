# Changelog

## [Unreleased]

## [0.9.0] - 2027-01-02

**Updating from 0.8:** In Claude Code, choose `/plugin` → **Installed → ShipGang → Update now**. Then quit each open session and run `claude --resume`: a session shows its work on the board, and uses less memory, only once it has restarted. If you use the board in Orca, update the plugin there too: this version fixes a security problem in it.

### Added

- **See what a session works on.** Point at a session on the board for what you last asked it, the tool it runs now and the last few before it, and the start of its last answer. [It stays on this machine](https://shipgang.dev/docs/privacy/#what-the-board-shows-of-a-session).
- **See what a session waits for.** The board says what a session wants to run, or its question, next to **Answer**.
- **Find a session by name.** From 15 sessions on, the board has a field for it. Press `/` to go there.
- A switch on the board for its light or dark look.

### Changed

- **The board has a new look.** Each project is a card with one row per session. A row says what the session runs, what it waits for or how its last answer began. Coloured lines show who talks with whom, and the lead of a project stands out in blue. [What the board shows](https://shipgang.dev/docs/web/#what-the-board-shows).
- Everyone who waits for you is in one yellow bar at the top, the longest wait first. It stays in view as you scroll.
- Cut a session’s links from its card too. On a touch screen, or when the board can’t open the terminal, a press on a session opens its card.
- **Add a machine with an invite** is now **Add a machine**. A machine on your own Tailscale account shows **Join** instead of **Connect**, and one that must invite this machine says which button to press there.
- The line **Shares** counts only the Claude Code sessions that are open. Its rows no longer open a card: the session’s own row does.
- The ring to introduce a session shows when you point at the session, and always on a touch screen. **Introduce** says first that it starts a turn in both sessions and can’t be taken back.
- In a narrow panel, the board draws the lines too. This machine’s controls are in **Add a machine and more**, below its sessions.
- **The host keeps your machines connected after you close Claude Code there.** It used to stop with the last session. Choose **Stop hosting** to end it. After a restart, it starts again with your next session.
- **Sharing with apps takes far less memory.** Your sessions now share one background process instead of running one each: about 30 MB for 50 shared sessions, where 0.8 took 930 MB. It starts when a session needs it and ends a few minutes after the last one.

### Fixed

- **Security:** a session name from another machine can no longer run code in the board inside Orca. In 0.8.0 and 0.8.1, a machine you had connected could do that with a crafted name. The board in your browser was not affected.
- When several apps ask to pair, the next one stays where it is after you press **Allow**, so a second press can’t answer another app.
- A session whose sharing crashed listens again under the same name. It used to stop sharing.
- A Mac uses its local name instead of the first part of an IP address, such as “192”. Names you chose stay the same.
- ShipGang keeps running on a system that blocks `ps`.
- When the board’s server has stopped, an open page turns grey and says how to open the board again. It used to say that a session’s terminal could not be opened.
- Sessions that show no work or messages until they restart are named in one line above all others, with what to do.
- While the board opens, it says that it looks for your sessions. It used to stay empty.
- A session no longer says “Reply sent” if the question timed out or closed without an answer before the reply arrived.

## [0.8.1] - 2027-01-02

**Updating from 0.8.0:** In Claude Code, choose `/plugin` → **Installed → ShipGang → Update now**, then enter `/reload-plugins` in your other open sessions. If another machine’s invite still doesn’t show, quit one session and run `claude --resume`.

### Changed

- **Tell shared sessions apart.** Under **Shares**, each session shows its project and what it’s doing. Point at one, or move to it with Tab, for its folder and last messages. A session of another machine shows its last messages too.
- **New sessions start shared** is now **Share new sessions automatically**. It stands apart from the sessions and says what it does.
- Session cards on the board say how long a session has been working or idle.

### Fixed

- A session on a Claude Code too old for ShipGang no longer keeps the others from finding machines nearby.
- When no open session can look after your machines, the board says to restart one. It used to say to open Claude Code.
- When macOS keeps ShipGang off the local network, the board no longer says that no machine can be found while Tailscale still works.

## [0.8.0] - 2027-01-02

**Updating from 0.7.0:** Let running agents finish. In Claude Code, choose `/plugin` → **Installed → ShipGang → Update now**, then enter `/reload-plugins` in your other open sessions. Loading the new version stops the old server and its agents. Update every machine you connect: a machine on 0.7.0 can’t read the new one-line invite.

### Added

- **The board in your browser.** Enter `/shipgang web` to [see every Claude Code session on this machine](https://shipgang.dev/docs/web/): who’s working, who’s waiting for you and what they said to each other. Press a session in an Orca terminal to go to it.
- **The board in Orca.** Add `https://github.com/shipgang/shipgang` under **Settings → Plugins** in Orca 1.4.260 or newer to [keep the same board in its sidebar](https://shipgang.dev/docs/web/#in-orca).
- Drag from one session to another to introduce them, or to a terminal of another CLI to let the session hand it work. A press on a link’s dot asks before it cuts. The keyboard does the same.
- **Connect your machines with two presses.** Machines on the same network or tailnet find each other once you open the board. Press **Invite** on one, compare the code on both screens and press **Accept** on the other. The card names the sessions you’re about to share. **Refuse** blocks a machine until you unblock it.
- **See machines nearby and be seen by them** turns finding off. [What ShipGang sends on the network](https://shipgang.dev/docs/privacy/#finding-machines-nearby) is listed field by field.
- **Add a machine with an invite** makes one line that works on any network both machines share, for one machine or several. **Ask me before a machine joins** lets nobody in without you.
- Allow an app’s request to pair, rename this machine and choose which sessions other machines see, all from the board.

### Changed

- `/shipgang leave` and **Leave** on the host now end the group for every machine, and each needs a new invitation. Choose **Stop hosting** to pause instead.
- A machine you remove is on its own again and says who removed it. An invite it already used doesn’t let it back in.
- A machine keeps every address of its host and tries the others when one stops answering.


## [0.7.0] - 2027-01-01

**Updating from 0.6.6:** Let running agents finish. In Claude Code, choose `/plugin` → **Installed → ShipGang → Update now**. Enter `/reload-plugins` in your other open sessions. Loading the new version stops the old server and its agents. If you turned on Local for future sessions, it stays on. If an app saved an automatic contact, [look it up again](https://shipgang.dev/docs/sdk/#keep-a-contact).

### Added

- **Ask Claude from your app.** Enter `/shipgang pair` in a session, ask from the app and press **Allow** above the prompt. Or choose **Settings → App access → Any app on this account** to let every app running as you ask without pairing. Apps can ask for work as well as answers. Both can cost money, and replies go straight to the app.
- Give a session a name with `/shipgang pair checkout`. After it closes, the same command in another session of the project takes the name and its paired apps without asking again. A matching title alone never takes the name.
- The [SDK](https://shipgang.dev/docs/sdk/) lets a program ask questions, send notices or answer other programs, on one machine or through a relay. You can also implement version 1 of the protocol in another language.
- **Machines** can connect over ssh. Type `/shipgang add laptop nas` on the host to send its join file to both machines, and to install ShipGang where Claude Code is there without it, or `/shipgang join studio` on a laptop if the host’s ssh name is `studio`. **Without Claude** gives you the command to keep the relay running after you close Claude Code.

### Changed

- New Local sessions use their title or project name instead of a session ID, with a number when needed. **Stop here** and revoking a paired app each take one press. **Stop here** leaves other sessions and the default alone.
- An open session on a machine that hasn’t joined yet checks for a join file about once a minute. The relay updates its address in its own file at startup. After a week of silence it forgets only machines that joined by file, not those that joined by code.
- If just one agent needs an answer or permission, opening **Sessions** with `/shipgang` takes you to the request. It doesn’t answer for you. A listener you invite with `/shipgang live` appears without a refresh.
- Auto-connect no longer needs Python. A backup of an existing instruction file has the same permissions as the original.
- The [first task guide](https://shipgang.dev/docs/first-task/) goes straight from installation to asking in the main chat. You don’t need to restart Claude Code or open the pane.

### Fixed

- **Stop here** stays off after another prompt, even if Claude tries to listen under a saved name.

## [0.6.6] - 2026-12-31

### Added

- **Run with grok**, or any other agent, on a ready task page uses an idle worker of that agent or starts one with its saved access, assigns the task and opens the run review. **Run once** still sends it. The review marks elevated access.

### Changed

- **Start board** replaces **Open board** and **Create board**: it opens the board with that name or creates it. **Create board** appears only after an interrupted setup.
- A session asked by an app searches its project as one asked by another machine does: by several words, best matches first, with the project's files when nothing matches. It used to look for the whole phrase. Both searches now leave out what the project's Git ignores and look through up to 20,000 files.
- Installs and updates are smaller and quicker: Claude Code copies only the plugin, about 3.4 MB instead of 110 MB, and no longer installs the build tools with every version.

### Fixed

- Return presses the button the pane highlights after a page changes. It did nothing on some pages until you moved the focus.
- When ShipGang refuses to start an agent, the pane shows the reason instead of a general message.

## [0.6.5] - 2026-12-31

ShipGang now needs Claude Code 2.1.354 or newer, and it is one plugin: messages between your machines are part of it. If you have the old `shipgang-contacts` plugin, uninstall it in your shell: `claude plugin list` shows its full name, `shipgang-contacts@<marketplace>`, for `claude plugin uninstall`. It no longer loads and stays listed as failed until you do. Connect your machines again: choose **Host here** in the **Machines** tab on one, and paste the line it gives on the others. Their files now live in `~/.shipgang-machines`, and nothing is taken over from the old folder.

### Added

- **Machines** is a tab of the pane. **Host here** makes this machine the one the others connect to, for as long as a Claude Code session is open on it, with no command to run in a shell. **Copy** gives the line to paste on the next machine. A relay started in a shell still works, for a host that stays on without Claude.
- Choose which sessions your other machines see: a checkbox for each open session in the Machines tab. A session that is not shared is not listed on the other machines, gets nothing from them, and has no tools for your machines and no notes. A project’s connector keeps working.
- **New sessions** in the Machines tab sets whether a session starts shared.
- Choose an agent’s access on the review screen of **New agent**, without going back to the form.

### Changed

- `/shipgang machines`, `/shipgang join` and `/shipgang leave` replace `/contacts`. Rename a machine in the Machines tab.
- Fewer presses: a launch default that is not elevated saves in one press, and so does accepting a Team result when no batch runs. App access opens on the requests that wait. **Find terminal** offers Auto-connect beside the invitation and looks for new terminals by itself.
- A machine that joins under a name another machine has gets a free one, such as `laptop-2`.
- A machine that is not connected and has no connector is offered no tools for your machines, and `@` lists no sessions. An open session gets them about 5 seconds after the machine joins, and loses them when it leaves. With a connector, Claude gets them with the first prompt after the connector has someone to message, or with its first message.
- Connector authors: depend on `shipgang` instead of `shipgang-contacts`, use the tool `mcp__shipgang__message_contact`, and import the types from ShipGang’s `types/index.d.ts`. A connector that still depends on `shipgang-contacts` does not load.

### Fixed

- Hidden characters and control codes are taken out of messages and shared notes from another machine or a connector, so Claude reads only what you can see.
- A session that is asked about its project finds code by several words, best matches first. It used to look for the whole phrase, and often answered nothing.
- A machine joined by hand and then removed asked the relay every 4 seconds for good. It now asks once a minute.
- After a new join file, a terminal asks the new relay at once instead of waiting out a long pause.
- A message that found no connection or no TLS at the relay’s address says “Not sent” instead of “Not confirmed”.
- A find in the shared notes shows at most about 20,000 characters and says how many notes it left out.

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
