import { strict as assert } from "node:assert";
import { test } from "node:test";
import { ago, counts, displayNames, receivers, talkItems } from "../src/board/page/model.ts";
import { cutQuestion, gripWhy, outcome, reach, REQUEST_MS } from "../src/board/page/acts.ts";
import { type Box, inOrder, routesOf } from "../src/board/page/lines.ts";
import { type Point, type Runs, wayRound } from "../src/board/page/route.ts";
import { boardLayout, tiesOf, hueOf, keepMemory, keptMemory, memory, OUTSIDE } from "../src/board/page/zones.ts";
import { busy, crowd, full, linking, questions, sample, sharing, withRow } from "./orca-panel-fixture.ts";
import { answerWhere, appAnswer, askKey } from "../src/board/page/asks.ts";
import { beforeSend, oldCard } from "../src/board/page/invite.ts";
import { cardSays, timeLeft } from "../plugin/shared/invite-words.ts";
import { tipHolds } from "../src/board/page/link.ts";
import { LOST, peekOfShare, sharedWords, shareLines, sharesWords } from "../src/board/page/shares.ts";
import { peekAt, peeker, peekWords, POINT_MS } from "../src/board/page/peek.ts";
import { nearbyText, standsAlready } from "../src/board/page/nearby.ts";
import type { Board, Card, Machine, Row } from "../src/board/view.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const row = (id: string, minutesAgo: number, from: string, ...to: string[]): Row =>
  ({ id, at: NOW - minutesAgo * MIN, kind: "message", from, to: to.map((key) => ({ key, name: key })), text: id });
const everyKey = (layout: ReturnType<typeof boardLayout>) => [
  ...layout.zones.flatMap((z) => [...(z.hub ? [z.hub] : []), ...z.left, ...z.right, ...z.folded]),
  ...layout.pills.flatMap((p) => p.parties.map((party) => party.key)),
];

test("equal names get their project so rows stay readable", () => {
  const board = { revision: 1, parties: [
    { key: "k1", kind: "claude", name: "claude", project: "shop", state: "working", since: NOW, live: true, opens: true },
    { key: "k2", kind: "claude", name: "claude", project: "blog", state: "working", since: NOW, live: true, opens: true },
  ] as const, talk: [], asks: [] };
  const names = displayNames({ ...board, parties: [...board.parties] }, [...board.parties]);
  assert.deepEqual([names.get("k1"), names.get("k2")], ["claude · shop", "claude · blog"]);
});

test("talk is one list by time, with the seen line once and silences between", () => {
  const items = talkItems([row("a1", 2, "x", "y"), row("b1", 4, "p", "q"), row("a2", 12, "y", "x"), row("a3", 20, "x", "y")], NOW - 15 * MIN);
  assert.deepEqual(items.map((item) => item.type), ["row", "row", "silence", "row", "silence", "seen", "row"]);
  assert.deepEqual(talkItems([row("a", 20, "x", "y")], NOW - 10 * MIN).map((item) => item.type), ["row"]);
  const board = sample(NOW);
  const broadcast = board.talk.find((r) => r.to.length === 7)!;
  assert.equal(receivers(broadcast, new Map()), "7 sessions");
  assert.equal(talkItems(board.talk, undefined).filter((item) => item.id === broadcast.id).length, 1);
});

test("a project keeps its colour wherever and whenever it is drawn", () => {
  assert.equal(hueOf("kiln-hub"), hueOf("kiln-hub"));
  const hues = new Set(["kiln-hub", "lumen", "fig-orchard", "moss-invoices", "quillpay", "project-a"].map(hueOf));
  assert.ok(hues.size >= 4);
});

