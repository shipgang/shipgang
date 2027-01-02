// Made-up boards for the panel's spec and its pictures; names and words are invented or from the plan's mock data.
import type { Card, App, Ask, Board, Contact, Machine, Party, Row } from "../src/board/view.ts";

const MINUTE = 60_000;
const HALF_HOUR = 30;

type Said = [minute: number, from: string, to: string | string[], text: string];

const kilnTalk: Said[] = [
  [1.3, "kiln-hub", "kiln-w3", "The parser is ready to use"],
  [1.3, "kiln-hub", "kiln-vega", "Please try the fixes on the test server"],
  [2, "kiln-w3", "kiln-w2", "Order number, total and currency are right"],
  [3.9, "kiln-w3", "kiln-w4", "The export help links to a missing page"],
  [4.1, "kiln-hub", "kiln-w4", "Yes, use the local queue"],
  [5.6, "kiln-hub", "kiln-w1", "The review found three things for you"],
  [5.6, "kiln-hub", "kiln-vega", "Thanks, I will fix all of them"],
  [5.9, "kiln-w3", "kiln-w1", "The upload now checks how old the cache is"],
  [6.8, "kiln-w2", "kiln-hub", "A real invoice now goes through from start to end"],
  [7, "kiln-w2", "kiln-w1", "Should checkout try again when the API is busy?"],
  [7.1, "kiln-hub", "docs-writer", "The importer works: you can start on the guide"],
  [7.1, "kiln-hub", "kiln-w2", "Very good. Two small things are left"],
  [8.3, "kiln-w3", "kiln-hub", "The export file opens and is complete"],
  [9, "kiln-hub", ["kiln-w1", "kiln-w2", "kiln-w3", "kiln-w4", "kiln-vega", "kiln-lyra", "docs-writer"], "The disk is nearly full: delete your old test folders"],
  [9.2, "kiln-w3", "kiln-hub", "The importer is fine, but the page shows old data"],
  [11.5, "kiln-w3", "kiln-w4", "Does the parser work on an empty folder?"],
  [12.3, "kiln-hub", "kiln-w4", "The queue fix is merged"],
  [16.7, "kiln-w2", "kiln-w1", "Checkout gives up after the first error"],
  [17, "kiln-w1", "codex", "Run the API tests on Linux"],
  [19, "kiln-hub", "grok", "Check how fast the API is"],
  [24.8, "kiln-w1", "kiln-hub", "All fixes are in, and the tests pass on Linux and macOS"],
  [24.8, "kiln-w1", "kiln-w3", "The queue now has a test"],
  [24.8, "kiln-w1", "kiln-w2", "Checkout now tries again after an error"],
  [25, "kiln-hub", "kiln-w1", "Merged. Next, the invoice numbers"],
  [25, "kiln-hub", "kiln-w4", "One of your tests fails now and then"],
  [25.1, "kiln-w3", "kiln-vega", "The fix is ready for review"],
];

const lumenTalk: Said[] = [
  [13, "lumen-tests", "lumen-leader", "The storage report is ready"],
  [18, "lumen-leader", "reviewer", "Please check the cache before the release"],
  [27.5, "reviewer", "lumen-leader", "The cache is fine; the README has two typos"],
];

function party(key: string, project: string, state: Party["state"], since: number, extra: Partial<Party> = {}): Party {
  return { key, kind: "claude", ...((extra.kind ?? "claude") === "claude" && { agent: "claude" }), name: key, project, state, since, live: true, opens: true, ...extra };
}

function rows(said: readonly Said[], now: number, prefix: string): Row[] {
  return said.map(([minute, from, to, text], i) => ({
    id: `${prefix}${i}`,
    at: now - (HALF_HOUR - minute) * MINUTE,
    kind: to === "codex" || to === "grok" ? "handoff" : "message",
    from,
    to: (Array.isArray(to) ? to : [to]).map((key) => ({ key, name: key })),
    text,
  }));
}

