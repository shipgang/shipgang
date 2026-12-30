// Every install command, source link and call to action reads this one value.
// "soon" hides the install commands and source links.
export type Release =
  | { readonly state: "soon" }
  | {
      readonly state: "public";
      /** Repository web address, e.g. https://github.com/owner/repo */
      readonly repository: `https://${string}`;
      /** SPDX identifier of the licence the source is published under, e.g. "GPL-3.0-only". */
      readonly licence: string;
    };

export type PublicRelease = Extract<Release, { state: "public" }>;

export const release: Release = { state: "public", repository: "https://github.com/shipgang/shipgang", licence: "GPL-3.0-only" };

export function isPublic(value: Release = release): value is PublicRelease {
  return value.state === "public";
}

/** What `/plugin marketplace add` takes: owner/repo on GitHub, the full address elsewhere. */
export function marketplaceSource(value: PublicRelease): string {
  const url = new URL(value.repository);
  const path = url.pathname.replace(/^\/+|\/+$|\.git$/g, "");
  return url.hostname === "github.com" && path.split("/").length === 2 ? path : value.repository;
}

export const SOON_INSTALL =
  "ShipGang is not released yet, so there is no install command. There is no date yet.";

/** One line for pages a reader may open before the install page; nothing once ShipGang is public. */
export const SOON_NOTICE = "ShipGang isn't publicly available yet. These steps are a preview.";
export const installNotice = (value: Release = release): string => (isPublic(value) ? "" : SOON_NOTICE);

/** What the marketplace lists: ShipGang, and the plugin that lets your machines message each other. */
export const PLUGINS = ["shipgang", "shipgang-contacts"] as const;
export type Plugin = (typeof PLUGINS)[number];

/** The install block as Markdown, for the Markdown copies of docs pages. */
export function installMarkdown(value: Release = release, plugin: Plugin = "shipgang"): string {
  const commands = installCommands(value, plugin);
  return commands ? "```\n" + commands.join("\n") + "\n```" : SOON_INSTALL;
}

/** Commands from the plugin README; undefined while the source is not public. */
export function installCommands(value: Release = release, plugin: Plugin = "shipgang"): string[] | undefined {
  if (!isPublic(value)) return undefined;
  return [`/plugin marketplace add ${marketplaceSource(value)}`, `/plugin install ${plugin}@shipgang`];
}
