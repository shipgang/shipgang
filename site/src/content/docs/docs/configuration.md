---
title: "Configuration and environment variables"
description: "Set server variables, write agent profiles and control the environment passed to managed sessions."
---

The agent file changes a launch command or the environment an agent receives. Treat it as code: a profile chooses what runs and who gets the task. For access alone, use [Launch defaults](/docs/choosing-an-agent/#save-access-for-future-launches).

## Server settings

Set these in the environment that starts Claude Code, then restart Claude Code. Finish active work first.

| Variable | Use |
| --- | --- |
| `SHIPGANG_HOME` | The absolute folder for [transcripts, defaults, boards and reports](/docs/files/). Unset or empty means `~/.shipgang`; a relative path stops the server. |
| `SHIPGANG_CONFIG` | Another agent file. The default is `agents.json` in that home. Without the file, ShipGang uses the built-in agents. |
| `SHIPGANG_START_TIMEOUT_MS` | The limit for each startup step: starting the agent, including a first `npx` download, then opening or resuming the session. An integer from `1` to `2147483647`; the default is `90000`. A timeout names this setting. It doesn’t limit a turn. |
| `SHIPGANG_ALLOW_NESTED` | Leave it unset. The server exits if it starts inside a managed agent or Grok session, and `1` overrides that protection. |
| `SHIPGANG_MUSE`, `SHIPGANG_ORCA` | Trusted absolute paths of the Muse and Orca programs used to find terminals and send invitations. The defaults are `~/.local/bin/muse` and `/Applications/Orca.app/Contents/Resources/bin/orca`. |

## What a local agent inherits

ShipGang passes these variables from the server, when set:

- **All local agents:** `HOME`, `USER`, `LOGNAME`, `SHELL`, `PATH`, `TERM`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TMPDIR`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_RUNTIME_DIR`. Relative entries and local npm binary folders are removed from `PATH`.
- **Grok:** also `GROK_HOME`, `GROK_AUTH_PATH`, `XAI_API_KEY` and `GROK_CODE_XAI_API_KEY`.
- **Codex adapter:** also `CODEX_HOME`, `OPENAI_API_KEY` and `CODEX_API_KEY`.

A profile adds more with `env` and `inheritEnv`, and ShipGang sets `SHIPGANG_CHILD=1`. Without a sandbox, an agent can read any file your account can.

## Agent profiles

A profile tells ShipGang how to start an agent. This one adds OpenCode with your HTTPS proxy setting; in an existing `agents.json`, add only the entry:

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

Restart Claude Code and find the name in **New agent**, which shows names of up to 80 letters, digits, dots, hyphens and underscores.

| Key | Use |
| --- | --- |
| `command`, `args` | The program and arguments of a local agent. |
| `url`, `secretEnv` | A WebSocket agent, and the variable holding its bearer secret. Use these or `command`, never both. |
| `env` | Values to set. Don’t store secrets here; see [What leaves your machine](/docs/privacy/). |
| `inheritEnv` | Variables to pass on: only `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY` (also lowercase), `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE` and `SSH_AUTH_SOCK`. |
| `sandboxEnv` or `sandboxArgs` | How a sandbox name reaches the CLI: a variable, or extra arguments per name. The CLI must enforce it. |
| `sandboxes`, `defaultSandbox` | The allowed sandbox names and the default. |
| `mode` | The session mode ShipGang selects at each start and resume. |
| `teamTools` | `false` limits board workers to plain runs. |
| `description`, `permissionsLabel` | What Claude reads about the agent, and the access text in transcripts. |
| `initMeta`, `sessionMeta`, `cancelMeta` | Extra ACP metadata for the start, session and cancel requests. |

**Overriding a built-in name makes it custom.** Your fields replace the built-in ones, and `env` merges by key. For Pi and OpenCode, `command` or `url` replaces the whole profile. Custom profiles lose saved access, CLI checks and [plan role](/docs/plan-roles/) eligibility.

**Don’t use `grok-ws` on a shared computer.** This built-in profile connects to a `grok agent serve` you started, with that server’s sandbox. It sends `GROK_AGENT_SECRET` to `ws://127.0.0.1:2419/ws` without checking which program listens.

ShipGang reads the file when the server starts. If it can’t be read, isn’t valid JSON or has a key other than `agents`, no agent is offered, built-ins included, so no restriction in it is lost. A profile with an unknown key or a wrong type makes only that agent unavailable. The pane and `agent_check` name the problem; fix the file and restart Claude Code.