/** Agents other than Claude in some quiet projects, so their pills show more than one mark. */
const MIXED: Record<string, (string | undefined)[]> = { "moss-invoices": [undefined, "codex", "codex"], quillpay: ["agy", "agy", "gemini"] };

function quietProjects(now: number): Party[] {
  const sizes: [string, number][] = [["fig-orchard", 7], ["moss-invoices", 4], ["quillpay", 3]];
  for (let i = 0; i < 14; i++) sizes.push([`project-${String.fromCharCode(97 + i)}`, 1 + (i % 4)]);
  return sizes.flatMap(([project, count]) =>
    Array.from({ length: count }, (_, i) => party(`${project}-${i + 1}`, project, "quiet", now - (40 + i) * MINUTE, { live: false, ...(MIXED[project]?.[i] && { agent: MIXED[project][i] }) })));
}

function kilnParties(now: number): Party[] {
  const at = (minute: number) => now - (HALF_HOUR - minute) * MINUTE;
  return [
    party("kiln-hub", "kiln-hub", "quiet", at(29)),
    party("kiln-w1", "kiln-hub", "working", at(13.6)),
    party("kiln-w2", "kiln-hub", "working", at(24)),
    party("kiln-w3", "kiln-hub", "quiet", at(25.2)),
    party("kiln-w4", "kiln-hub", "working", at(20.7)),
    party("kiln-vega", "kiln-hub", "quiet", at(8), { opens: false }),
    party("kiln-lyra", "kiln-hub", "quiet", at(9), { live: false }),
    party("docs-writer", "handbook", "quiet", at(9.3)),
    party("codex", "kiln-hub", "waiting", at(29), { kind: "agent", agent: "codex", under: "kiln-w1" }),
    party("grok", "kiln-hub", "working", at(19), { kind: "agent", agent: "grok", under: "kiln-hub" }),
  ];
}

const codexAsk = (now: number): Ask => ({ key: "codex", kind: "question", since: now - MINUTE, text: "May I run npm test in api/?" });

/** The wire pictures' half hour, with a question and quiet projects. */
export function sample(now: number): Board {
  return { revision: 1, seen: now - 13 * MINUTE, parties: [...kilnParties(now), ...quietProjects(now)], talk: rows(kilnTalk, now, "a"), asks: [codexAsk(now)] };
}

/** Twelve live sessions in two gangs: the kiln one with docs-writer, and lumen's. */
export function twelveLive(now: number): Board {
  const lumen = [
    party("lumen-leader", "lumen", "working", now - 3 * MINUTE),
    party("lumen-tests", "lumen", "quiet", now - 16 * MINUTE),
    party("reviewer", "lumen", "quiet", now - 2 * MINUTE),
  ];
  return {
    revision: 1,
    seen: now - 13 * MINUTE,
    parties: [...kilnParties(now).filter((p) => p.kind === "claude"), ...lumen, ...quietProjects(now).slice(0, 12)],
    talk: [...rows(kilnTalk.filter(([, , to]) => to !== "codex" && to !== "grok"), now, "a"), ...rows(lumenTalk, now, "s")],
    asks: [],
  };
}

export const empty = (): Board => ({ revision: 1, parties: [], talk: [], asks: [] });

/** Sessions Orca knows, none of them running a ShipGang that reports talk. */
export function noTalk(now: number): Board {
  return { revision: 1, parties: kilnParties(now).filter((p) => p.kind === "claude").map((p) => ({ ...p, live: false })), talk: [], asks: [] };
}

/** What a person sees first: sessions at work, none of them heard yet, and many idle projects. */
export function firstLook(now: number): Board {
  const working = ["kiln-w1", "kiln-w2", "kiln-hub", "scheduler-cal", "tinker", "crew-board"];
  const parties = working.map((key, i) => party(key, i < 3 ? "kiln-hub" : ["agenda", "cobalt-lab", "panels"][i - 3]!, "working", now - (i + 2) * MINUTE, { live: false }));
  return { revision: 1, parties: [...parties, ...quietProjects(now)], talk: [], asks: [] };
}

