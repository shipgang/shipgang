// Made-up boards of 3, 12 and 60 sessions, every one with work of its own: for the page's spec, its pictures and its measure.
import type { LiveWork } from "../src/live/format.ts";
import type { Ask, Board, Machine, Party, Row } from "../src/board/view.ts";

const MINUTE = 60_000;
type State = Party["state"];
/** name, state, since in minutes, what it does or said, what it was asked, the CLI, and the session it runs under. */
type Made = [name: string, state: State, since: number, doing: string, asked: string, agent?: string, under?: string];

const SHOP: Made[] = [
  ["shop-lead", "working", 6, "Read docs/plan.md", "Get the shop ready for Friday: cart, payments, setup page and order mails."],
  ["shop-web", "working", 3, "Edit src/cart.ts", "Keep the cart when the page is reloaded."],
  ["shop-api", "waiting", 4, "Bash: npm test", "Add the payment endpoints."],
  ["shop-docs", "quiet", 4, "The setup page is ready to read.", "Write the setup page."],
  ["shop-mail", "quiet", 12, "Order mails go out in both languages.", "Write the order mails."],
  ["codex", "working", 2, "Bash: npm test -- checkout", "Run the checkout tests and tell me what fails.", "codex", "shop-web"],
];
const SMALL: [string, Made[]][] = [
  ["recipes", [["recipes", "quiet", 21, "All 64 recipes now have a season.", "Sort the recipes by season."]]],
  ["blog", [["blog-posts", "quiet", 70, "Three links were dead. I replaced them.", "Check the links in the old posts."], ["blog-photos", "quiet", 80, "The photos are 70% smaller and still sharp.", "Make the photos smaller."]]],
  ["atlas", [["atlas-tiles", "working", 3, "Bash: make tiles", "Draw the map tiles again."], ["atlas-labels", "quiet", 44, "Every label now fits its street.", "Move the labels off the rivers."]]],
  ["radio", [["radio-feeds", "quiet", 8, "Two feeds answer with an error.", "Look after the feeds."]]],
];
const MORE: [string, string[]][] = [
  ["search", ["lead", "index", "rank", "page", "words"]], ["ledger", ["lead", "import", "totals", "print", "rates"]], ["garden", ["lead", "sensors", "charts", "alerts"]],
  ["tickets", ["lead", "rules", "inbox", "labels"]], ["quill", ["lead", "editor", "spelling", "themes"]], ["harbour", ["lead", "tides", "berths", "crane", "log"]],
  ["orchard", ["lead", "pears", "plums", "crates"]], ["lantern", ["lead", "wicks", "glass", "oil"]], ["museum", ["lead", "rooms", "labels", "tickets", "map"]], ["ferry", ["lead", "times", "fares", "decks"]], ["kiln", ["lead", "glaze", "clay", "fire"]],
];
const BUSY: Record<string, string> = { "search-lead": "Bash: npm run index", "search-rank": "Edit src/rank.ts", "ledger-import": "Read data/march.csv", "tickets-lead": "Read notes/rules.md", "harbour-tides": "Edit tides/table.ts", "museum-map": "Bash: make map" };
const WAITS: Record<string, string> = { "ledger-rates": "AskUserQuestion: Which March rates count, the old list or the new one?", "garden-alerts": "Bash: send one test alert" };
const OTHER: Record<string, string> = { "search-page": "muse", "ledger-print": "opencode", "tickets-inbox": "pi", "quill-spelling": "codex", "orchard-crates": "grok" };
const DONE = ["The change is merged.", "All tests pass.", "The report is in notes/.", "Two small things are left.", "The old files are gone."];

function made([name, state, since, doing, asked, agent, under]: Made, project: string, now: number): Party {
  const at = now - since * MINUTE;
  const work: LiveWork = { asked: { text: asked, at: at - MINUTE }, tools: state === "quiet" ? [] : [{ text: "Read README.md" }, { text: doing, on: true }], ...(state === "quiet" && { answer: { text: doing, at } }) };
  const other = Boolean(agent && under);
  return { key: name, kind: other ? "agent" : "claude", agent: agent ?? "claude", name, project, folder: `~/work/${project}`, state, since: at, live: true, opens: !other, work, ...(state === "waiting" && { waits: doing.startsWith("AskUserQuestion") ? "question" as const : "permission" as const }), ...(under && { under }), ...(!other && { takes: true }) };
}

