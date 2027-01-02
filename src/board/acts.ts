import { dirname } from "node:path";
import { ALLOW_DWELL_MS } from "../../plugin/shared/limits.ts";
import { isRecord as record } from "../../sdk/src/protocol.ts";
import { REQUEST_MS, type LiveAct, type LiveFile } from "../live/format.ts";
import { setFind } from "../live/find.ts";
import { placeRequest, withdrawRequest } from "../live/requests.ts";
import { pairable, type Joiner } from "./join.ts";
import type { Ask } from "./view.ts";
import { machineRequest } from "./machines.ts";

export type Placed = { key: string; id: string } | { key: string; busy: true } | { key: string; refused: string };

const invalid = (message: string) => Object.assign(new Error(message), { code: "invalid_params" });

/** What a drop asks for, checked against the board the door last built: a page names parties, never a file or a process. */
export function boardActs(folder: string, joiner: Joiner) {
  let shown = new Map<string, number>();
  const placed = new Map<string, { instance: string; dev: number; ino: number; at: number }>();
  const taker = (key: unknown) => {
    const f = typeof key === "string" ? joiner.files.get(key) : undefined;
    if (!f?.takes) throw invalid("that session takes no requests now");
    return f;
  };
  const place = (key: string, f: LiveFile, act: LiveAct): Placed => {
    let r;
    try { r = placeRequest(folder, f.instance, act); } catch { return { key, refused: "not placed" }; }
    if ("busy" in r) return { key, busy: true };
    placed.set(r.id, { instance: f.instance, dev: r.dev, ino: r.ino, at: Date.now() });
    return { key, id: r.id };
  };
  const prune = () => { for (const [id, p] of placed) if (Date.now() - p.at > 2 * REQUEST_MS) placed.delete(id); };

  return {
    // Start the pause when this door returns the request, not when an app first asked.
    shown(asks: Ask[]) {
      const next = new Map<string, number>();
      for (const a of asks) if (a.kind === "pairing") {
        const key = a.key + "/" + a.id;
        next.set(key, shown.get(key) ?? performance.now());
      }
      shown = next;
    },
    act(input: unknown): { placed: Placed[] } {
      prune();
      if (!record(input) || typeof input.act !== "string") throw invalid("act needs an act");
      const { act, on, to, text, conversation, app, kind, ask, find, session, share } = input;
      // The door's own: it works with no session open, and every session's server reads it.
      if (act === "machine-find") {
        if (typeof find !== "boolean" || !joiner.machines?.find(n => n.key === on)?.acts.includes(act)) throw invalid("machine-find needs find true or false on m:here");
        setFind(dirname(folder), find);
        return { placed: [] };
      }
      if (act === "introduce") {
        const from = taker(on);
        if (on === to) throw invalid("introduce needs two sessions");
        const other = taker(to);
        if (typeof text !== "string") throw invalid("introduce needs the sentence");
        return { placed: [place(on as string, from, { act, with: other.instance, text }), place(to as string, other, { act, with: from.instance, text })] };
      }
      if (act === "pair") {
        const from = taker(on);
        const o = typeof to === "string" ? joiner.hosts.get(to) : undefined;
        if (!pairable(o)) throw invalid("pair needs a terminal the host shows with its session");
        return { placed: [place(on as string, from, { act, cli: o.agent, conversation: o.sessionId })] };
      }
      if (act === "unpair") {
        const from = taker(on);
        const p = from.pairs?.find(x => x.conversation === conversation);
        if (!p) throw invalid("that session has no such pair");
        return { placed: [place(on as string, from, { act, cli: p.cli, conversation: p.conversation })] };
      }
      if (act === "app-answer") {
        const from = taker(on);
        if (typeof input.allow !== "boolean") throw invalid("app-answer needs a boolean decision");
        const request = from.apps?.find(a => a.state === "asking" && a.id && a.id === ask);
        const since = request && shown.get(on + "/" + request.id);
        if (!request?.id || since === undefined) throw invalid("no such pairing request in this session");
        if (input.allow && performance.now() - since < ALLOW_DWELL_MS) throw invalid("Read the request first");
        return { placed: [place(on as string, from, { act, ask: request.id, allow: input.allow })] };
      }
      if (act === "unshare") {
        const from = taker(on);
        if (!from.apps?.some(a => a.name === app && a.state === "paired")) throw invalid("that app is not paired with that session");
        return { placed: [place(on as string, from, { act, app: app as string })] };
      }
      if (act.startsWith("machine-")) {
        const owner = joiner.machineOwner ? joiner.files.get("i:" + joiner.machineOwner) : undefined;
        if (!owner?.takes) throw invalid("no session looks after machines now");
        const fields = machineRequest(joiner.machines, { act, on, text, kind, ask, session, share }, joiner.nearby);
        if (!fields) throw invalid("that machine does not offer that now");
        return { placed: [place(on as string, owner, { act, ...fields } as LiveAct)] };
      }
      throw invalid("unknown act");
    },
    /** true: the session never saw it. */
    withdraw(id: unknown) {
      const p = typeof id === "string" ? placed.get(id) : undefined;
      if (!p) return { withdrawn: false };
      placed.delete(id as string);
      return { withdrawn: withdrawRequest(folder, p.instance, { ...p, id: id as string }) === "withdrawn" };
    },
  };
}