/** Sixty real sessions at once, as a person who never closes one has: some at work, three that wait since a week, and nothing said. */
export function crowd(now: number): Board {
  const DAY = 24 * 60 * MINUTE;
  const at = (key: string, project: string, state: Party["state"], since?: number, name = key): Party => ({ ...party(key, project, state, 0, { live: false, name }), ...(since === undefined ? { since: undefined } : { since }) });
  const old = ["", " 2", " 3"].map((n, i) => at(`old${i}`, "posterbox", "waiting", now - 7.4 * DAY, `runner1 · posterbox${n}`));
  const gang = ["kiln-bridge", "kiln-w3", "kiln-w4"].map((key) => at(key, "kiln-bridge", "working"));
  const rest = ["kiln-astra", "kiln-w1", "kiln-w2", "kiln-fable", "kiln-reviewer"].map((key) => at(key, "kiln-bridge", "quiet"));
  const more = [
    at("coordinator-cal", "ledgers", "working"), at("anvil", "anvil-forge-monorepo", "working"), at("anvil-fable", "anvil-forge-monorepo", "quiet"),
    at("crew-board", "newbank", "working"), at("tunnel", "newbank", "quiet", undefined, "Tunnel newbank-agents.example.com"), at("newbank", "newbank", "quiet"),
    at("lumen-leader", "lumen", "waiting", now - 20 * MINUTE), at("lumen-feed", "lumen", "working"), at("lumen-web", "lumen", "quiet"),
  ];
  const parties = [...old, ...gang, ...rest, ...more, ...quietProjects(now).slice(0, 40).map((p) => ({ ...p, since: undefined }))];
  // As a door sends them.
  const order = { waiting: 0, working: 1, quiet: 2 };
  return { revision: 1, parties: parties.sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name)), talk: [], asks: [],
    // No session of this version runs, so nothing told this machine's name.
    machines: [{ key: "m:here", name: "This machine", state: "alone", sessions: [], acts: ["machine-find"], find: { on: false } }] };
}

/** The sample, where sessions take links: one terminal can be paired and is, one cannot, and a machine asks to join. */
export function linking(now: number): Board {
  const board = sample(now);
  const parties = board.parties.map((p) => (p.kind === "claude" && p.live && p.key !== "kiln-vega" ? { ...p, takes: true } : p));
  parties.push(
    party("codex-term", "kiln-hub", "quiet", now - 4 * MINUTE, { kind: "terminal", agent: "codex", live: false, pairs: true }),
    party("grok-term", "kiln-hub", "quiet", now - 6 * MINUTE, { kind: "terminal", agent: "grok", live: false, pairs: true }),
    party("zsh", "kiln-hub", "quiet", now - 50 * MINUTE, { kind: "terminal", live: false }),
  );
  const machines: Machine[] = [
    { key: "m:here", name: "studio", state: "online", sessions: [], acts: HOSTS },
    { key: "m:desk", name: "desk", state: "online", sessions: ["api", "docs"], acts: [] },
    { key: "q:7", name: "mbp-office", state: "asking", sessions: [], since: now - 2 * MINUTE, from: { address: "100.64.0.7", tailnet: "guest-box", owner: "guest@example.com" }, acts: ["machine-accept", "machine-refuse"] },
  ];
  const pairs: Board["pairs"] = [{ from: "kiln-w1", to: { key: "codex-term", name: "codex-term" }, cli: "codex", conversation: "c-1", state: "joined", since: now - 3 * MINUTE }];
  return { ...board, parties, machines, pairs, answers: [] };
}

/** Alone: nothing found on the tailnet, or no Tailscale; only the line from another machine can join it. */
export function alone(now: number): Board {
  return { ...firstLook(now), machines: [{ key: "m:here", name: "studio", state: "alone", sessions: [], acts: ["machine-paste", "machine-invite"] }] };
}

