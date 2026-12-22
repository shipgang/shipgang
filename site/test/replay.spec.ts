import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { build, permissionCard, toText, type Geometry, type Replay } from "../src/replay/model.ts";
import { crop, parse } from "../src/terminal/ansi.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const captures = { sessions: read("../src/captures/sessions.ansi"), permission: read("../src/captures/permission-review.ansi") };
const r: Replay = build(captures);
const sessionsGrid = parse(captures.sessions, 110, 30);
const permissionGrid = parse(captures.permission, 110, 30);
const pane = (grid: ReturnType<typeof parse>) => crop(grid, { x: 62, width: 48, height: 26 });

test("the two-asks list and the permission review are the captures, cell for cell", () => {
  assert.deepEqual(r.panes.twoAsks.grid, pane(sessionsGrid));
  assert.deepEqual(r.panes.full.grid, pane(permissionGrid));
});

test("the chat is the captured conversation, with the lines that opened the pane on top", () => {
  const chat = crop(sessionsGrid, { width: 61, height: 26 });
  const lines = toText(r.chats.cooked).split("\n");
  assert.deepEqual(lines.slice(0, 2), toText(chat.slice(23, 25)).split("\n"));
  assert.deepEqual(lines.slice(3), toText(chat.slice(1, 23)).split("\n").slice(0, lines.length - 3));
  assert.deepEqual(r.bottom, sessionsGrid.slice(26, 30));
});

test("every frame keeps the capture's size", () => {
  for (const [key, { grid }] of Object.entries(r.panes)) {
    assert.equal(grid.length, 26, key);
    for (const row of grid) assert.equal(row.length, 48, key);
  }
  for (const [key, grid] of Object.entries(r.chats)) {
    assert.equal(grid.length, 26, key);
    for (const row of grid) assert.equal(row.length, 61, key);
  }
});

// Words no capture shows come from the plugin's own code; these fail when that code changes.
const plugin = (path: string) => read("../../" + path);
test("derived words match the plugin", () => {
  assert.match(plugin("hooks/navigation.tsx"), /waiting === 1 \? " ask" : " asks"/);
  assert.match(toText(r.panes.oneAsk.grid), / › Sessions {2}1 ask {2}Board {2}Settings/);
  assert.match(toText(r.panes.idle4.grid), / › Sessions {2}Board {2}Settings/);
  const model = plugin("hooks/model.ts");
  assert.match(model, /text: "○ Idle", color: "inactive"/);
  assert.match(model, /text: "● Running"/);
  assert.match(plugin("hooks/appearance.ts"), /quiet: "inactive"/);
  // "One call only" is drawn in ink.quiet, so its captured colour is the inactive one the idle badge uses.
  assert.match(plugin("hooks/permission.tsx"), /color=\{ink\.quiet\}[^>]*>One call only/);
  const once = permissionGrid.find(row => row.map(c => c.ch).join("").includes("One call only"))!;
  const idle = r.panes.idle1.grid.find(row => row.map(c => c.ch).join("").includes("○ Idle"))!;
  assert.equal(idle.find(c => c.ch === "○")!.style.fg, once.find(c => c.ch === "O")!.style.fg);
  const permission = plugin("hooks/permission.tsx");
  assert.match(permission, /const REVIEW_GAP = 6;/);
  assert.match(toText(r.panes.folded.grid), /^Reject {6}Review$/m);
  const folded = r.panes.folded.grid.find(row => row.map(c => c.ch).join("").startsWith("Reject"))!;
  const full = r.panes.full.grid.find(row => row.map(c => c.ch).join("").startsWith("Reject"))!;
  for (const i of [6, 11, 18, 47]) assert.deepEqual(folded[i].style, full[6].style, "gap cell " + i);
  assert.match(plugin("hooks/session-list.ts"), /action: ask \? permission \? "Review" : "Answer" : "Open chat"/);
});

