export const PREFIX = "relay:";
export const TOOL = "mcp__shipgang__message_contact";
export const SEARCH = "mcp__shipgang__search_for_contact";
export const NOTES = "mcp__shipgang__shared_notes";
// The host permits one unfiltered hook per plugin and event; other hooks already use it.
export const ANY = /^/;

const TITLE_MAX = 60;
export type Named = { alive: { title?: string | undefined }; projectName: string };
// One word a person can type after @: what names a terminal at the relay, as Claude Code names sessions.
const titleOf = (t: string | undefined) => (t ?? "").normalize("NFC").trim().replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, TITLE_MAX);
// Claude Code passes only a title the person gave (claude -n, /rename), never one it made up.
export const givenName = (here: Named) => titleOf(here.alive.title);
export const nameOf = (here: Named) => givenName(here) || titleOf(here.projectName) || "session";
/** As much of its address as the relay adds after ~ to a name that two terminals of a machine have (src/relay/present.ts). */
export const MARK = 4;
