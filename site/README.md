# shipgang.dev

Static Astro and Starlight site, served by Cloudflare Workers, with a dark theme even when the system prefers light.

## Run locally

Use Node.js 22.23.4 or newer. From `site/`:

```sh
npm ci
npm run dev
```

Edit docs in `src/content/docs/docs/`, and the navigation and page order in `src/sidebar.ts`. The build also makes Markdown copies and `llms.txt`. A docs page can use only two MDX components, `<Install />` for install commands and `<Terminal />` for terminal frames; any other fails the build, because it would leak into the Markdown copy. A new component needs a Markdown equivalent in `src/markdown.ts`.

`npm run captures` regenerates the frames in `src/captures/` with Docker, a local stand-in model and scripted agents, from sample data only. `node captures/harness/run.mjs --story` recaptures only the demo story, and `--board` only the board. If a capture stops on a timed-out wait, run it again. Then rebuild the frame font, which holds only the characters the frames use, from DejaVu Sans Mono 2.37 (`dejavu-fonts-ttf-2.37.tar.bz2` from <https://github.com/dejavu-fonts/dejavu-fonts/releases/tag/version_2_37>):

```sh
uv run --with fonttools --with brotli python scripts/term-font.py <dejavu-fonts-ttf-2.37/ttf>
```

## Verify changes

- `npm run check` runs Astro checks and the unit tests, `test/*.spec.ts`.
- `npm run build` writes `dist/`, and `npm run preview` serves it locally with Wrangler.
- `npm run verify` builds, runs `check`, and tests SEO, privacy, routing, links, layout, accessibility and Lighthouse scores, with a Wrangler deployment dry run. It needs Google Chrome (or `CHROME_PATH`) and a private term list.
- `npm run check:live` checks the deployed site, separately from `verify`.

Put names and other terms that must not ship in `.private-terms`, one per line, or set `SHIPGANG_PRIVATE_TERMS` to the file. Never commit the list, and inspect screenshots and sample data yourself too.

## Release state

`src/release.ts` controls installation commands, calls to action, source links and the licence. The `public` state needs the repository URL and SPDX licence identifier; `soon` hides the install commands and source links. Set `SHIPGANG_PUBLIC_REPOSITORY` to that exact URL for the privacy check and `verify`. Write install commands with `<Install />` (`src/components/release/Install.astro`), and use `isPublic()` for anything else that changes once the source is public.
