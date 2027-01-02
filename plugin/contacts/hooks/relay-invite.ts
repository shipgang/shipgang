import type { EngineInterface } from "claude-code";
import type { Here } from "./deliver";
import { joined, type Relay } from "./relay-net";
import { hostAdmin, hostHere, inviteOf } from "./relay-host";

export type { InviteInfo } from "./relay-host";

type Said = { ok: true; line: string; until: number } | { ok: false; say: string };

const NOT_HOSTING = "This machine hosts no relay now: Add a machine starts one.";

function said(r: { status: number; body: Record<string, unknown> } | undefined, fallback: string): Said {
  const invite = inviteOf(r?.body.invite);
  return r?.status === 200 && typeof r.body.join === "string" && invite?.state === "open"
    ? { ok: true, line: r.body.join, until: invite.until }
    : { ok: false, say: typeof r?.body.say === "string" ? r.body.say : fallback };
}

/** Hosting starts by itself; the relay opens the invite under this machine's name there. */
export async function inviteHere($: EngineInterface, here: Here, relay: Relay, kind: "one" | "several"): Promise<Said> {
  const h = await hostHere($, here, relay);
  if (!h.ok) return h;
  const j = await joined($).catch(() => undefined);
  return said(await hostAdmin($, "/admin/invite", { kind, ...(j?.machine && { host: j.machine }) }), "The relay did not open an invite. Try again.");
}

export async function invitedLine($: EngineInterface) {
  return said(await hostAdmin($, "/admin/invited"), NOT_HOSTING);
}

export async function endInvite($: EngineInterface): Promise<{ ok: boolean; say: string }> {
  const r = await hostAdmin($, "/admin/invite-end");
  return r?.status === 200 ? { ok: true, say: "The invite ended. The machines it let in stay." } : { ok: false, say: NOT_HOSTING };
}

export async function askFirst($: EngineInterface, on: boolean): Promise<{ ok: boolean; say: string }> {
  const r = await hostAdmin($, "/admin/ask", { on });
  if (r?.status !== 200) return { ok: false, say: NOT_HOSTING };
  return { ok: true, say: on ? "A machine that joins now waits until you accept it here." : "A machine with an invite joins at once." };
}

/** Its key stops working from now on; what it was already sent stays with it. */
export async function removeHere($: EngineInterface, machine: string): Promise<{ ok: boolean; say: string }> {
  const r = await hostAdmin($, "/admin/remove", { machine });
  const say = typeof r?.body.say === "string" ? r.body.say : undefined;
  return r?.status === 200 ? { ok: true, say: say ?? machine + " is removed." } : { ok: false, say: "Not removed: " + (say ?? "the relay did not answer. Try again.") };
}
