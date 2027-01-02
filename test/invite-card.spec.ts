// The invite card's line: which invite it belongs to, as the board and the answers come in any order.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card, Machine } from "../src/board/view.ts";
import { beforeSend, lineFor, offersLine, type InviteState } from "../src/board/page/invite.ts";

const card = (until: number, kind: Card["kind"] = "one"): Card => ({ kind, state: "open", until, ask: false, joined: [], addresses: [] });
const here = (c: Card): Machine => ({ key: "m:here", name: "mini", state: "online", sessions: [], acts: ["machine-line", "machine-invite"], card: c });
/** The line arrives with the answer to an act, as main.ts keeps it. */
const arrives = (s: InviteState, line: string): InviteState => ({ open: true, line, ...s.stale !== undefined && { stale: s.stale } });

test("For several machines ticked and not taken, the old invite still open: Show the invite brings its line, shown", () => {
  const old = card(1000);
  let s: InviteState = { open: true };
  s = beforeSend(s, "machine-invite", old.until);
  assert.equal(lineFor(s, old), undefined);
  assert.equal(offersLine(s, old, here(old)), true, "the new invite did not come: Show the invite is there");
  s = beforeSend(s, "machine-line", old.until);
  s = arrives(s, "join line");
  assert.equal(lineFor(s, old), "join line");
  assert.equal(s.until, old.until);
});

test("a new invite made in the terminal while the card shows a line: the line goes and Show the invite comes", () => {
  let s: InviteState = arrives({ open: true }, "old line");
  assert.equal(lineFor(s, card(1000)), "old line");
  const fresh = card(2000);
  assert.equal(lineFor(s, fresh), undefined, "that line is the old invite's");
  assert.equal(offersLine(s, fresh, here(fresh)), true);
  s = beforeSend(s, "machine-line", fresh.until);
  s = arrives(s, "new line");
  assert.equal(offersLine(s, fresh, here(fresh)), false, "on its way: no second button");
  assert.equal(lineFor(s, fresh), "new line");
});
