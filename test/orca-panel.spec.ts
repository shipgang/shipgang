import { strict as assert } from "node:assert";
import { test } from "node:test";
import { ago, counts, displayNames, receivers, talkItems } from "../src/board/page/model.ts";
import { cutQuestion, gripWhy, outcome, reach, REQUEST_MS } from "../src/board/page/acts.ts";
import { inOrder, routesOf } from "../src/board/page/lines.ts";
import { type Box, cutSpot, type Point, type Rect, waysOf } from "../src/board/page/route.ts";
import { boardLayout, keepMemory, keptMemory, memory, OTHERS, tieHue, tiesOf } from "../src/board/page/zones.ts";
import { crowd, full, linking, questions, sample, sharing, withRow } from "./orca-panel-fixture.ts";
import { switchboard } from "./switchboard-fixture.ts";
import { answerWhere, appAnswer, askKey } from "../src/board/page/asks.ts";
import { beforeSend, oldCard } from "../src/board/page/invite.ts";
import { cardSays, timeLeft } from "../plugin/shared/invite-words.ts";
import { tipHolds } from "../src/board/page/link.ts";
import { LOST, sharedWords, shareLines, sharesWords } from "../src/board/page/shares.ts";
import { peekOfParty, waitWords } from "../src/board/page/cards.ts";
import { goesThere, peekAt, peeker, peekWords, POINT_MS } from "../src/board/page/peek.ts";
import { restarts, unsaid } from "../src/board/page/empty.ts";
import { nearbyText, standsAlready } from "../src/board/page/nearby.ts";
import type { Board, Card, Machine, Party, Row } from "../src/board/view.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const row = (id: string, minutesAgo: number, from: string, ...to: string[]): Row =>
  ({ id, at: NOW - minutesAgo * MIN, kind: "message", from, to: to.map((key) => ({ key, name: key })), text: id });
const everyKey = (layout: ReturnType<typeof boardLayout>) => [...layout.zones.flatMap((z) => [...(z.lead ? [z.lead] : []), ...z.rows]), ...layout.outside];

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

test("sessions of one project get different colours first, a cable has that of the one that does not lead, and both hold over a reload", () => {
  const mem = memory();
  const board = switchboard(NOW, 12);
  const layout = boardLayout(board, mem, NOW);
  const shop = layout.zones.find((z) => z.label === "shop")!;
  assert.equal(shop.lead, "shop-lead");
  assert.equal(new Set(shop.rows.map((k) => mem.hues.get(k))).size, shop.rows.length);
  const tie = layout.ties.find((t) => [t.a, t.b].sort().join() === "shop-docs,shop-lead")!;
  assert.equal(tieHue(tie, mem, new Set(["shop-lead"])), mem.hues.get("shop-docs"));
  const stored = new Map<string, string>();
  const store = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) };
  keepMemory(mem, store, new Set(board.parties.map((p) => p.key)), "");
  assert.deepEqual(keptMemory(store).hues, mem.hues);
});

test("everyone stands once: a lead apart, an agent and a linked terminal right under their session, idle ones too", () => {
  for (const board of [full(NOW), switchboard(NOW, 60)]) {
    const keys = everyKey(boardLayout(board, memory(), NOW));
    const wanted = [...board.parties.map((p) => p.key), ...(board.apps ?? []).map((a) => a.key), ...board.contacts!.filter((c) => !c.in).map((c) => c.key)];
    assert.deepEqual([...keys].sort(), wanted.sort());
  }
  const kiln = boardLayout(full(NOW), memory(), NOW).zones.find((z) => z.label === "kiln-hub")!;
  assert.equal(kiln.lead, "kiln-hub");
  const shop = boardLayout(switchboard(NOW, 12), memory(), NOW).zones.find((z) => z.label === "shop")!;
  assert.equal(shop.rows[shop.rows.indexOf("shop-web") + 1], "codex");
});

