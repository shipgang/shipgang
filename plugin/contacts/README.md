# Machines and connectors

This folder lets Claude Code sessions on different machines message each other: ask a question and get the answer back. Each message is shown in one terminal, and the turn that shows it can only read. It is part of ShipGang; what each machine needs is in [Your machines](https://shipgang.dev/docs/machines/).

Messages travel in one of two ways:

- **The ShipGang relay:** for your own machines on one LAN or tailnet, with no account and no server elsewhere.
- **A connector:** a project's own plugin that knows its people and signs them in. See [For connector authors](#for-connector-authors).

## Run the relay

**Host here** in the Machines tab runs the relay while Claude Code is open. So does **Invite** or **Add a machine** on the [board](https://shipgang.dev/docs/web/). To run it without Claude Code, follow [Run the host without Claude](https://shipgang.dev/docs/relay/). The command you copy there runs `dist/relay.mjs` and takes the arguments of [`shipgang-relay`](https://github.com/shipgang/shipgang/tree/main/sdk#run-a-relay), such as `code` for a new join line.

## Keep the relay running

It runs in the foreground until you stop it. To keep it up after you log out, start it with your system. Copy the `dist/relay.mjs` file named in the command to a fixed location first. Use that copy in the service: the plugin’s path changes on update. The file needs nothing beside it. After an update, copy it again and restart the relay.

Give it the address to listen on with `--listen`. Started before the network is up, it then stops instead of listening on `127.0.0.1` alone, and the system starts it again a few seconds later.

macOS, `~/Library/LaunchAgents/dev.shipgang.relay.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.shipgang.relay</string>
  <key>ProgramArguments</key><array><string>/usr/local/bin/node</string><string>/path/to/relay.mjs</string><string>--listen</string><string>100.101.7.3</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/you/Library/Logs/shipgang-relay.log</string>
  <key>StandardErrorPath</key><string>/Users/you/Library/Logs/shipgang-relay.log</string>
</dict></plist>
```

Then run `launchctl load ~/Library/LaunchAgents/dev.shipgang.relay.plist`. New join codes appear in the log.

Linux, `~/.config/systemd/user/shipgang-relay.service`:

```ini
[Unit]
Description=ShipGang relay

[Service]
ExecStart=/usr/bin/node /path/to/relay.mjs --listen 100.101.7.3
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
```

Then run `systemctl --user enable --now shipgang-relay`. Read the log with `journalctl --user -u shipgang-relay`, and add `loginctl enable-linger` so it runs without a login.

Messages the relay holds survive a restart. When its address changes, as with a new port or a new LAN address, the relay writes the new one into its own join file at start. Copy that file again to the machines that joined with it, and join the others again with a code. A Tailscale address stays the same.

## For connector authors

A connector is a Claude Code plugin that knows people, signs them in and carries their messages. ShipGang shows its people in `@` and gives Claude the `mcp__shipgang__message_contact` tool to message them. The contract is the "contacts" part of [types/index.d.ts](../types/index.d.ts). [test/contacts-example](../../test/contacts-example) is a small working connector with made-up people.

- Name ShipGang in your plugin.json: `"dependencies": ["shipgang"]`. Either list `shipgang` in your own marketplace too, or depend on `shipgang@shipgang` and put [`"allowCrossMarketplaceDependenciesOn": ["shipgang"]`](https://code.claude.com/docs/en/plugin-dependencies) in your `marketplace.json`; people then need the `shipgang/shipgang` marketplace added.
- With no connector and no relay joined, Claude is offered none of these tools and `@` lists no sessions. With a connector, they come with the first prompt after it has someone to message, or with its first message.
