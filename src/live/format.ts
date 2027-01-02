// What one running ShipGang server says to viewers outside Claude Code, such as the Orca panel.
// One file per server: ~/.shipgang/v1/live/<instance>.json. Readers ignore fields they don't know; fields are only ever added.
// Once its server ended, <instance>.ended keeps its talk and contacts for TALK_MS, for the conversation when it is opened again.

export const LIVE_VERSION = 1;
export const TALK_MAX = 200;
export const TALK_MS = 3_600_000;
export const TEXT_MAX = 200;
export const FILE_MAX = 262_144;
export const REQUEST_MS = 30_000;
export const REQUEST_MAX = 4096;
export const SENTENCE_MAX = 500;
export const ANSWERS_MAX = 20;
export const WAS_MAX = 8;
export const STEPS_MAX = 4;
/** Sessions named of one machine; past it only their count is told. */
export const SESSIONS_MAX = 200;

export type LiveFile = {
  v: typeof LIVE_VERSION;
  instance: string;
  /** With `started`, tells a live server from a reused pid. */
  pid: number;
  started: number;
  at: number;
  session: LiveSession;
  /** Oldest first, at most TALK_MAX, none older than TALK_MS. */
  talk: (LiveTalk | LiveHeard)[];
  agents: LiveAgent[];
  /** Only in the file of the session a board chose to look at the relay. */
  machines?: LiveMachines;
  /** Set once the session saw its own request slot fire; absent, it takes no requests. */
  takes?: true;
  /** What became of the last requests it took, oldest first, at most ANSWERS_MAX. */
  answers?: LiveAnswer[];
  /** Its links to Codex, Grok and other terminals, made from the pane or the board. */
  pairs?: LivePair[];
  /** The apps that may ask this session, and pairings waiting for an answer. */
  apps?: LiveApp[];
  /** Only contacts this session talked with or that ask it: never a connector's whole list. */
  contacts?: LiveContact[];
  /** Only in the file of the one server that finds machines on this network for this machine. */
  nearby?: LiveNearby;
  /** For the board of this machine alone; it goes with the session and is not in what an ended one leaves. */
  work?: LiveWork;
};
export type LiveWork = {
  /** What the person last asked it. */
  asked?: { text: string; at: number };
  /** The last of its own calls this turn, oldest first, at most STEPS_MAX; on: still under way. None once it answered. */
  tools: { text: string; on?: true }[];
  /** Its last answer, until the next turn starts. */
  answer?: { text: string; at: number };
};

/** What this machine hears on its network. Anyone there can send it, so it is only ever shown or checked again, never obeyed. */
export type LiveNearby = {
  at: number;
  /** A sentence for beside the switch, such as the system refusing access to the network. */
  note?: string;
  /** Machines heard lately. id: the first 16 hex of key, its Ed25519 public key. host: it hosts a relay; alone: with nobody else in. */
  machines: LiveNear[];
  /** Invitations for this machine's key from a machine heard lately; code: the six digits both screens show, else check says why not yet. */
  invites: ({ id: string; key: string; name: string; address: string; port: number; pin: string; at: number } & NearCard)[];
  /** What became of the invitations this machine's relay gave; as: the name the machine joined under. */
  invited: ({ id: string; key: string; machine: string; state: "open" | "refused" | "expired" | "ended" | "joined"; until: number; as?: string } & Partial<NearCard>)[];
  /** This machine is a member, not the host, of the relay with this pin; host: the machine heard hosting it. */
  member?: { pin: string; host?: string };
  /** Machines this machine's person refused: their invitations and asks are not shown until unblocked. */
  blocked?: { id: string; key: string; machine: string }[];
};
export type NearCard = { code: string; check?: never } | { check: "checking" | "failed"; code?: never };
export type LiveNear = { id: string; key: string; name: string; address: string; at: number; host?: { port: number; pin: string; alone?: true } };

/** What this machine knows of its relay's machines, from the calls the Machines page makes. */
export type LiveMachines = {
  at: number;
  /** This machine's name, also while it is alone. */
  name?: string;
  /** What last happened to its place on a relay: its host removed it, ended the group, or said no to its ask. host: that
   * machine's name, where known. */
  note?: { what: "removed" | "refused" | "ended"; relay: string; host?: string };
  /** The sessions open here and whether each is shared with the other machines; as: the name those show for it; fresh: a new session
   * starts shared; more: how many rows are left out. */
  shares?: { rows: { id: string; name: string; on: boolean; as?: string }[]; fresh: boolean; more?: { on: number; off: number } };
  /** This machine, once it joined a relay or asked to; asking: the relay machine has not agreed yet. */
  /** code: the six digits both screens show while it asks. */
  here?: { name: string; relay: string; state: "connected" | "down" | "removed" | "asking"; code?: string };
  /** The other machines that joined, with the sessions they share, and how many more are left out; route: how the relay last saw each come, when it says. */
  list: { name: string; online: boolean; sessions: string[]; more?: number; route?: "lan" | "tailscale" }[];
  /** Relays on this tailnet that this machine has not joined. mine: on this machine's own Tailscale login; only such a relay is joined with one press. */
  /** pin: the one the relay said it has; a relay nearby with the same pin is the same one. */
  found: { name: string; address: string; owner?: string; mine?: true; pin?: string }[];
  /** Machines that ask to join the relay this machine hosts: machine is the name the asker chose, from the address the relay saw, tailnet what Tailscale says of it. */
  asking: { id: string; machine: string; from: string; at: number; tailnet?: { name: string; owner?: string }; code?: string; invite?: true; near?: string }[];
  /** It hosts the relay, so it can give the line another machine pastes. */
  hosts?: true;
  /** The invite its card shows, without the line: that comes only with an act, so no file holds its code. */
  invite?: LiveInvite;
};

