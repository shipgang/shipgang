// What a door (Orca's worker, the web server) tells the page. src/board joins the host's agents, Claude's own list and the live files; the page only draws.
import type { LiveWork } from "../live/format.ts";

/** The "board" request answers a Board; a "changed" post with the revision says that a newer one can be asked for. */
export type Board = {
  revision: number;
  /** Lasts over restarts of the panel, for the "you were here" line. */
  seen?: number;
  parties: Party[];
  talk: Row[];
  asks: Ask[];
  /** This machine, the relay's others and the relays found near it, from the one session the door asked; absent until it answered. */
  machines?: Machine[];
  /** What became of requests a viewer placed, by the session that took them. */
  answers?: Answer[];
  /** Lasting links from a Claude session to a terminal, made from the board or the pane. */
  pairs?: Pair[];
  /** Apps, under no project: one node per name, wired to each session here it may ask. */
  apps?: App[];
  /** Only the contacts a session here talked with or that ask one now. */
  contacts?: Contact[];
};

export type Party = {
  key: string;
  kind: "claude" | "agent" | "terminal";
  /** The CLI it runs, such as claude or codex, when known: the page draws that CLI's own mark. */
  agent?: string;
  /** Full name; the panel shortens it. */
  name: string;
  project: string;
  /** Where it runs, with ~ for the home folder; absent when only a host's terminal is known. */
  folder?: string;
  state: "working" | "waiting" | "quiet";
  /** What it waits for, when Claude Code says so. request: a permission that is not about the call it makes. */
  waits?: "permission" | "request" | "question" | "dialog";
  /** When that state began; absent when nothing says, as Claude's own list gives only the session's start. */
  since?: number;
  /** Its session has a running ShipGang that reports talk. */
  live: boolean;
  /** An Orca terminal shows it, so `plugin.request("open", key)` can go there. */
  opens: boolean;
  /** The party it runs under. */
  under?: string;
  /** A Claude session that takes requests: only these are offered a drag. */
  takes?: boolean;
  /** A terminal that a session can pair with: only these are offered a pair drop. */
  pairs?: true;
  /** What it was asked, does and answered; absent until its ShipGang saw a request. */
  work?: LiveWork;
};

export type Row = {
  id: string;
  at: number;
  kind: "message" | "handoff";
  /** A party, or for what a session here was told, a contact's key, or "name:" and its name once it is listed no more. */
  from: string;
  /** More than one when the same words went to several within a few seconds. */
  to: { key?: string; name: string }[];
  text?: string;
  delivered?: boolean;
  /** Refused before it left, so nothing waits to be picked up. */
  unsent?: true;
};

export type MachineAct = "machine-join" | "machine-accept" | "machine-refuse" | "machine-leave" | "machine-line" | "machine-paste"
  | "machine-invite" | "machine-invite-end" | "machine-ask" | "machine-remove" | "machine-find" | "machine-unblock" | "machine-share" | "machine-rename";