test("busy projects get a zone, idle ones a pill with a count, and everyone is drawn once", () => {
  const board = full(NOW);
  const layout = boardLayout(board, memory(), new Set(), NOW);
  assert.deepEqual(layout.zones.map((z) => z.label), ["kiln-hub", "lumen"]);
  assert.ok(layout.pills.every((p) => p.parties.length > 0 && p.parties.every((party) => party.state === "quiet")));
  const keys = everyKey(layout);
  assert.equal(new Set(keys).size, keys.length, "nobody twice: a linked terminal sits once, beside its session");
  const wanted = [...board.parties.map((p) => p.key), ...board.apps!.map((a) => a.key), ...board.contacts!.map((c) => c.key)];
  assert.deepEqual([...keys].sort(), wanted.sort());
  const kiln = layout.zones.find((z) => z.label === "kiln-hub")!;
  assert.equal(kiln.hub, "kiln-hub");
  assert.ok([...kiln.left, ...kiln.right].includes("codex-term"));
  assert.ok([...kiln.left, ...kiln.right].includes("p:ledger-bot"));
  assert.ok(!layout.zones.some((z) => z.key === OUTSIDE));
});

test("a project that only waits since days comes last, and stays there while the page is open", () => {
  const board = crowd(NOW);
  const mem = memory();
  const names = (b: Board, at: number) => boardLayout(b, mem, new Set(), at).zones.map((z) => z.label);
  const first = names(board, NOW);
  assert.equal(first.at(-1), "posterbox");
  assert.equal(first[0], "lumen", "who waits since minutes is first");
  const woke = { ...board, parties: board.parties.map((p) => (p.key === "old0" ? { ...p, state: "working" as const } : p)) };
  assert.deepEqual(names(woke, NOW + MIN), first);
  assert.deepEqual(names(board, NOW + 2 * 24 * 60 * MIN), first, "nor when another wait gets old");
  assert.notEqual(boardLayout(woke, memory(), new Set(), NOW).zones.at(-1)!.label, "posterbox");
});

test("who waits for the person is not counted as working", () => {
  const n = counts(crowd(NOW).parties);
  assert.deepEqual([n.working, n.waiting], [7, 4]);
  assert.equal(ago(177 * 60 * MIN), "7d");
});

test("places hold while the same people go on talking", () => {
  const board = full(NOW);
  const mem = memory();
  const before = boardLayout(board, mem, new Set(), NOW).zones;
  const next = withRow(board, { id: "n1", at: NOW, kind: "message", from: "kiln-w4", to: [{ key: "kiln-w3", name: "kiln-w3" }], text: "done" });
  assert.deepEqual(boardLayout(next, mem, new Set(), NOW + MIN).zones, before);
  // The new voice in kiln talks far more than the hub, and still the hub stays in the middle.
  const loud = [...Array(6)].map((_, i) => ({ id: `l${i}`, at: NOW + i, kind: "message" as const, from: "kiln-w4", to: [{ key: `kiln-w${1 + (i % 3)}`, name: "x" }], text: "x" }));
  const after = boardLayout({ ...next, talk: [...loud, ...next.talk] }, mem, new Set(), NOW + 2 * MIN).zones;
  assert.equal(after.find((z) => z.label === "kiln-hub")!.hub, "kiln-hub");
});

test("two projects in one zone keep its name and place, whichever of them works", () => {
  const one = (name: string, state: "working" | "quiet") => ({ key: name, kind: "claude" as const, name, project: name, state, live: true, opens: false });
  const board = (api: "working" | "quiet", web: "working" | "quiet"): Board => ({ revision: 1, parties: [one("shop-web", web), one("shop-api", api), one("notes", "working")], talk: [row("r", 1, "shop-api", "shop-web")], asks: [] });
  const mem = memory();
  const first = boardLayout(board("working", "quiet"), mem, new Set(), NOW).zones.map((z) => [z.key, z.title, z.hue]);
  assert.deepEqual(first.map(([, title]) => title), ["shop-api, shop-web", "notes"]);
  assert.deepEqual(boardLayout(board("quiet", "working"), mem, new Set(), NOW).zones.map((z) => [z.key, z.title, z.hue]), first);
  assert.equal(boardLayout(board("working", "working"), mem, new Set(), NOW).zones.length, 3, "both at work, each has its own");
  assert.deepEqual(boardLayout(board("quiet", "working"), mem, new Set(), NOW).zones.map((z) => [z.key, z.title, z.hue]), first);
});

