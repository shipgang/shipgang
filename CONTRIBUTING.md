# Contributing to ShipGang

For a bug, include a small example, expected and actual results, your OS and the versions of Claude Code, Node.js, ShipGang and the agent. Use sample data. Send security reports privately to [security@shipgang.dev](mailto:security@shipgang.dev) instead of opening an issue. See [Security](SECURITY.md).

## Check a fresh clone

Use Node.js 24.7.0 and put Claude Code 2.1.354 on `PATH` to match [CI](.github/workflows/release.yml). CI installs the CLI separately in `$RUNNER_TEMP/host`. The tests also need system Python 3: `/usr/bin/python3` on Linux, or Python from Command Line Tools or Xcode on macOS.

From the repository root:

```sh
npm ci --ignore-scripts
node scripts/ci-host-types.mjs
npm run check:release
```

The second command opens the `claude` on `PATH` once with a throwaway config, so Claude Code writes `plugin/.claude-plugin/types/` for its version. It won’t overwrite that directory. If Claude Code has already generated it, skip the command.

The release check runs type checks, lint, both test suites, plugin validation and a load test. Both CI jobs run the check without provider credentials; Linux runs offline and macOS has network access. **Don’t build first:** the tests check that the committed bundles match the source.

- `npm test` runs the Node.js tests in `test/`, including server, integration and bundle checks.
- `npm run test:ui` runs the Claude Code plugin tests in `plugin/tests/` for hooks and the terminal pane.
- `npm run e2e` is separate. It sends real prompts to Grok. ShipGang is free, but the provider can charge your account.

## Work on the plugin

| Path | Start here for |
| --- | --- |
| `plugin/.claude-plugin/`, `plugin/hooks/`, `plugin/types/`, `plugin/skills/` | Plugin manifests, terminal UI, state types and skills |
| `src/index.ts`, `src/mcp/` | MCP tools and session management |
| `src/session.ts`, `src/acp/`, `src/config.ts` | Agent sessions, Agent Client Protocol and launch profiles |
| `src/team/` | Boards and workers |
| `plugin/shared/` | Logic shared by the UI and server |
| [`site/`](site/README.md) | Website and user documentation, with their own install and checks |

After changing bundled code, run `npm run build` and include the updated files under `plugin/dist/` and `plugin/skills/`. Include changes to `plugin/dist/THIRD_PARTY_NOTICES.txt` and any generated `*.LICENSE.txt` files. Don’t edit bundles by hand.

To try the plugin without installing it, run `claude --plugin-dir plugin` from the root with any other copy of ShipGang disabled. Open `/shipgang` in Claude Code. Restart Claude Code after rebuilding the server: reloading plugins doesn’t replace a running server. Use a disposable project and review [agent access](https://shipgang.dev/docs/access/) before sending work.

## Send a change

Keep the pull request focused. Describe the behavior change, add a regression test for a fix and list the checks you ran. Run `npm run check:release` on the files you intend to submit. Contributions are licensed under [GPL-3.0-only](LICENSE), like the rest of the project.