test("a project that only waits since days comes last, and stays there while the page is open", () => {
  const board = crowd(NOW);
  const mem = memory();
  const names = (b: Board, at: number) => boardLayout(b, mem, at).zones.map((z) => z.label);
  const first = names(board, NOW);
  const last = (zones: string[], works: string) => zones.indexOf("posterbox") > zones.indexOf(works);
  for (const label of ["anvil-forge-monorepo", "newbank", "kiln-bridge", "lumen"]) assert.ok(last(first, label), label);
  const woke = { ...board, parties: board.parties.map((p) => (p.key === "old0" ? { ...p, state: "working" as const } : p)) };
  assert.deepEqual(names(woke, NOW + MIN), first);
  assert.deepEqual(names(board, NOW + 2 * 24 * 60 * MIN), first, "nor when another wait gets old");
  assert.ok(!last(boardLayout(woke, memory(), NOW).zones.map((z) => z.label), "Other projects"));
});

test("who waits for the person is not counted as working", () => {
  const n = counts(crowd(NOW).parties);
  assert.deepEqual([n.working, n.waiting], [7, 4]);
  assert.equal(ago(177 * 60 * MIN), "7d");
});

test("places hold while the same people go on talking", () => {
  const board = full(NOW);
  const mem = memory();
  const before = boardLayout(board, mem, NOW).zones;
  const next = withRow(board, { id: "n1", at: NOW, kind: "message", from: "kiln-w4", to: [{ key: "kiln-w3", name: "kiln-w3" }], text: "done" });
  assert.deepEqual(boardLayout(next, mem, NOW + MIN).zones, before);
  // The new voice in kiln talks far more than the hub, and still the lead keeps its place.
  const loud = [...Array(6)].map((_, i) => ({ id: `l${i}`, at: NOW + i, kind: "message" as const, from: "kiln-w4", to: [{ key: `kiln-w${1 + (i % 3)}`, name: "x" }], text: "x" }));
  const after = boardLayout({ ...next, talk: [...loud, ...next.talk] }, mem, NOW + 2 * MIN).zones;
  assert.equal(after.find((z) => z.label === "kiln-hub")!.lead, "kiln-hub");
});

test("small projects share a card, and a row keeps its place there whichever of them works", () => {
  const one = (name: string, state: "working" | "quiet") => ({ key: name, kind: "claude" as const, name, project: name, state, live: true, opens: false });
  const board = (api: "working" | "quiet", web: "working" | "quiet"): Board => ({ revision: 1, parties: [one("shop-web", web), one("shop-api", api), one("notes", "working")], talk: [], asks: [] });
  const mem = memory();
  const first = boardLayout(board("working", "quiet"), mem, NOW).zones;
  assert.deepEqual(first, [{ key: OTHERS, label: "Sessions", rows: ["notes", "shop-api", "shop-web"], mixed: true }]);
  assert.deepEqual(boardLayout(board("quiet", "working"), mem, NOW).zones, first);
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
  assert.equal(nearbyText({ ...m("ended", NOW), invited: undefined, hosts: true }, NOW, true, "studio").note, "On attic, press Invite beside studio.");
});

test("a session that tells the board nothing is one to restart, but not while it just opened, and Talk says what it is for where one is heard", () => {
  const session = (key: string, live: boolean): Party => ({ key, kind: "claude", name: key, project: "shop", state: "working", since: NOW, live, opens: true });
  const keys = (list: readonly Party[]) => list.map((p) => p.key);
  const old = restarts();
  const [a, b, c] = [session("a", false), session("b", true), session("c", false)];
  assert.deepEqual(keys(old([a, b], NOW)), ["a"]);
  assert.deepEqual(keys(old([a, b, c], NOW + MIN)), ["a"]);
  assert.deepEqual(keys(old([a, b, c], NOW + 2 * MIN)), ["a", "c"]);
  assert.deepEqual(keys(old([b, { ...c, live: true }], NOW + 3 * MIN)), []);
  const board = (...parties: Party[]): Board => ({ revision: 1, parties, talk: [], asks: [] });
  assert.equal(unsaid(board(a, b), [a]), true);
  assert.equal(unsaid(board(a), [a]), false);
  assert.equal(unsaid({ ...board(b), talk: [row("t", 1, "b", "c")] }, []), false);
});

