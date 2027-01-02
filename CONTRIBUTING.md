# Contributing to ShipGang

To report a bug, follow [Report a problem](https://shipgang.dev/docs/contributing/). Send security reports privately to [security@shipgang.dev](mailto:security@shipgang.dev), as [Security](SECURITY.md) describes.

## Check a fresh clone

Use Node.js 24.7.0 and Claude Code 2.1.354 on `PATH`, as [CI](.github/workflows/release.yml) does; CI also runs `npm test` on Node.js 22.18.0, the oldest supported. From the repository root, on macOS or Linux:

```sh
npm ci --ignore-scripts
node scripts/ci-host-types.mjs
npm run check:release
```

The second command runs the `claude` on `PATH` once, through `script` and with a throwaway config, so it writes `plugin/.claude-plugin/types/` for its version. Skip it if that folder exists.

The release check runs type checks, lint, `npm test` (the Node.js tests in `test/`), `npm run test:ui` (the plugin tests in `plugin/tests/`), plugin validation, a load test and the SDK check, over the whole tree. CI runs it without provider credentials. **Don’t build first:** the tests check that the committed bundles match the source.

**`npm run e2e` sends real prompts to Grok and can charge your account.** Keep `scripts/e2e.ts` outside `test/` so `node --test` won’t run it by default. Each run gets its own folder under `.e2e/` or `SHIPGANG_E2E_PARENT` if set.

## Work on the plugin

| Path | Start here for |
| --- | --- |
| `plugin/.claude-plugin/`, `plugin/hooks/`, `plugin/types/`, `plugin/skills/` | Plugin manifests, terminal UI, state types and skills |
| `src/index.ts`, `src/mcp/` | MCP tools and session management |
| `src/session.ts`, `src/acp/`, `src/config.ts` | Agent sessions, Agent Client Protocol and launch profiles |
| `src/team/` | Boards and workers |
| `src/channel/` | Local sharing, finding terminals and Auto-connect |
| `plugin/contacts/`, `src/relay/` | Messages between machines, and the relay |
| `sdk/` | The `@shipgang/sdk` package |
| `plugin/shared/` | Logic shared by the UI and server |
| [`site/`](site/README.md) | Website and user documentation, with their own install and checks |

After changing bundled code, run `npm run build` and commit the updated `plugin/dist/` and `plugin/skills/`, including `THIRD_PARTY_NOTICES.txt` and any `*.LICENSE.txt`. Don’t edit bundles by hand.

To try the plugin uninstalled, run `claude --plugin-dir plugin` from the root, with any other copy of ShipGang disabled, and open `/shipgang`. After a rebuild, `/reload-plugins` updates the pane and hooks; reconnecting the server in `/mcp` starts the new one and ends its sessions. Use a disposable project, and review [agent access](https://shipgang.dev/docs/access/) before sending work.

## Send a change

Keep the pull request focused. Describe the behavior change, add a regression test for a fix, and list the checks you ran, `npm run check:release` included. Contributions are licensed under [GPL-3.0-only](LICENSE), like the rest of the project, and under [Apache-2.0](sdk/LICENSE) in `sdk/` and `src/relay/`.