/** used: a one-machine invite that let joined[0] in. ask: the person wants to accept each machine first. */
export type LiveInvite = {
  kind: "one" | "several"; state: "open" | "used" | "expired" | "ended"; until: number; ask: boolean;
  joined: { machine: string; at: number }[]; addresses: { address: string; route?: "lan" | "tailscale" }[];
};

export type LiveSession = {
  /** Claude Code's session id. /clear changes it; `instance` stays. */
  id: string;
  name: string;
  cwd: string;
  /** A state change may arrive before the next reading of Claude's list. */
  /** waitingFor: in Claude Code's own words, such as "permission prompt". */
  activity?: { status: "busy" | "waiting" | "idle"; at: number; waitingFor?: string };
  /** The address other sessions on this machine send to. */
  address?: string;
  /** Those this conversation had before it was resumed: what others sent there was for it. */
  was?: string[];
};

/** Something this session sent, or work it handed to an agent. Between sessions of this machine only the sender writes it. */
export type LiveTalk = {
  id: string;
  at: number;
  kind: "message" | "handoff";
  /** The session's id when it was added: /clear and /resume change that, and only the current one's rows outlive the server. */
  conversation?: string;
  /** The subagent that sent it; absent for the session itself. */
  by?: string;
  to: LiveTarget;
  /** Between sessions here the sender's own summary, never the body; with a contact the start of the message, which has no summary. */
  text?: string;
  /** False when Claude Code refused it; absent while it is not known. */
  delivered?: boolean;
  /** Refused before it left, so nothing waits to be picked up. */
  unsent?: true;
};

/** What a contact said to this session: its question, answer or notice. A kind of its own, as older readers take every other row for one sent from here. */
export type LiveHeard = { id: string; at: number; kind: "heard"; conversation?: string; from: LiveTarget & { kind: "contact" }; text?: string };

/** As far as the sender knew it. A reader that cannot tie it to one session shows the name and draws no line. */
export type LiveTarget =
  | { kind: "address"; address: string }
  | { kind: "name"; name: string }
  | { kind: "subagent"; id: string; name?: string }
  | { kind: "agent"; instance: string }
  | { kind: "contact"; id: string; name?: string };

/** An agent ShipGang runs for this session, such as Codex or Grok. */
export type LiveAgent = {
  instance: string;
  agent: string;
  label?: string;
  state: "working" | "waiting" | "idle" | "failed";
  since: number;
  ask?: LiveAsk;
};

/**
 * A viewer's request to one session: ~/.shipgang/v1/live/<instance>.req, the only file there a session reads.
 * Placed by link(2) so that a second viewer finds it taken; the session renames it away before it acts, a viewer withdraws it by unlinking.
 */
export type LiveRequest = { v: typeof LIVE_VERSION; id: string; at: number } & LiveAct;

/** Each act names only ids from the live files and Claude's lists; the sentence and a pasted join line are the only free text. */
export type LiveAct =
  /** Tell this session about the other one, with the person's sentence. The other one gets a request of its own. */
  | { act: "introduce"; with: string; text: string }
  /** Invite a terminal, as the pane's Send invitation does. `conversation` is the CLI's own id for it. */
  | { act: "pair"; cli: string; conversation: string }
  | { act: "unpair"; cli: string; conversation: string }
  | { act: "machine-join"; found: string }
  | { act: "machine-accept" | "machine-refuse"; ask: string }
  | { act: "machine-leave" | "machine-line" }
  | { act: "machine-paste"; text: string }
  | { act: "machine-invite"; kind: "one" | "several" }
  | { act: "machine-invite-end" }
  | { act: "machine-ask"; ask: boolean }
  | { act: "machine-remove"; machine: string }
  /** session: one open here, or "new" for the sessions that start from now. */
  | { act: "machine-share"; session: string; share: boolean }
  | { act: "machine-rename"; text: string }
  /** A machine heard nearby, by near: its id. Where to reach its relay comes from this machine's announcer, not the page. */
  | { act: "machine-near-accept"; near: string; address: string; port: number; pin: string; machine: string }
  /** key and machine: who is blocked here once refused. */
  | { act: "machine-near-refuse"; near: string; address: string; port: number; pin: string; key: string; machine: string }
  | { act: "machine-near-unblock"; near: string; key: string }
  | { act: "machine-near-invite"; near: string; key: string; machine: string }
  | { act: "machine-near-end"; near: string; key: string }
  | { act: "app-answer"; ask: string; allow: boolean }
  /** Revoke a paired app, as /shipgang unshare does. */
  | { act: "unshare"; app: string };

export type LiveAnswer = {
  id: string;
  at: number;
  /** queued: taken, waiting for the turn under way. Never "done" before it happened. */
  state: "queued" | "done" | "refused";
  say?: string;
  line?: string;
};

export type LivePair = {
  cli: string;
  conversation: string;
  name: string;
  state: "waiting" | "joined" | "refused" | "timed-out" | "ended";
  since: number;
};

/**
 * alias: the name the app asks for. paired: it may ask until unshared; open: Local lets every app ask, and this one named itself so; asking: id and matching code of the open request.
 * connected: the session listens now, so the app can reach it. asked: its last question, or its ask to pair.
 */
export type LiveApp = { name: string; alias: string; state: "paired" | "open" | "asking"; connected?: true; asked?: number; id?: string; code?: string };

/** id: the connector's address, whose prefix names the connector. at: when they last talked; asks: since when its question waits here. */
export type LiveContact = { id: string; name: string; at: number; asks?: number };

export type LiveAsk = {
  kind: "permission" | "question";
  since: number;
  /** Who can answer: Claude itself, or only the person in the pane. */
  by: "claude" | "person";
  text: string;
};