test("a question the board cannot answer names the session and folder to answer it in", () => {
  const board = questions(NOW);
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const names = new Map(board.parties.map((p) => [p.key, p.name]));
  assert.equal(answerWhere("codex", names, parties), "Answer it in kiln-w1's terminal, in kiln-hub");
});

test("cards keep their places over a reload, and a new one takes a place of its own", () => {
  const stored = new Map<string, string>();
  const store = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) };
  const board = full(NOW);
  const keys = new Set(board.parties.map((p) => p.key));
  const first = memory();
  const before = boardLayout(board, first, NOW);
  keepMemory(first, store, keys, "");
  const again = keptMemory(store);
  assert.deepEqual(boardLayout(board, again, NOW).zones, before.zones);
  const gone = board.parties[0]!.key;
  const fewer = new Set([...keys].filter((k) => k !== gone));
  keepMemory(again, store, fewer, "");
  const later = keptMemory(store);
  assert.equal(later.rank.has(gone), false);
  boardLayout({ ...board, parties: [...board.parties, { ...board.parties[1]!, key: "fresh", name: "fresh" }] }, later, NOW);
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
  assert.notEqual(askKey(a), askKey(b));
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
  const before = boardLayout(board, mem, NOW).zones.map((z) => z.key);
  assert.ok(before.length > 1);
  keepMemory(mem, store, new Set([...board.parties.map((p) => p.key), ...before]), "");
  const turned = { ...board, parties: [...board.parties].reverse() };
  assert.deepEqual(boardLayout(turned, keptMemory(store), NOW).zones.map((z) => z.key), before);
});

test("a cable crosses no card, and two of them never run on one lane", () => {
  const card = (left: number, top: number, bottom: number): Rect => ({ left, right: left + 280, top, bottom });
  const cards = [card(20, 0, 300), card(360, 0, 200), card(360, 220, 600), card(700, 100, 400)];
  const at = (c: Rect, top: number): Box => ({ left: c.left, right: c.right, top, bottom: top + 48, card: c });
  const pairs = [[at(cards[0]!, 40), at(cards[3]!, 120)], [at(cards[0]!, 200), at(cards[3]!, 300)], [at(cards[1]!, 20), at(cards[1]!, 120)], [at(cards[3]!, 340), at(cards[2]!, 500)]] as const;
  for (const slim of [false, true]) {
    const ways = waysOf(pairs, { cards, width: 1000, slim });
    const runs = ways.flatMap((way, n) => way.flatMap((p, i) => { const q = way[i + 1]; return q ? [{ n, p, q }] : []; }));
    const inside = ({ p, q }: { p: Point; q: Point }, c: Rect) => Math.max(p.x, q.x) > c.left && Math.min(p.x, q.x) < c.right && Math.max(p.y, q.y) > c.top && Math.min(p.y, q.y) < c.bottom;
    if (!slim) for (const run of runs) assert.ok(!cards.some((c) => inside(run, c)), JSON.stringify(run));
    assert.ok(runs.every(({ p, q }) => p.x === q.x || p.y === q.y), "only level and upright");
    const upright = runs.filter(({ p, q }) => p.x === q.x);
    for (const a of upright) for (const b of upright) assert.ok(a.n === b.n || a.p.x !== b.p.x || Math.max(a.p.y, a.q.y) < Math.min(b.p.y, b.q.y) || Math.max(b.p.y, b.q.y) < Math.min(a.p.y, a.q.y), "two on one lane would read as one");
  }
});

