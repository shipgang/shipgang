// The invite card is drawn on the board and on the Machines page in the terminal; both read these words, so the two never differ.
const MINUTE = 60_000;
const HOUR_MINUTES = 60;

export type InviteCard = { kind: "one" | "several"; state: "open" | "used" | "expired" | "ended"; until: number; joined: readonly { machine: string }[] };

export const PASTE = "On the other machine, paste this into Claude Code, or into Have an invite? on its board.";
export const SEVERAL = "For several machines";
export const ASK = "Ask me before a machine joins";
export const ASK_HINT = "A machine that asks waits here, both screens show the same code, and nothing is shared until you press Accept.";
export const SHARED = "All machines here can message each other's shared sessions.";
export const ROUTE = { lan: "LAN", tailscale: "Tailscale" } as const;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** To the nearest minute, so a new ten-minute invite says ten, not nine a moment after it is made. */
export function timeLeft(until: number, now: number): string {
  const minutes = Math.round((until - now) / MINUTE);
  if (minutes < 1) return "less than a minute left";
  return minutes < HOUR_MINUTES ? `${plural(minutes, "minute")} left` : `${plural(Math.floor(minutes / HOUR_MINUTES), "hour")} left`;
}

export function cardSays(card: InviteCard, now: number): string {
  if (card.state === "used") return `Used: ${card.joined[0]?.machine ?? "a machine"} joined with it.`;
  if (card.state === "expired") return "This invite ran out. Machines already in stay in.";
  if (card.state === "ended") return "Ended. Machines already in stay in.";
  const left = timeLeft(card.until, now);
  const joined = card.kind === "several" && card.joined.length ? ` Joined with it: ${card.joined.map((j) => j.machine).join(", ")}.` : "";
  return (card.kind === "one" ? `Works once, ${left}.` : `Works for several machines, ${left}.`) + joined;
}

/** Said only when the invite cannot work: the relay then gives this machine's own address, which has no route. */
export const unreachable = (addresses: readonly { route?: "lan" | "tailscale" }[]) =>
  addresses.length && !addresses.some((a) => a.route) ? "Other machines cannot reach this one: it has no LAN or Tailscale address." : undefined;
