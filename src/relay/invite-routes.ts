// The owner's calls for invites, as the Machines page of the machine that hosts makes them.
import { hostname, networkInterfaces } from "node:os";
import { inviteWord } from "../../sdk/src/invite.ts";
import { kindOf } from "../../sdk/src/relay.ts";
import { showCode } from "./invites.ts";
import type { Members } from "./members.ts";
import { machineName } from "./words.ts";

type Route = (d: Record<string, unknown>) => object;
type Where = () => { hosts: string[]; port: number; pin: string };

const BAD = 400;
const NOT_FOUND = 404;
const kindName = (kind: string) => kind === "one" ? "one machine" : "several machines";
// Enough for Tailscale, the LAN and a few more, and the pasted line stays short.
const ADDRESSES_MAX = 8;
// Container and VM bridges are private addresses too, but no other machine reaches them.
const BRIDGE = /^(?:docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel|podman|lxc|lxd|bridge)/;
const bridged = (a: string) => Object.entries(networkInterfaces()).some(([name, list]) => BRIDGE.test(name) && list?.some(n => n.address === a));
/** Tailscale, then the LAN, then bridges; IPv4 before IPv6 in each. */
const rank = (a: string) => (kindOf(a) === "tailscale" ? 0 : bridged(a) ? 4 : 2) + (a.includes(":") ? 1 : 0);

export function inviteRoutes(members: Members, where: Where, say: (text: string) => void): Record<string, Route> {
  let host = machineName(hostname().split(".")[0]);
  // What others reach it at; a relay that listens on this machine alone can be joined only from here.
  const invited = () => {
    const { hosts } = where();
    const out = hosts.filter(h => kindOf(h) !== "this machine");
    return (out.length ? out : hosts).toSorted((a, b) => rank(a) - rank(b)).slice(0, ADDRESSES_MAX);
  };
  const routeKind = (a: string) => kindOf(a) === "tailscale" ? { route: "tailscale" as const } : kindOf(a) === "LAN" ? { route: "lan" as const } : {};
  const line = () => {
    const { port, pin } = where();
    return "/shipgang join " + inviteWord({ host, addresses: invited(), port, code: showCode(members.invites.shown()!.letters), pin });
  };
  const info = () => {
    const i = members.invites.info(Date.now());
    return i && { ...i, addresses: invited().map(a => ({ address: a, ...routeKind(a) })) };
  };
  return {
    "/admin/invite": d => {
      if (d.kind !== "one" && d.kind !== "several") return { status: BAD, say: "kind is one or several." };
      if (d.kind === "one") members.newCode(); else members.newSeveral();
      if (typeof d.host === "string") host = machineName(d.host);
      say("An invite for " + kindName(d.kind) + " is open.");
      return { join: line(), invite: info() };
    },
    // The open invite's line, for a card drawn again; none once it ended.
    "/admin/invited": () => info()?.state === "open" ? { join: line(), invite: info() } : { status: NOT_FOUND, say: "No invite is open: Add a machine makes one." },
    "/admin/invite-end": () => {
      const kind = members.endInvite();
      if (kind) say("The invite for " + kindName(kind) + " ended.");
      return { invite: info() };
    },
    "/admin/ask": d => {
      if (typeof d.on !== "boolean") return { status: BAD, say: "on is true or false." };
      members.setAsk(d.on);
      return { ask: d.on };
    },
    "/admin/asking": () => {
      const i = info();
      return { asking: members.asking(Date.now()), ...i && { invite: i } };
    },
    /** For the startup banner and the code command. */
    "/admin/invite-line": () => ({ join: line() }),
    // A machine this one's person saw nearby and invited: only an Accept it signs gets in, for ten minutes.
    "/admin/near-invite": d => {
      if (typeof d.key !== "string" || !/^[\da-f]{64}$/.test(d.key)) return { status: BAD, say: "key is the machine's public key, in hex." };
      const near = members.near.invite(d.key, d.machine, Date.now(), d.by);
      say("An invitation for " + near.machine + " is open.");
      return { near };
    },
    "/admin/near-end": d => {
      const ended = members.near.end(d.key, Date.now());
      if (ended) say("The invitation was taken back.");
      return ended ? { ended } : { status: NOT_FOUND, say: "No invitation for that machine is open." };
    },
  };
}