test("the word Cut stays inside the page and off the cards, however narrow the gap its cable runs in", () => {
  const card = (left: number, right: number, top: number, bottom: number): Rect => ({ left, right, top, bottom });
  const cards = [card(20, 320, 0, 400), card(350, 600, 0, 100), card(350, 600, 200, 400)];
  for (const [ground, wide, ways] of [
    [{ cards, width: 640, slim: false }, 42, [[{ x: 320, y: 40 }, { x: 332, y: 40 }, { x: 332, y: 300 }, { x: 320, y: 300 }], [{ x: 600, y: 20 }, { x: 634, y: 20 }, { x: 634, y: 300 }, { x: 600, y: 300 }]]],
    [{ cards: [card(38, 250, 0, 400)], width: 253, slim: true }, 34, [[{ x: 38, y: 40 }, { x: 7, y: 40 }, { x: 7, y: 300 }, { x: 38, y: 300 }]]],
  ] as const) for (const way of ways) {
    const { x, y, shift } = cutSpot(way, ground);
    const [left, right] = [x + shift - wide / 2, x + shift + wide / 2];
    assert.ok(left >= 0 && right <= ground.width, "inside the page");
    assert.ok(!ground.cards.some((c) => c.left < right && c.right > left && c.top < y + 12 && c.bottom > y - 12), "off the cards");
  }
});

test("a message in an old pair moves no cable, whoever of the two sends it", () => {
  const card: Rect = { left: 20, right: 320, top: 0, bottom: 400 };
  const box = (top: number): Box => ({ left: 20, right: 320, top, bottom: top + 48, card });
  const boxes = new Map([["a", box(0)], ["hub", box(60)], ["b", box(120)], ["below", box(180)]]);
  const ground = { cards: [card], width: 420, slim: false };
  const board = (talk: Row[]): Board => ({ revision: 1, parties: [], asks: [], talk });
  const talk = [row("r3", 1, "below", "b"), row("r2", 2, "a", "hub"), row("r1", 3, "a", "b")];
  const before = tiesOf(board(talk), NOW);
  const after = tiesOf(board([row("r4", 0, "b", "a"), ...talk]), NOW);
  assert.deepEqual(inOrder(after).map((t) => [t.a, t.b]), inOrder(before).map((t) => [t.a, t.b]));
  const paths = (ties: typeof before) => new Map(routesOf(ties, boxes, ground).map((r) => [`${r.a} ${r.b}`, r.d]));
  assert.deepEqual(paths(inOrder(after)), paths(inOrder(before)));
});

test("a contact its machine lists has its cable there and no row of its own", () => {
  const quiet = (name: string) => ({ key: name, kind: "claude" as const, name, project: name, state: "quiet" as const, live: true, opens: false });
  const contact = { key: "c:relay:bill@attic", name: "bill@attic", sessions: ["shop"], at: NOW };
  const board: Board = { revision: 1, parties: [quiet("shop"), quiet("notes")], talk: [], asks: [], contacts: [{ ...contact, in: { machine: "m:attic", session: "bill" } }] };
  const met = boardLayout(board, memory(), NOW);
  assert.deepEqual(met.ties.map((t) => [t.a, t.b]), [["shop", "m:attic/bill"]]);
  assert.deepEqual(met.outside, []);
  const gone = boardLayout({ ...board, contacts: [contact] }, memory(), NOW);
  assert.ok(everyKey(gone).includes(contact.key), "the machine no longer lists it");
  const left = { id: "r", at: NOW, kind: "message" as const, from: "name:bill@attic", to: [{ key: "shop", name: "shop" }] };
  assert.deepEqual(boardLayout({ ...board, contacts: [], talk: [left] }, memory(), NOW).ties, [], "no line to who is listed no more");
});

