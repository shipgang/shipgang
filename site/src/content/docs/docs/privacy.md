---
title: "What leaves your machine"
description: "Trace a task from the pane to a CLI, a model provider or another session, and check what stays on disk."
---

Check who receives your task before you send private work. Claude and the agent’s provider may see prompts, replies, file contents and command output. Your provider and account determine what they retain.

## Does ShipGang upload anything on its own?

The plugin starts local agent processes and keeps [transcripts on disk](/docs/files/). We found no analytics endpoint or automatic project or transcript uploads to a ShipGang service in the plugin code. We didn’t monitor network traffic from Claude Code, agents, dependencies or other plugins.

Codex and Pi can download packages with `npx`. A [WebSocket profile](/docs/configuration/) sends session data to the server you choose, which may be remote.

Opening **Sessions** can scan local conversations. Discovery can read names, IDs, process metadata and the Antigravity profile folder. It can query the Codex control socket for session status, run Muse or Orca discovery commands and open Orca’s identity database read-only. A scan sends no invitation.

## What the board shows of a session

For the [board](/docs/web/), ShipGang notes what each Claude Code session on this machine works on:

- your last request and when you sent it;
- its last four tool calls in this turn, by tool and file, by the description Claude gave the call, or by what it searched for or opened. A command without a description shows its first line, and a question to you its first question;
- its last answer;
- what it waits for, as Claude Code names it, such as a permission or a question.

It keeps the first 200 characters of each text and masks text that looks like credentials, but it can miss secrets. It doesn’t note what a call read, wrote or returned, and it doesn’t read Claude Code’s transcripts.

The notes stay in [a private file](/docs/files/#shipgang-home) while the session is open. The board on this machine shows them. ShipGang doesn’t send them to a relay, another machine, an app or a contact.

## Who receives the task?

- **Send as written** gives the agent your text and the project path. ShipGang doesn’t attach the main chat history. The agent can use its own history, instructions and [accessible files](/docs/access/). Claude can still read activity and reply excerpts through `agent_list`.
- **Claude adds context** sends your request to the main chat. Claude prepares the brief for the agent. Tool results can bring back answers, questions, activity and transcript paths.
- **Board workers** receive the reviewed prompt. A reused worker can retain earlier tasks. Claude can read board data through [team tools](/docs/mcp-tools/).
- **Planning** can send your goal and available candidates to Claude. Setup help can send rule status and discovery counts.

## Which account does an agent use?

Agents use their CLI configuration and [selected environment variables](/docs/configuration/#what-a-local-agent-inherits). These can include provider credentials. A custom profile can use another server or account.

Without a sandbox, an agent can read files your OS user can read, including configuration outside the project. Check the provider’s terms before sending private work.

## What if sharing is on?

A [terminal invitation](/docs/terminals/) contains a connection ticket. A manual invitation includes a helper path. The recipient may pass the invitation and later messages to its model. Keep clipboard contents private.

[Apps you allow](/docs/apps/) get replies directly. A reply can quote project files or information from your chat. ShipGang masks text that looks like credentials in app replies and shared notes, but it can miss secrets.

## Your machines

**The relay host can read messages, answers and shared notes.** [Encryption](/docs/machines/#what-is-encrypted) protects the connection. Network observers can still see which machines communicate, when and how much.

The host listens for the other machines on its private addresses until you choose [**Stop hosting**](/docs/machines/#pause-hosting-or-leave), also when Claude Code is closed.

Other joined machines can see the machine name, shared session names, project names and addresses. They may see how recently you typed. The relay keeps a question’s text until the question ends. The relay can keep the answer for five minutes after the recipient reads it. Keep [relay files and backups](/docs/files/#outside-shipgang-home) private.

**Before using `/shipgang add`**, check the ssh destinations. ShipGang uses your login and runs a shell script on each machine. It checks the relay address with `curl` when available and writes the [join file](/docs/relay/#many-machines). This can replace an unused file or undo a previous **Leave**. The key travels through ssh on standard input.

If Claude Code is present without ShipGang, the script runs `claude plugin marketplace add shipgang/shipgang` and `claude plugin install shipgang@shipgang` there. It doesn’t update an existing install. Fetching the file with `/shipgang join studio` writes it locally without installing anything on the host.

## Finding machines nearby

From the first time you open the [board](/docs/web/), ShipGang listens for nearby machines while a Claude Code session is open. A machine on its own or hosting a group announces itself about every five seconds. A machine that joins another host says so for about 20 seconds, then only listens.

Turn off **See machines nearby and be seen by them** on the board to stop sending and listening for announcements.

The announcement is signed and holds:

- the [name you chose](/docs/machines/#rename-this-machine), saved [on disk](/docs/files/#outside-shipgang-home), or the machine’s short host name by default;
- its public key, which other machines use to check the announcement and to invite it;
- when it hosts, the port other machines connect to, the pin of its certificate, and whether any other machine is in its group;
- its LAN and Tailscale addresses, up to eight;
- the time it was signed;
- when it has invited machines, their public keys.

It holds nothing about your sessions, projects or files. While an invitation is open, the two machines also send each other signed packets directly, with the pin and the random numbers the code on both screens is made from.

It goes to the local network by UDP multicast on port 47621, one hop only, through Wi-Fi and Ethernet connections with a private address, not through VPN, Docker or virtual machine networks. When Tailscale runs, it also goes to each online machine on your tailnet except iOS and Android devices. ShipGang runs `tailscale status` once a minute to list them.

Anyone on that network can read the name, key and addresses. ShipGang listens on UDP port 47621 and takes announcements only from private LAN and Tailscale addresses.

[Report unexpected sharing privately](/docs/contributing/#report-a-security-issue).