/** Alone, with a relay found on the tailnet. */
export function found(now: number): Board {
  return { ...noTalk(now), machines: [
    { key: "m:here", name: "studio", state: "alone", sessions: [], acts: ["machine-paste", "machine-invite"] },
    { key: "f:office", name: "office", state: "found", sessions: [], acts: ["machine-join"] },
    { key: "f:quarry", name: "quarry", state: "found", sessions: [], from: { address: "100.64.7.21", owner: "rowan@example.net" }, acts: [] },
  ] };
}

/** Everything the board draws: three projects at work, an app and a contact, this machine with two others. */
export function full(now: number): Board {
  const board = linking(now);
  const lumen = [
    party("lumen-leader", "lumen", "working", now - 3 * MINUTE, { takes: true }),
    party("lumen-tests", "lumen", "quiet", now - 16 * MINUTE, { kind: "agent", agent: "opencode", under: "lumen-leader" }),
    party("reviewer", "lumen", "quiet", now - 2 * MINUTE, { kind: "agent", agent: "pi", under: "lumen-leader" }),
    party("sketcher", "lumen", "working", now - 5 * MINUTE, { kind: "agent", agent: "muse", under: "lumen-leader" }),
  ];
  const apps: App[] = [{ key: "p:ledger-bot", name: "ledger-bot", wires: [{ to: "kiln-w2", alias: "w2", state: "paired", connected: true, acts: ["unshare"] }] }];
  const contacts: Contact[] = [{ key: "c:ops@desk.example", name: "ops-desk", supplier: "desk.example", sessions: ["lumen-leader"], at: now - 6 * MINUTE }];
  const machines: Machine[] = [
    { key: "m:here", name: "studio", state: "online", route: "lan", sessions: [], acts: HOSTS },
    { key: "m:desk", name: "desk", state: "online", sessions: ["api", "docs"], acts: [] },
    { key: "f:office", name: "office", state: "found", route: "tailscale", sessions: [], acts: ["machine-join"] },
  ];
  const agy = board.parties.map((p) => (p.key === "kiln-lyra" ? { ...p, kind: "agent" as const, agent: "agy", under: "kiln-hub" } : p));
  return { ...board, parties: [...agy, ...lumen], talk: [...board.talk, ...rows(lumenTalk, now, "s")].sort((a, b) => b.at - a.at), apps, contacts, machines };
}

const HOSTS: Machine["acts"] = ["machine-leave", "machine-line", "machine-invite"];
const OPEN: Machine["acts"] = [...HOSTS, "machine-ask", "machine-invite-end"];
const ADDRESSES: Card["addresses"] = [{ address: "192.168.1.24", route: "lan" }, { address: "100.88.4.12", route: "tailscale" }];
const card = (now: number, extra: Partial<Card> = {}): Card => ({ kind: "one", state: "open", until: now + 10 * MINUTE, ask: false, joined: [], addresses: ADDRESSES, ...extra });

/** Hosting, nobody in yet: the card's invite is open. */
export function inviting(now: number): Board {
  return { ...noTalk(now), machines: [{ key: "m:here", name: "studio", state: "online", route: "lan", sessions: [], acts: OPEN, card: card(now) }] };
}

/** An invite for several machines that asks first, one machine in, another asking with its code. */
export function inviteAsks(now: number): Board {
  return { ...noTalk(now), machines: [
    { key: "m:here", name: "studio", state: "online", route: "lan", sessions: [], acts: OPEN,
      card: card(now, { kind: "several", until: now + 23 * 60 * MINUTE, ask: true, joined: [{ machine: "desk", at: now - 2 * MINUTE }] }) },
    { key: "m:desk", name: "desk", state: "online", route: "lan", sessions: ["api", "docs"], acts: ["machine-remove"] },
    { key: "q:9", name: "attic", state: "asking", sessions: [], since: now - MINUTE / 2, code: "482913", invite: true, from: { address: "192.168.1.31" }, acts: ["machine-accept", "machine-refuse"] },
  ] };
}

