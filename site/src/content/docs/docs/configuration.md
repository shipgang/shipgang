---
title: "Configuration and environment variables"
description: "Set defaults, locate the active agent configuration and control the environment passed to managed sessions."
sidebar:
  order: 12
---

For ordinary access changes, use [Launch defaults](/docs/choosing-an-agent/) rather than editing files. Use the agent configuration to change a launch command or the environment an agent receives. Treat it as executable code: a profile chooses what runs and who receives the task.

## Server settings

Set these in the environment that starts the ShipGang server. Finish active work before restarting Claude Code. Reloading the pane alone doesn’t reload the server.

- `SHIPGANG_HOME` defaults to `~/.shipgang` when unset or empty. A relative path stops the server with an error. Use a normalized absolute directory you own for [transcripts, defaults, boards and reports](/docs/files/).
- `SHIPGANG_CONFIG` selects a different agent file. By default it’s `agents.json` under that home. If the file doesn’t exist, ShipGang uses the built-ins.
- `SHIPGANG_START_TIMEOUT_MS` limits each startup step separately: starting the agent (including a first `npx` download), then opening or resuming the session. The default is `90000` milliseconds per step. Use an integer from `1` to `2147483647`. If a step times out, the error names this setting. It doesn’t limit how long an agent can work on a turn.
- **Don’t use `grok-ws` on a shared computer.** The built-in profile sends the required `GROK_AGENT_SECRET` to `ws://127.0.0.1:2419/ws` without checking which program is listening.
- Leave `SHIPGANG_ALLOW_NESTED` unset. The server normally exits if it starts inside a managed agent or Grok session. Setting this to `1` overrides that protection.

Orca is an optional app that hosts terminals. `SHIPGANG_MUSE` and `SHIPGANG_ORCA` select helper programs for terminal discovery and invitations. Use trusted absolute paths, not strings starting with `~`. Defaults are `~/.local/bin/muse` and `/Applications/Orca.app/Contents/Resources/bin/orca` respectively.

## What a local agent inherits

ShipGang starts with these variables from the server, when set:

- **All local agents:** `HOME`, `USER`, `LOGNAME`, `SHELL`, `PATH`, `TERM`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TMPDIR`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_RUNTIME_DIR`. ShipGang filters relative entries and local npm binary directories out of `PATH`.
- **Grok:** also `GROK_HOME`, `GROK_AUTH_PATH`, `XAI_API_KEY` and `GROK_CODE_XAI_API_KEY`.
- **Codex adapter:** also `CODEX_HOME`, `OPENAI_API_KEY` and `CODEX_API_KEY`.

Profiles can add variables and sandbox settings. ShipGang sets `SHIPGANG_CHILD=1` and passes on `SHIPGANG_ALLOW_NESTED=1` if enabled. It removes `CLAUDE_CODE_MESSAGING_TOKEN` and `CLAUDE_CODE_MESSAGING_SOCKET`. An agent without a sandbox can still read files your account can read.

## Agent profiles

A profile tells ShipGang how to start an agent. This example adds an OpenCode profile that inherits your HTTPS proxy setting. If `agents.json` exists, merge just the new entry under `agents`:

```json
{
  "agents": {
    "opencode-proxy": {
      "command": "opencode",
      "args": ["acp"],
      "inheritEnv": ["HTTPS_PROXY"]
    }
  }
}
```

This custom profile uses OpenCode’s own policy. After restarting, look for the new name in **New agent**. ShipGang checks the file when the server starts. If the file can't be read, isn't valid JSON or has a key other than `agents`, ShipGang offers no agents at all, built-ins included, because falling back to them could undo a restriction the file sets. If one profile has an unknown field or a value of the wrong type, ShipGang doesn't start that agent, even when the profile overrides a built-in name. Sessions you already have, the pane, transcripts and Team boards keep working. The pane and `agent_check` name the file and what's wrong, without quoting its contents. Fix the file, then restart Claude Code.

- Use `command` and `args` for a local process or `url` for a WebSocket service, never both. For a service, `secretEnv` names the environment variable containing its bearer secret.
- `env` supplies explicit values. `inheritEnv` accepts `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY` (also lowercase), `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE` and `SSH_AUTH_SOCK`. Don’t store secrets in the file. See [What leaves your machine](/docs/privacy/).
- A local profile can map sandbox names through `sandboxEnv` or `sandboxArgs`. Use `sandboxes` to list allowed names and `defaultSandbox` to choose a default. The CLI must actually enforce the selected policy.

**Overriding a built-in name makes it custom.** Supplied fields replace built-in values, except that `env` merges by key. For Pi and OpenCode, specifying `command` or `url` replaces the whole profile. Custom profiles lose saved permission controls, CLI checks and specialist eligibility.