test("a crowded zone folds its idle members behind one press, and opens in place", () => {
  const board: Board = { ...busy(NOW), talk: [] };
  board.parties = board.parties.map((p) => (p.project === "project-0" ? p : { ...p, state: "quiet" as const }));
  board.parties.push(...Array.from({ length: 9 }, (_, i) => ({ ...board.parties[0]!, key: `extra-${i}`, name: `extra-${i}`, state: "quiet" as const })));
  const shut = boardLayout(board, memory(), new Set(), NOW).zones[0]!;
  assert.ok(shut.folded.length > 0);
  const opened = boardLayout(board, memory(), new Set([shut.key]), NOW).zones[0]!;
  assert.equal(opened.folded.length, 0);
  assert.equal(opened.left.length + opened.right.length, shut.left.length + shut.right.length + shut.folded.length);
});

test("a result says what is going on until every side answers, and who got it when one did not", () => {
  const sent = { placed: [{ key: "a", id: "r1" }, { key: "b", id: "r2" }], names: ["x", "y"], at: NOW, done: "x and y were introduced", doing: "Introducing x and y…" };
  const answer = (id: string, state: "done" | "refused", say: string) => ({ key: "k", id, at: NOW, state, say });
  assert.deepEqual(outcome(sent, [], NOW), { text: "Introducing x and y…", busy: true, late: [] });
  assert.match(outcome(sent, [answer("r1", "done", "told")], NOW).text, /^x got it; waiting for y/);
  const mixed = outcome(sent, [answer("r1", "done", "told"), answer("r2", "refused", "that session cannot be reached")], NOW);
  assert.deepEqual([mixed.text, mixed.busy], ["x got it; y did not: that session cannot be reached.", false]);
  assert.equal(outcome(sent, [answer("r1", "done", "told"), answer("r2", "done", "told")], NOW).text, "x and y were introduced.");
  const late = outcome(sent, [answer("r1", "done", "told")], NOW + REQUEST_MS + 1);
  assert.deepEqual([late.busy, late.late], [false, ["r2"]]);
  assert.equal(outcome({ ...sent, placed: [{ key: "a", busy: true }] }, [], NOW).busy, false);
});

test("a drag offers only what the target can take, and says why not", () => {
  const board = linking(NOW);
  const at = (key: string) => board.parties.find((p) => p.key === key)!;
  assert.equal(gripWhy(at("kiln-w2")), undefined);
  assert.ok(gripWhy(at("kiln-vega")));
  assert.deepEqual(reach(at("kiln-w2"), at("kiln-w4"), board.pairs!), { act: "introduce", words: "Introduce kiln-w2 and kiln-w4" });
  assert.equal((reach(at("kiln-w2"), at("codex-term"), board.pairs!) as { act: string }).act, "pair");
  assert.equal((reach(at("kiln-w1"), at("codex-term"), board.pairs!) as { act: string }).act, "unpair");
  for (const key of ["zsh", "codex", "kiln-vega", "kiln-lyra", "kiln-w2"]) assert.ok("why" in reach(at("kiln-w2"), at(key), board.pairs!), key);
});

test("an invite never promises time it does not have, and says who a used one let in", () => {
  assert.equal(timeLeft(NOW + 10 * MIN - 200, NOW), "10 minutes left");
  assert.equal(timeLeft(NOW + 1.4 * MIN, NOW), "1 minute left");
  assert.equal(timeLeft(NOW + 20_000, NOW), "less than a minute left");
  assert.equal(timeLeft(NOW + 119 * MIN, NOW), "1 hour left");
  assert.equal(timeLeft(NOW + 24 * 60 * MIN, NOW), "24 hours left");
  const card: Card = { kind: "one", state: "used", until: NOW, ask: false, joined: [{ machine: "desk", at: NOW }], addresses: [] };
  assert.equal(cardSays(card, NOW), "Used: desk joined with it.");
  assert.match(cardSays({ ...card, kind: "several", state: "open", until: NOW + 3 * MIN }, NOW), /^Works for several machines, 3 minutes left\. Joined with it: desk\.$/);
});