export type Machine = {
  /** "m:here" is this machine, "m:" another that joined, "f:" a relay found but not joined, "q:" one asking to join here,
   * "n:" a machine heard nearby that is not in this machine's relay, "v:" an invitation to this machine. n: and v: are keyed by its key hash. */
  key: string;
  name: string;
  state: "alone" | "joining" | "online" | "offline" | "removed" | "found" | "asking" | "nearby" | "invites" | "blocked";
  /** Names of the sessions it shares; more: how many others, when they are too many to name. */
  sessions: string[];
  more?: number;
  /** When it asked to join. */
  since?: number;
  /** For an ask: the address the relay saw it come from, and Tailscale's own name and owner for it, as the name is the asker's choice.
   * For a found relay: its address and Tailscale owner; only one of this machine's own login offers machine-join. */
  from?: { address: string; tailnet?: string; owner?: string };
  /** How this machine reaches the relay (m:here) or would reach it (f:), how an asker came (q:), or how the relay last saw another
   * joined machine come (m:name); absent when its address does not say. */
  route?: "lan" | "tailscale";
  /** What Door.act takes with this key as "on": machine-invite with kind "one" or "several", machine-ask with ask true or false, machine-rename with text. */
  acts: MachineAct[];
  /** m:here: no session takes acts on any machine for a moment, only machine-find works; the acts are the last ones offered. */
  waits?: true;
  /** m:here waiting for the person at the relay, or q: waiting here: the six digits both screens show. */
  code?: string;
  /** Instead of code while the two announcers compare, or once they could not. */
  check?: "checking" | "failed";
  /** q: it came with an invite while the person wants to accept each machine first. */
  invite?: true;
  /** q: this machine's person pressed Invite on it. */
  near?: true;
  /** m:here on the machine that hosts: the invite its card shows. The line to copy comes from machine-invite or machine-line. */
  card?: Card;
  /** v: when the invitation ends. */
  until?: number;
  /** m:here removed from its relay: who removed it, by the host's name where known, else the relay's address. */
  host?: string;
  /** n: it hosts a relay; heard only, so it is joined by pressing Invite there, never by a Join here. */
  hosts?: true;
  /** n: this machine is a member, not the host: who can invite it. */
  inviter?: string;
  /** n: this machine invited it; the node stays after it stops being heard, so the inviter sees what became of it. */
  invited?: { state: "open" | "refused" | "expired" | "ended" | "joined"; until: number; code?: string; check?: "checking" | "failed" };
  /** m:here: the switch "Find machines on this network", with a sentence to show beside it when something stops it. */
  find?: { on: boolean; note?: string };
  /** m:here: which of its sessions it shares, each turned by machine-share with session its id or "new" for fresh: whether new ones start shared.
   * as: the name the other machines show for it, when that is not its name here. party: its party; absent when the board finds no such session open. */
  shares?: { rows: { id: string; name: string; on: boolean; as?: string; party?: string }[]; fresh: boolean; more?: { on: number; off: number } };
  /** m:here: a plain line of what last happened to it, such as "mini removed this machine." */
  note?: string;
};

/** used: a one-machine invite that let joined[0] in; it stays until a new one is made so the card can say so. */
export type Card = {
  kind: "one" | "several"; state: "open" | "used" | "expired" | "ended"; until: number; ask: boolean;
  joined: { machine: string; at: number }[]; addresses: { address: string; route?: "lan" | "tailscale" }[];
};

export type Answer = { key: string; id: string; at: number; state: "queued" | "done" | "refused"; say?: string; line?: string };

export type Pair = {
  from: string;
  /** The terminal's party when the host shows it. */
  to: { key?: string; name: string };
  cli: string;
  conversation: string;
  state: "waiting" | "joined" | "refused" | "timed-out" | "ended";
  since: number;
};

/** pairing: an app waits for Allow; key is that session, code the one the app shows. app-answer with ask: id answers it from the board. */
export type Ask = { key: string; since: number; text: string } & (
  | { kind: "permission" | "question" }
  | { kind: "pairing"; id: string; app: string; code?: string }
);

export type App = {
  /** "p:" and the app's name. */
  key: string;
  name: string;
  wires: {
    /** The session's party. */
    to: string;
    /** The name the app asks for. */
    alias: string;
    /** paired lasts until cut; open: the session lets every app ask, and this one did; asking: waits for Allow. */
    state: "paired" | "open" | "asking";
    /** The session listens now, so the app can reach it. */
    connected: boolean;
    /** Its last question, or its ask to pair. */
    asked?: number;
    /** What Door.act takes with the session's party as "on" and the app's name as "app": unshare cuts the wire. */
    acts: "unshare"[];
  }[];
};

export type Contact = {
  /** "c:" and the connector's address for it; talk rows to it carry this key. */
  key: string;
  name: string;
  /** The connector that supplies it, from its address. */
  supplier?: string;
  /** The session it is on another machine, as the board lists it now: a machine's key and exactly one of its sessions. Absent, it has no place there. */
  in?: { machine: string; session: string };
  /** The sessions that talked with it. */
  sessions: string[];
  /** When it last talked with one. */
  at: number;
  /** Since when a question of its waits for an answer. */
  asks?: number;
};