/** A one-machine invite that asks first, held for attic. */
export function inviteAsksOne(now: number): Board {
  const b = inviteAsks(now);
  return { ...b, machines: [{ ...b.machines![0]!, card: card(now, { kind: "one", until: now + 8 * MINUTE, ask: true }) }, b.machines![2]!] };
}

/** A one-machine invite that let desk in. */
export function inviteUsed(now: number): Board {
  return { ...noTalk(now), machines: [
    { key: "m:here", name: "studio", state: "online", route: "lan", sessions: [], acts: [...HOSTS, "machine-ask"], card: card(now, { state: "used", joined: [{ machine: "desk", at: now - MINUTE }] }) },
    { key: "m:desk", name: "desk", state: "online", route: "tailscale", sessions: ["api"], acts: ["machine-remove"] },
  ] };
}

/** This machine pasted an invite that asks first: it waits, showing the code. */
export function joiningCode(now: number): Board {
  return { ...firstLook(now), machines: [{ key: "m:here", name: "studio", state: "joining", sessions: [], code: "482913", acts: ["machine-leave"] }] };
}

/** The host removed this machine: it says who did, and a new invite brings it back. */
export function removed(now: number): Board {
  return { ...firstLook(now), machines: [{ key: "m:here", name: "studio", state: "removed", host: "mini", sessions: [], acts: ["machine-leave", "machine-paste"] }] };
}

/** Removed, while it still hears a machine nearby: the zones show, and this one says who removed it. */
export function removedNear(now: number): Board {
  return { ...firstLook(now), machines: [{ key: "m:here", name: "studio", state: "removed", host: "mini", sessions: [], acts: ["machine-leave", "machine-paste", "machine-find"], find: { on: true } },
    { key: "n:3c4d5e6f7a8b9c0d", name: "lamp", state: "nearby", route: "lan", sessions: [], acts: ["machine-invite"] }] };
}

/** The announcers are still comparing the code, or could not: each place says so instead of showing digits. */
export function checking(now: number): Board {
  return { ...noTalk(now), machines: [ALONE,
    { key: "v:7a8b9c0d1e2f3a4b", name: "mini", state: "invites", route: "lan", sessions: [], check: "checking", since: now - 2000, acts: ["machine-accept", "machine-refuse"] },
  ] };
}

/** On the host: an ask from a machine it invited whose code could not be compared, and an invitation still comparing. */
export function checkingHost(now: number): Board {
  return { ...noTalk(now), machines: [
    { key: "m:here", name: "studio", state: "online", route: "lan", sessions: [], acts: ["machine-leave", "machine-invite", "machine-find"], find: FIND },
    { key: "q:a1", name: "attic", state: "asking", route: "lan", sessions: [], check: "failed", since: now - MINUTE, acts: ["machine-accept", "machine-refuse"], from: { address: "192.168.1.40" } },
    { key: "n:9c0d1e2f3a4b5c6d", name: "lamp", state: "nearby", route: "lan", sessions: [], acts: ["machine-invite-end"], invited: { state: "open", until: now + 10 * MINUTE, check: "checking" } },
  ] };
}

const FIND = { on: true };
const SHARES: NonNullable<Machine["shares"]> = { fresh: true, rows: ["shop-lead", "shop-web", "shop-api", "shop-docs", "recipes", "blog-posts", "blog-photos"].map((name, i) => ({ id: `s${i}`, name, on: i < 5, party: name })) };
const OWN: Machine["acts"] = ["machine-rename", "machine-share"];
const ALONE: Machine = { key: "m:here", name: "studio", state: "alone", sessions: [], acts: ["machine-paste", "machine-invite", "machine-find", ...OWN], find: FIND, shares: SHARES };