test("a machine nearby says how an invitation ended only while it is news", () => {
  const m = (state: NonNullable<Machine["invited"]>["state"], until: number): Machine =>
    ({ key: "n:1", name: "attic", state: "nearby", sessions: [], acts: ["machine-invite"], invited: { state, until, code: "305 771" } });
  assert.equal(nearbyText(m("refused", NOW - 50 * MIN), NOW).note, "attic refused the invitation.");
  assert.equal(nearbyText(m("expired", NOW - 59 * MIN), NOW).words, "invitation ran out");
  assert.deepEqual(nearbyText(m("expired", NOW - 61 * MIN), NOW), { words: "nearby", note: "" });
  assert.deepEqual(nearbyText(m("ended", NOW + 5 * MIN), NOW), { words: "nearby", note: "" });
});

test("a question the board cannot answer names the terminal and project to answer it in", () => {
  const board = questions(NOW);
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const names = new Map(board.parties.map((p) => [p.key, p.name]));
  const ask = (key: string) => board.asks.find((a) => a.key === key)!;
  assert.equal(answerWhere(ask("codex"), names, parties), "Answer it in kiln-w1's terminal (project kiln-hub)");
});

test("cards keep their places over a reload, and a new one takes a place of its own", () => {
  const stored = new Map<string, string>();
  const store = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) };
  const board = full(NOW);
  const keys = new Set(board.parties.map((p) => p.key));
  const first = memory();
  const before = boardLayout(board, first, new Set(), NOW);
  keepMemory(first, store, keys, "");
  const again = keptMemory(store);
  assert.deepEqual(boardLayout(board, again, new Set(), NOW).zones, before.zones);
  const gone = board.parties[0]!.key;
  const fewer = new Set([...keys].filter((k) => k !== gone));
  keepMemory(again, store, fewer, "");
  const later = keptMemory(store);
  assert.equal(later.rank.has(gone), false);
  boardLayout({ ...board, parties: [...board.parties, { ...board.parties[1]!, key: "fresh", name: "fresh" }] }, later, new Set(), NOW);
  assert.equal(new Set(later.rank.values()).size, later.rank.size);
  assert.equal(keptMemory({ getItem: () => "not json", setItem: () => undefined }).rank.size, 0);
});

test("the old invite says nothing once End now or a new invite is pressed, and comes back if that fails", () => {
  const used: Card = { kind: "one", state: "used", until: NOW + 10 * MIN, ask: false, joined: [{ machine: "desk", at: NOW - MIN }], addresses: [] };
  const making = beforeSend({ open: true }, "machine-invite", used.until);
  assert.equal(oldCard(making, used, true), true);
  assert.equal(oldCard(making, used, false), false);
  assert.equal(oldCard(making, { ...used, state: "open", until: NOW + 20 * MIN }, true), false);
  const open: Card = { ...used, state: "open", joined: [] };
  const ending = beforeSend({ open: true, line: "/shipgang join x", until: open.until }, "machine-invite-end", open.until);
  assert.equal(ending.line, undefined);
  assert.equal(oldCard(ending, open, false), true);
  assert.equal(oldCard(ending, { ...open, state: "ended" }, false), false);
});

test("two apps asking in one session get a card each, and each Allow answers its own app", () => {
  const ask = (id: string, app: string) => ({ key: "kiln-w2", kind: "pairing" as const, since: NOW, text: `${app} asks to pair with @kiln-w2`, id, app });
  const [a, b] = [ask("a-1", "ledger-bot"), ask("a-2", "linear")];
  assert.notEqual(askKey(a, false), askKey(b, false));
  assert.deepEqual([a, b].map((x) => appAnswer(x, "kiln-w2", true).input), [
    { act: "app-answer", on: "kiln-w2", ask: "a-1", allow: true },
    { act: "app-answer", on: "kiln-w2", ask: "a-2", allow: true },
  ]);
});

