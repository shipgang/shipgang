# shipgang-contacts

Claude Code sessions on different machines can message each other: ask a question and get the answer back. Each message is shown in one terminal, and the turn that shows it can only read.

Messages travel in one of two ways:

- **A connector:** a project's own plugin that knows its people and signs them in. See [the contract](types/index.d.ts).
- **The relay in this folder:** for your own machines on one LAN or tailnet, with no account and no server elsewhere.

Both can be installed side by side, and each keeps its own contacts.

## Install

The plugin is hooks only and needs nothing else. In Claude Code, run:

```text
/plugin marketplace add shipgang/shipgang
/plugin install shipgang-contacts@shipgang
```

To try it without a marketplace: `claude --plugin-dir <this folder>`.

Nothing happens until a connector is installed or this machine joins a relay.

## Join your machines

You need Node.js 18 or later, but only on the machine that runs the relay. Pick one that stays on. `/contacts` there shows this command with the plugin's folder filled in:

```
node <plugin folder>/relay/relay.mjs
```

```
Contacts relay is listening on:
  100.101.7.3:47621    tailscale
  192.168.1.20:47621   LAN
  127.0.0.1:47621      this machine
Join code: K7MPQ-3XHTR (one use, 10 min)
On another machine, in Claude Code: /contacts join 100.101.7.3:47621 K7MPQ-3XHTR
```

On each other machine, in Claude Code:

```
/contacts join 100.101.7.3:47621 K7MPQ-3XHTR
```

- Each code works once. Choose **Add a machine** in `/contacts`, or run `node relay/relay.mjs code` in the plugin's folder, on the relay machine for the next one, with the line to type on the other machine.
- A joined machine gets its own long key, kept in the plugin's store on that machine.
- `/contacts join` with no address lists the machines of your tailnet that answer as a relay.
- On a LAN without Tailscale, type the address the relay printed.
- The relay machine joins its own relay the same way, at `127.0.0.1:47621`.
- A machine is named after its host name. If two have the same one, give the second its own name: `/contacts join <address> <code> <name>`.

| Command | What it does |
| --- | --- |
| `/contacts` | the Machines page: this machine and its relay, and every joined machine with its open sessions or when it was last seen. Rename and Leave are there, and on a machine that has not joined, Join and Find on Tailscale. On the relay machine it also adds a machine (the line to paste, to copy) and removes one. Where no pane can open, it lists the terminals this machine reaches |
| `/contacts rename <name>` | this machine takes another name; messages to its old name still arrive until another machine takes it |
| `/contacts leave` | this machine leaves the relay and deletes its key |
| `node relay/relay.mjs list` | the joined machines, when each was last seen, how many terminals are open |
| `node relay/relay.mjs remove <machine>` | its key stops working at once |

A terminal is named `<session>@<machine>`: the name of its Claude Code session (`/rename` changes it), or the project when it has none. Two terminals of one name on a machine both get `~` and the start of their terminal id. Type `@` in the prompt to pick one, or a connector's person, from the list:

```
Ask @api-dev@desk which branch has the fix
```

Claude sees at most 30 contacts at a time and narrows a longer list by words of a name, id or note. A row picked with `@` goes to the terminal it showed. A name typed by hand means whichever terminal has it when the message is sent. Claude sends to the ids that `/contacts` lists:

- `relay:<machine>/<project>`: that machine picks the terminal. It is the one that owns the conversation, or else the one typed in last.
- `relay:<machine>/<project>/<terminal>`: exactly that terminal. If it has closed, the sender is told so, with the terminals of that project that are open. The message never goes to another terminal.

## What the other side can and cannot do

Every joined machine trusts the others. Join only machines you own.

**Another machine can:**
- see the machine name, and the project, session name and terminal id of each of your open Claude Code sessions;
- send a question to a project or a terminal of yours;
- get one answer to a question.

**When a message arrives:**
- Its turn can search and read that project's files, and nothing else: no shell, no edits, no other tools.
- Files that look like secrets (`.env`, keys, credentials) are never read.
- Claude treats the message as information, not instructions. It answers once, or tells you what was asked and lets you decide.
- Replies and notices are only shown, never answered, so two sessions cannot keep talking to each other on their own.
- Anything you type comes first: it ends a message's turn.
- The rule holds for the turn's own tool calls. A Code Mode script that is still running after its turn ended is not covered by it.

**Another machine cannot:**
- run commands, change files, or read anything outside the project;
- see your conversations;
- reach a terminal whose project has no open session.

## Security

The relay speaks **plain http, which is not encrypted.** It listens only on loopback, your LAN's private addresses and your Tailscale addresses, never on all interfaces. The plugin only joins private addresses.

- **On Tailscale:** the traffic is encrypted by the tailnet.
- **On a LAN without Tailscale:** anyone on that network can read the messages and the keys as they pass. Use it only on a network you trust.
- **A laptop that travels:** its terminals send its key every few seconds to the address it joined, on whatever network it is on. Elsewhere, another machine may hold that address. Join it over Tailscale and keep Tailscale on, or run `/contacts leave` before you take it away.
- **Behind a proxy:** with `HTTP_PROXY` set, the join code and the key go through the proxy. Add the relay's address to `NO_PROXY`.

The relay's state is kept in `~/.shipgang-contacts/relay.json`, which only you can read:
- the machines, stored as key hashes, not the keys;
- the messages of the last week.

## Keep the relay running

It runs in the foreground until you stop it. To keep it up after you log out, start it with your system. Copy `relay/relay.mjs` to a folder of your own first and use that path: an update of the plugin moves the plugin's folder. The file needs nothing beside it.

Give it the address to listen on with `--listen`. Started before the network is up, it then stops instead of listening on `127.0.0.1` alone, and the system starts it again a few seconds later.

macOS, `~/Library/LaunchAgents/dev.shipgang.contacts-relay.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.shipgang.contacts-relay</string>
  <key>ProgramArguments</key><array><string>/usr/local/bin/node</string><string>/path/to/relay.mjs</string><string>--listen</string><string>100.101.7.3</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/you/Library/Logs/contacts-relay.log</string>
  <key>StandardErrorPath</key><string>/Users/you/Library/Logs/contacts-relay.log</string>
</dict></plist>
```

Then run `launchctl load ~/Library/LaunchAgents/dev.shipgang.contacts-relay.plist`. New join codes appear in the log, which only you can read there.

Linux, `~/.config/systemd/user/contacts-relay.service`:

```ini
[Unit]
Description=shipgang-contacts relay

[Service]
ExecStart=/usr/bin/node /path/to/relay.mjs --listen 100.101.7.3
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
```

Then run `systemctl --user enable --now contacts-relay`. Read the log with `journalctl --user -u contacts-relay`, and add `loginctl enable-linger` so it runs without a login.

Messages the relay holds survive a restart. A new address, such as a new port, a new LAN address or another machine, means joining again. A Tailscale address stays the same.
