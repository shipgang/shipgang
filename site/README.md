# shipgang.dev

Static Astro and Starlight site, served by Cloudflare Workers. The site uses a dark theme even when the system prefers light.

## Run locally

Use Node.js 22.23.4 or newer. From `site/`:

```sh
npm ci
npm run dev
```

Edit docs in `src/content/docs/docs/` and navigation in `src/sidebar.ts`. The build creates Markdown copies and `llms.txt`. Use `<Install />` for install instructions and `<Terminal />` for terminal frames. New MDX components need a Markdown equivalent in `src/markdown.ts`.

For terminal changes, `npm run captures` regenerates frames in `src/captures/` with Docker, a local stand-in model and scripted agents. Use sample data only.

## Verify changes

- `npm run check` runs Astro checks and unit tests. Name site tests `*.spec.ts` so the plugin test runner won’t pick them up.
- `npm run build` writes `dist/`. Use `npm run preview` to serve it locally with Wrangler.
- `npm run verify` builds the site, runs `check` and tests SEO, privacy, routing, links, layout, accessibility and Lighthouse scores. It needs Google Chrome (or `CHROME_PATH`) and a private term list. Wrangler runs a deployment dry run only.

Put names and other terms that must not ship in `.private-terms`, one per line, or set `SHIPGANG_PRIVATE_TERMS` to the file path. Never commit the list. Inspect screenshots and sample data yourself too.

## Release state

`src/release.ts` controls installation commands, calls to action, source links and the licence. Keep the state at `soon` until the repository is public. For `public`, supply the repository URL and SPDX licence identifier. Set `SHIPGANG_PUBLIC_REPOSITORY` to that exact URL when running the privacy check or `verify`.

Use `<Install />` (`src/components/release/Install.astro`) instead of writing commands by hand, and `isPublic()` from `src/release.ts` for anything that changes once the source is public. Any MDX component in a docs page other than `<Install />` and `<Terminal />` fails the build, because it would leak into the Markdown copy.

`npm run check:live` checks the deployed site, not your local build. It runs separately from `verify`.