function shopParties(now: number): Party[] {
  const ago = (minutes: number) => now - minutes * MINUTE;
  const claude = (key: string, project: string, state: Party["state"], minutes: number) => party(key, project, state, ago(minutes), { takes: true });
  return [
    claude("shop-lead", "shop", "working", 6), claude("shop-web", "shop", "working", 3), claude("shop-api", "shop", "working", 9), claude("shop-docs", "shop", "quiet", 4),
    claude("recipes", "recipes", "quiet", 50), claude("blog-posts", "blog", "quiet", 70), claude("blog-photos", "blog", "quiet", 80),
  ];
}

const shopTalk = (now: number): Row[] => ([
  [1, "shop-api", "shop-web", "4008"],
  [1, "shop-web", "shop-api", "Which port does the API use?"],
  [3, "shop-api", "c:billing", "Yes. Nothing else reads it yet."],
  [4, "c:billing", "shop-api", "Can I change the invoice format?"],
  [5, "shop-docs", "shop-lead", "The setup page is ready to read"],
  [8, "shop-api", "codex", "Run the API tests"],
  [16, "shop-lead", "shop-docs", "Please write the setup page"],
  [17, "shop-lead", "shop-web", "Please build the checkout page"],
] as const).map(([minutes, from, to, text], i) => ({ id: `f${i}`, at: now - minutes * MINUTE, kind: to === "codex" ? "handoff" : "message", from, to: [{ key: to, name: to }], text }));

/** The docs' picture of the whole board: one project at work, a question, and a session on another machine. */
export function front(now: number): Board {
  const parties = [...shopParties(now).filter((p) => p.project === "shop"), party("codex", "shop", "waiting", now - MINUTE, { kind: "agent", agent: "codex", under: "shop-api" })];
  return { revision: 1, seen: now - 12 * MINUTE, parties, talk: shopTalk(now), asks: [codexAsk(now)],
    contacts: [{ key: "c:billing", name: "billing@mini", sessions: ["shop-api"], at: now - 3 * MINUTE, in: { machine: "m:mini", session: "billing" } }],
    machines: [
      { key: "m:here", name: "studio", state: "online", route: "lan", sessions: [], acts: ["machine-leave", "machine-invite", "machine-find", ...OWN], find: FIND, shares: { ...SHARES, rows: SHARES.rows.slice(0, 4) } },
      { key: "m:mini", name: "mini", state: "online", route: "lan", sessions: ["billing", "mobile-app"], acts: ["machine-remove"] },
    ] };
}