test("with no other machine connected, a shared session is not said to be seen", () => {
  assert.equal(sharedWords("kiln-w1", true, true), "The other machines see kiln-w1");
  assert.equal(sharedWords("kiln-w1", true, false), "kiln-w1 is shared once this machine is connected");
  assert.equal(sharesWords(1, 2, true), "Shares 1 of 2 Claude sessions");
  assert.equal(sharesWords(1, 1, false), "Will share 1 of 1 Claude session");
});

test("rows of one name are told apart by project, then by folder, and one whose session is gone says so", () => {
  const board = sharing(NOW);
  const lines = shareLines(board.machines![0]!.shares!.rows, board, displayNames(board, board.parties), NOW).map(({ name, line }) => [name, line]);
  assert.deepEqual(lines, [["lead", "shop · working 6m"], ["api", "shop · ~/work/shop · working 9m"], ["api 2", "shop · ~/work/shop-hotfix · waits for you 2m"],
    ["api", "blog · idle 3h"], ["photos", "blog · idle 1h"], ["notes", LOST]]);
});

const peekOfShared = (board: Board, id: string) => peekOfParty(board.machines![0]!.shares!.rows.find((r) => r.id === id)!.party!);

test("the small card holds the last three messages in or out, and never claims silence for a session it cannot hear", () => {
  const board = sharing(NOW);
  const names = displayNames(board, board.parties);
  const words = (id: string, from = board) => peekWords(peekOfShared(board, id), from, names, NOW)!;
  assert.deepEqual(words("s1").said.map((s) => [s.head, s.row.text]), [["to lead · 1m ago", "4008"], ["from lead · 1m ago", "Which port does the API use?"], ["to c:billing · 3m ago", "Yes. Nothing else reads it yet."]]);
  assert.equal(words("s4").none, "No messages yet");
  assert.match(words("s4", { ...board, parties: board.parties.map((p) => ({ ...p, live: false })) }).none!, /once it restarts/);
  const billing = peekWords("m:mini/billing", board, names, NOW)!;
  assert.deepEqual([billing.lines, billing.said.length], [["on mini · connected"], 2]);
  assert.equal(peekWords("m:mini/gone", board, names, NOW), undefined);
});

test("the small card says what a session was asked, does now and answered", () => {
  const board = sharing(NOW);
  const names = displayNames(board, board.parties);
  const words = (id: string) => peekWords(peekOfShared(board, id), board, names, NOW)!;
  const shop = words("s0");
  assert.deepEqual(shop.work![1], { head: "Doing now", steps: [
    { text: "Bash: Run the checkout tests and keep only the failures", on: true }, { text: "Edit src/cart.ts" }, { text: "Read src/cart.ts" }, { text: "Grep: payment_method" }] });
  assert.deepEqual(words("s1").work!.map((w) => w.head), ["Last asked · 9m ago", "Last did"]);
  assert.equal(words("s2").work![1]!.head, "Waits on");
  assert.deepEqual(words("s4").work!.map((w) => w.head), ["Last asked · 1h ago", "Answered · 1h ago"]);
});

test("the small card opens on focus at once and on pointing after a moment, a press keeps it open until the next one elsewhere, and Escape keeps it closed", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shown: (string | undefined)[] = [];
  const who = peeker((key) => shown.push(key));
  who.focus("a");
  assert.deepEqual(shown, ["a"]);
  assert.ok(who.close());
  who.focus("a");
  assert.deepEqual(shown, ["a", undefined], "a redraw gives focus back; that is not a new ask");
  assert.ok(!who.close(), "with no card open the key is not taken");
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
  who.press("c");
  who.point("d");
  t.mock.timers.tick(POINT_MS);
  assert.equal(who.shown(), "c", "kept open, whatever is pointed at");
  who.letGo();
  assert.equal(who.shown(), "d");
  who.point(undefined);
  t.mock.timers.tick(POINT_MS);
  assert.equal(who.shown(), undefined);
});

