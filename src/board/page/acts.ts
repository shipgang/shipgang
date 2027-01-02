// What the person asked for from the page, until every session that took it has answered.
import type { Answer, Pair, Party } from "../view.ts";

export type Placed = { key: string; id: string } | { key: string; busy: true } | { key: string; refused: string };

/** names: who each placed entry went to, in the same order; empty for a machine act, whose taker is not the point. */
export type Sent = { placed: readonly Placed[]; names: readonly string[]; at: number; done: string; doing: string };

/** failed: a side did not do it, so the line stays until the next act. */
export type Outcome = { text: string; busy: boolean; line?: string; late: string[]; failed?: true };

/** A session that has not taken a request within this long is refused it, if it ever takes it. */
export const REQUEST_MS = 30_000;

type Side = { name: string; ok?: boolean; say?: string; line?: string; id?: string };

function side(placed: Placed, name: string, answers: ReadonlyMap<string, Answer>, late: boolean): Side {
  if ("busy" in placed) return { name, ok: false, say: "another request waits there; try again in a moment" };
  if ("refused" in placed) return { name, ok: false, say: placed.refused };
  const answer = answers.get(placed.id);
  if (answer?.state === "done") return { name, ok: true, say: answer.say, line: answer.line };
  if (answer?.state === "refused") return { name, ok: false, say: answer.say };
  return late ? { name, ok: false, say: "it did not take it within 30 s", id: placed.id } : { name, id: placed.id };
}

const sentence = (text: string) => text.replace(/([^.!?…])$/, "$1.");
const both = (names: readonly string[]) => names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";

/** One line for the person: busy until every side answered, then what truly happened to each. */
export function outcome(sent: Sent, answers: readonly Answer[], now: number): Outcome {
  const byId = new Map(answers.map((a) => [a.id, a]));
  const late = now - sent.at > REQUEST_MS;
  const sides = sent.placed.map((p, i) => side(p, sent.names[i] ?? "", byId, late));
  const lateIds = late ? sides.flatMap((s) => (s.ok === false && s.id ? [s.id] : [])) : [];
  const waiting = sides.filter((s) => s.ok === undefined);
  if (waiting.length) {
    // What is going on, until one side answers; then who is still to answer.
    const who = both(waiting.map((s) => s.name).filter(Boolean));
    const text = waiting.length === sides.length || !who ? sent.doing : `${both(sides.filter((s) => s.ok).map((s) => s.name))} got it; waiting for ${who}…`;
    return { text, busy: true, late: [] };
  }
  const good = sides.filter((s) => s.ok);
  const bad = sides.filter((s) => !s.ok);
  const line = good.find((s) => s.line)?.line;
  const said = good.map((s) => (s.name && s.say ? `${s.name}: ${s.say}` : s.say ?? "")).filter(Boolean).join("; ");
  if (!bad.length) return { text: line && !said ? "" : sentence(sent.done || said || "Done"), busy: false, line, late: [] };
  const why = (s: Side) => (s.name ? `${s.name} did not: ${s.say ?? "no reason given"}` : s.say ?? "It did not work");
  const text = good.length ? `${both(good.map((s) => s.name))} got it; ${bad.map(why).join("; ")}` : bad.map(why).join("; ");
  return { text: sentence(text.replace(/^(.+?) did not:/, good.length ? "$1 did not:" : "$1 did not take it:")), busy: false, line, late: lateIds, failed: true };
}

/** A lasting link the map draws: joined, or asked for and not yet answered. */
export const lasting = (pair: Pair) => pair.state === "waiting" || pair.state === "joined";

export type Reach =
  | { act: "introduce"; words: string }
  | { act: "pair"; words: string }
  | { act: "unpair"; words: string; conversation: string }
  | { why: string };

/** Why this Claude session offers no drag, or nothing when it can take one. */
export function gripWhy(party: Party): string | undefined {
  if (!party.live) return "It can be linked once its messages show here: quit it and start it again with claude --resume.";
  // A session gets takes a second or two after it starts; later it is an older ShipGang, or another hook took over its watch list.
  if (!party.takes) return "This session can't take links now. Restart it with claude --resume; if that doesn't help, update ShipGang.";
  return undefined;
}

/** What letting go of `from` on `to` does, said once with both names, so no target has to carry words over its own name. */
export function reach(from: Party, to: Party, pairs: readonly Pair[], name: (party: Party) => string = (p) => p.name): Reach {
  const [a, b] = [name(from), name(to)];
  if (from.key === to.key) return { why: "That is the one you are dragging." };
  if (to.kind === "claude") {
    const why = gripWhy(to);
    return why ? { why } : { act: "introduce", words: `Introduce ${a} and ${b}` };
  }
  if (to.kind === "agent") return { why: `It runs inside another session; link that session instead.` };
  const linked = pairs.find((p) => p.from === from.key && p.to.key === to.key && lasting(p));
  if (linked) return { act: "unpair", words: `Cut the link between ${a} and ${b}`, conversation: linked.conversation };
  if (!to.pairs) return { why: "ShipGang cannot see this terminal's conversation, so it cannot link it." };
  return { act: "pair", words: `${a} can hand work to ${b}` };
}

/** What a cut asks first, and what its own button then sends. on: the session that takes it; conversation or app: what it is linked to. */
export function cutQuestion({ on, a, b, app, conversation }: Partial<Record<string, string>>, name: (key: string) => string) {
  if (!on || !a || !b || !(app || conversation)) return undefined;
  const [x, y] = [name(a), name(b)];
  const send = app
    ? { input: { act: "unshare", on, app }, doing: `Cutting ${app}'s wire to ${x}…`, done: `${app} may no longer ask ${x}` }
    : { input: { act: "unpair", on, conversation }, doing: `Cutting the link between ${x} and ${y}…`, done: `${x} and ${y} are no longer linked` };
  return { yes: "Cut", act: { ...send, names: [x], anchor: on },
    text: app ? `Cut ${app} off from ${x}? It can ask nothing more there unless you allow it again.` : `Cut the link between ${x} and ${y}? ${x} can no longer hand work to ${y}.` };
}