test("a machine that joined and was removed is a machine nearby again, not one that joined", () => {
  const near: Machine = { key: "n:1", name: "desk", state: "nearby", sessions: [], acts: [], invited: { state: "joined", until: NOW + 5 * MIN } };
  assert.equal(nearbyText(near, NOW).words, "joined");
  assert.equal(nearbyText({ ...near, acts: ["machine-invite"] }, NOW).words, "nearby");
});

test("a machine that asks to join or just joined stands once, and another of its name stays", () => {
  const near: Machine = { key: "n:1", name: "desk", state: "nearby", sessions: [], acts: ["machine-invite"], from: { address: "192.0.2.7" } };
  const asks: Machine = { key: "q:1", name: "desk", state: "asking", sessions: [], acts: [], from: { address: "192.0.2.7:5021" } };
  const member: Machine = { key: "m:desk", name: "desk", state: "offline", sessions: [], acts: [] };
  const other = { ...near, from: { address: "192.0.2.8" } };
  assert.equal(standsAlready(near, [asks], new Map(), NOW), true);
  assert.equal(standsAlready(other, [asks], new Map(), NOW), false);
  assert.equal(standsAlready(near, [member], new Map([["desk", NOW - 5000]]), NOW), true);
  assert.equal(standsAlready(near, [member], new Map([["desk", NOW - 2 * MIN]]), NOW), false);
});

test("a project keeps its place over a reload, whatever order its sessions come in", () => {
  const stored = new Map<string, string>();
  const store = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) };
  const board = full(NOW);
  const mem = memory();
  const before = boardLayout(board, mem, new Set(), NOW).zones.map((z) => z.key);
  assert.ok(before.length > 1);
  keepMemory(mem, store, new Set([...board.parties.map((p) => p.key), ...before]), "");
  const turned = { ...board, parties: [...board.parties].reverse() };
  assert.deepEqual(boardLayout(turned, keptMemory(store), new Set(), NOW).zones.map((z) => z.key), before);
});

test("a line goes round every card between its two, and takes another lane than the one before", () => {
  const box = (left: number, top: number, side: Box["side"], width = 200, height = 56): Box => ({ left, right: left + width, top, bottom: top + height, side });
  const [a, hub, b, below] = [box(41, 142, "left"), box(355, 105, "mid", 200, 130), box(668, 142, "right"), box(41, 210, "left")];
  const ground = { walls: [a, hub, b, below], zones: [], width: 900, height: 700 };
  const runs: Runs = [];
  const way = wayRound(a, b, ground, runs)!;
  const inside = (w: Point[]) => w.some((p, i) => { const q = w[i + 1]; return q && Math.max(p.x, q.x) > hub.left && Math.min(p.x, q.x) < hub.right && Math.max(p.y, q.y) > hub.top && Math.min(p.y, q.y) < hub.bottom; });
  assert.ok(way.length > 2 && !inside(way));
  const next = wayRound(below, b, ground, runs)!;
  assert.ok(!inside(next));
  const level = (w: Point[]) => w.flatMap((p, i) => (w[i + 1] && p.y === w[i + 1]!.y && Math.abs(p.x - w[i + 1]!.x) > hub.right - hub.left ? [p.y] : []));
  assert.ok(level(next).every((y) => !level(way).includes(y)), "two lines on one run would read as one");
  const shutIn = [box(20, 120, "right", 240, 10), box(20, 210, "right", 240, 10), box(20, 120, "right", 10, 100), box(250, 120, "right", 10, 100)];
  assert.equal(wayRound(a, b, { ...ground, walls: shutIn }, []), undefined);
});

