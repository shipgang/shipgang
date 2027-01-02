import type { Party } from "./view.ts";

/** Orca's agent states, as Orca's worker and its CLI both give them. */
export const orcaState = (s: unknown): Party["state"] => s === "working" ? "working" : s === "done" ? "quiet" : "waiting";

/** One agent the host itself shows, such as an Orca terminal. */
export type HostAgent = {
  /** The host's own handle for it; the board never takes one from a file. */
  id: string;
  project: string;
  title: string | null;
  agent: string | null;
  state: Party["state"];
  since: number;
  sessionId: string | null;
  opens: boolean;
};

/** What a door adds to the board: Orca's worker, or the web server with no agents of its own. */
export type Host = {
  /** What it shows now. Asked on every refresh; the host decides how much to ask again. */
  agents(): Promise<HostAgent[]>;
  /** Goes to an agent it listed, only if it still shows it there now. */
  open(agent: HostAgent): Promise<boolean>;
  /** Called when its list may have changed. */
  listen?(changed: () => void): void;
};