test("the timeline opens on two asks, lingers there and keeps the permission view short", () => {
  assert.equal(r.steps.findLast(s => s.at <= r.first && s.pane)?.pane, "twoAsks");
  assert.deepEqual(r.still, { pane: "twoAsks", chat: "cooked" });
  const enter = r.steps.find(s => s.pane === "twoAsks")!.at;
  const leave = r.steps.find(s => s.pane === "folded")!.at;
  const back = r.steps.find(s => s.pane === "allowed")!.at;
  assert.ok(leave - r.first >= 3800, "first visit to two asks: " + (leave - r.first));
  assert.ok(leave - enter >= 4000, "two asks each round: " + (leave - enter));
  assert.ok(back - leave < 2500, "permission view: " + (back - leave));
  assert.ok(r.loop >= 12000 && r.loop <= 14000, "round: " + r.loop);
  const dwell = Number(/ALLOW_DWELL_MS = (\d+)/.exec(plugin("hooks/permission-state.ts"))?.[1]);
  const full = r.steps.find(s => s.pane === "full")!.at;
  const press = r.steps.find(s => s.at > full && s.press)!.at;
  assert.ok(dwell > 0 && press - full > dwell, "Allow once is pressed after the pane's dwell");
  for (const [key, { grid }] of Object.entries(r.panes)) assert.ok(!toText(grid).includes("No sessions yet"), key);
});

test("sessions stay idle until Claude briefs them", () => {
  const briefed = r.steps.find(s => s.chat === "called2")!.at;
  for (const s of r.steps) if (s.pane?.startsWith("idle")) assert.ok(s.at < briefed, s.pane);
  for (const s of r.steps) if (s.pane?.startsWith("run")) assert.ok(s.at >= briefed, s.pane);
});

const geometry = JSON.parse(read("../src/captures/frames.json"));
const capture = (name: string) => ({ ansi: read(`../src/captures/${name}.ansi`), frame: geometry[name] });
const wide = capture("permission-review-wide");
const phone = capture("permission-review-phone");

test("the site's permission captures wrap the tool input only between words", () => {
  const rows = (c: { ansi: string; frame: Geometry }) => {
    const card = permissionCard(c.ansi, c.frame);
    return card.grid.slice(card.rows.input, card.rows.once).map(r => r.map(c => c.ch).join("").trimEnd());
  };
  assert.equal(wide.frame.dock.width, 64);
  assert.deepEqual(rows(wide), ['npm test -- card-form · {"command":"npm test -- card-form"}']);
  assert.equal(phone.frame.dock.width, 50);
  assert.deepEqual(rows(phone), ['npm test -- card-form · {"command":"npm test', '-- card-form"}']);
  // The replay's default dock cuts "test" in two, which is why the notes don't use it.
  assert.deepEqual(rows({ ansi: captures.permission, frame: geometry["permission-review"] }), ['npm test -- card-form · {"command":"npm tes', 't -- card-form"}']);
  // All come from one capture run: the same session asks in the list and in every review.
  const id = (text: string) => /opencode · Agent · ([0-9a-f]{8})/.exec(text)?.[1] ?? /Agent · ([0-9a-f]{8})/.exec(text)?.[1];
  const plain = (ansi: string, f: { cols: number; rows: number }) => toText(parse(ansi, f.cols, f.rows));
  const listed = id(plain(captures.sessions, geometry.sessions));
  assert.ok(listed);
  assert.equal(id(plain(captures.permission, geometry["permission-review"])), listed);
  assert.equal(id(plain(wide.ansi, wide.frame)), listed);
  assert.equal(id(plain(phone.ansi, phone.frame)), listed);
});

for (const [name, ansi, frame] of [["wide", () => wide.ansi, () => wide.frame], ["phone", () => phone.ansi, () => phone.frame], ["default", () => captures.permission, () => geometry["permission-review"]]] as const)
test(`the permission notes point at the lines they explain in the ${name} capture`, () => {
  const card = permissionCard(ansi(), frame());
  const line = (n: number) => card.grid[n].map(c => c.ch).join("");
  assert.match(line(0), /^‹ Back/);
  assert.match(line(card.rows.who), /^opencode .*▌ Permission$/);
  assert.match(line(card.rows.input), /\{"command":/);
  assert.match(line(card.rows.once), /^One call only\. No rule saved\./);
  assert.match(line(card.rows.allow), /^Reject +Allow once$/);
});