test("the small card covers neither its own row nor what stays in view at the top, and leaves the next row free where there is room", () => {
  for (const size of [{ w: 240, h: 150 }, { w: 240, h: 450 }]) for (const [view, beside] of [[{ w: 253, h: 700, top: 100 }, true], [{ w: 1280, h: 700, top: 60 }, true], [{ w: 1280, h: 700, top: 60 }, false]] as const) {
    for (const top of [104, 330, 560]) {
      const row = { left: 8, right: Math.min(view.w - 8, 400), top, bottom: top + 36, next: top + 72 };
      const p = peekAt(row, size, view, beside);
      const clear = (from: number, to: number) => p.x >= row.right || p.x + size.w <= row.left || p.y >= to || p.y + p.h <= from;
      assert.ok(p.x >= 0 && p.x + size.w <= view.w && p.y >= view.top && p.y + p.h <= view.h, "inside the window");
      assert.ok(clear(row.top, row.bottom), `${view.w} ${top}`);
      if (size.h === 150) assert.ok(clear(row.bottom, row.next), `next ${view.w} ${top}`);
    }
  }
});

test("the small card says what a session waits for, opens its terminal where that can be done, and offers each lasting link's cut", () => {
  const board = full(NOW);
  const names = displayNames(board, board.parties).set("p:ledger-bot", "ledger-bot");
  const words = (key: string, from = board) => peekWords(peekOfParty(key), from, names, NOW)!;
  assert.deepEqual([words("codex").waits, words("kiln-w2").waits], ["May I run npm test in api/?", undefined]);
  assert.deepEqual(words("kiln-w1").ties!.map((t) => [t.words, t.cut.conversation !== undefined]), [["Linked with codex-term", true]]);
  assert.deepEqual(words("kiln-w2").ties!.map((t) => [t.words, t.cut.app]), [["ledger-bot may ask it", "ledger-bot"]]);
  const shut = { ...board, parties: board.parties.map((p) => ({ ...p, opens: false })) };
  assert.deepEqual([words("kiln-w1").opens, words("kiln-w1", shut).opens], [true, undefined]);
  const [mouse, enter] = [{ detail: 1 }, { detail: 0 }];
  assert.deepEqual([goesThere(words("kiln-w1"), mouse, "mouse"), goesThere(words("kiln-w1"), mouse, "touch"), goesThere(words("kiln-w1"), enter, "touch")], [true, false, true], "a tap shows the card; Enter after one is no tap");
  assert.deepEqual([goesThere(words("kiln-w1", shut), mouse, "mouse"), goesThere(words("kiln-w1", shut), enter, "")], [false, false], "no terminal: the card says what there is to know");
});

test("what a session waits for is said by its kind and its one call, and never guessed", () => {
  const party = (waits: Party["waits"], ...on: string[]): Party => ({ key: "k", kind: "claude", name: "k", project: "p", state: "waiting", live: true, opens: true, ...(waits && { waits }), work: { tools: [{ text: "Read README.md" }, ...on.map((text) => ({ text, on: true as const }))] } });
  const cases: [Party, string][] = [
    [party("permission", "Bash: npm test"), "Wants to run a command: npm test"], [party("permission", "Edit src/a.ts"), "Wants to change src/a.ts"],
    [party("permission", "github: create_issue"), "Wants to use github: create_issue"], [party("permission", "ExitPlanMode"), "Has a plan for you to approve"],
    [party("permission", "Bash: npm test", "Bash: npm run lint"), "Asks for your permission"], [party("permission"), "Asks for your permission"], [party("request", "Agent: look at the logs"), "Asks for your permission"],
    [party("question", "AskUserQuestion: Which port?"), "Which port?"], [party("question"), "Has a question for you"], [party("dialog"), "Has a dialog open for you"], [party(undefined, "Bash: npm test"), ""],
  ];
  for (const [p, words] of cases) assert.equal(waitWords(p), words);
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
