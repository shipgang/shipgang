import type { Ticket } from "./invites.ts";

/** A machine that asked to join without a code, until the relay machine's person answers. Memory only. */
/** from: the address the relay saw it come from, since the name is whatever the asker chose. */
/** invite: it came with one while its person wants to be asked first. until: when its ask ends. */
/** heard: its last knock. An app that asks with its code alone has none, as the protocol lets it ask again when it likes. */
/** near: the public key of the nearby machine whose invitation it came with. key: the one that signed it, invited or not. */
export type Knock = { id: string; machine: string; from: string; hash: string; at: number; until: number; heard?: number; invite?: Ticket; near?: string; key?: string };

// Four knocks of the plugin; another session there takes over from one that closed within three.
const QUIET_MS = 20_000;
/** Its machine still asks: an Accept of one that went away would add a machine that is never there. */
export const asks = (k: Knock, now: number) => now <= k.until && (k.heard === undefined || now - k.heard <= QUIET_MS);
