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

The machine that runs the relay needs Node.js 18 or later and `openssl`, which the relay uses once to make its certificate. Every machine needs a `curl` that supports `--pinnedpubkey`; with one that does not, `/contacts` says so and nothing is sent. Pick a relay machine that stays on. `/contacts` there shows this command with the plugin's folder filled in:

```
node <plugin folder>/relay/relay.mjs
```

```
Contacts relay is listening on:
  100.101.7.3:47621    tailscale
  192.168.1.20:47621   LAN
  127.0.0.1:47621      this machine
Join code: K7MPQ-3XHTR (one use, 10 min)
On another machine, in Claude Code: /contacts join 100.101.7.3:47621 K7MPQ-3XHTR q3VnT8sYk1mZ0aWcR5dLx7eJhB2uFoP9iGyN4tKvC6E=
```

On each other machine, in Claude Code, the whole line:

```
/contacts join 100.101.7.3:47621 K7MPQ-3XHTR q3VnT8sYk1mZ0aWcR5dLx7eJhB2uFoP9iGyN4tKvC6E=
```

The last part is the relay's pin, the fingerprint of its key: a machine checks it before it sends anything.

- Each code works once. Choose **Add a machine** in `/contacts`, or run `node relay/relay.mjs code` in the plugin's folder, on the relay machine for the next one, with the line to type on the other machine.
- A joined machine gets its own long key, kept in the plugin's store on that machine.
- `/contacts join` with no address lists the machines of your tailnet that answer as a relay. For one of those, `/contacts join <its name> <code>` is enough: the pin is asked from it.
- Anywhere else the pin is needed: paste the whole line.
- The relay machine joins its own relay the same way, at `127.0.0.1:47621`.
- A machine is named after its host name. If two have the same one, give the second its own name: `/contacts join <address> <code> <pin> <name>`.

| Command | What it does |
| --- | --- |
| `/contacts` | the Machines page: this machine and its relay, and every joined machine with its open sessions or when it was last seen. Rename and Leave are there, and on a machine that has not joined, Join and Find on Tailscale. On the relay machine it also adds a machine (the line to paste, to copy) and removes one. Where no pane can open, it lists the terminals this machine reaches |
| `/contacts rename <name>` | this machine takes another name; messages to its old name still arrive until another machine takes it |
| `/contacts leave` | this machine leaves the relay and deletes its key |
| `node relay/relay.mjs list` | the joined machines, when each was last seen, how many terminals are open |
| `node relay/relay.mjs remove <machine>` | its key stops working at once, also for joining with the join file |
| `node relay/relay.mjs key [new \| off]` | the join file to copy to every machine; `new` replaces its key, `off` deletes it |

A terminal is named `<session>@<machine>`: the name of its Claude Code session (`/rename` changes it), or the project when it has none. Two terminals of one name on a machine both get `~` and the start of their terminal id. Type `@` in the prompt to pick one, or a connector's person, from the list:

```
Ask @api-dev@desk which branch has the fix
```

Type `@@` instead to see only the sessions, without files. A message arrives at once.

Claude sees at most 30 contacts at a time and narrows a longer list by words of a name, id or note. A row picked with `@` goes to the terminal it showed. A name typed by hand means whichever terminal has it when the message is sent. Claude sends to the ids that `/contacts` lists:

- `relay:<machine>/<project>`: that machine picks the terminal. It is the one that owns the conversation, or else the one typed in last.
- `relay:<machine>/<project>/<terminal>`: exactly that terminal. If it has closed, the sender is told so, with the terminals of that project that are open. The message never goes to another terminal. If its machine goes to sleep or off the network before the message is shown, it waits there up to a day.

## Many machines

On the relay machine, with the relay running:

```sh
node relay/relay.mjs key
```

This writes `~/.shipgang-contacts/join` (mode 600): one line with the relay's address, a cluster key and the relay's pin. The key does not expire: whoever has the file can join a machine until you run `key new`. The address is its Tailscale one if it listens on one, else a LAN one: if the other machines reach it at another address, start the relay with `--listen <that address>` before running `key`. The relay's machine reads it where it is and needs only the plugin. Copy the file to every other machine listed in `hosts`, and install the plugin there:

