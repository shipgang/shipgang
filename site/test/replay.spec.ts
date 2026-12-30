import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { build, CREW, NAMES, permissionCard, toText, type Geometry, type Replay } from "../src/replay/model.ts";
import { crop, parse } from "../src/terminal/ansi.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const captures = { sessions: read("../src/captures/sessions.ansi"), permission: read("../src/captures/permission-review.ansi") };
const story = Object.fromEntries(NAMES.map(name => [name, read("../src/captures/story-" + name + ".ansi")])) as Parameters<typeof build>[0];
const r: Replay = build(story);
const screen = (name: (typeof NAMES)[number]) => parse(story[name], 110, 30);
const line = (row: { ch: string }[]) => row.map(c => c.ch).join("");
// A row ends with its agent and state: "  YouTube reviews   agy   ● Running ›".
const ids = (name: string) => [...toText(r.frames[name].pane).matchAll(/ (\w+) +[○●✓] \w+ ›/g)].map(m => m[1]);

test("every frame is its capture, cell for cell, with the chat from its first line", () => {
  for (const name of NAMES) {
    const grid = screen(name);
    // The typed capture's prompt has a second line, so its rule sits a row higher.
    const top = name === "typed" ? 25 : 26;
    assert.match(line(grid[top]), /^─+$/, name);
    const start = grid.slice(0, top).findIndex(row => line(row).slice(0, 61).trim());
    assert.deepEqual(r.frames[name].pane, crop(grid, { x: 62, width: 48, height: top }), name);
    assert.deepEqual(r.frames[name].bottom, grid.slice(top, 30), name);
    const chat = r.frames[name].chat;
    assert.deepEqual(chat.slice(0, top - start), crop(grid, { y: start, width: 61, height: top - start }), name);
    for (const row of chat.slice(top - start)) assert.equal(line(row).trim(), "", name);
    assert.doesNotMatch(toText(chat), /Claude Code v|Opus|Sonnet|Haiku|Fable/, name);
  }
});

test("every frame keeps the capture's size, so a second prompt line does not move the window", () => {
  for (const [key, f] of Object.entries(r.frames)) {
    const below = key === "typed" ? 5 : 4;
    assert.deepEqual([f.pane.length, f.chat.length, f.bottom.length], [30 - below, 30 - below, below], key);
    for (const row of f.pane) assert.equal(row.length, 48, key);
    for (const row of f.chat) assert.equal(row.length, 61, key);
  }
});

test("the request is the typed capture's, typed a line at a time into a prompt row before its cursor", () => {
  const typed = screen("typed").slice(26, 28).map(row => line(row));
  assert.deepEqual(typed.map(row => row.slice(0, 2).trim()), ["❯", ""]);
  assert.deepEqual(typed.map(row => row.slice(2).trimEnd()), r.typing.map(l => l.text));
  assert.deepEqual(r.typing.map(l => l.frame), ["empty", "typed"]);
  for (const l of r.typing) {
    const row = r.frames[l.frame].bottom[l.row];
    assert.ok(row[l.cursor].style.bg, l.frame + ": the cursor is the captured inverse cell");
    assert.equal(line(row).slice(l.col).trimEnd(), l.frame === "empty" ? "" : l.text);
    assert.ok(l.col + l.text.length < 48, "a phone shows the line and its cursor");
  }
  const [first, second] = r.typing.map(l => l.text.length);
  const turn = r.steps.find(s => s.frame === "typed")!;
  assert.equal(turn.typed, first, "the second line starts once the first is whole");
  const letters = r.steps.filter(s => s.typed && s !== turn);
  assert.deepEqual(letters.map(s => s.typed), Array.from({ length: first + second }, (_, i) => i + 1));
  assert.ok(letters[first - 1].at < turn.at && turn.at < letters[first].at);
  for (const [i, s] of letters.entries()) if (i) assert.ok(s.at > letters[i - 1].at);
  const sent = r.steps.find(s => s.frame === "sent")!;
  assert.equal(sent.typed, 0, "sending clears the prompt");
  for (const s of r.steps) if (s !== sent && s.frame && !["empty", "typed"].includes(s.frame)) assert.ok(s.at > sent.at, s.frame + " comes after the request is sent");
});

// What a frame shows at a time in the round, and which half a phone sees.
const at = (t: number) => {
  let frame = "", view = "";
  for (const s of [...r.steps].sort((a, b) => a.at - b.at)) if (s.at <= t) { frame = s.frame ?? frame; view = s.view ?? view; }
  return { frame, view };
};

test("a phone's chat view cuts no chat line", () => {
  for (let t = 0; t < r.loop; t += 50) {
    const { frame, view } = at(t);
    if (view === "chat") for (const row of r.frames[frame].chat) assert.ok(line(row).trimEnd().length <= 48, frame + ": " + line(row));
  }
});

