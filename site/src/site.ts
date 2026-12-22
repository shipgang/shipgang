// One sentence that is reused verbatim as meta, social and structured-data description.
const description =
  "ShipGang is a Claude Code plugin for developers who use other coding agents: it hands them tasks and shows the sessions it manages and what needs an answer.";

export const site = {
  name: "ShipGang",
  url: "https://shipgang.dev",
  /** The plugin version the site describes. */
  version: "0.6.0",
  description,
  socialImage: {
    path: "/social.png",
    width: 1200,
    height: 630,
    alt: "ShipGang: Give Claude Code a crew. Six pixel dockworkers stand on a quay in a port at night.",
  },
} as const;

export const absolute = (path: string) => new URL(path, site.url).href;