/** Names that repeat in one project and across two, a session that closed while its row still stood, and one that said nothing yet. */
export function sharing(now: number): Board {
  const at = { takes: true };
  const parties = [
    party("lead", "shop", "working", now - 6 * MINUTE, { ...at, folder: "~/work/shop", work: { asked: { text: "Make checkout take two payment methods in one order, and ask the API session what it needs to know first", at: now - 6 * MINUTE },
      tools: [{ text: "Grep: payment_method" }, { text: "Read src/cart.ts" }, { text: "Edit src/cart.ts" }, { text: "Bash: Run the checkout tests and keep only the failures", on: true }] } }),
    party("api", "shop", "working", now - 9 * MINUTE, { ...at, name: "api · shop", folder: "~/work/shop", work: { asked: { text: "Start the API on a free port", at: now - 9 * MINUTE }, tools: [{ text: "Bash: Find a free port" }, { text: "Edit …/config/ports.ts" }] } }),
    party("api2", "shop", "waiting", now - 2 * MINUTE, { ...at, name: "api · shop 2", folder: "~/work/shop-hotfix", work: { asked: { text: "Fix the rounding in the totals", at: now - 7 * MINUTE }, tools: [{ text: "Edit src/totals.ts" }, { text: "Bash: Push the fix", on: true }] } }),
    party("api3", "blog", "quiet", now - 200 * MINUTE, { ...at, name: "api · blog", folder: "~/work/blog" }), party("photos", "blog", "quiet", now - 80 * MINUTE, { ...at, folder: "~/work/blog", work: { asked: { text: "Which photos are larger than 2 MB?", at: now - 82 * MINUTE }, tools: [],
      answer: { text: "Seven photos are larger than 2 MB. The largest is harbour.jpg at 9 MB. All seven are in posts from May, and none of them has a smaller copy, so each page loads the whole file. I can make the copies now.", at: now - 80 * MINUTE } } }),
  ];
  const said = ([[1, "api", "lead", "4008"], [1, "lead", "api", "Which port does the API use?"], [3, "api", "c:billing", "Yes. Nothing else reads it yet."], [4, "c:billing", "api", "Can I change the invoice format?"], [9, "lead", "api2", "Please fix the rounding in the totals, then run the whole set of tests once more"]] as const);
  return { revision: 1, seen: now - 12 * MINUTE, parties, asks: [], talk: said.map(([minutes, from, to, text], i) => ({ id: `h${i}`, at: now - minutes * MINUTE, kind: "message", from, to: [{ key: to, name: to }], text })),
    contacts: [{ key: "c:billing", name: "billing@mini", sessions: ["api"], at: now - 3 * MINUTE, in: { machine: "m:mini", session: "billing" } }],
    machines: [
      { key: "m:here", name: "studio", state: "online", route: "lan", sessions: [], acts: ["machine-leave", "machine-invite", "machine-find", ...OWN], find: FIND, shares: { fresh: true, rows: [
        { id: "s0", name: "lead", on: true, party: "lead" }, { id: "s1", name: "api", on: true, party: "api" }, { id: "s2", name: "api", on: true, as: "api~4f1c", party: "api2" },
        { id: "s3", name: "api", on: false, party: "api3" }, { id: "s4", name: "photos", on: true, party: "photos" }, { id: "s5", name: "notes", on: true } ] } },
      { key: "m:mini", name: "mini", state: "online", route: "lan", sessions: ["billing", "mobile-app"], acts: ["machine-remove"] },
    ] };
}

/** Alone, with machines heard nearby: one to invite, one that already has machines, one invited, one that refused. */
export function nearby(now: number): Board {
  return { ...noTalk(now), parties: shopParties(now), machines: [ALONE,
    { key: "n:1a2b3c4d5e6f7a8b", name: "mini", state: "nearby", route: "lan", sessions: [], from: { address: "192.168.1.23" }, acts: ["machine-invite"] },
    { key: "n:2b3c4d5e6f7a8b9c", name: "nas", state: "nearby", route: "tailscale", hosts: true, sessions: [], acts: [] },
    { key: "n:3c4d5e6f7a8b9c0d", name: "attic", state: "nearby", route: "lan", sessions: [], acts: ["machine-invite-end"],
      invited: { state: "open", until: now + 8 * MINUTE, code: "305 771" } },
    { key: "n:4d5e6f7a8b9c0d1e", name: "spare-box", state: "nearby", route: "lan", sessions: [], acts: [],
      invited: { state: "refused", until: now - MINUTE, code: "118 240" } },
    { key: "n:9a8b7c6d5e4f3a2b", name: "mini", state: "nearby", route: "lan", sessions: [], from: { address: "192.168.1.57" }, acts: ["machine-invite"] },
  ] };
}

/** What became of the other invitations: ran out, taken back, joined. */
export function nearbyEnded(now: number): Board {
  return { ...noTalk(now), machines: [{ ...ALONE, state: "online", acts: ["machine-leave", "machine-line", "machine-invite", "machine-find"] },
    { key: "n:5e6f7a8b9c0d1e2f", name: "attic", state: "nearby", route: "lan", sessions: [], acts: ["machine-invite"], invited: { state: "expired", until: now - MINUTE, code: "305 771" } },
    { key: "n:6f7a8b9c0d1e2f3a", name: "spare-box", state: "nearby", route: "tailscale", sessions: [], acts: ["machine-invite"], invited: { state: "ended", until: now - MINUTE, code: "118 240" } },
    { key: "m:mini", name: "mini", state: "online", route: "lan", sessions: ["api"], acts: ["machine-remove"] },
  ] };
}