test("the list holds its rows in place from the fourth start to the end", () => {
  const order = ids("run-agy");
  assert.equal(order.length, 4);
  for (const name of ["watch-1", "watch-2"]) assert.match(toText(r.frames[name].pane), /‹ Sessions/, name);
  for (const name of ["back", "done-agy", "summary"]) assert.deepEqual(ids(name), order, name);
  assert.equal(toText(r.frames.back.pane).split("✓ Done").length - 1, 3);
  assert.equal(toText(r.frames["done-agy"].pane).split("✓ Done").length - 1, 4);
});

test("the round starts at the first letter, opens the top row and ends on the answer", () => {
  const answered = r.steps.filter(s => s.frame?.startsWith("summary-")).at(-1)!.at;
  assert.ok(r.loop - answered >= 9000, "the answer holds long enough to read");
  assert.equal(r.steps[0].at, 0);
  assert.equal(r.steps[0].frame, "empty");
  const open = r.steps.find(s => s.pointer && s.at < r.steps.find(x => x.frame === "watch-1")!.at)!.pointer!;
  const top = r.frames["run-agy"].pane.findIndex(row => / \w+ +● Running ›/.test(line(row)));
  assert.equal(open.row, top, "the pointer opens the newest row, which stays on top");
  assert.match(line(r.frames["run-agy"].pane[open.row]).slice(open.col - 2), /^YouTube reviews +agy /);
  assert.equal(r.still.frame, r.steps.filter(s => s.frame?.startsWith("summary-")).at(-1)!.frame);
  assert.deepEqual(toText(r.frames[r.still.frame].chat), toText(r.frames.summary.chat));
  for (const hand of Object.values(r.still.crew)) assert.deepEqual(hand, { done: true });
});

test("each worker sets off on its own call and returns only after finishing", () => {
  for (const agent of CREW) {
    const moves = r.steps.filter(s => s.crew?.[agent]);
    assert.deepEqual(moves.map(s => s.crew![agent]), [
      { post: false, left: false, busy: false, done: false },
      { post: true },
      { busy: true },
      { busy: false, done: true },
      { post: false, left: true, done: false },
    ], agent);
    assert.equal(moves[1].frame, "new-" + agent);
    assert.ok(moves[2].at - moves[1].at >= 600, "the run finishes before the feed starts");
    assert.ok(r.loop - moves[4].at >= 600, "the return fits before reset");
  }
});

const geometry = JSON.parse(read("../src/captures/frames.json"));
const capture = (name: string) => ({ ansi: read(`../src/captures/${name}.ansi`), frame: geometry[name] });
const wide = capture("permission-review-wide");
const phone = capture("permission-review-phone");

test("the site's permission captures show the whole command on one row", () => {
  const rows = (c: { ansi: string; frame: Geometry }) => {
    const card = permissionCard(c.ansi, c.frame);
    return card.grid.slice(card.rows.input, card.rows.allow).map(r => r.map(c => c.ch).join("").trimEnd());
  };
  assert.equal(wide.frame.dock.width, 64);
  assert.deepEqual(rows(wide), ["npm test -- card-form"]);
  assert.equal(phone.frame.dock.width, 50);
  assert.deepEqual(rows(phone), ["npm test -- card-form"]);
  assert.deepEqual(rows({ ansi: captures.permission, frame: geometry["permission-review"] }), ["npm test -- card-form"]);
  // The list and every review name the same task and agent.
  const plain = (ansi: string, f: { cols: number; rows: number }) => toText(parse(ansi, f.cols, f.rows));
  assert.match(plain(captures.sessions, geometry.sessions), /Fix expiry month check +opencode +Permission ›/);
  for (const c of [{ ansi: captures.permission, frame: geometry["permission-review"] }, wide, phone]) assert.match(plain(c.ansi, c.frame), /opencode · Fix expiry month check/);
});

for (const [name, ansi, frame] of [["wide", () => wide.ansi, () => wide.frame], ["phone", () => phone.ansi, () => phone.frame], ["default", () => captures.permission, () => geometry["permission-review"]]] as const)
test(`the permission notes point at the lines they explain in the ${name} capture`, () => {
  const card = permissionCard(ansi(), frame());
  const line = (n: number) => card.grid[n].map(c => c.ch).join("");
  assert.match(line(0), /^‹ Sessions/);
  assert.match(line(card.rows.who), /^opencode .*▌ Permission$/);
  assert.match(line(card.rows.input), /^npm test -- card-form *$/);
  assert.match(line(card.rows.where), /^no sandbox · "\/work\/checkout" *$/);
  assert.match(line(card.rows.allow), /^Reject +Allow once$/);
});