test("a message in an old pair moves no line, whoever of the two sends it", () => {
  const box = (left: number, top: number, side: Box["side"], width = 200, height = 56): Box => ({ left, right: left + width, top, bottom: top + height, side });
  const boxes = new Map([["a", box(41, 142, "left")], ["hub", box(355, 105, "mid", 200, 130)], ["b", box(668, 142, "right")], ["below", box(41, 210, "left")]]);
  const ground = { walls: [...boxes.values()], zones: [], width: 900, height: 700 };
  const board = (talk: Row[]): Board => ({ revision: 1, parties: [], asks: [], talk });
  const talk = [row("r3", 1, "below", "b"), row("r2", 2, "a", "hub"), row("r1", 3, "a", "b")];
  const before = tiesOf(board(talk), NOW);
  const paths = (ties: typeof before) => new Map(routesOf(ties, boxes, ground).map((r) => [`${r.a} ${r.b}`, r.d]));
  assert.match(paths(before).get("a hub")!, /^M[\d. ]+C/, "nothing in between: one curve");
  const after = tiesOf(board([row("r4", 0, "b", "a"), ...talk]), NOW);
  assert.notDeepEqual(paths(after), paths(before), "these two share a lane, so their order counts");
  assert.deepEqual(paths(inOrder(after)), paths(inOrder(before)));
  assert.deepEqual(inOrder(after), inOrder(before), "and no way is looked for again");
});

test("a contact its machine lists has its line there and no card, and an idle session that talks only with it keeps its project", () => {
  const quiet = (name: string) => ({ key: name, kind: "claude" as const, name, project: name, state: "quiet" as const, live: true, opens: false });
  const contact = { key: "c:relay:bill@attic", name: "bill@attic", sessions: ["shop"], at: NOW };
  const board: Board = { revision: 1, parties: [quiet("shop"), quiet("notes")], talk: [], asks: [], contacts: [{ ...contact, in: { machine: "m:attic", session: "bill" } }] };
  const met = boardLayout(board, memory(), new Set(), NOW);
  assert.deepEqual(met.ties.map((t) => [t.a, t.b]), [["shop", "m:attic/bill"]]);
  assert.deepEqual(met.zones.map((z) => [z.label, z.hub, z.right]), [["shop", undefined, ["shop"]]]);
  assert.deepEqual(met.pills.map((p) => p.label), ["notes"]);
  const gone = boardLayout({ ...board, contacts: [contact] }, memory(), new Set(), NOW);
  assert.ok(everyKey(gone).includes(contact.key), "the machine no longer lists it");
  const left = { id: "r", at: NOW, kind: "message" as const, from: "name:bill@attic", to: [{ key: "shop", name: "shop" }] };
  assert.deepEqual(boardLayout({ ...board, contacts: [], talk: [left] }, memory(), new Set(), NOW).ties, [], "no line to who is listed no more");
});

test("with no other machine connected, a shared session is not said to be seen", () => {
  assert.equal(sharedWords("kiln-w1", true, true), "The other machines see kiln-w1");
  assert.equal(sharedWords("kiln-w1", true, false), "kiln-w1 is shared once this machine is connected");
  assert.equal(sharesWords(1, 2, true), "Shares 1 of 2 sessions");
  assert.equal(sharesWords(1, 1, false), "Will share 1 of 1 session");
});

test("rows of one name are told apart by project, then by folder, and one whose session is gone says so", () => {
  const board = sharing(NOW);
  const lines = shareLines(board.machines![0]!.shares!.rows, board, displayNames(board, board.parties), NOW).map(({ name, line }) => [name, line]);
  assert.deepEqual(lines, [["lead", "shop · working 6m"], ["api", "shop · ~/work/shop · working 9m"], ["api 2", "shop · ~/work/shop-hotfix · waits for you 2m"],
    ["api", "blog · idle 3h"], ["photos", "blog · idle 1h"], ["notes", LOST]]);
});