```sh
for h in $(cat hosts); do
  ssh $h 'mkdir -p -m 700 .shipgang-contacts'
  scp -p ~/.shipgang-contacts/join $h:.shipgang-contacts/join
  ssh $h 'claude plugin marketplace add shipgang/shipgang && claude plugin install shipgang-contacts@shipgang'
done
```

The next time Claude Code starts on a machine, it joins by itself with a key of its own. If the relay is not up yet, it keeps trying, with pauses that grow to a minute.

- Machines with the same host name get `-2`, `-3` and so on. A name is never given to another machine, even one that is off, and a machine keeps its name when it restarts.
- If the relay loses its folder, its certificate is gone, and the machines send nothing to the new one. Start the relay, run `key new` and copy the file to every machine again: the open sessions follow by themselves. A machine joined by hand needs a new line from the relay. The notes, the messages still waiting and the list of removed machines are gone too. A backup of `~/.shipgang-contacts` on the relay machine saves all of that.
- To move the relay, copy a new join file to every machine. The next Claude Code session started on a machine moves the whole machine to the new address, its open sessions too, and it keeps its name. For a relay with another certificate it makes a new key of its own, and the old relay gets nothing more from it.
- A machine joined by hand with `/contacts join <address> <code> <pin>` keeps that relay, whatever the file says.
- **Leave** keeps the file from bringing the machine back. `/contacts join` with no address joins it again with the file.
- **Remove** keeps that machine's key out, so it does not come back by itself. Someone at that machine can still join again with its file, so for a lost or stolen machine also run `key new` and copy the new file to the other machines: the old one no longer joins. `key off` deletes the file and turns joining by file off.
- For VM or Docker images, put the join file in when the machine starts, not into an image made after Claude Code has run with it: every copy would share one machine key.
- Use the relay's Tailscale address when it has one: it stays the same, and a laptop reaches it from any network.
- Give each machine its own home folder, not a shared NFS one: the machine key lives there.

## Shared notes

On a joined machine Claude also has `shared_notes`, a mailbox nobody is woken by. It saves a fact, a decision or a pitfall another session could use (up to 2,000 characters, with what looks like a credential masked), and finds the 5 notes that match most of the words it gives, newest first. A note is never changed: a correction names the note it corrects and shows under it, whoever wrote it. The relay keeps the newest 2,000 notes in `relay-notes.json`, beside its state file. Claude cannot use it in a turn that shows a contacts message.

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

The relay speaks TLS only, with a certificate it makes itself the first time it starts (`relay.crt` and `relay.key`, beside its state file). Every machine holds the relay's pin and checks it before it sends anything, so another machine at the relay's address gets nothing: no key and no message. `/contacts` then says that another machine answers there.

- **The relay machine can read every message and note.** They are encrypted on the way, not on the relay.
- **The network still shows** which machines talk to the relay, when and how much.
- **Without the pin a machine does not join.** Only an online machine of your own tailnet is asked for its pin: Tailscale has already checked which machine that is.
- **The key in the join file does not expire.** `key new` replaces it.
- The relay listens only on loopback, your LAN's private addresses and your Tailscale addresses, never on all interfaces. The plugin only joins private addresses, and never through a proxy.

The relay keeps everything in `~/.shipgang-contacts`, in files only you can read:
- its certificate and key;
- the machines, stored as key hashes, not the keys;
- the notes, and the messages still waiting. Once a message is shown or has ended, its text is dropped; a record without it stays for a week.

Back that folder up: with a new certificate, every machine has to join again.

## Keep the relay running

It runs in the foreground until you stop it. To keep it up after you log out, start it with your system. Copy `relay/relay.mjs` to a folder of your own first and use that path: an update of the plugin moves the plugin's folder. The file needs nothing beside it. After an update, copy it again and restart the relay.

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