const SAID: [number, string, string, string][] = [
  [1.6, "shop-web", "codex", "Run the checkout tests"], [4, "shop-docs", "shop-lead", "The setup page is ready to read"], [5, "shop-api", "shop-web", "4008"],
  [5.6, "shop-web", "shop-api", "Which port does the API use?"], [7.4, "shop-api", "c:billing", "Yes. Nothing else reads it yet."], [8.6, "c:billing", "shop-api", "Can I change the invoice format?"],
  [12, "shop-mail", "shop-lead", "Order mails go out in both languages"], [16, "shop-lead", "shop-docs", "Please write the setup page"], [17, "shop-lead", "shop-web", "Please build the checkout page"],
  [26, "shop-lead", "shop-mail", "Please write the order mails"], [28, "shop-lead", "shop-api", "Please add the payment endpoints"],
  [2.2, "search-lead", "search-rank", "Please try the new word list"], [9, "search-words", "search-lead", "The word list is clean"], [3.1, "ledger-import", "ledger-lead", "March is in, without the rates"], [11, "ledger-lead", "ledger-rates", "Please fetch the March rates"],
  [10, "tickets-rules", "tickets-lead", "The rules page is ready"], [13.5, "garden-sensors", "garden-lead", "Sensor 4 has been quiet since noon"], [14, "garden-lead", "garden-alerts", "Please test the alert"],
  [15, "harbour-tides", "harbour-lead", "The table now covers the whole year"], [18, "museum-map", "museum-rooms", "Which rooms are closed in March?"],
];

const HERE: Machine = { key: "m:here", name: "studio", state: "online", route: "lan", sessions: [], acts: ["machine-rename", "machine-leave", "machine-invite", "machine-find", "machine-share"], find: { on: true } };

/** size 3: one small project alone on its machine; 12: a team with a lead and a few others, two machines; 60: as many, three machines. */
export function switchboard(now: number, size: 3 | 12 | 60): Board {
  const groups: [string, Made[]][] = [["shop", size === 3 ? SHOP.slice(0, 3) : SHOP], ...(size === 3 ? [] : SMALL)];
  if (size === 60) {
    let n = 0;
    for (const [project, names] of MORE) groups.push([project, names.map((short): Made => {
      const name = `${project}-${short}`;
      const [busy, waits] = [BUSY[name], WAITS[name]];
      n++;
      return [name, busy ? "working" : waits ? "waiting" : "quiet", busy || waits ? 2 + (n % 5) : 9 + ((n * 7) % 90), busy ?? waits ?? DONE[n % DONE.length]!, `Look after the ${short} of ${project}.`, OTHER[name]];
    })]);
  }
  const parties = groups.flatMap(([project, list]) => list.map((m) => made(m, project, now)));
  const here = new Set([...parties.map((p) => p.key), ...(size === 3 ? [] : ["c:billing"])]);
  const talk: Row[] = SAID.filter(([, from, to]) => here.has(from) && here.has(to)).sort((a, b) => a[0] - b[0])
    .map(([minutes, from, to, text], i) => ({ id: `t${i}`, at: now - minutes * MINUTE, kind: to === "codex" ? "handoff" : "message", from, to: [{ key: to, name: to }], text }));
  const asks: Ask[] = [];
  const shares = { fresh: true, rows: parties.filter((p) => p.kind === "claude").slice(0, 20).map((p, i) => ({ id: `s${i}`, name: p.name, on: i % 3 !== 2, party: p.key })) };
  const machines: Machine[] = size === 3 ? [{ ...HERE, state: "alone", acts: ["machine-rename", "machine-paste", "machine-invite", "machine-find", "machine-share"], shares }] : [
    { ...HERE, shares },
    { key: "m:mini", name: "mini", state: "online", route: "lan", sessions: ["billing", "mobile-app"], acts: ["machine-remove"] },
    ...(size === 60 ? [{ key: "m:desk", name: "desk", state: "online" as const, route: "tailscale" as const, sessions: ["handbook"], acts: ["machine-remove" as const] }] : []),
    { key: "n:1a2b3c4d5e6f7a8b", name: "attic", state: "nearby", route: "lan", sessions: [], acts: ["machine-invite"] },
  ];
  return { revision: 1, seen: now - 15 * MINUTE, parties, talk, asks, machines,
    ...(size !== 3 && { contacts: [{ key: "c:billing", name: "billing@mini", sessions: ["shop-api"], at: now - 7.4 * MINUTE, in: { machine: "m:mini", session: "billing" } }] }) };
}