test("the small card holds the last three messages in or out, and never claims silence for a session it cannot hear", () => {
  const board = sharing(NOW);
  const names = displayNames(board, board.parties);
  const words = (id: string, from = board) => peekWords(peekOfShare(id), from, names, NOW)!;
  assert.deepEqual(words("s1").said.map((s) => [s.head, s.row.text]), [["to lead · 1m ago", "4008"], ["from lead · 1m ago", "Which port does the API use?"], ["to c:billing · 3m ago", "Yes. Nothing else reads it yet."]]);
  assert.equal(words("s4").none, "No messages yet");
  assert.notEqual(words("s4", { ...board, parties: board.parties.map((p) => ({ ...p, live: false })) }).none, "No messages yet");
  assert.deepEqual(words("s5"), { title: "notes", lines: [LOST], said: [] });
  const billing = peekWords("m:mini/billing", board, names, NOW)!;
  assert.deepEqual([billing.lines, billing.said.length], [["on mini · connected"], 2]);
  assert.equal(peekWords("m:mini/gone", board, names, NOW), undefined);
});

test("the small card opens on focus at once and on pointing after a moment, stays while it is pointed at, and Escape keeps it closed", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shown: (string | undefined)[] = [];
  const who = peeker((key) => shown.push(key));
  who.focus("a");
  assert.deepEqual(shown, ["a"]);
  assert.ok(who.escape());
  who.focus("a");
  assert.deepEqual(shown, ["a", undefined], "a redraw gives focus back; that is not a new ask");
  assert.ok(!who.escape(), "with no card open the key is not taken");
  who.focus("b");
  who.focus(undefined);
  who.point("c");
  assert.equal(who.shown(), undefined);
  t.mock.timers.tick(POINT_MS);
  assert.equal(who.shown(), "c");
  who.point(undefined);
  who.point("c");
  t.mock.timers.tick(POINT_MS);
  assert.equal(who.shown(), "c", "the way from the row to its card closes nothing");
  who.point(undefined);
  t.mock.timers.tick(POINT_MS);
  assert.equal(who.shown(), undefined);
});

test("the small card never covers its own row", () => {
  const size = { w: 240, h: 150 };
  for (const [view, beside] of [[{ w: 253, h: 600 }, true], [{ w: 1280, h: 600 }, true], [{ w: 1280, h: 600 }, false]] as const) {
    for (const top of [4, 300, 560]) {
      const row = { left: 8, right: Math.min(view.w - 8, 400), top, bottom: top + 36 };
      const p = peekAt(row, size, view, beside);
      assert.ok(p.x >= 0 && p.x + size.w <= view.w && p.y >= 0 && p.y + size.h <= view.h, "inside the window");
      assert.ok(p.x >= row.right || p.x + size.w <= row.left || p.y >= row.bottom || p.y + size.h <= row.top, `${view.w} ${top}`);
    }
  }
});

test("a cut asks first, with both names, and its own button sends that cut alone", () => {
  const names = (key: string) => ({ k1: "kiln", k2: "codex-term", "p:1": "ledger-bot" })[key] ?? key;
  const link = cutQuestion({ on: "k1", a: "k1", b: "k2", conversation: "c1" }, names)!;
  assert.match(link.text, /^Cut the link between kiln and codex-term\?/);
  assert.deepEqual(link.act.input, { act: "unpair", on: "k1", conversation: "c1" });
  const app = cutQuestion({ on: "k1", a: "k1", b: "p:1", app: "ledger-bot" }, names)!;
  assert.match(app.text, /^Cut ledger-bot off from kiln\? .*allow it again/);
  assert.deepEqual(app.act.input, { act: "unshare", on: "k1", app: "ledger-bot" });
  assert.equal(cutQuestion({ on: "k1", a: "k1", b: "k2" }, names), undefined);
});

test("a tip goes with what it was about: a cut link's dot leaves no words behind", () => {
  const dot = { isConnected: true, dataset: { tip: "Cut the link" } as DOMStringMap, getClientRects: () => [{}] as unknown as DOMRectList };
  const tip = { el: dot, tip: "Cut the link" };
  assert.ok(tipHolds(tip));
  assert.ok(!tipHolds({ ...tip, el: { ...dot, isConnected: false } }));
  assert.ok(!tipHolds({ ...tip, el: { ...dot, dataset: { tip: "Another link" } } }));
  assert.ok(!tipHolds({ ...tip, el: { ...dot, getClientRects: () => [] as unknown as DOMRectList } }));
});