/** An invitation to this machine. */
export function invited(now: number): Board {
  return { ...noTalk(now), parties: shopParties(now), machines: [ALONE,
    { key: "v:7a8b9c0d1e2f3a4b", name: "mini", state: "invites", route: "lan", sessions: [], code: "482 913", since: now - MINUTE / 2,
      acts: ["machine-accept", "machine-refuse"] },
    { key: "n:7a8b9c0d1e2f3a4b", name: "mini", state: "nearby", route: "lan", sessions: [], hosts: true, acts: [] },
  ] };
}

/** This machine refused mini's invitation: mini stays blocked until unblocked, heard or not. */
export function blocked(now: number): Board {
  return { ...noTalk(now), machines: [ALONE,
    { key: "n:7a8b9c0d1e2f3a4b", name: "mini", state: "blocked", sessions: [], acts: ["machine-unblock"] },
    { key: "n:8b9c0d1e2f3a4b5c", name: "attic", state: "nearby", route: "lan", sessions: [], acts: ["machine-invite"] },
  ] };
}

/** A member: it sees who can invite a machine nearby; the switch is off and says why once. */
export function member(now: number): Board {
  return { ...noTalk(now), machines: [
    { key: "m:here", name: "studio", state: "online", route: "lan", sessions: [], acts: ["machine-leave", "machine-find"],
      find: { on: false, note: "macOS did not allow this: in System Settings, Privacy & Security, Local Network, turn on the terminal app, then turn this on again." } },
    { key: "m:mini", name: "mini", state: "online", route: "lan", sessions: ["api"], acts: [] },
    { key: "n:8b9c0d1e2f3a4b5c", name: "attic", state: "nearby", route: "lan", inviter: "mini", sessions: [], acts: [] },
  ] };
}

/** Ten machines, most of them gone quiet. */
export function tenMachines(now: number): Board {
  const others: Machine[] = Array.from({ length: 9 }, (_, i) =>
    ({ key: `m:box${i}`, name: `box-${i}`, state: i < 2 ? "online" : "offline", sessions: i < 2 ? ["api"] : [], acts: [] }));
  return { ...noTalk(now), machines: [{ key: "m:here", name: "studio", state: "online", route: "tailscale", sessions: [], acts: HOSTS }, ...others] };
}

/** The questions at the top: an app the board can allow, one only a terminal here can answer, and one whose terminal does not open from here. */
export function questions(now: number): Board {
  const board = sample(now);
  const parties = board.parties.map((p) => (p.key === "kiln-w4" ? { ...p, state: "waiting" as const, opens: false } : p));
  const asks: Ask[] = [
    { key: "kiln-w2", kind: "pairing", since: now - 2 * MINUTE, text: "ledger-bot asks to pair with @kiln-w2", id: "a-1", app: "ledger-bot", code: "318224" },
    codexAsk(now),
    { key: "kiln-w4", kind: "permission", since: now - 4 * MINUTE, text: "May I edit the export settings?" },
  ];
  return { ...board, parties, asks, machines: [
    { key: "m:here", name: "mini", state: "online", route: "lan", sessions: [], acts: [...HOSTS, ...OWN], shares: SHARES },
    { key: "m:studio", name: "studio", state: "online", route: "lan", sessions: ["cobalt"], acts: ["machine-remove"] },
  ] };
}

/** Alone again after another machine removed this one: its name and the note of what happened. */
export function aloneNoted(now: number): Board {
  return { ...firstLook(now), machines: [{ ...ALONE, name: "mini", note: "studio removed this machine." }] };
}

/** The next revision of a board, with one more row on top. */
export function withRow(board: Board, row: Row): Board {
  return { ...board, revision: board.revision + 1, talk: [row, ...board.talk] };
}
