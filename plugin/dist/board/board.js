// src/board/page/model.ts
var MINUTE = 6e4;
var SILENCE_MINUTES = 5;
var SILENCE_MS = SILENCE_MINUTES * MINUTE;
var DAY_HOURS = 24;
var DAY = DAY_HOURS * 60 * MINUTE;
var DAYS_FROM = 48;
function ago(ms) {
  if (ms < MINUTE) return "now";
  const minutes = Math.floor(ms / MINUTE);
  const hours = Math.floor(minutes / 60);
  return minutes < 60 ? `${minutes}m` : hours < DAYS_FROM ? `${hours}h` : `${Math.floor(hours / DAY_HOURS)}d`;
}
function agoWords(ms) {
  if (ms < MINUTE) return "just now";
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  return hours < DAYS_FROM ? `${hours} hour${hours === 1 ? "" : "s"} ago` : `${Math.floor(hours / DAY_HOURS)} days ago`;
}
var agoShort = (ms) => ms < MINUTE ? "just now" : `${ago(ms)} ago`;
var lasted = (ms, before = " ") => ms < MINUTE ? "" : `${before}${ago(ms)}`;
function displayNames(board, shown) {
  const names = /* @__PURE__ */ new Map();
  const seen = /* @__PURE__ */ new Map();
  const add = (key, name) => {
    names.set(key, name);
    seen.set(name, (seen.get(name) ?? 0) + 1);
  };
  for (const party of shown) add(party.key, party.name);
  for (const row of board.talk) {
    if (row.from.startsWith(GONE)) add(row.from, row.from.slice(GONE.length));
    for (const to of row.to) if (!to.key) add(targetKey(to), to.name);
  }
  const project = new Map(board.parties.map((party) => [party.key, party.project]));
  for (const party of board.parties) if (!names.has(party.key)) names.set(party.key, party.name);
  for (const [key, value] of names) {
    if (seen.get(value) > 1 && project.get(key)) names.set(key, `${value} \xB7 ${project.get(key)}`);
  }
  return names;
}
var inProject = (name, project) => name.replace(` \xB7 ${project}`, "");
function sharedStart(names) {
  const many = Math.max(2, Math.ceil(names.length / 2));
  let best = "";
  const count = /* @__PURE__ */ new Map();
  for (const name of names) for (const m of name.matchAll(/[-_./ ]/g)) {
    const start = name.slice(0, m.index + 1);
    if (start.length < name.length) count.set(start, (count.get(start) ?? 0) + 1);
  }
  for (const [start, n] of count) if (n >= many && start.length > best.length) best = start;
  return best;
}
var apart = (name, start) => start && name.startsWith(start) && name.length > start.length ? [start, name.slice(start.length)] : ["", name];
function counts(parties) {
  const n = (state2) => parties.filter((p) => p.state === state2).length;
  return { working: n("working"), waiting: n("waiting"), quiet: n("quiet") };
}
var GONE = "name:";
var targetKey = (to) => to.key ?? GONE + to.name;
function talkItems(talk2, seen) {
  const rows = [...talk2].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  return rows.length ? itemsOf("all", rows, seen) : [];
}
function itemsOf(key, rows, seen) {
  const items = [];
  let seenPlaced = seen === void 0 || rows[0].at <= seen;
  rows.forEach((row, i) => {
    const above = rows[i - 1];
    if (above && above.at - row.at >= SILENCE_MS) items.push({ type: "silence", id: `silence:${row.id}`, ms: above.at - row.at });
    if (!seenPlaced && row.at <= seen) {
      items.push({ type: "seen", id: `seen:${key}`, at: seen });
      seenPlaced = true;
    }
    items.push({ type: "row", id: row.id, row });
  });
  if (!seenPlaced) items.push({ type: "seen", id: `seen:${key}`, at: seen });
  return items;
}
function receivers(row, names) {
  if (row.to.length > 3) return `${row.to.length} ${row.to.every((to) => to.key) ? "sessions" : "parties"}`;
  return row.to.map((to) => names.get(targetKey(to)) ?? to.name).join(", ");
}

// src/board/page/marks.ts
var SVG = "http://www.w3.org/2000/svg";
function icon(name) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}
var MARKS = { claude: "claude", codex: "codex", grok: "grok", agy: "agy", antigravity: "agy", muse: "muse", opencode: "opencode", pi: "pi" };
function markOf(party, small = false) {
  const id = party.agent ? MARKS[party.agent.toLowerCase()] : party.kind === "claude" ? "claude" : void 0;
  if (!id && party.agent) {
    const letter = document.createElement("span");
    letter.className = small ? "ic letter" : "letter";
    letter.textContent = party.agent.slice(0, 1).toUpperCase();
    letter.setAttribute("aria-hidden", "true");
    return letter;
  }
  const svg = icon(id ?? (party.kind === "terminal" ? "term" : "agent"));
  svg.dataset.a = id ?? "other";
  if (small) svg.classList.add("ic");
  return svg;
}
function keyMark(key) {
  const svg = icon(key.startsWith("c:") ? "contact" : key.startsWith("p:") ? "app" : "agent");
  svg.classList.add("ic");
  return svg;
}

// src/board/page/dom.ts
function reconcile(parent, items, cache) {
  const wanted2 = new Set(items.map((item) => item.key));
  for (const [key, el] of cache) if (!wanted2.has(key) && el.parentElement === parent) {
    el.remove();
    cache.delete(key);
  }
  let at = parent.firstElementChild;
  return items.map((item) => {
    let el = cache.get(item.key);
    if (!el) {
      el = item.make();
      el.dataset.key = item.key;
      cache.set(item.key, el);
    }
    if (el.dataset.sig !== item.sig) {
      const focused = el.contains(document.activeElement) ? [...el.querySelectorAll("button")].indexOf(document.activeElement) : -1;
      item.fill(el);
      el.dataset.sig = item.sig;
      if (focused >= 0 && !el.contains(document.activeElement)) el.querySelectorAll("button")[focused]?.focus();
    }
    item.mark?.(el);
    if (el === at) at = at.nextElementSibling;
    else parent.insertBefore(el, at);
    return el;
  });
}
function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== void 0) el.textContent = text;
  return el;
}
var sr = (text) => element("span", "sr", text);
function partyButton(key, name, party) {
  if (!party) return element("span", "name gone", name);
  const button3 = element("button", party.opens ? "name opens" : "name", name);
  button3.type = "button";
  button3.dataset.party = key;
  button3.title = party.opens ? `Press to open ${party.name}'s terminal. Pointing lights what it said.` : `${party.name} has no terminal here to open. Pointing lights what it said.`;
  return button3;
}
function itemKeyed(item, view) {
  if (item.type === "silence") {
    const text = `${ago(item.ms)}, nobody spoke`;
    return { key: item.id, sig: text, make: () => element("li", "gap"), fill: (el) => {
      el.textContent = text;
    } };
  }
  if (item.type === "seen") {
    const text = `you were here ${agoShort(view.now - item.at)}`;
    return { key: item.id, sig: text, make: () => element("li", "seen"), fill: (el) => {
      el.textContent = text;
    } };
  }
  const { row } = item;
  const lit = view.lit && (row.from === view.lit || row.to.some((to) => to.key === view.lit));
  const sig = [row.text, row.delivered, row.unsent, ago(view.now - row.at), view.names.get(row.from), row.to.map((to) => `${targetKey(to)} ${view.names.get(targetKey(to)) ?? to.name}`).join()].join("|");
  return {
    key: item.id,
    sig,
    make: () => element("li", "row"),
    fill: (el) => fillRow(el, row, view),
    mark: (el) => el.classList.toggle("lit", Boolean(lit))
  };
}
function said(row) {
  const text = element("p", "text");
  if (row.kind === "handoff") text.append(element("span", "kind", "hands over "));
  if (row.delivered === false) text.append(element("span", "kind", row.unsent ? "not sent " : "not picked up yet "));
  text.append(row.text ?? "");
  return text;
}
function fillRow(el, row, view) {
  el.className = `row${row.kind === "handoff" ? " handoff" : ""}`;
  const from2 = view.parties.get(row.from);
  const who = element("div", "who");
  const called = view.names.get(row.from) ?? row.from;
  const sender2 = row.from.startsWith(GONE) ? element("span", "name gone", called) : partyButton(row.from, called, from2);
  sender2.classList.add("from");
  who.append(from2 ? markOf(from2, true) : keyMark(row.from), sender2);
  const arrow = element("span", "arrow", "\u2192");
  arrow.setAttribute("aria-hidden", "true");
  who.append(arrow, sr(" to "));
  if (row.to.length > 3) who.append(element("span", "many", receivers(row, view.names)), sr(`: ${row.to.map((to) => to.name).join(", ")}`));
  else {
    row.to.forEach((to, i) => {
      if (i) who.append(", ");
      const name = view.names.get(targetKey(to)) ?? to.name;
      who.append(to.key ? partyButton(to.key, name, view.parties.get(to.key)) : element("span", "name gone", name));
    });
  }
  const text = said(row);
  text.title = row.text ?? "";
  const age = element("time", "age", ago(view.now - row.at));
  age.setAttribute("aria-hidden", "true");
  who.append(age);
  el.replaceChildren(who, text, sr(`, ${agoWords(view.now - row.at)}`));
}
var MOVES = {
  ArrowDown: [1, 0],
  ArrowUp: [-1, 0],
  ArrowRight: [0, 1],
  ArrowLeft: [0, -1]
};
function rove(list) {
  list.addEventListener("keydown", (event) => {
    const move = MOVES[event.key] ?? (event.key === "Home" ? [-Infinity, 0] : event.key === "End" ? [Infinity, 0] : void 0);
    const current = document.activeElement;
    if (!move || !(current instanceof HTMLButtonElement) || !list.contains(current)) return;
    const rows = [...list.querySelectorAll(".row")].filter((row2) => row2.querySelector("button"));
    const row = current.closest(".row");
    const col = [...row.querySelectorAll("button")].indexOf(current);
    const r = Math.max(0, Math.min(rows.length - 1, rows.indexOf(row) + move[0]));
    const buttons = [...rows[r].querySelectorAll("button")];
    const next = buttons[Math.max(0, Math.min(buttons.length - 1, col + move[1]))];
    if (!next) return;
    event.preventDefault();
    focusOnly(list, next);
  });
  list.addEventListener("focusin", (event) => {
    if (event.target instanceof HTMLButtonElement) focusOnly(list, event.target, false);
  });
}
function roam(box2) {
  const all = () => [...box2.querySelectorAll("[data-roam]")].filter((el) => el.offsetParent);
  let last;
  const settle = (current) => {
    const list = all();
    const stop = current ?? list.find((el) => el.dataset.peek === last) ?? list[0];
    last = stop?.dataset.peek;
    for (const el of list) if (el.tabIndex !== (el === stop ? 0 : -1)) el.tabIndex = el === stop ? 0 : -1;
    for (const own of box2.querySelectorAll(".party .port")) own.tabIndex = stop && own.closest(".party") === stop.closest(".party") ? 0 : -1;
  };
  box2.addEventListener("keydown", (event) => {
    const dir = MOVES[event.key];
    const current = document.activeElement;
    if (!dir || !current?.hasAttribute("data-roam") || !box2.contains(current)) return;
    const here = current.getBoundingClientRect();
    let best;
    let score = Infinity;
    for (const el of all()) {
      if (el === current) continue;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2 - (here.left + here.width / 2);
      const y = r.top + r.height / 2 - (here.top + here.height / 2);
      const along = x * dir[1] + y * dir[0];
      if (along <= 0) continue;
      const s = along + 2 * Math.abs(x * dir[0] - y * dir[1]);
      if (s < score) {
        score = s;
        best = el;
      }
    }
    if (!best) return;
    event.preventDefault();
    settle(best);
    best.focus();
  });
  box2.addEventListener("focusin", (event) => {
    if (event.target.hasAttribute?.("data-roam")) settle(event.target);
  });
  return () => settle();
}
function focusOnly(list, target, focus = true) {
  for (const button3 of list.querySelectorAll("button")) button3.tabIndex = button3 === target ? 0 : -1;
  if (focus) target?.focus();
}
function keepStop(list) {
  const buttons = [...list.querySelectorAll("button")];
  const stop = buttons.find((button3) => button3.tabIndex === 0) ?? buttons[0] ?? null;
  for (const button3 of buttons) button3.tabIndex = button3 === stop ? 0 : -1;
}
function choice(text, on, change, sw = false, key = text) {
  const label = element("label", "opt");
  const box2 = Object.assign(element("input"), { type: "checkbox", checked: on });
  if (sw) box2.setAttribute("role", "switch");
  box2.dataset.f = key;
  box2.addEventListener("change", () => change(box2.checked));
  label.append(box2, text);
  return label;
}

// src/board/page/transport.ts
var ASK_MS = 8e3;
function transport() {
  const orca = globalThis.orca;
  if (orca) {
    return {
      ask: (name, input) => orca.plugin.request(name, input, { timeoutMs: ASK_MS }),
      listen: (event, fn) => void orca.plugin.on(event, fn),
      lost: "ShipGang is not answering. Trying again."
    };
  }
  let events;
  return {
    async ask(name, input) {
      const response = await fetch(`./ask/${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input }),
        signal: AbortSignal.timeout(ASK_MS)
      });
      if (!response.ok) {
        const body = await response.json().catch(() => void 0);
        throw new Error(body?.error?.message ?? `${name}: ${response.status}`);
      }
      return (await response.json()).output;
    },
    listen(event, fn) {
      events ??= new EventSource("./events");
      if (event === "changed") events.addEventListener("error", () => fn(void 0));
      events.addEventListener(event, (message) => fn(JSON.parse(message.data)));
    },
    lost: "Board closed. Run /shipgang web to open it again."
  };
}

// src/board/page/acts.ts
var REQUEST_MS = 3e4;
function side(placed, name, answers, late) {
  if ("busy" in placed) return { name, ok: false, say: "another request waits there; try again in a moment" };
  if ("refused" in placed) return { name, ok: false, say: placed.refused };
  const answer = answers.get(placed.id);
  if (answer?.state === "done") return { name, ok: true, say: answer.say, line: answer.line };
  if (answer?.state === "refused") return { name, ok: false, say: answer.say };
  return late ? { name, ok: false, say: "it did not take it within 30 s", id: placed.id } : { name, id: placed.id };
}
var sentence = (text) => text.replace(/([^.!?…])$/, "$1.");
var both = (names) => names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";
function outcome(sent, answers, now) {
  const byId = new Map(answers.map((a) => [a.id, a]));
  const late = now - sent.at > REQUEST_MS;
  const sides = sent.placed.map((p, i) => side(p, sent.names[i] ?? "", byId, late));
  const lateIds = late ? sides.flatMap((s) => s.ok === false && s.id ? [s.id] : []) : [];
  const waiting2 = sides.filter((s) => s.ok === void 0);
  if (waiting2.length) {
    const who = both(waiting2.map((s) => s.name).filter(Boolean));
    const text2 = waiting2.length === sides.length || !who ? sent.doing : `${both(sides.filter((s) => s.ok).map((s) => s.name))} got it; waiting for ${who}\u2026`;
    return { text: text2, busy: true, late: [] };
  }
  const good = sides.filter((s) => s.ok);
  const bad = sides.filter((s) => !s.ok);
  const line = good.find((s) => s.line)?.line;
  const said3 = good.map((s) => s.name && s.say ? `${s.name}: ${s.say}` : s.say ?? "").filter(Boolean).join("; ");
  if (!bad.length) return { text: line && !said3 ? "" : sentence(sent.done || said3 || "Done"), busy: false, line, late: [] };
  const why = (s) => s.name ? `${s.name} did not: ${s.say ?? "no reason given"}` : s.say ?? "It did not work";
  const text = good.length ? `${both(good.map((s) => s.name))} got it; ${bad.map(why).join("; ")}` : bad.map(why).join("; ");
  return { text: sentence(text.replace(/^(.+?) did not:/, good.length ? "$1 did not:" : "$1 did not take it:")), busy: false, line, late: lateIds, failed: true };
}
var lasting = (pair) => pair.state === "waiting" || pair.state === "joined";
function gripWhy(party) {
  if (!party.live) return "It can be linked once its messages show here: quit it and start it again with claude --resume.";
  if (!party.takes) return "This session can't take links now. Restart it with claude --resume; if that doesn't help, update ShipGang.";
  return void 0;
}
function reach(from2, to, pairs, name = (p) => p.name) {
  const [a, b] = [name(from2), name(to)];
  if (from2.key === to.key) return { why: "That is the one you are dragging." };
  if (to.kind === "claude") {
    const why = gripWhy(to);
    return why ? { why } : { act: "introduce", words: `Introduce ${a} and ${b}` };
  }
  if (to.kind === "agent") return { why: `It runs inside another session; link that session instead.` };
  const linked = pairs.find((p) => p.from === from2.key && p.to.key === to.key && lasting(p));
  if (linked) return { act: "unpair", words: `Cut the link between ${a} and ${b}`, conversation: linked.conversation };
  if (!to.pairs) return { why: "ShipGang cannot see this terminal's conversation, so it cannot link it." };
  return { act: "pair", words: `${a} can hand work to ${b}` };
}
function cutQuestion({ on, a, b, app, conversation }, name) {
  if (!on || !a || !b || !(app || conversation)) return void 0;
  const [x, y] = [name(a), name(b)];
  const send = app ? { input: { act: "unshare", on, app }, doing: `Cutting ${app}'s wire to ${x}\u2026`, done: `${app} may no longer ask ${x}` } : { input: { act: "unpair", on, conversation }, doing: `Cutting the link between ${x} and ${y}\u2026`, done: `${x} and ${y} are no longer linked` };
  return {
    yes: "Cut",
    act: { ...send, names: [x], anchor: on },
    text: app ? `Cut ${app} off from ${x}? It can ask nothing more there unless you allow it again.` : `Cut the link between ${x} and ${y}? ${x} can no longer hand work to ${y}.`
  };
}

// src/board/page/link.ts
var DRAG_PX = 5;
var PULL_PX = 28;
var CLICK_PX = 4;
var TIP_GAP = 6;
var NEAR_X = 12;
var NEAR_Y = 8;
var BEND_MIN = 36;
var ARROWS = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
var near = (event) => ({ x: event.clientX + NEAR_X, y: event.clientY + NEAR_Y });
function edge(r, x, middle) {
  const out = x < r.left || x > r.right ? x > r.right : r.left + r.width / 2 < middle;
  return { x: out ? r.right : r.left, y: r.top + r.height / 2, ux: out ? 1 : -1 };
}
var tipHolds = (from2) => from2.el.isConnected && from2.el.getClientRects().length > 0 && from2.el.dataset.tip === from2.tip;
function linker(box2, fenced, host2) {
  const bar = element("div", "pickbar");
  bar.hidden = true;
  const layer = element("div", "picks");
  layer.hidden = true;
  box2.prepend(bar);
  box2.append(layer);
  const tip = element("div", "linktip");
  tip.hidden = true;
  tip.setAttribute("role", "tooltip");
  tip.id = "linktip";
  const ghost = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  ghost.classList.add("ghost");
  ghost.setAttribute("aria-hidden", "true");
  const beam = document.createElementNS("http://www.w3.org/2000/svg", "path");
  ghost.append(beam);
  ghost.style.display = "none";
  document.body.append(tip, ghost);
  const picks = /* @__PURE__ */ new Map();
  let pick;
  let drag;
  let pull;
  let pulledFrom;
  let swallow = false;
  let tipped;
  const party = (key) => host2.board()?.parties.find((p) => p.key === key);
  const named = (p) => host2.name(p.key);
  const reachOf = (from2, to) => reach(from2, to, host2.board()?.pairs ?? [], named);
  const say = (text) => {
    const line = bar.querySelector(".say");
    if (line) line.textContent = text;
  };
  const called = (key) => box2.querySelector(`[data-chip="${CSS.escape(key)}"]`)?.querySelector("b")?.textContent ?? host2.name(key);
  const gripOf2 = (key) => box2.querySelector(`[data-grip="${CSS.escape(key)}"]`);
  const rowOf2 = (key) => box2.querySelector(`.party [data-party="${CSS.escape(key)}"]`) ?? gripOf2(key);
  function show(text, near2) {
    tipped = near2 instanceof HTMLElement ? { el: near2, tip: near2.dataset.tip } : void 0;
    tip.textContent = text;
    tip.hidden = false;
    const r = near2 instanceof HTMLElement ? near2.getBoundingClientRect() : { left: near2.x, bottom: near2.y + NEAR_X, top: near2.y };
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(4, Math.min(innerWidth - w - 4, r.left))}px`;
    const below = r.bottom + TIP_GAP;
    tip.style.top = `${below + tip.offsetHeight > innerHeight ? r.top - tip.offsetHeight - TIP_GAP : below}px`;
  }
  const hide = () => {
    tip.hidden = true;
    tipped = void 0;
  };
  function spots() {
    const out = [];
    for (const el of box2.querySelectorAll(".party[data-key], [data-chip]")) {
      const key = el.dataset.key ?? el.dataset.chip;
      if (key && el.offsetParent) out.push({ key, el });
    }
    return out;
  }
  function reachTo(key) {
    const from2 = party(pick.from);
    const to = party(key);
    if (from2 && to) return reachOf(from2, to);
    if (!from2 || host2.board()?.apps?.some((a) => a.key === key)) return { why: "An app asks to pair by itself; it cannot be linked from here." };
    return { why: `it needs no link. Tell ${named(from2)} what to ask it.` };
  }
  function paint() {
    if (tipped && !tipHolds(tipped)) hide();
    const board = host2.board();
    const from2 = pick && party(pick.from);
    if (!pick || !board || !from2) {
      if (pick) end(false);
      return;
    }
    const origin = box2.getBoundingClientRect();
    const seen = /* @__PURE__ */ new Set();
    for (const { key, el } of spots()) {
      if (seen.has(key)) continue;
      seen.add(key);
      const result = reachTo(key);
      let button3 = picks.get(key);
      if (!button3) {
        button3 = element("button", "pick");
        button3.type = "button";
        button3.dataset.pick = key;
        picks.set(key, button3);
        layer.append(button3);
      }
      const r = el.getBoundingClientRect();
      const can = !("why" in result);
      const self2 = key === from2.key;
      button3.className = `pick ${self2 ? "self" : can ? "can" : "no"}`;
      Object.assign(button3.style, { left: `${r.left - origin.left}px`, top: `${r.top - origin.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      const words = "why" in result ? `${called(key)}: ${result.why}` : result.words;
      button3.dataset.tip = words;
      button3.setAttribute("aria-label", can ? words : `${called(key)}: not this one. ${"why" in result ? result.why : ""}`);
      if (can) button3.removeAttribute("aria-disabled");
      else button3.setAttribute("aria-disabled", "true");
      button3.tabIndex = self2 ? -1 : 0;
    }
    for (const [key, button3] of picks) if (!seen.has(key)) {
      button3.remove();
      picks.delete(key);
    }
  }
  function start(from2, keys) {
    pick = { from: from2, keys };
    const name = host2.name(from2);
    bar.replaceChildren(
      element("span", "say", keys ? `Introduce ${name}: press a session, or pick one with the arrows and press Enter.` : `Introduce ${name}: let go on a session.`),
      Object.assign(element("button", "stop", "Stop"), { type: "button" })
    );
    bar.hidden = !keys;
    layer.hidden = false;
    box2.classList.add("picking");
    if (keys) for (const el of fenced) el.inert = true;
    paint();
    if (keys) (layer.querySelector(".pick.can") ?? layer.querySelector(".pick.no") ?? bar.querySelector(".stop"))?.focus();
  }
  function end(refocus) {
    const from2 = pick?.from;
    if (pick) queueMicrotask(() => document.dispatchEvent(new Event("board-redraw")));
    pick = void 0;
    drag = void 0;
    for (const el of fenced) el.inert = false;
    bar.hidden = true;
    layer.hidden = true;
    layer.replaceChildren();
    picks.clear();
    box2.classList.remove("picking");
    ghost.style.display = "none";
    hide();
    if (refocus && from2) rowOf2(from2)?.focus();
  }
  function choose(key) {
    if (!pick) return;
    const result = reachTo(key);
    if ("why" in result) {
      say(`${called(key)}: ${result.why}`);
      return;
    }
    const from2 = party(pick.from);
    const to = party(key);
    if (!from2 || !to) return;
    end(false);
    host2.drop(from2, to, result);
  }
  const over2 = (x, y) => document.elementFromPoint(x, y)?.closest(".pick")?.dataset.pick;
  box2.addEventListener("pointerdown", (event) => {
    const el = event.target.closest(".port:not(.off)");
    if (!el || event.button !== 0 || host2.busy()) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, from: el.dataset.grip };
  });
  box2.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_PX) return;
      drag.moved = true;
      start(drag.from, false);
      ghost.style.display = "";
    }
    const key = over2(event.clientX, event.clientY);
    const hit = key ? picks.get(key) : void 0;
    const ownEl = gripOf2(drag.from)?.closest(".party");
    const hitEl = key ? spots().find((s) => s.key === key)?.el : void 0;
    const o = box2.getBoundingClientRect();
    const a = ownEl ? edge(ownEl.getBoundingClientRect(), hitEl ? hitEl.getBoundingClientRect().left : event.clientX, o.left + o.width / 2) : { x: drag.x, y: drag.y, ux: 0 };
    const b = hitEl ? edge(hitEl.getBoundingClientRect(), a.x, o.left + o.width / 2) : { x: event.clientX, y: event.clientY, ux: 0 };
    const bend = Math.max(BEND_MIN, Math.abs(b.x - a.x) / 2);
    beam.setAttribute("d", `M${a.x} ${a.y}C${a.x + a.ux * bend} ${a.y} ${b.x + b.ux * bend} ${b.y} ${b.x} ${b.y}`);
    for (const [k, button3] of picks) button3.classList.toggle("over", k === key);
    if (hit?.dataset.tip) show(hit.dataset.tip, hit);
    else show("Let go on a session to introduce it", near(event));
  });
  const release = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const moved = drag.moved;
    drag = void 0;
    if (!moved) return;
    swallow = true;
    const key = event.type === "pointerup" ? over2(event.clientX, event.clientY) : void 0;
    const result = key && pick ? reachTo(key) : void 0;
    if (key && result && !("why" in result)) choose(key);
    else end(false);
  };
  box2.addEventListener("pointerup", release);
  box2.addEventListener("pointercancel", release);
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (swallow) {
      swallow = false;
      if (target.closest(".port")) {
        event.stopPropagation();
        return;
      }
    }
    const gripEl = target.closest(".port");
    if (gripEl) {
      event.stopPropagation();
      if (gripEl.classList.contains("off")) {
        show(gripEl.dataset.tip, gripEl);
        return;
      }
      if (host2.busy()) {
        show("Wait for the answer to the last one first.", gripEl);
        return;
      }
      const from2 = gripEl.dataset.grip;
      if (pick?.from === from2) end(true);
      else start(from2, true);
      return;
    }
    if (!pick) return;
    const chosen = target.closest(".pick");
    if (chosen) {
      event.stopPropagation();
      if (chosen.classList.contains("can")) choose(chosen.dataset.pick);
      else say(chosen.dataset.tip);
      return;
    }
    if (target.closest(".stop") || !target.closest(".pickbar")) {
      event.stopPropagation();
      end(true);
    }
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && pick) {
      event.preventDefault();
      end(true);
      return;
    }
    if (pick?.keys && ARROWS[event.key]) {
      event.preventDefault();
      step(ARROWS[event.key]);
      return;
    }
    const cut = event.target.closest?.(".cut");
    if (cut && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      cutFrom(cut);
    }
  });
  const tipFor = (event) => {
    const el = event.target.closest?.(".port, .pick, .cut");
    if (!el?.dataset.tip || drag) return;
    if (event.type === "focusin" && !el.matches(":focus-visible")) return;
    if (el.classList.contains("pick")) say(pick?.keys && el.classList.contains("can") ? `${el.dataset.tip}: press Enter` : el.dataset.tip);
    else show(el.dataset.tip, el);
  };
  document.addEventListener("focusin", tipFor);
  document.addEventListener("pointerover", tipFor);
  document.addEventListener("focusout", () => {
    if (!drag && !pull) hide();
  });
  document.addEventListener("pointerout", (event) => {
    if (!drag && !pull && event.target.closest?.(".port, .pick, .cut")) hide();
  });
  function cutFrom(el, sure = false) {
    if (!host2.busy()) host2.cut(el, sure);
  }
  function step([dx, dy]) {
    const here = document.activeElement?.getBoundingClientRect();
    const all = [...layer.querySelectorAll(".pick:not(.self)")];
    if (!here || !all.length) return;
    const cx = here.left + here.width / 2;
    const cy2 = here.top + here.height / 2;
    let best;
    let score = Infinity;
    for (const el of all) {
      if (el === document.activeElement) continue;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2 - cx;
      const y = r.top + r.height / 2 - cy2;
      const along = x * dx + y * dy;
      if (along <= 0) continue;
      const s = along + 2 * Math.abs(x * dy - y * dx);
      if (s < score) {
        score = s;
        best = el;
      }
    }
    best?.focus();
  }
  box2.addEventListener("pointerdown", (event) => {
    const el = event.target.closest(".cut");
    if (!el || event.button !== 0) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    pulledFrom = void 0;
    pull = { id: event.pointerId, x: event.clientX, y: event.clientY, el, pulled: false, moved: false };
  });
  box2.addEventListener("pointermove", (event) => {
    if (!pull || event.pointerId !== pull.id) return;
    const dx = event.clientX - pull.x;
    const dy = event.clientY - pull.y;
    const far2 = Math.hypot(dx, dy);
    pull.moved ||= far2 >= CLICK_PX;
    pull.pulled = far2 >= PULL_PX;
    pull.el.style.translate = `${dx}px ${dy}px`;
    pull.el.classList.toggle("off", pull.pulled);
    show(pull.pulled ? "Let go to cut the link" : "Pull further to cut it", near(event));
  });
  const letGo = (event) => {
    if (!pull || event.pointerId !== pull.id) return;
    const { el, pulled, moved } = pull;
    pull = void 0;
    el.style.translate = "";
    el.classList.remove("off");
    hide();
    if (moved && event.type === "pointerup") pulledFrom = el;
    if (pulled && event.type === "pointerup") cutFrom(el, true);
  };
  box2.addEventListener("pointerup", letGo);
  box2.addEventListener("pointercancel", letGo);
  box2.addEventListener("click", (event) => {
    const el = event.target.closest(".cut");
    if (!el) return;
    if (el === pulledFrom) {
      pulledFrom = void 0;
      return;
    }
    cutFrom(el);
  });
  return { paint, picking: () => pick !== void 0, end: () => end(false) };
}

// src/board/page/empty.ts
var NAMED_MAX = 3;
var NEW_MS = 6e4;
var RESUME = "claude --resume";
var KEEPS = "It keeps the conversation.";
var listed = (names) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
function restarts() {
  const met = /* @__PURE__ */ new Map();
  let first = true;
  return (parties, now) => {
    const mute = parties.filter((p) => p.kind === "claude" && !p.live);
    for (const p of mute) if (!met.has(p.key)) met.set(p.key, first ? -Infinity : now);
    first = false;
    return mute.filter((p) => now - met.get(p.key) >= NEW_MS);
  };
}
var unsaid = (board, old) => !board.talk.length && board.parties.length > 0 && (!old.length || board.parties.some((p) => p.live));
function paintEmpty(box2, board, parties, nameOf2) {
  const old = parties.map((p) => nameOf2.get(p.key) ?? p.name);
  const none = !board.parties.length && !board.talk.length;
  box2.hidden = !none && !old.length;
  const all = !board.talk.length && !board.parties.some((p) => p.live);
  const sig = JSON.stringify([none, all, old]);
  if (box2.hidden || box2.dataset.sig === sig) return;
  box2.dataset.sig = sig;
  const many = old.length > NAMED_MAX;
  const details = Object.assign(element("details"), { open: Boolean(box2.querySelector("details")?.open) });
  if (none) box2.replaceChildren(element("strong", "", "No Claude Code session is running yet."), element("p", "", "Start one and it shows here."));
  else if (!all) {
    const how = element("p", "", `Quit ${many ? "each one" : old.length === 1 ? "it" : "them"} in ${many || old.length === 1 ? "its terminal" : "their terminals"}, then run `);
    how.append(element("code", "", RESUME), `. ${KEEPS}`);
    details.append(element("summary", "", old.length === 1 ? `${old[0]} shows its work and messages once it restarts` : `${many ? `${old.length} sessions` : listed(old)} show their work and messages once they restart`), how);
    if (many) details.append(element("p", "", `${listed(old)}.`));
    box2.replaceChildren(details);
  } else {
    const which = many ? "each one in its terminal" : `${listed(old)} in ${old.length === 1 ? "its terminal" : "their terminals"}`;
    box2.replaceChildren(element("strong", "", "No messages yet."), element("p", "", `To see what your sessions say to each other, quit ${which}, then run`), element("code", "", RESUME), element("p", "", KEEPS));
    if (many) {
      details.append(element("summary", "", `${old.length} sessions to restart`), element("p", "", `${listed(old)}.`));
      box2.append(details);
    }
  }
}

// src/board/page/cards.ts
var RESTART = "Its work and messages show here once it restarts: in its terminal, quit, then run claude --resume. It keeps the conversation.";
var peekOfParty = (key) => `party:${key}`;
function whyNot(party) {
  if (party.kind === "claude") return gripWhy(party);
  if (party.kind === "agent") return "It runs inside another session; link that session instead.";
  return party.pairs ? void 0 : "ShipGang cannot see this terminal's conversation, so it cannot be linked.";
}
var since = (party, now) => party.since === void 0 ? "" : lasted(now - party.since);
var stateWords = (party, now) => (party.state === "working" ? "working" : party.state === "waiting" ? "waits for you" : "idle") + since(party, now);
var linkWords = (party, board, names) => {
  const pair = (board.pairs ?? []).find((p) => p.to.key === party.key && (p.state === "joined" || p.state === "waiting"));
  return pair && `${pair.state === "waiting" ? "linking to" : "linked to"} ${names.get(pair.from) ?? pair.from}`;
};
function partyLine(party, board, names, now) {
  const link2 = linkWords(party, board, names);
  if (link2) return link2;
  const under = party.under ? `in ${names.get(party.under) ?? party.under} \xB7 ` : "";
  const there = party.state !== "waiting" || party.opens ? "" : party.under ? " there" : " in its terminal";
  return there ? `${under}waits for you${there}${since(party, now)}` : under + stateWords(party, now);
}
function waitWords(party, ask2) {
  if (ask2) return ask2.text;
  const under = party.work?.tools.filter((t) => t.on) ?? [];
  const call = under.length === 1 ? under[0].text : void 0;
  if (party.waits === "request") return ASKS;
  if (party.waits === "permission") return !call ? ASKS : wants(call);
  if (party.waits === "question") return call?.startsWith(ASKING) ? call.slice(ASKING.length) : "Has a question for you";
  return party.waits === "dialog" ? "Has a dialog open for you" : "";
}
var ASKING = "AskUserQuestion: ";
var ASKS = "Asks for your permission";
var VERBS = { Bash: "run a command:", Edit: "change", NotebookEdit: "change", Write: "write", Read: "read" };
function wants(call) {
  if (call === "ExitPlanMode") return "Has a plan for you to approve";
  const [, tool, what] = /^(\w+):? (.+)$/s.exec(call) ?? [];
  const verb = tool && VERBS[tool];
  return verb ? `Wants to ${verb} ${what}` : `Wants to use ${call}`;
}
function port(party, name) {
  if (party.kind !== "claude" || !party.live) return [];
  const why = gripWhy(party);
  const button3 = element("button", why ? "port off" : "port");
  button3.type = "button";
  button3.dataset.grip = party.key;
  if (why) {
    button3.setAttribute("aria-disabled", "true");
    button3.dataset.tip = why;
    button3.setAttribute("aria-label", `Introduce ${name}: not now. ${why}`);
  } else {
    button3.dataset.tip = "Drag to introduce";
    button3.setAttribute("aria-label", `Introduce ${name} to another session`);
  }
  return [button3];
}
function doing(party, look) {
  const { work } = party;
  const above = look.under || !party.under ? "" : `in ${look.names.get(party.under) ?? party.under}`;
  const other = linkWords(party, look.board, look.names) ?? above;
  if (party.state === "waiting") return waitWords(party, look.ask) || other;
  if (party.state === "working") return (work?.tools.findLast((t) => t.on) ?? work?.tools.at(-1))?.text ?? other;
  return (work?.answer && work.answer.at >= (work.asked?.at ?? 0) ? work.answer.text : void 0) ?? other;
}
function callParts(text) {
  const [, tool, rest] = /^(\w+):? (.+)$/s.exec(text) ?? [];
  return tool && rest ? [element("b", "tool", tool), " ", element("code", "", rest)] : [text];
}
var AGENTS = { claude: "Claude Code", codex: "Codex", grok: "Grok", agy: "Antigravity", muse: "Muse", opencode: "OpenCode", pi: "Pi" };
var LINE_MAX = 200;
var said2 = /* @__PURE__ */ new WeakMap();
var STATES = { working: "work", waiting: "wait", quiet: "rest" };
var BADGES = { working: "run", waiting: "ask" };
function partyRow(party, look) {
  const full = inProject(look.names.get(party.key) ?? party.name, party.project);
  const [same, own] = apart(full, look.start);
  const when = stateWords(party, look.now);
  const line = doing(party, look).slice(0, LINE_MAX).replaceAll("\n", " ");
  const on = look.board.machines?.find((m) => m.key === "m:here")?.name;
  const project = look.project === full ? void 0 : look.project;
  return {
    key: party.key,
    sig: JSON.stringify([full, same, when, !line, project, look.hue, look.lead, look.under, party.state, party.live, party.takes, party.agent, party.opens, on]),
    make: () => element("div"),
    mark: (el) => {
      el.classList.toggle("lit", Boolean(look.hovered));
      el.hidden = Boolean(look.miss);
      const d = line && el.querySelector(".doing");
      if (d && said2.get(d) !== line) {
        said2.set(d, line);
        d.replaceChildren(...party.state === "working" && party.work?.tools.length ? callParts(line) : [line]);
      }
    },
    fill: (el) => {
      el.className = `party ${STATES[party.state]}${look.lead ? " lead" : ""}${look.under ? " under" : ""}`;
      el.dataset.hue = String(look.hue);
      const av = element("span", "av");
      const badge = BADGES[party.state];
      av.append(markOf(party));
      if (badge) {
        const b = element("i", "badge");
        b.append(icon(badge));
        av.append(b);
      }
      const main = Object.assign(element("button", "t"), { type: "button" });
      if (!party.opens) main.setAttribute("aria-haspopup", "dialog");
      Object.assign(main.dataset, { party: party.key, roam: "", peek: peekOfParty(party.key) });
      const name = element("b", "name");
      name.append(...same ? [element("span", "same", same)] : [], own);
      const agent = AGENTS[party.agent ?? ""] ?? party.agent;
      main.append(name, sr([agent && `, ${agent}`, project && `, project ${project}`, on && `, on ${on}`, ", "].filter(Boolean).join("")));
      if (project) {
        const p = element("span", "of", project);
        p.setAttribute("aria-hidden", "true");
        main.append(p);
      }
      main.append(element("span", "when", when));
      if (line) main.append(sr(". "), element("span", "doing"));
      el.replaceChildren(av, main, ...port(party, full));
    }
  };
}
function plainRow(key, name, line, mark, cls) {
  return {
    key,
    sig: [name, line, cls].join("|"),
    make: () => element("div"),
    fill: (el) => {
      el.className = `party ${cls}`;
      const av = element("span", "av");
      av.append(icon(mark));
      const main = element("span", "t");
      main.append(element("b", "name", name), sr(", "), element("span", "doing", line));
      el.replaceChildren(av, main);
    }
  };
}
var wireWords = (app, names, now) => {
  const who = (key) => names.get(key) ?? key;
  const paired = app.wires.filter((w) => w.state === "paired");
  const asking = app.wires.find((w) => w.state === "asking");
  if (asking) return `asks to pair with ${who(asking.to)}`;
  if (paired.length) return `may ask ${paired.map((w) => who(w.to)).join(", ")}`;
  const last = Math.max(0, ...app.wires.map((w) => w.asked ?? 0));
  return last ? `asked ${agoShort(now - last)}` : "may ask when a session lets it";
};
var appRow = (app, names, now) => plainRow(app.key, app.name, wireWords(app, names, now), "app", `rest app${app.wires.some((w) => w.connected) ? "" : " off"}`);
var asksWords = (asks, now) => `asks${lasted(now - asks, ", waiting ")}`;
var contactRow = (contact, now) => plainRow(contact.key, contact.name, contact.asks ? asksWords(contact.asks, now) : `${contact.supplier ? `${contact.supplier} \xB7 ` : ""}talked ${agoShort(now - contact.at)}`, "contact", "rest contact");

// plugin/shared/invite-words.ts
var MINUTE2 = 6e4;
var HOUR_MINUTES = 60;
var PASTE = "On the other machine, paste this into Claude Code, or into Have an invite? on its board.";
var SEVERAL = "For several machines";
var ASK = "Ask me before a machine joins";
var SHARED = "All machines here can message each other's shared sessions.";
var ROUTE = { lan: "LAN", tailscale: "Tailscale" };
var plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
function timeLeft(until, now) {
  const minutes = Math.round((until - now) / MINUTE2);
  if (minutes < 1) return "less than a minute left";
  return minutes < HOUR_MINUTES ? `${plural(minutes, "minute")} left` : `${plural(Math.floor(minutes / HOUR_MINUTES), "hour")} left`;
}
function cardSays(card, now) {
  if (card.state === "used") return `Used: ${card.joined[0]?.machine ?? "a machine"} joined with it.`;
  if (card.state === "expired") return "This invite ran out. Machines already in stay in.";
  if (card.state === "ended") return "Ended. Machines already in stay in.";
  const left = timeLeft(card.until, now);
  const joined = card.kind === "several" && card.joined.length ? ` Joined with it: ${card.joined.map((j) => j.machine).join(", ")}.` : "";
  return (card.kind === "one" ? `Works once, ${left}.` : `Works for several machines, ${left}.`) + joined;
}
var unreachable = (addresses) => addresses.length && !addresses.some((a) => a.route) ? "Other machines cannot reach this one: it has no LAN or Tailscale address." : void 0;

// src/board/page/invite.ts
var ADD = "Add a machine";
var INSTALL = "https://shipgang.dev/docs/install/";
function lineFor(s, card) {
  const open2 = card?.state === "open";
  if (s.line && s.until === void 0 && open2 && card.until !== s.stale) s.until = card.until;
  return !card || open2 && s.until === card.until ? s.line : void 0;
}
var offersLine = (s, card, here) => card?.state === "open" && here.acts.includes("machine-line") && (!s.line || s.until !== void 0);
function beforeSend(s, act, shown) {
  if (act === "machine-invite") return { ...s, line: void 0, until: void 0, stale: shown, making: true };
  if (act === "machine-invite-end") return { ...s, line: void 0, until: void 0, ...shown !== void 0 && { ended: shown } };
  return act === "machine-line" ? { ...s, stale: void 0 } : s;
}
function oldCard(s, card, busy) {
  if (!card) return false;
  if (s.making && card.until === s.stale && (busy || s.line !== void 0)) return true;
  return card.state === "open" && s.ended === card.until;
}
function paintInvite(box2, here, s, ui2, under) {
  box2.hidden = !s.open || !here;
  if (box2.hidden || !here) return;
  const card = here.card;
  const old = oldCard(s, card, ui2.busy);
  const line = old ? void 0 : lineFor(s, card);
  const sig = JSON.stringify([card && { ...card, until: 0 }, line, s.copied, here.acts, old]);
  if (box2.dataset.sig !== sig) {
    box2.dataset.sig = sig;
    const kept = document.activeElement?.closest("#invite") ? document.activeElement.dataset.f : void 0;
    box2.replaceChildren(...parts(here, card, line, s, ui2, old));
    if (kept) box2.querySelector(`[data-f="${CSS.escape(kept)}"]`)?.focus();
  }
  const left = box2.querySelector(".left");
  if (left && card) left.textContent = cardSays(card, ui2.now);
  const at = document.activeElement;
  const off = ui2.busy || Boolean(here.waits);
  if (off && at && box2.contains(at) && at.dataset.f) box2.dataset.back = at.dataset.f;
  for (const el of box2.querySelectorAll("button:not(.close), input")) el.disabled = ui2.busy || off && !el.closest(".line");
  if (!off && box2.dataset.back) {
    if (!at || at === document.body || at.id === "result") box2.querySelector(`[data-f="${CSS.escape(box2.dataset.back)}"]`)?.focus();
    delete box2.dataset.back;
  }
  place(box2, under);
}
function parts(here, card, line, s, ui2, old) {
  const act = (input, doing2, done) => ui2.send({ input: { on: "m:here", ...input }, names: [], doing: doing2, anchor: "invite", ...done && { done } });
  const button3 = (text, cls, on) => {
    const b = Object.assign(element("button", cls, text), { type: "button" });
    b.dataset.f = text;
    b.addEventListener("click", on);
    return b;
  };
  const head2 = element("div", "head");
  const close = button3("\xD7", "close", ui2.close);
  close.setAttribute("aria-label", "Close");
  head2.append(element("h2", "", ADD), close);
  const out = [head2];
  if (line) {
    const code = element("code", "", line);
    out.push(element("p", "", PASTE));
    const row = element("div", "line");
    row.append(code, button3(s.copied === "yes" ? "Copied" : s.copied === "selected" ? "Selected: copy it with your keys" : "Copy", "quiet-btn", () => ui2.copy(code)));
    out.push(row);
  } else if (!old && offersLine(s, card, here)) {
    out.push(button3("Show the invite", "btn", () => act({ act: "machine-line" }, "Getting the invite\u2026")));
  }
  if (card && !old) out.push(element("p", "left"));
  if (card && !old && card.state !== "open" && here.acts.includes("machine-invite")) {
    out.push(button3("Make a new invite", "btn", () => act({ act: "machine-invite", kind: card.kind }, "Making the invite\u2026")));
  }
  const unreached = !old && card?.state === "open" && unreachable(card.addresses);
  if (unreached) out.push(element("p", "warn", unreached));
  if (card && here.acts.includes("machine-invite")) {
    out.push(choice(SEVERAL, card.kind === "several", (on) => act({ act: "machine-invite", kind: on ? "several" : "one" }, on ? "Making an invite for several machines\u2026" : "Making an invite for one machine\u2026")));
  }
  if (card && here.acts.includes("machine-ask")) {
    out.push(choice(ASK, card.ask, (on) => act({ act: "machine-ask", ask: on }, on ? "Asking before each machine joins\u2026" : "Letting the invite be enough\u2026", on ? "Each machine waits for your Accept" : "The invite is enough now"), true));
    if (card.ask) {
      out.push(element("p", "hint", `A machine that asks waits at the top of this board, both screens show the same code, and nothing is shared until you press Accept.${card.kind === "one" ? " The invite is held for the machine that asked first." : ""}`));
    }
  }
  out.push(element("p", "shared", SHARED));
  const install = element("p", "hint", "No ShipGang on the other machine yet? Install it there first: ");
  install.append(Object.assign(element("a", "", "shipgang.dev/docs/install"), { href: INSTALL, target: "_blank", rel: "noreferrer" }));
  out.push(install);
  if (!old && here.acts.includes("machine-invite-end")) {
    out.push(button3("End now", "faint-btn", () => act({ act: "machine-invite-end" }, "Ending the invite\u2026", "The invite is ended; machines already in stay in")));
  }
  return out;
}
var GAP = 8;
function place(box2, under) {
  const sea2 = box2.offsetParent;
  if (!under || !sea2) return;
  const o = sea2.getBoundingClientRect();
  const r = under.getBoundingClientRect();
  const width = Math.min(box2.offsetWidth, sea2.clientWidth - 2 * GAP);
  box2.style.left = `${Math.max(GAP, Math.min(sea2.clientWidth - width - GAP, r.left - o.left))}px`;
  box2.style.top = `${r.bottom - o.top + GAP}px`;
}

// src/board/page/zones.ts
var ACTIVE_MINUTES = 30;
var ACTIVE_MS = ACTIVE_MINUTES * MINUTE;
var PLAIN = 5;
var HUES = [1, 2, 3, 4, PLAIN];
var JUST_AFTER = 0.5;
var LEAD_MIN = 2;
var LEAD_TWICE = 2;
var OWN_MIN = 2;
var OWN_PACKED = 3;
var OTHERS = "z:*";
var chipKey = (machine, session) => `${machine}/${session}`;
var spotOf = (c) => c.in ? chipKey(c.in.machine, c.in.session) : c.key;
var zoneKey = (project) => `z:${project}`;
var memory = () => ({ rank: /* @__PURE__ */ new Map(), leads: /* @__PURE__ */ new Map(), hues: /* @__PURE__ */ new Map(), late: /* @__PURE__ */ new Map() });
var KEPT = "shipgang.board.memory";
function keptMemory(store2) {
  const mem2 = memory();
  try {
    const kept = JSON.parse(store2?.getItem(KEPT) ?? "{}");
    for (const [k, v] of kept.rank ?? []) if (typeof v === "number") mem2.rank.set(k, v);
    for (const [k, v] of kept.leads ?? []) if (typeof v === "string") mem2.leads.set(k, v);
    for (const [k, v] of kept.hues ?? []) if (HUES.includes(v)) mem2.hues.set(k, v);
  } catch {
  }
  return mem2;
}
function keepMemory(mem2, store2, keys, was) {
  const text = JSON.stringify({ rank: [...mem2.rank].filter(([k]) => keys.has(k)), leads: [...mem2.leads].filter(([, v]) => keys.has(v)), hues: [...mem2.hues].filter(([k]) => keys.has(k)) });
  if (text === was) return was;
  try {
    store2?.setItem(KEPT, text);
  } catch {
  }
  return text;
}
var ends = (row) => row.from.startsWith(GONE) ? [] : row.to.flatMap((to) => to.key ? [[row.from, to.key]] : []);
function tiesOf(board, now) {
  const out = /* @__PURE__ */ new Map();
  const spots = new Map((board.contacts ?? []).map((c) => [c.key, spotOf(c)]));
  const at = (key) => spots.get(key) ?? key;
  const put = (tie, n = 0) => {
    const id = [tie.a, tie.b].sort().join("|");
    const had = out.get(id);
    const wins = !had || had.kind === "talk" && tie.kind !== "talk" || had.kind === tie.kind && had.at < tie.at;
    out.set(id, { ...wins ? tie : had, n: (had?.n ?? 0) + n });
  };
  for (const row of board.talk) if (now - row.at < ACTIVE_MS) {
    for (const [a, b] of ends(row)) if (a !== b) {
      const [x, y] = spots.has(a) || !spots.has(b) && b < a ? [b, a] : [a, b];
      put({ a: at(x), b: at(y), kind: "talk", at: row.at }, 1);
    }
  }
  for (const pair of board.pairs ?? []) {
    if (pair.to.key && lasting(pair)) put({ a: pair.from, b: pair.to.key, kind: "link", at: pair.since, waiting: pair.state === "waiting", cut: { on: pair.from, conversation: pair.conversation } });
  }
  for (const app of board.apps ?? []) {
    for (const wire of app.wires) {
      const cut = wire.acts.includes("unshare") ? { on: wire.to, app: app.name } : void 0;
      put({ a: wire.to, b: app.key, kind: wire.state === "paired" ? "wire" : wire.state === "asking" ? "asking" : "talk", at: wire.asked ?? 0, ...cut && { cut } });
    }
  }
  for (const contact of board.contacts ?? []) for (const session of contact.sessions) put({ a: session, b: spotOf(contact), kind: "talk", at: contact.at });
  return [...out.values()];
}
var weightOf = (p, now) => p.state === "quiet" ? 0 : p.state === "waiting" && p.since !== void 0 && now - p.since >= DAY ? 1 : 2;
function colour(parties, leads, mem2) {
  const all = /* @__PURE__ */ new Map();
  const own = /* @__PURE__ */ new Map();
  const add = (p, h) => {
    if (leads.has(p.key)) return;
    all.set(h, (all.get(h) ?? 0) + 1);
    own.set(`${p.project} ${h}`, (own.get(`${p.project} ${h}`) ?? 0) + 1);
  };
  for (const p of parties) {
    const h = mem2.hues.get(p.key);
    if (h) add(p, h);
  }
  for (const p of parties) {
    if (mem2.hues.has(p.key)) continue;
    const use = (h) => own.get(`${p.project} ${h}`) ?? 0;
    const best = [...HUES].sort((a, b) => use(a) - use(b) || Number(a === PLAIN) - Number(b === PLAIN) || (all.get(a) ?? 0) - (all.get(b) ?? 0))[0];
    mem2.hues.set(p.key, best);
    add(p, best);
  }
}
function boardLayout(board, mem2, now, packed = false) {
  const ties = tiesOf(board, now);
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const partners = /* @__PURE__ */ new Map();
  for (const tie of ties) for (const [x, y] of [[tie.a, tie.b], [tie.b, tie.a]]) partners.set(x, (partners.get(x) ?? /* @__PURE__ */ new Set()).add(y));
  const fresh = board.parties.filter((p) => !mem2.rank.has(p.key)).sort((a, b) => weightOf(b, now) - weightOf(a, now) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  let top = Math.max(-1, ...mem2.rank.values());
  const meet = (key) => {
    if (!mem2.rank.has(key)) mem2.rank.set(key, ++top);
  };
  for (const p of fresh) meet(p.key);
  const outside = [...(board.apps ?? []).map((a) => a.key), ...(board.contacts ?? []).filter((c) => !c.in).map((c) => c.key)];
  for (const key of outside) meet(key);
  const rank = (key) => mem2.rank.get(key) ?? Infinity;
  const ranked = [...board.parties].sort((a, b) => rank(a.key) - rank(b.key));
  const projects = /* @__PURE__ */ new Map();
  for (const p of ranked) projects.set(zoneKey(p.project), [...projects.get(zoneKey(p.project)) ?? [], p]);
  for (const key of projects.keys()) meet(key);
  for (const key of mem2.late.keys()) if (!projects.has(key)) mem2.late.delete(key);
  for (const [key, list] of projects) if (!mem2.late.has(key)) mem2.late.set(key, !list.some((p) => weightOf(p, now) === 2 || partners.has(p.key)));
  const late = (key) => Number(mem2.late.get(key));
  const wrote = /* @__PURE__ */ new Map();
  for (const row of board.talk) if (now - row.at < ACTIVE_MS) wrote.set(row.from, (wrote.get(row.from) ?? 0) + 1);
  const leadOf = (key, list) => {
    const mates = (k) => [...partners.get(k) ?? []].filter((o) => parties.get(o)?.project === list[0].project).length;
    const best = list.filter((p) => p.kind === "claude").sort((a, b) => mates(b.key) - mates(a.key) || (wrote.get(b.key) ?? 0) - (wrote.get(a.key) ?? 0))[0]?.key;
    const was = mem2.leads.get(key);
    const stays = was !== void 0 && list.some((p) => p.key === was);
    const wins = best !== void 0 && mates(best) >= Math.max(LEAD_MIN, stays ? mates(was) * LEAD_TWICE : 0);
    const lead = wins ? best : stays ? was : void 0;
    if (lead) mem2.leads.set(key, lead);
    return lead;
  };
  const after = (p, list) => {
    const near2 = p.kind === "claude" ? [] : [...partners.get(p.key) ?? []];
    return [p.under, near2.length === 1 ? near2[0] : void 0].find((k) => k && k !== p.key && list.some((o) => o.key === k));
  };
  const order = (list) => {
    const place2 = new Map(list.map((p) => {
      const k = after(p, list);
      return [p.key, k ? rank(k) + JUST_AFTER : rank(p.key)];
    }));
    return [...list].sort((a, b) => place2.get(a.key) - place2.get(b.key) || rank(a.key) - rank(b.key)).map((p) => p.key);
  };
  const zones = [...projects].sort(([a], [b]) => late(a) - late(b) || rank(a) - rank(b)).map(([key, list]) => {
    const lead = leadOf(key, list);
    return { key, label: list[0].project, ...lead && { lead }, rows: order(list).filter((k) => k !== lead) };
  });
  if (!packed) zones.sort((a, b) => Number(!a.lead) - Number(!b.lead));
  const leads = new Set(zones.flatMap((zone) => zone.lead ?? []));
  colour([...ranked.filter((p) => !leads.has(p.key)), ...ranked.filter((p) => leads.has(p.key))], leads, mem2);
  const small = zones.filter((z) => !z.lead && z.rows.length < (packed ? OWN_PACKED : OWN_MIN));
  if (small.length < 2) return { zones, outside, ties };
  const at = zones.slice(0, zones.indexOf(small[0])).filter((z) => !small.includes(z)).length;
  const own = zones.filter((z) => !small.includes(z));
  const before = late(small[0].key) ? at : own.filter((z) => !late(z.key)).length;
  const label = own.length ? "Other projects" : "Sessions";
  return { zones: [...own.slice(0, before), { key: OTHERS, label, rows: small.flatMap((z) => z.rows), mixed: true }, ...own.slice(before)], outside, ties };
}
function tieHue(tie, mem2, leads) {
  const [x, y] = leads.has(tie.a) ? [tie.b, tie.a] : [tie.a, tie.b];
  return mem2.hues.get(x) ?? mem2.hues.get(y) ?? PLAIN;
}

// src/board/page/nearby.ts
var HOUR_MS = 36e5;
var joinedHere = (board) => Boolean(board.machines?.some((m) => m.key === "m:here" && m.state === "online"));
var spaced = (code) => code.replace(/^(\d{3})(\d{3})$/, "$1 $2");
var address = (a) => a.replace(/^\[([^\]]+)\]:\d+$/, "$1").replace(/^([^:]+):\d+$/, "$1");
function standsAlready(m, machines, joined, now) {
  if (!m.key.startsWith("n:")) return false;
  return machines.some((o) => o.name === m.name && (o.state === "asking" ? Boolean(o.from && m.from && address(o.from.address) === address(m.from.address)) : o.key.startsWith("m:") && now - (joined.get(o.name) ?? -Infinity) < MINUTE));
}
function from(machine) {
  const f = machine.from;
  if (!f) return "";
  return [`from ${f.address}`, f.tailnet && `on ${f.tailnet}`, f.owner && `owned by ${f.owner}`].filter(Boolean).join(" ");
}
var compared = (c) => c.code ? `Both screens show ${spaced(c.code)}.` : c.check === "checking" ? "Code: checking\u2026" : "Code: could not compare.";
function standing(m, now) {
  const i = m.invited;
  if (!i || i.state === "ended") return void 0;
  if (i.state === "joined" && m.acts.includes("machine-invite")) return void 0;
  if ((i.state === "refused" || i.state === "expired") && now > i.until + HOUR_MS) return void 0;
  return i;
}
function nearbyText(m, now, alone = true, here = "this machine") {
  if (m.state === "blocked") return { words: "blocked", note: `You refused it, so it cannot invite this machine or ask to join it until you unblock it.` };
  const i = standing(m, now);
  if (i?.state === "open") return { words: "invited", note: `Waiting for ${m.name} to press Accept, ${timeLeft(i.until, now)}. ${compared(i)}${i.check === "failed" ? " Press Invite again for new digits." : ""}` };
  if (i?.state === "refused") return { words: "refused", note: `${m.name} refused the invitation.` };
  if (i?.state === "expired") return { words: "invitation ran out", note: `${m.name} did not answer in time.` };
  if (i?.state === "joined") return { words: "joined", note: "" };
  if (m.inviter) return { words: "nearby", note: `${m.inviter} can invite it.` };
  if (m.hosts && alone) return { words: "nearby", note: `On ${m.name}, press Invite beside ${here}.` };
  return { words: "nearby", note: "" };
}
function findSwitch(here, send) {
  if (!here.find) return [];
  const on = here.find.on;
  const box2 = element("div", "find");
  box2.append(choice("See machines nearby and be seen by them", on, (next) => send({
    input: { act: "machine-find", on: "m:here", find: next },
    names: [],
    anchor: "m:here",
    doing: next ? "Looking for machines nearby\u2026" : "Stopping\u2026",
    done: next ? "Machines nearby and this one see each other" : "Machines nearby and this one no longer see each other"
  }), true));
  if (here.find.note) box2.append(element("p", "hint", here.find.note));
  return [box2];
}
var NAMED_MAX2 = 3;
function gives(m, here) {
  const who = m.state === "invites" ? `${m.name} and the machines with it` : m.name;
  if (!here?.shares) return `${who} can then message this machine's shared sessions, which may act on it.`;
  const names = here.shares.rows.filter((r) => r.on).map((r) => r.name);
  const on = names.length + (here.shares.more?.on ?? 0);
  const later = here.shares.fresh ? "; also each session you open later" : "";
  if (!on) return here.shares.fresh ? `${who} can then message each session you open here later, which may act on it. None is shared now.` : `${who} can message no session here yet: none is shared.`;
  const shown = names.length === on && on <= NAMED_MAX2 + 1 ? names : [...names.slice(0, NAMED_MAX2), `${on - Math.min(names.length, NAMED_MAX2)} more`];
  return `${who} can then message ${on} session${on === 1 ? "" : "s"} here, which may act on it: ${shown.join(", ")}${later}.`;
}
function invitations(machines, ui2) {
  const here = machines?.find((m) => m.key === "m:here");
  const off = ui2.busy || Boolean(here?.waits);
  const asks = (machines ?? []).filter((m) => m.state === "invites" || m.state === "asking");
  return asks.map((m) => {
    const invites = m.state === "invites";
    const when = m.since ? agoShort(ui2.now - m.since) : "";
    const left = m.until ? timeLeft(m.until, ui2.now) : when;
    const route = m.route ? ROUTE[m.route] : "";
    const act = (a, doing2, done) => ui2.send({ input: { act: a, on: m.key }, names: [], doing: doing2, anchor: m.key, ...done && { done }, ...invites && a === "machine-accept" && { until: joinedHere } });
    const given = m.acts.includes("machine-accept") ? gives(m, here) : "";
    const came = m.near ? "You invited it. " : m.invite ? "It has your invite. " : "";
    const button3 = (text, cls, on) => {
      const b = Object.assign(element("button", cls, text), { type: "button" });
      b.addEventListener("click", on);
      return b;
    };
    return {
      key: m.key,
      since: m.since ?? Number.MAX_SAFE_INTEGER,
      sig: [m.name, route, m.code, m.check, m.acts.join(), left, from(m), came, given, ui2.twins.has(m.name)].join("|"),
      make: () => element("section", "ask"),
      mark: (el) => {
        for (const b of el.querySelectorAll("button")) b.disabled = off;
      },
      fill: (el) => {
        el.setAttribute("aria-label", invites ? `${m.name} invites this machine` : `${m.name} asks to join`);
        const head2 = element("span", "ask-head");
        head2.append(element("b", "", m.name), [invites ? " invites this machine to join" : " asks to join these machines", invites && !ui2.twins.has(m.name) ? "" : from(m), route, left].filter(Boolean).join(" \xB7 "));
        const text = element("span", "ask-text");
        if (invites && m.code) text.append(`Accept only if you pressed Invite on ${m.name}. Both screens show `, element("b", "code", spaced(m.code)), ".");
        else if (m.check) text.append(`${invites ? `Accept only if you pressed Invite on ${m.name}. ` : came}${compared(m)}`);
        else if (m.code) text.append(`${came}Accept only if its screen shows `, element("b", "code", spaced(m.code)), ".");
        else text.append(`${came}Accept only if you know this machine.`);
        if (given) text.append(" ", element("span", "gives", given));
        const row = element("span", "ask-acts");
        if (m.acts.includes("machine-accept")) row.append(button3("Accept", "btn", () => act("machine-accept", invites ? `Joining ${m.name}\u2026` : `Letting ${m.name} in\u2026`)));
        if (m.acts.includes("machine-refuse")) {
          row.append(button3("Refuse", "quiet-btn", () => act("machine-refuse", "Refusing\u2026", invites ? `${m.name}'s invitation was refused` : `${m.name} was refused`)));
        }
        el.replaceChildren(head2, text, row);
      }
    };
  });
}

// plugin/shared/share-words.ts
var SHARE_NEW = "Share new sessions automatically";
var shareNewHint = (where2) => "Each session you open later can get messages from your other machines." + (where2 ? ` The ones ${where2} keep their own setting.` : "");

// src/board/page/shares.ts
var sharesWords = (on, all, seen) => `${seen ? "Shares" : "Will share"} ${on} of ${all} Claude session${all === 1 ? "" : "s"}`;
var sharedWords = (name, on, seen) => !on ? `${name} shows on this machine only` : seen ? `The other machines see ${name}` : `${name} is shared once this machine is connected`;
var LOST = "Not found on this board. It may have closed.";
function shareLines(rows, board, names, now) {
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const found = rows.map((r) => ({ r, party: r.party ? parties.get(r.party) : void 0 }));
  return found.map(({ r, party }) => {
    if (!party) return { name: r.name, line: LOST };
    const twin = found.some((o) => o.r !== r && o.r.name === r.name && o.party?.project === party.project);
    return { party, name: inProject(names.get(party.key) ?? party.name, party.project), line: [party.project, twin && party.folder, partyLine(party, board, names, now)].filter(Boolean).join(" \xB7 ") };
  });
}
var seenBy = (here, ui2) => here.state === "online" && ui2.others > 0;
function shares(here, ui2) {
  const s = here.shares;
  if (!s) return [];
  const box2 = element("details", "shares");
  const left = s.more ?? { on: 0, off: 0 };
  const open2 = s.rows.filter((r) => r.party);
  const seen = seenBy(here, ui2);
  box2.append(element("summary", "", sharesWords(open2.filter((r) => r.on).length + left.on, open2.length + left.on + left.off, seen)));
  const share = (session, name, on) => {
    ui2.wanted.set(session, on);
    ui2.send({
      queue: true,
      input: { act: "machine-share", on: "m:here", session, share: on },
      names: [],
      anchor: "m:here",
      ...session === "new" ? { doing: "Changing what new sessions do\u2026", done: on ? "New sessions are shared automatically" : "New sessions stay on this machine" } : { doing: on ? `Sharing ${name}\u2026` : `Keeping ${name} to this machine\u2026`, done: sharedWords(name, on, seen) }
    });
  };
  const later = element("div", "later");
  const hint = element("p", "", shareNewHint(s.rows.length ? "below" : void 0));
  hint.id = "share-new-hint";
  later.append(choice(SHARE_NEW, ui2.wanted.get("new") ?? s.fresh, (on) => share("new", "", on), true), hint);
  later.querySelector("input").setAttribute("aria-describedby", hint.id);
  const rows = s.rows.map((r) => {
    const row = choice("", ui2.wanted.get(r.id) ?? r.on, (on) => share(r.id, r.name, on), true, r.id);
    row.classList.add("share");
    const words = element("span", "t");
    words.append(element("b"), element("small"), ...r.as && seen ? [element("small", "", `others see ${r.as}`)] : []);
    row.append(words);
    return row;
  });
  const same = element("p", "same-for-all", "Every machine that joined sees the same sessions.");
  box2.append(later, ...rows.length ? [same] : [], ...rows, ...s.more ? [element("p", "", `${left.on + left.off} more, too many to list: ${left.on} shared.`)] : []);
  return [box2];
}
var unbroken = (line) => line.replaceAll(" \xB7 ", "\xA0\xB7 ").replace(/ (?=\d+[mhd]$)/, "\xA0");
function markShares(el, here, ui2) {
  for (const input of el.querySelectorAll(".shares input")) input.disabled = ui2.waits || !here.acts.includes("machine-share");
  const lines = shareLines(here.shares?.rows ?? [], ui2.board, ui2.names, ui2.now);
  el.querySelectorAll(".share").forEach((row, i) => {
    const { name, line, party } = lines[i];
    const [b, small] = [row.querySelector("b"), row.querySelector("small")];
    if (b.textContent !== name) b.textContent = name;
    const held = unbroken(line);
    if (small.textContent !== held) small.textContent = held;
    row.classList.toggle("lost", !party);
    row.classList.toggle("lit", Boolean(party) && party.key === ui2.lit);
    if (party) row.dataset.about = party.key;
    else delete row.dataset.about;
  });
}

// src/board/page/machines.ts
var machineMark = () => {
  const svg = icon("machine");
  svg.classList.add("ic");
  return svg;
};
var LINE_MAX2 = 1100;
var OPEN_MAX = 5;
var JOIN_HOLD_MS = 9e4;
var SESSIONS_SHOWN = 6;
var NAME_MAX = 32;
var STATE = {
  alone: "",
  joining: "waiting for the other machine to let it in",
  online: "connected",
  offline: "offline",
  removed: "no longer with these machines",
  found: "has ShipGang",
  asking: "asks to join",
  nearby: "nearby",
  invites: "invites this machine",
  blocked: "blocked"
};
var ORDER = ["machine-join", "machine-accept", "machine-refuse", "machine-invite", "machine-invite-end", "machine-paste", "machine-remove", "machine-unblock", "machine-leave"];
var INVITE = /^\/shipgang join \S+$/;
function paste(send, quiet) {
  const form = element("form", "paste");
  const label = element("label", "", "Have an invite?");
  const input = element("input");
  input.maxLength = LINE_MAX2;
  input.required = true;
  input.placeholder = "/shipgang join \u2026";
  input.spellcheck = false;
  label.append(input);
  const join = Object.assign(element("button", quiet ? "quiet-btn" : "go", "Join"), { type: "submit" });
  form.append(label, join);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (text) send({ input: { act: "machine-paste", on: "m:here", text }, names: [], doing: "Joining with that invite\u2026", anchor: "m:here", until: joinedHere });
  });
  input.addEventListener("paste", () => setTimeout(() => {
    if (INVITE.test(input.value.trim()) && !join.disabled) form.requestSubmit();
  }));
  return form;
}
var self = (here) => here.name === "This machine" ? "" : "this machine";
var button = (text, cls, on) => {
  const b = Object.assign(element("button", cls, text), { type: "button" });
  b.addEventListener("click", on);
  return b;
};
var removedBy = (here) => here.state === "removed" ? `${here.host ? address(here.host) : "The host"} removed this machine.` : void 0;
var noteOf = (here) => here.note ?? (here.state === "offline" ? "The machine that hosts these does not answer. This one connects again by itself once it does." : removedBy(here));
function inviteAct(machine) {
  const was = machine.invited?.until;
  const ended = (board) => {
    const n = board.machines?.find((m) => m.key === machine.key);
    return !n || n.invited !== void 0 && n.invited.state !== "open" && n.invited.until !== was;
  };
  return { input: { act: "machine-invite", on: machine.key }, names: [], doing: `Inviting ${machine.name}\u2026`, anchor: machine.key, until: ended };
}
function acts(machine, ui2) {
  const out = [];
  const act = (a, doing2, done) => ui2.send({
    input: { act: a, on: machine.key },
    names: [],
    doing: doing2,
    anchor: machine.key,
    ...done && { done },
    ...a === "machine-join" && { until: joinedHere }
  });
  const asked = (what, words, yes, go) => {
    if (ui2.confirming !== what) return [button(yes, "faint-btn", () => ui2.confirm(what))];
    return [element("span", "confirm", words), button(yes, "btn", () => {
      ui2.confirm();
      go();
    }), button("Keep", "quiet-btn", () => ui2.confirm())];
  };
  const here = machine.key === "m:here";
  for (const a of ORDER.filter((o) => machine.acts.includes(o))) {
    if (a === "machine-paste") out.push(paste(ui2.send, ui2.nearby));
    else if (a === "machine-join") out.push(button("Join", "btn", () => {
      ui2.hold(machine);
      act(a, `Joining ${machine.name}\u2026`);
    }));
    else if (a === "machine-accept") out.push(button("Accept", "btn", () => act(a, `Letting ${machine.name} in\u2026`)));
    else if (a === "machine-refuse") out.push(button("Refuse", "quiet-btn", () => act(a, `Refusing ${machine.name}\u2026`, `${machine.name} was refused`)));
    else if (a === "machine-invite" && here) out.push(Object.assign(button(ADD, ui2.nearby || ui2.others || ui2.invite ? "quiet-btn" : "btn", ui2.add), { id: "add-machine" }));
    else if (a === "machine-invite") out.push(button(standing(machine, ui2.now) ? "Invite again" : "Invite", "btn", () => ui2.send(inviteAct(machine))));
    else if (a === "machine-unblock") out.push(button("Unblock", "quiet-btn", () => act(a, `Unblocking ${machine.name}\u2026`, `${machine.name} can invite this machine again`)));
    else if (a === "machine-invite-end") {
      if (!here) out.push(button("Take back", "quiet-btn", () => act(a, "Taking the invitation back\u2026", `The invitation to ${machine.name} is taken back`)));
    } else if (a === "machine-remove") {
      out.push(...asked(
        `remove:${machine.key}`,
        `Remove ${machine.name}? From now on it cannot reach sessions here; answers it already has stay with it.`,
        "Remove",
        () => act(a, `Removing ${machine.name}\u2026`, `${machine.name} was removed`)
      ));
    } else if (here && machine.state === "joining") out.push(button("Stop joining", "faint-btn", () => act(a, "Stopping\u2026", "This machine is on its own again")));
    else if (here && machine.state === "removed") out.push(button("Leave", "faint-btn", () => act(a, "Leaving\u2026", "This machine is on its own again")));
    else if (machine.acts.includes("machine-line")) {
      out.push(...asked("leave", `Leave? ${ui2.others + 1} machines here stop reaching each other.`, "Leave", () => act(a, "Leaving these machines\u2026", "These machines are each on their own again")));
    } else out.push(...asked("leave", "Leave these machines? Their sessions stop showing here." + (machine.state === "offline" ? " If this machine hosted them, each is on its own too." : ""), "Leave", () => act(a, "Leaving these machines\u2026", "This machine left the others")));
  }
  return out;
}
function nameLine(machine, state2, ui2) {
  const h = element("h2");
  h.append(machineMark(), ...ui2 ? [hereName(machine, ui2)] : [machine.name], element("span", "", state2));
  return h;
}
function hereName(here, ui2) {
  if (!here.acts.includes("machine-rename")) return here.name;
  if (!ui2.renaming) {
    const b = button(here.name, "name-btn", () => ui2.rename(true));
    b.title = "Press to rename this machine";
    b.setAttribute("aria-label", `${here.name}: rename this machine`);
    return b;
  }
  const input = Object.assign(element("input", "rename"), { value: here.name, maxLength: NAME_MAX, spellcheck: false });
  input.setAttribute("aria-label", "This machine's name; Enter keeps it");
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      ui2.rename(false);
    }
    if (event.key !== "Enter") return;
    const text = input.value.trim();
    ui2.rename(false);
    if (text && text !== here.name) {
      ui2.send({
        input: { act: "machine-rename", on: "m:here", text },
        names: [],
        doing: `Renaming this machine to ${text}\u2026`,
        anchor: "m:here",
        until: (board) => board.machines?.find((m) => m.key === "m:here")?.name !== here.name
      });
    }
  });
  input.addEventListener("blur", () => ui2.rename(false));
  queueMicrotask(() => {
    input.focus();
    input.select();
  });
  return input;
}
function refill(el, parts2) {
  const open2 = [...el.querySelectorAll("details[open]")].map((o) => o.className);
  const typed = el.querySelector("input.rename")?.value;
  const at = document.activeElement;
  const kept = at && el.contains(at) ? at.dataset.f : void 0;
  el.replaceChildren(...parts2);
  for (const details of el.querySelectorAll("details")) if (open2.includes(details.className)) details.open = true;
  const rename = el.querySelector("input.rename");
  if (rename && typed !== void 0) rename.value = typed;
  if (kept) el.querySelector(`[data-f="${CSS.escape(kept)}"]`)?.focus();
}
function openInvite(ui2) {
  if (!ui2.invite) return [];
  const line = element("p", "open-invite", `An invite is open. ${ui2.invite.says} `);
  line.append(button("End now", "link", ui2.invite.end));
  return [line];
}
function wordsOf(machine, ui2, joining, near2) {
  const here = machine.key === "m:here";
  const found = machine.state === "found";
  const twin = ui2.twins.has(machine.name) && machine.from ? `from ${address(machine.from.address)}` : "";
  const route = machine.route ? ROUTE[machine.route] : "";
  const words = joining ? "joining: waiting for the other machine to let it in" : here && machine.state === "removed" ? "removed" : machine.code && here ? `waiting to be let in: check the other screen shows ${spaced(machine.code)}` : near2 ? near2 : found && !machine.acts.includes("machine-join") ? `on another Tailscale account: press ${ADD} there and paste what it shows here` : found && route ? `has ShipGang, on your ${route}` : STATE[machine.state];
  return [here && self(machine), words, !found && route, twin, machine.since ? agoShort(ui2.now - machine.since) : ""].filter(Boolean).join(" \xB7 ");
}
var UNTOLD = { key: "m:here", name: "This machine", state: "alone", sessions: [], acts: [] };
var TOOLS = "m:here/tools";
function hereKeyed(told, ui2) {
  const machine = told ?? UNTOLD;
  const state2 = wordsOf(machine, ui2, false);
  const sig = [machine.name, state2, machine.acts.join(), ui2.confirming, ui2.nearby, JSON.stringify(machine.find), ui2.invite?.says, machine.note, JSON.stringify(machine.shares), JSON.stringify([...ui2.wanted]), ui2.renaming, ui2.others, ui2.narrow].join("|");
  const mark = (el) => {
    for (const b of el.querySelectorAll("button")) b.disabled = ui2.waits || ui2.busy;
    markShares(el, machine, ui2);
  };
  const offers = () => {
    const all = acts(machine, ui2);
    const add = all.filter((b) => b.id === "add-machine");
    return { add, more: [...shares(machine, ui2), ...findSwitch(machine, ui2.send), ...all.filter((b) => !add.includes(b))] };
  };
  const wrap = (parts2) => {
    const more = element("div", "here-more");
    more.append(...parts2);
    return parts2.length ? [more] : [];
  };
  const top = {
    key: machine.key,
    sig,
    mark,
    make: () => element("section", "here"),
    fill: (el) => {
      el.setAttribute("aria-label", [machine.name, self(machine)].filter(Boolean).join(", "));
      const head2 = element("div", "here-head");
      const { add, more } = ui2.narrow ? { add: [], more: [] } : offers();
      head2.append(nameLine(machine, state2, ui2), ...add);
      const note = noteOf(machine);
      refill(el, [head2, ...note ? [element("p", "note", note)] : [], ...openInvite(ui2), ...wrap(more)]);
    }
  };
  if (!ui2.narrow || !(machine.acts.length || machine.shares || machine.find)) return [top];
  return [top, {
    key: TOOLS,
    sig,
    mark,
    make: () => element("section", "here"),
    fill: (el) => {
      const { add, more } = offers();
      const box2 = element("details", "tools");
      box2.append(element("summary", "", machine.acts.includes("machine-invite") ? "Add a machine and more" : "Shares and more"), ...wrap([...add, ...more]));
      box2.open = ui2.confirming === "leave";
      refill(el, [box2]);
    }
  }];
}
function box(machine, ui2, joining) {
  const near2 = machine.state === "nearby" || machine.state === "blocked" ? nearbyText(machine, ui2.now, ui2.alone, ui2.here) : void 0;
  const state2 = wordsOf(machine, ui2, joining, near2?.words);
  const found = machine.state === "found";
  const asksOf = (s) => {
    const asks = ui2.met.get(chipKey(machine.key, s))?.asks;
    return asks ? asksWords(asks, ui2.now) : "";
  };
  const most = new Set([...machine.sessions].sort((a, b) => Number(ui2.met.has(chipKey(machine.key, b))) - Number(ui2.met.has(chipKey(machine.key, a)))).slice(0, SESSIONS_SHOWN));
  return {
    key: machine.key,
    sig: JSON.stringify([machine.name, state2, machine.acts, machine.sessions.map((s) => [s, most.has(s), asksOf(s)]), machine.more, ui2.open.has(machine.key), ui2.confirming, joining, near2?.note, ui2.nearby]),
    make: () => {
      const el = element("section", "mach");
      el.dataset.card = "";
      return el;
    },
    mark: (el) => {
      for (const b of el.querySelectorAll("button:not(.chip)")) b.disabled = ui2.waits || ui2.busy;
    },
    fill: (el) => {
      const look = machine.state === "blocked" ? " blocked" : found || near2 ? " found" : machine.state === "offline" || machine.state === "removed" ? " away" : "";
      el.className = `mach${look}${near2?.words === "refused" ? " refused" : ""}${joining ? " joining" : ""}`;
      el.setAttribute("aria-label", machine.name);
      const f = found ? from(machine) : "";
      const where2 = [near2?.note, f && `${f[0].toUpperCase()}${f.slice(1)}.`].filter(Boolean).join(" ");
      const more = machine.more ?? 0;
      const many = machine.sessions.length > SESSIONS_SHOWN + 1;
      const all = !many || ui2.open.has(machine.key);
      const names = machine.sessions.filter((s) => all || most.has(s)).map((s) => {
        const at = chipKey(machine.key, s);
        const chip = Object.assign(element("button", asksOf(s) ? "chip asks" : "chip"), { type: "button" });
        Object.assign(chip.dataset, { chip: at, peek: at, f: at, roam: "" });
        chip.append(icon("term"), element("b", "name", s), sr(`, on ${machine.name}`), ...asksOf(s) ? [sr(", "), element("span", "", asksOf(s))] : []);
        return chip;
      });
      if (all && more) names.push(element("span", "chip", `and ${more} more`));
      if (many) {
        const fold = Object.assign(element("button", "chip", all ? "Fewer" : `${machine.sessions.length - SESSIONS_SHOWN + more} more`), { type: "button" });
        fold.dataset.project = machine.key;
        fold.setAttribute("aria-expanded", String(all));
        names.push(fold);
      }
      const list = element("div", "rows");
      list.append(...names);
      const row = element("div", "machine-acts");
      row.append(...joining ? [] : acts(machine, ui2));
      refill(el, [nameLine(machine, state2), ...where2 ? [element("p", "", where2)] : [], ...names.length ? [list] : [], ...row.childElementCount ? [row] : []]);
    }
  };
}
function joinHold() {
  const held = /* @__PURE__ */ new Map();
  return {
    hold(machine) {
      held.set(machine.key, { machine, until: Date.now() + JOIN_HOLD_MS });
    },
    with(machines, now) {
      const here = machines.find((m) => m.key === "m:here");
      const joined = here && (here.state === "online" || machines.some((m) => m.key.startsWith("m:") && m.key !== "m:here"));
      for (const [key, h] of held) if (now > h.until || joined && here?.state === "online") held.delete(key);
      const list = [...machines];
      for (const [key, h] of held) if (!list.some((m) => m.key === key)) list.push({ ...h.machine, acts: [] });
      return { list, joining: new Set(held.keys()) };
    }
  };
}
var RANK = (m) => m.key.startsWith("m:") ? m.state === "online" ? 1 : 2 : 3;
function machineBoxes(all, joining, ui2) {
  const machines = all.filter((m) => m.key !== "m:here").sort((a, b) => RANK(a) - RANK(b));
  const quiet = machines.filter((m) => m.state === "offline" || m.state === "removed");
  const fold = machines.length >= OPEN_MAX && quiet.length > 1;
  const boxes = (fold ? machines.filter((m) => !quiet.includes(m)) : machines).map((m) => box(m, ui2, joining.has(m.key)));
  if (fold) {
    boxes.push({
      key: "m:*",
      sig: quiet.map((m) => m.name + m.state).join(","),
      make: () => element("section", "mach away"),
      fill: (el) => {
        const h = element("h2", "", "Other machines");
        h.prepend(machineMark());
        h.append(element("span", "", `${quiet.length} not connected now`));
        el.replaceChildren(h, element("p", "", quiet.map((m) => `${m.name} \xB7 ${STATE[m.state]}`).join(", ")));
      }
    });
  }
  return boxes;
}

// src/board/page/place.ts
var GAP2 = 8;
var over = (p, s, r) => p.x < r.right && p.x + s.w > r.left && p.y < r.bottom && p.y + s.h > r.top;
var inside = (p, s, r) => p.x >= r.left && p.y >= r.top && p.x + s.w <= r.right && p.y + s.h <= r.bottom;
var far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function freeSpot(want, size, room, keep) {
  const near2 = keep.filter((r) => over({ x: room.left, y: room.top }, { w: room.right - room.left, h: room.bottom - room.top }, r));
  const xs = [want.x, room.left, room.right - size.w, ...near2.flatMap((r) => [r.right + GAP2, r.left - GAP2 - size.w])];
  const ys = [want.y, room.top, room.bottom - size.h, ...near2.flatMap((r) => [r.bottom + GAP2, r.top - GAP2 - size.h])];
  let best;
  for (const x of xs) for (const y of ys) {
    const p = { x, y };
    if (inside(p, size, room) && (!best || far(p, want) < far(best, want)) && !near2.some((r) => over(p, size, r))) best = p;
  }
  return best;
}
var ownLine = (r, press) => r.left <= press.left && r.right >= press.right && r.top <= press.top && r.bottom >= press.bottom && r.bottom - r.top < press.bottom - press.top + 2 * GAP2;
function besideOf(r, size, room, keep) {
  const x = Math.max(room.left, Math.min(room.right - size.w, r.left));
  const level = (r.top + r.bottom - size.h) / 2;
  return [{ x, y: Math.max(room.top, r.bottom + GAP2) }, { x: r.right + GAP2, y: level }, { x, y: r.top - GAP2 - size.h }, { x: r.left - GAP2 - size.w, y: level }].find((p) => inside(p, size, room) && !keep.some((k) => over(p, size, k)));
}
var rectsOf = (sea2, pop, sel) => [...sea2.querySelectorAll(sel)].filter((el) => !pop.contains(el) && el.checkVisibility()).map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0);
var PRESSED = ".mach, .here, .invite";
var SESSIONS = ".party, .card h3";
var CONTROLS = ".invite, button:not(.t, .chip, .port, .cut), input, summary, label";
function placer(pop) {
  let stood2;
  return {
    forget() {
      stood2 = void 0;
    },
    /** press: where the button that was pressed stood, which says more than the card it is about. */
    at(anchor, press) {
      const sea2 = pop.offsetParent;
      if (!sea2) return;
      const o = sea2.getBoundingClientRect();
      const size = { w: Math.min(pop.offsetWidth, sea2.clientWidth - 2 * GAP2), h: pop.offsetHeight };
      const room = { left: o.left + GAP2, right: (press ? document.documentElement.clientWidth : o.left + sea2.clientWidth) - GAP2, top: GAP2, bottom: innerHeight - GAP2 };
      room.top += Math.max(0, document.getElementById("bar")?.getBoundingClientRect().bottom ?? 0);
      const pressed = press ? rectsOf(sea2, pop, CONTROLS).filter((r2) => !ownLine(r2, press)) : rectsOf(sea2, pop, PRESSED);
      const { sig } = pop.dataset;
      if (stood2) {
        const p = { x: o.left + stood2.x, y: o.top + stood2.y };
        if (!pressed.some((r2) => over(p, size, r2)) && (stood2.sig === sig || inside(p, size, room))) {
          stood2.sig = sig;
          return;
        }
      }
      const r = press ?? (anchor ?? document.getElementById("top"))?.getBoundingClientRect();
      if (!r) return;
      const want = { x: Math.max(room.left, Math.min(room.right - size.w, r.left)), y: r.bottom + GAP2 };
      const spot = (press ? besideOf(press, size, room, pressed) : freeSpot(want, size, room, [...pressed, ...rectsOf(sea2, pop, SESSIONS)])) ?? freeSpot(want, size, room, pressed) ?? freeSpot(want, size, room, rectsOf(sea2, pop, CONTROLS)) ?? want;
      stood2 = { sig, x: spot.x - o.left, y: spot.y - o.top };
      pop.style.left = `${stood2.x}px`;
      pop.style.top = `${stood2.y}px`;
    }
  };
}

// src/board/page/send.ts
var SENTENCE_MAX = 500;
var LATE_PAD_MS = 500;
var HIDE_MS = 6e3;
var PRESS_MS = 1e3;
var HIDDEN = /[\p{Cc}\p{Cf}]/gu;
var reason = (error) => (error instanceof Error ? error.message : String(error)).replace(/^invalid_params:?\s*/, "");
function sender(pop, host2, redraw, where2, onLine, gone) {
  let sent;
  let seen;
  let said3;
  let hiding;
  let asking;
  let words;
  let question;
  let late = false;
  const withdrawn = /* @__PURE__ */ new Set();
  const queue = [];
  let leaving = false;
  let touched = -Infinity;
  let last = { busy: false };
  const spot = placer(pop);
  let pressed;
  let press;
  addEventListener("click", (event) => {
    const at = event.target;
    const el = at.closest?.("label") ?? at.closest?.("button, input, summary");
    if (!el || pop.contains(el)) return;
    const words2 = document.createRange();
    words2.selectNodeContents(el);
    const { left, top, right, bottom } = (el.matches("label") ? words2 : el).getBoundingClientRect();
    pressed = { at: Date.now(), scroll: scrollY, rect: { left, top, right, bottom } };
  }, true);
  const justPressed = () => pressed && Date.now() - pressed.at < PRESS_MS ? pressed : void 0;
  const near2 = (from2 = justPressed()) => {
    if (from2) {
      press = from2;
      spot.forget();
    }
  };
  const place2 = (anchor) => {
    const by = press && press.scroll - scrollY;
    spot.at(anchor ? where2(anchor) : void 0, by === void 0 ? void 0 : { ...press.rect, top: press.rect.top + by, bottom: press.rect.bottom + by });
  };
  pop.tabIndex = -1;
  pop.addEventListener("pointermove", () => {
    touched = Date.now();
  });
  document.addEventListener("pointerdown", (event) => {
    if (question && !pop.contains(event.target)) {
      question = void 0;
      redraw();
    }
  });
  async function send(act, back, from2 = justPressed()) {
    near2(from2);
    words = void 0;
    question = void 0;
    asking = act;
    sent = void 0;
    said3 = void 0;
    late = false;
    redraw();
    try {
      const receipt = await host2.ask("act", act.input);
      sent = {
        placed: receipt.placed,
        names: receipt.placed.map((_, i) => act.names[i] ?? ""),
        at: Date.now(),
        done: act.done ?? "",
        doing: act.doing,
        ...act.anchor && { anchor: act.anchor },
        // One that already holds would take the line away at once.
        ...act.until && !(seen && act.until(seen)) && { until: act.until }
      };
      setTimeout(redraw, REQUEST_MS + LATE_PAD_MS);
    } catch (error) {
      said3 = { text: await gone() ?? `Not sent: ${reason(error)}`, failed: true, ...act.anchor && { anchor: act.anchor } };
    }
    asking = void 0;
    redraw();
    const lost = !document.activeElement || document.activeElement === document.body;
    if (back?.isConnected && lost) back.focus();
    else if (lost && !pop.hidden) pop.focus();
  }
  async function stop(ids) {
    const answers = await Promise.all(ids.map((id) => host2.ask("withdraw", id).then((r) => r.withdrawn === true, () => false)));
    if (answers.every(Boolean)) {
      said3 = { text: "Stopped before it was taken.", ...sent?.anchor && { anchor: sent.anchor } };
      sent = void 0;
    } else late = true;
    redraw();
  }
  function form(w) {
    const box2 = element("form", "words");
    const label = element("label", "", w.title);
    const input = element("input");
    input.maxLength = SENTENCE_MAX;
    input.placeholder = "Optional note";
    label.append(input);
    const go = Object.assign(element("button", "go", "Introduce"), { type: "submit" });
    const no = Object.assign(element("button", "", "Cancel"), { type: "button" });
    no.addEventListener("click", () => {
      words = void 0;
      redraw();
      w.back?.focus();
    });
    box2.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        no.click();
      }
    });
    box2.addEventListener("submit", (event) => {
      event.preventDefault();
      void send(w.act(input.value.replace(HIDDEN, "").trim()), w.back);
    });
    const row = element("span", "acts");
    row.append(go, no);
    const told = element("p", "told", w.told);
    told.id = "told";
    input.setAttribute("aria-describedby", told.id);
    box2.append(label, told, row);
    queueMicrotask(() => {
      input.focus({ preventScroll: true });
      pop.scrollIntoView({ block: "nearest" });
    });
    return box2;
  }
  function asks(q) {
    const box2 = element("div", "words");
    const button3 = (text, cls, on) => {
      const b = Object.assign(element("button", cls, text), { type: "button" });
      b.addEventListener("click", on);
      return b;
    };
    const keep = button3("Keep", "quiet-btn", (event) => {
      const to = q.back ?? q.at();
      question = void 0;
      redraw();
      if (!event.detail) to?.focus();
    });
    const row = element("span", "acts");
    row.append(button3(q.yes, "btn", () => void send(q.act, q.back)), keep);
    box2.append(element("p", "", q.text), row);
    box2.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        keep.click();
      }
    });
    queueMicrotask(() => keep.focus({ preventScroll: true }));
    return box2;
  }
  function stay() {
    if (hiding) clearTimeout(hiding.timer);
    hiding = void 0;
  }
  function clear() {
    stay();
    sent = void 0;
    said3 = void 0;
    redraw();
  }
  function hideLater(sig) {
    if (hiding?.sig === sig) return;
    stay();
    const due = () => {
      const at = document.activeElement;
      if (Date.now() - touched >= HIDE_MS && !(at !== pop && pop.contains(at))) return clear();
      hiding = { sig, timer: setTimeout(due, HIDE_MS) };
    };
    hiding = { sig, timer: setTimeout(due, HIDE_MS) };
  }
  function paint(board, now) {
    if (words || question) stay();
    if (question && !question.at()) question = void 0;
    if (question) {
      const sig2 = `asks:${question.text}`;
      if (pop.dataset.sig !== sig2) pop.replaceChildren(asks(question));
      pop.hidden = false;
      pop.dataset.sig = sig2;
      pop.classList.add("form");
      spot.at(question.at());
      return;
    }
    if (words) {
      if (!pop.querySelector("form.words") || pop.dataset.sig !== `words:${words.anchor}`) pop.replaceChildren(form(words));
      pop.hidden = false;
      pop.dataset.sig = `words:${words.anchor}`;
      pop.classList.add("form");
      place2(words.anchor);
      return;
    }
    pop.classList.remove("form");
    seen = board;
    if (board && sent?.until?.(board)) sent = void 0;
    let result = sent && outcome(sent, board?.answers ?? [], now);
    if (result?.line) {
      onLine(result.line);
      sent = void 0;
      result = void 0;
    }
    if (result) {
      for (const id of result.late) if (!withdrawn.has(id)) {
        withdrawn.add(id);
        void host2.ask("withdraw", id).catch(() => void 0);
      }
    }
    const was = last.busy;
    last = { busy: Boolean(asking) || Boolean(result?.busy) };
    if (was !== last.busy && !queue.length) queueMicrotask(redraw);
    const text = asking ? asking.doing : result ? `${late && result.busy ? "Too late to stop: it was already taken. " : ""}${result.text}` : said3?.text;
    const failed = result ? Boolean(result.failed) : Boolean(said3?.failed);
    const anchor = asking?.anchor ?? sent?.anchor ?? said3?.anchor;
    pop.hidden = !text;
    pop.setAttribute("aria-busy", String(last.busy));
    const ids = sent?.placed.flatMap((p) => "id" in p ? [p.id] : []) ?? [];
    const answered = ids.some((id) => board?.answers?.some((a) => a.id === id));
    const stoppable = Boolean(result?.busy && ids.length && !answered && !late);
    const sig = [text, last.busy, stoppable].join("|");
    if (pop.dataset.sig !== sig) {
      pop.dataset.sig = sig;
      const parts2 = [element("span", "", text ?? "")];
      if (stoppable) {
        const cancel = Object.assign(element("button", "link", "Stop"), { type: "button" });
        cancel.addEventListener("click", () => void stop(ids));
        parts2.push(cancel);
      }
      if (!last.busy) {
        const close = Object.assign(element("button", "close", "\xD7"), { type: "button" });
        close.setAttribute("aria-label", "Close");
        close.addEventListener("click", clear);
        parts2.push(close);
      }
      pop.replaceChildren(...parts2);
    }
    if (pop.hidden) {
      press = void 0;
      spot.forget();
    } else place2(anchor);
    if (text && !last.busy && !asking && !failed) hideLater(sig);
    else stay();
    if (last.busy || !queue.length || leaving) return;
    if (failed) {
      queue.length = 0;
      queueMicrotask(redraw);
      return;
    }
    leaving = true;
    queueMicrotask(() => {
      leaving = false;
      const next = queue.shift();
      void send(next.act, void 0, next.from);
    });
  }
  return {
    send: (act, back) => {
      if (act.queue && (last.busy || asking || queue.length)) queue.push({ act, from: justPressed() });
      else void send(act, back);
    },
    /** Asks for the person's own sentence, at the card it goes to; an empty one sends the plain introduction. */
    words: (asked) => {
      press = void 0;
      spot.forget();
      words = asked;
      question = void 0;
      redraw();
    },
    /** Asks before an act, where it was pressed: only its own button sends it. */
    ask: (asked) => {
      press = void 0;
      spot.forget();
      question = asked;
      sent = void 0;
      said3 = void 0;
      redraw();
    },
    /** A box of its own waits for the person. */
    asking: () => words !== void 0 || question !== void 0,
    busy: () => last.busy || Boolean(asking) || queue.length > 0 || words !== void 0,
    /** Where the press of a moment ago stood, for what is said of it later. */
    pressed: justPressed,
    /** A failure the page itself met, such as a terminal that would not open: it stays until the next act. */
    say: (text, anchor, from2 = justPressed()) => {
      near2(from2);
      words = void 0;
      question = void 0;
      sent = void 0;
      said3 = { text, failed: true, ...anchor && { anchor } };
      redraw();
    },
    /** Takes back what it said, once that is so no more. */
    unsay: (text) => {
      if (said3?.text === text) said3 = void 0;
    },
    /** The machine an act is about, while it is under way. */
    pending: () => asking?.anchor ?? sent?.anchor,
    paint
  };
}

// src/board/page/asks.ts
function answerWhere(key, names, parties) {
  const party = parties.get(key);
  const at = party?.under ?? key;
  const home = parties.get(at) ?? party;
  const folder = home?.folder ?? home?.project;
  return `Answer it in ${names.get(at) ?? at}'s terminal${folder ? `, in ${folder}` : ""}`;
}
function appAnswer(ask2, who, allow) {
  const { app } = ask2;
  return {
    input: { act: "app-answer", on: ask2.key, ask: ask2.id, allow },
    names: [who],
    anchor: ask2.key,
    doing: allow ? `Allowing ${app}\u2026` : `Telling ${app} no\u2026`,
    done: allow ? `${app} may ask ${who} now` : `${app} was told no`
  };
}
var askKey = (ask2) => ask2.kind === "pairing" ? `${ask2.key}/${ask2.id}` : ask2.key;
var button2 = (text, cls, on) => {
  const b = Object.assign(element("button", cls, text), { type: "button" });
  b.addEventListener("click", on);
  return b;
};
function pairing(ask2, who, ui2) {
  const head2 = ` has an app asking to pair \xB7 ${ago(ui2.now - ask2.since)}`;
  return {
    key: askKey(ask2),
    since: ask2.since,
    sig: [who, head2, ask2.text, ask2.code].join("|"),
    make: () => element("section", "ask"),
    mark: (el) => {
      for (const b of el.querySelectorAll(".ask-acts button")) b.disabled = ui2.busy;
    },
    fill: (el) => {
      const line = element("span", "ask-head");
      line.append(element("b", "", who), head2);
      const text = element("span", "ask-text", `${ask2.text}. It can ask and start work here, also in later sessions.`);
      if (ask2.code) text.append(` Allow only if ${ask2.app} shows `, element("b", "code", spaced(ask2.code)), "; if you did not start it, press No.");
      const row = element("span", "ask-acts");
      row.append(button2("Allow", "btn", () => ui2.send(appAnswer(ask2, who, true))), button2("No", "quiet-btn", () => ui2.send(appAnswer(ask2, who, false))));
      el.replaceChildren(line, text, row);
    }
  };
}
function waiting(party, ask2, names, parties, ui2) {
  const who = names.get(party.key) ?? party.name;
  const since2 = ask2?.since ?? party.since;
  const inside2 = party.under ? ` in ${names.get(party.under) ?? party.under}` : "";
  const age = since2 === void 0 ? "" : ` ${ago(ui2.now - since2)}`;
  const words = waitWords(party, ask2);
  const where2 = party.opens ? "" : answerWhere(party.key, names, parties);
  return {
    key: party.key,
    session: true,
    since: since2 ?? Number.MAX_SAFE_INTEGER,
    sig: [who, inside2, age, words, where2].join("|"),
    make: () => element("section", "ask brief"),
    fill: (el) => {
      const line = element("span", "ask-head");
      line.append(element("b", "", who), inside2, element("span", "waits", " waits"), age);
      const text = words ? [sr(": "), element("span", "ask-text", words)] : [];
      if (where2) {
        el.replaceChildren(line, ...text, element("span", "ask-where", where2));
        return;
      }
      const row = element("span", "ask-acts");
      const answer = button2("Answer", "btn", () => ui2.open(party.key));
      answer.setAttribute("aria-label", `Answer ${who} in its terminal`);
      row.append(answer);
      el.replaceChildren(line, ...text, row);
    }
  };
}
function waitings(board, names, parties, ui2) {
  const asks = new Map(board.asks.flatMap((a) => a.kind === "pairing" ? [] : [[a.key, a]]));
  const who = new Map(board.parties.filter((p) => p.state === "waiting" || asks.has(p.key)).map((p) => [p.key, p]));
  return [...board.asks.flatMap((a) => a.kind === "pairing" ? [pairing(a, names.get(a.key) ?? a.key, ui2)] : []), ...[...who.values()].map((p) => waiting(p, asks.get(p.key), names, parties, ui2))];
}

// src/board/page/head.ts
var FIND_FROM = 15;
var THEME = "shipgang.board.theme";
function jump(words, to) {
  const b = Object.assign(element("button", "jump"), { type: "button" });
  b.append(...words);
  b.addEventListener("click", () => {
    to.tabIndex = -1;
    to.focus({ preventScroll: true });
    to.scrollIntoView();
  });
  return b;
}
function header(ui2, store2, found, enter) {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const isDark = () => root.classList.contains("dark") || !root.classList.contains("light") && dark.matches;
  const tell = () => ui2.theme.setAttribute("aria-checked", String(isDark()));
  const wear = (theme) => {
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    tell();
  };
  const kept = () => {
    try {
      return store2?.getItem(THEME);
    } catch {
      return void 0;
    }
  };
  if (root.classList.contains("orca")) ui2.theme.hidden = true;
  else wear(kept());
  dark.addEventListener("change", tell);
  ui2.theme.addEventListener("click", () => {
    const theme = isDark() ? "light" : "dark";
    wear(theme);
    try {
      store2?.setItem(THEME, theme);
    } catch {
    }
  });
  ui2.find.addEventListener("input", found);
  ui2.find.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      ui2.find.value = "";
      ui2.find.blur();
      found();
    }
    if (event.key === "Enter" || event.key === "ArrowDown") {
      event.preventDefault();
      enter();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || ui2.find.hidden || event.target.closest?.("input, textarea")) return;
    event.preventDefault();
    ui2.find.select();
  });
  const narrow2 = matchMedia("(max-width: 759px)");
  const under = matchMedia("(max-width: 1179px)");
  return {
    /** What the person looks for. */
    sought: () => ui2.find.value.trim(),
    /** Whether the name is one the person looks for; with nothing typed everyone is. */
    hit(name) {
      return name.toLowerCase().includes(ui2.find.value.trim().toLowerCase());
    },
    /** waiting: how many, which the box under this lists and only the page's title counts again. */
    paint(board, waiting2) {
      const n = counts(board.parties);
      ui2.find.hidden = board.parties.length < FIND_FROM && !ui2.find.value;
      const joined = (board.machines ?? []).filter((m) => m.key.startsWith("m:")).length;
      const parts2 = [[n.working, "working"], [n.waiting, "waiting"], [n.quiet, "idle"], [joined > 1 ? joined : 0, "machines"]].filter(([many]) => many);
      const talk2 = under.matches && board.talk.length > 0;
      const sig = [waiting2, narrow2.matches, talk2, ...parts2.flat()].join("|");
      if (ui2.head.dataset.sig === sig) return;
      ui2.head.dataset.sig = sig;
      document.title = `${waiting2 ? `(${waiting2}) ` : ""}ShipGang`;
      ui2.head.replaceChildren(...parts2.map(([many, word]) => {
        const words = [element("strong", "", String(many)), ` ${word}`];
        if (word === "machines" && narrow2.matches) return jump(words, ui2.away);
        const span = element("span");
        if (word === "working") span.append(icon("run"));
        span.append(...words);
        return span;
      }), ...talk2 ? [jump(["Talk"], ui2.side)] : []);
    }
  };
}

// src/board/page/route.ts
var SHARE = 20;
var CLEAR = 12;
var LANE = 12;
var LANE_MIN = 6;
var SLIM_CLEAR = 6;
var SLIM_LANE = 5;
var SLIM_MIN = 4;
var PORT = 9;
var PORT_EDGE = 8;
var APART = 8;
var CORNER = 8;
var LEVEL = 6;
var OVER = 10;
var HALF = 0.5;
function columnsOf(cards) {
  const out = [];
  for (const card of [...cards].sort((a, b) => a.left - b.left || a.top - b.top)) {
    const col = out.at(-1);
    if (col && card.left < col.right - SHARE) {
      col.cards.push(card);
      col.right = Math.max(col.right, card.right);
    } else out.push({ left: card.left, right: card.right, cards: [card] });
  }
  for (const col of out) col.cards.sort((a, b) => a.top - b.top);
  return out;
}
var cy = (r) => (r.top + r.bottom) / 2;
function past({ cards }, from2, to) {
  const gaps = [cards[0].top - OVER, ...cards.slice(1).map((c, i) => (cards[i].bottom + c.top) / 2), cards.at(-1).bottom + OVER];
  const cost = (y) => Math.abs(y - from2) + Math.abs(y - to);
  return gaps.reduce((best, y) => cost(y) < cost(best) ? y : best);
}
function spread(ways, slim) {
  const ports = /* @__PURE__ */ new Map();
  const add = (way, end, row, other, side2) => {
    const id = `${row.left} ${row.top} ${side2}`;
    ports.set(id, [...ports.get(id) ?? [], { way, end, row, to: cy(other) }]);
  };
  for (const w of ways) {
    add(w, "ya", w.a, w.b, slim ? "left" : "right");
    add(w, "yb", w.b, w.a, slim || w.first !== w.last ? "left" : "right");
  }
  for (const list of ports.values()) {
    list.sort((p, q) => p.to - q.to);
    const gap2 = Math.min(PORT, (list[0].row.bottom - list[0].row.top - 2 * PORT_EDGE) / list.length);
    list.forEach((p, i) => {
      p.way[p.end] = Math.round(cy(p.row) + (i - (list.length - 1) / 2) * gap2);
    });
  }
}
function lanes(runs, start, room, [lane, least], out) {
  const taken = [];
  const at = /* @__PURE__ */ new Map();
  for (const run2 of [...runs].sort((p, q) => Math.abs(p.from - p.to) - Math.abs(q.from - q.to))) {
    const [low, high] = [Math.min(run2.from, run2.to) - APART, Math.max(run2.from, run2.to) + APART];
    let n = taken.findIndex((t) => t.every(([l, h]) => h <= low || l >= high));
    if (n < 0) n = taken.push([]) - 1;
    taken[n].push([low, high]);
    at.set(run2, n);
  }
  const count = Math.max(1, Math.min(taken.length, Math.floor(room / least)));
  const step = Math.min(lane, room / count);
  for (const [run2, n] of at) run2.x = Math.round(start + out * Math.min(n, count - 1) * step);
}
function waysOf(pairs, { cards, width, slim }) {
  const columns = columnsOf(cards);
  const columnOf = (b) => Math.max(0, columns.findIndex((c) => b.card.left >= c.left && b.card.left < c.right));
  const ways = pairs.map(([p, q]) => {
    const turned = !slim && columnOf(p) > columnOf(q);
    const [a, b] = turned ? [q, p] : [p, q];
    return { a, b, ya: 0, yb: 0, first: columnOf(a), last: columnOf(b), runs: [], gaps: [], turned };
  });
  spread(ways, slim);
  const gutters = /* @__PURE__ */ new Map();
  const run2 = (way, gutter, from2, to) => {
    const r = { way, from: from2, to, x: 0 };
    way.runs.push(r);
    gutters.set(gutter, [...gutters.get(gutter) ?? [], r]);
  };
  for (const w of ways) {
    if (slim || w.first === w.last) {
      run2(w, slim ? -1 : w.first, w.ya, w.yb);
      continue;
    }
    let y = w.ya;
    for (let c = w.first; c < w.last; c++) {
      if (c + 1 === w.last && Math.abs(y - w.yb) < LEVEL) w.yb = y;
      const next = c + 1 === w.last ? w.yb : past(columns[c + 1], y, w.yb);
      run2(w, c, y, next);
      if (c + 1 < w.last) w.gaps.push(next);
      y = next;
    }
  }
  for (const [gutter, runs] of gutters) {
    if (slim) {
      lanes(runs, columns[0].left - SLIM_CLEAR, columns[0].left - 2 * SLIM_CLEAR, [SLIM_LANE, SLIM_MIN], -1);
      continue;
    }
    const from2 = columns[gutter].right;
    const to = columns[gutter + 1]?.left ?? width;
    lanes(runs, from2 + CLEAR, Math.max(LANE, to - from2 - 2 * CLEAR), [LANE, LANE_MIN], 1);
  }
  return ways.map((w) => {
    const [xa, xb] = [slim ? w.a.card.left : w.a.card.right, slim || w.first !== w.last ? w.b.card.left : w.b.card.right];
    const points = [{ x: xa, y: w.ya }, ...w.runs.flatMap((r) => [{ x: r.x, y: r.from }, { x: r.x, y: r.to }]), { x: xb, y: w.yb }];
    const way = points.filter((p, i) => {
      const [u, v] = [points[i - 1], points[i + 1]];
      return !u || !v || !(u.x === p.x && p.x === v.x || u.y === p.y && p.y === v.y);
    });
    return w.turned ? way.reverse() : way;
  });
}
var gap = (p, q) => Math.hypot(q.x - p.x, q.y - p.y);
var TENTHS = 10;
var tenth = (n) => Math.round(n * TENTHS) / TENTHS;
var toward = (p, q, by) => {
  const d = gap(p, q) || 1;
  return { x: tenth(p.x + (q.x - p.x) * by / d), y: tenth(p.y + (q.y - p.y) * by / d) };
};
function roundPath(way) {
  return way.map((p, i) => {
    const [u, v] = [way[i - 1], way[i + 1]];
    if (!u) return `M${p.x} ${p.y}`;
    if (!v) return `L${p.x} ${p.y}`;
    const r = Math.min(CORNER, gap(u, p) * HALF, gap(p, v) * HALF);
    const [s, e] = [toward(p, u, r), toward(p, v, r)];
    return `L${s.x} ${s.y}Q${p.x} ${p.y} ${e.x} ${e.y}`;
  }).join("");
}
var CUT_HIGH = 24;
var CUT_WIDE = 42;
var CUT_SLIM = 34;
function cutSpot(way, { cards, width, slim }) {
  const wide = slim ? CUT_SLIM : CUT_WIDE;
  const spots = way.slice(1).map((q, i) => ({ long: gap(way[i], q), x: (way[i].x + q.x) / 2, y: (way[i].y + q.y) / 2 })).sort((a, b) => b.long - a.long).map(({ x: x2, y: y2 }) => {
    const beside = cards.filter((c) => c.top < y2 + CUT_HIGH * HALF && c.bottom > y2 - CUT_HIGH * HALF);
    const left = Math.max(0, ...beside.filter((c) => c.right <= x2).map((c) => c.right));
    const right = Math.min(width, ...beside.filter((c) => c.left >= x2).map((c) => c.left));
    const clear = right - left >= wide;
    const at = clear ? Math.max(left + wide * HALF, Math.min(right - wide * HALF, x2)) : Math.max(wide, left + right) * HALF;
    return { x: x2, y: y2, shift: Math.round(at - x2), free: clear && !beside.some((c) => c.left < x2 && c.right > x2) };
  });
  const { x, y, shift } = spots.find((s) => s.free) ?? spots[0];
  return { x, y, shift };
}

// src/board/page/lines.ts
var DOT_MS = 900;
var WIDE_MAX = 5;
var WIDE_SLIM = 2;
var FRESH_MINUTES = 5;
var RECENT_MINUTES = 15;
var MINUTE3 = 6e4;
function measure(sea2, rows) {
  const o = sea2.getBoundingClientRect();
  const on = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top };
  };
  const cards = new Map([...sea2.querySelectorAll("[data-card]")].map((el) => [el, on(el)]).filter(([, r]) => r.right > r.left && r.bottom > r.top));
  const boxes = /* @__PURE__ */ new Map();
  for (const [key, el] of rows) {
    const holder = el.isConnected ? el.closest("[data-card]") : null;
    const card = holder && cards.get(holder);
    const r = card && on(el);
    if (r && r.bottom > r.top) boxes.set(key, { ...r, card });
  }
  return { boxes, cards: [...cards.values()] };
}
var inOrder = (ties) => [...ties].sort((x, y) => `${x.a}|${x.b}` < `${y.a}|${y.b}` ? -1 : 1);
function routesOf(ties, boxes, ground) {
  const drawn = ties.flatMap((tie) => {
    const [a, b] = [boxes.get(tie.a), boxes.get(tie.b)];
    return a && b ? [{ tie, a, b }] : [];
  });
  return waysOf(drawn.map(({ a, b }) => [a, b]), ground).map((way, i) => ({ a: drawn[i].tie.a, b: drawn[i].tie.b, d: roundPath(way), cut: cutSpot(way, ground), tie: drawn[i].tie }));
}
function lineLooks(routes, ties, view) {
  const order = [...routes].sort((x, y) => Number(x.tie.kind !== "talk") - Number(y.tie.kind !== "talk"));
  return order.map((r) => {
    const tie = ties.get(`${r.a}|${r.b}`) ?? r.tie;
    const age = (view.now - tie.at) / MINUTE3;
    const old = tie.kind !== "talk" || age < FRESH_MINUTES ? "" : age < RECENT_MINUTES ? " recent" : " old";
    const wide = view.slim ? WIDE_SLIM : Math.min(WIDE_MAX, Math.round(2 + Math.log2(Math.max(1, tie.n))));
    const lit = view.lit !== void 0 && (r.a === view.lit || r.b === view.lit);
    return { class: `${tie.kind}${old}${tie.waiting ? " waiting" : ""}${lit ? " lit" : ""}`, "data-a": r.a, "data-b": r.b, "data-hue": String(view.hue(tie)), "stroke-width": String(wide + (lit ? 1 : 0)), d: r.d };
  });
}
var SVG2 = "http://www.w3.org/2000/svg";
function lineOf(look) {
  const path = document.createElementNS(SVG2, "path");
  for (const [name, value] of Object.entries(look)) path.setAttribute(name, value);
  return path;
}
function run(svg, d, back, hue) {
  const dot = document.createElementNS(SVG2, "circle");
  dot.setAttribute("class", "dot");
  dot.setAttribute("r", "6");
  dot.dataset.hue = String(hue);
  dot.style.offsetPath = `path("${d}")`;
  svg.append(dot);
  const way = [{ offsetDistance: "0%" }, { offsetDistance: "100%" }];
  dot.animate(back ? way.reverse() : way, { duration: DOT_MS, easing: "ease-in-out", fill: "forwards" }).onfinish = () => dot.remove();
}

// src/board/page/peek.ts
var POINT_MS = 300;
var SAID_MAX = 3;
var GAP3 = 6;
var HANDLE = 12;
var EDGE = 8;
var LOW = 200;
function peeker(show) {
  let over2, focused, kept, shown;
  let hushed = false;
  let timer;
  const settle = () => {
    clearTimeout(timer);
    const next = kept ?? (hushed ? void 0 : over2 ?? focused);
    if (next !== shown) show(shown = next);
  };
  return {
    point(key) {
      if (key === over2) return;
      over2 = key;
      if (key) hushed = false;
      clearTimeout(timer);
      timer = setTimeout(settle, POINT_MS);
    },
    focus(key) {
      if (key === focused) return;
      focused = key;
      if (key) hushed = false;
      settle();
    },
    press(key) {
      kept = key;
      hushed = false;
      settle();
    },
    /** A press elsewhere, or what it is about went out of view. */
    letGo() {
      if (kept) {
        kept = void 0;
        settle();
      }
    },
    /** True when there was a card to close, so the key does nothing else. */
    close() {
      if (!shown) return false;
      kept = void 0;
      hushed = true;
      settle();
      return true;
    },
    hushed: () => hushed,
    kept: () => kept,
    shown: () => shown
  };
}
var clock = (at, now) => new Date(at).toLocaleString([], { ...now - at >= DAY && { day: "numeric", month: "short" }, hour: "numeric", minute: "2-digit" });
function lastSaid(key, board, names, now) {
  return board.talk.filter((row) => row.from === key || row.to.some((to) => to.key === key)).sort((a, b) => b.at - a.at).slice(0, SAID_MAX).map((row) => ({ row, head: `${row.from === key ? `to ${receivers(row, names)}` : `from ${names.get(row.from) ?? row.from}`} \xB7 ${agoShort(now - row.at)}` }));
}
function workParts(party, now, told) {
  const { asked, answer } = party.work ?? {};
  const tools = (party.work?.tools ?? []).filter((t) => !told || !t.on);
  const before = answer && (party.state !== "quiet" || asked && answer.at < asked.at);
  return [
    ...asked ? [{ head: `Last asked \xB7 ${agoShort(now - asked.at)}`, text: asked.text }] : [],
    ...tools.length ? [{ head: !tools.some((t) => t.on) ? "Last did" : party.state === "waiting" ? "Waits on" : "Doing now", steps: tools.toReversed() }] : [],
    ...answer ? [{ head: `${before ? "Answered before" : "Answered"} \xB7 ${agoShort(now - answer.at)}`, text: answer.text }] : []
  ];
}
function tiesOfParty(party, board, names, now) {
  return tiesOf(board, now).filter((t) => t.cut && (t.a === party.key || t.b === party.key)).map((t) => {
    const other = names.get(t.a === party.key ? t.b : t.a) ?? "another session";
    return { words: t.cut.app ? `${other} may ask it` : t.waiting ? `Linking with ${other}` : `Linked with ${other}`, cut: { a: t.a, b: t.b, ...t.cut } };
  });
}
function sessionWords(party, board, names, now) {
  const since2 = party.since === void 0 ? "" : `, since ${clock(party.since, now)}`;
  const last = lastSaid(party.key, board, names, now);
  const waits = party.state === "waiting" ? waitWords(party, board.asks.find((a) => a.key === party.key && a.kind !== "pairing")) : "";
  const work = workParts(party, now, Boolean(waits));
  const ties = tiesOfParty(party, board, names, now);
  const claude = party.kind === "claude";
  const heard = claude && party.live;
  const none = heard ? work.length ? last.length ? "" : "No messages yet" : last.length ? "No request seen yet" : "No request or message seen yet" : claude ? RESTART : last.length ? "" : party.live ? "No messages yet" : "Its messages do not show here";
  const why = heard || !claude ? whyNot(party) : void 0;
  return {
    title: names.get(party.key) ?? party.name,
    about: party.key,
    lines: [party.folder ?? party.project, partyLine(party, board, names, now) + since2].filter(Boolean),
    ...work.length && { work },
    said: last,
    ...none && { none },
    ...why && { note: why },
    ...waits && { waits },
    ...party.opens && { opens: true },
    ...ties.length && { ties }
  };
}
function peekWords(key, board, names, now) {
  const own = board.parties.find((p) => peekOfParty(p.key) === key);
  if (own) return sessionWords(own, board, names, now);
  for (const m of board.machines ?? []) for (const session of m.sessions) {
    if (chipKey(m.key, session) !== key) continue;
    const contact = board.contacts?.find((c) => spotOf(c) === key);
    const last = contact ? lastSaid(contact.key, board, names, now) : [];
    return { title: session, lines: [`on ${m.name} \xB7 ${STATE[m.state]}`, ...contact?.asks ? [asksWords(contact.asks, now)] : []], said: last, ...!last.length && { none: "No messages yet" } };
  }
  return void 0;
}
function peekAt(at, size, view, beside) {
  const top = view.top + EDGE;
  const fit = (v, min, max) => Math.max(min, Math.min(max - EDGE, v));
  if (beside && size.h <= view.h - EDGE - top) {
    const y = fit(at.top, top, view.h - size.h);
    if (at.right + GAP3 + size.w <= view.w - EDGE) return { x: at.right + GAP3, y, h: size.h };
    if (at.left - GAP3 - size.w >= EDGE) return { x: at.left - GAP3 - size.w, y, h: size.h };
  }
  const x = fit(at.left, EDGE, view.w - size.w);
  const over2 = at.top - GAP3 - top;
  const past2 = at.next ?? at.bottom;
  const low = view.h - past2 - GAP3 - EDGE;
  if (low >= Math.min(size.h, LOW)) return { x, y: past2 + GAP3, h: Math.min(size.h, low) };
  if (over2 >= size.h) return { x, y: at.top - GAP3 - size.h, h: size.h };
  const under = view.h - at.bottom - GAP3 - EDGE;
  const h = Math.min(size.h, Math.max(over2, under));
  return { x, y: under >= over2 ? at.bottom + GAP3 : at.top - GAP3 - h, h };
}
function partElement(part) {
  const box2 = element("div", "msg");
  box2.append(element("small", "", part.head));
  if (part.text) box2.append(element("p", "text", part.text));
  if (part.steps) {
    const list = element("ul", "steps");
    list.append(...part.steps.map((s) => element("li", s.on ? "on" : "", s.text)));
    box2.append(list);
  }
  return box2;
}
var goesThere = (say, press, pointer) => Boolean(say?.opens) && (press.detail === 0 || pointer !== "touch");
function peekCard(host2) {
  const card = element("div", "peek");
  card.id = "peek";
  card.hidden = true;
  card.setAttribute("role", "dialog");
  document.body.append(card);
  const keyAt = (el) => el instanceof Element ? el.closest("[data-peek]")?.dataset.peek : void 0;
  const anchorOf = (key) => document.querySelector(`#sea [data-peek="${CSS.escape(key)}"]`);
  const press = (text, cls, f, on) => {
    const b = Object.assign(element("button", cls, text), { type: "button" });
    b.dataset.f = f;
    b.addEventListener("click", on);
    return b;
  };
  const close = () => {
    const key = who.shown();
    if (key && card.contains(document.activeElement)) anchorOf(key)?.focus();
    return who.close();
  };
  const fill = (key, say) => {
    const focused = card.contains(document.activeElement) ? document.activeElement.dataset.f : void 0;
    const shut = press("\xD7", "close", "close", close);
    shut.setAttribute("aria-label", "Close");
    const ties = (say.ties ?? []).map(({ words, cut }) => {
      const line = element("p", "tied", words);
      const b = press("Cut", "link", `cut:${cut.a}|${cut.b}`, () => {
        who.close();
        host2.cut(cut, say.about);
      });
      b.setAttribute("aria-label", `Cut: ${words}`);
      line.append(" ", b);
      return line;
    });
    const sub = say.lines.map((line) => element("small", "", line));
    card.replaceChildren(
      shut,
      element("b", "", say.title),
      ...sub,
      ...say.waits ? [element("p", "waits", say.waits)] : [],
      ...say.opens ? [press("Open its terminal", "btn", "open", () => {
        who.close();
        host2.open(say.about);
      })] : [],
      ...ties,
      ...(say.work ?? []).map(partElement),
      ...say.said.map((s) => {
        const one = element("div", "msg");
        one.append(element("small", "", s.head), said(s.row));
        return one;
      }),
      ...[say.none, say.note].flatMap((words) => words ? [element("small", "none", words)] : [])
    );
    card.dataset.peek = key;
    card.setAttribute("aria-label", say.title);
    if (say.about) card.dataset.about = say.about;
    else delete card.dataset.about;
    if (focused) card.querySelector(`[data-f="${CSS.escape(focused)}"]`)?.focus();
  };
  let described;
  const describe = (el) => {
    if (el === described) return;
    described?.removeAttribute("aria-describedby");
    described = el;
    el?.setAttribute("aria-describedby", card.id);
  };
  const paint = () => {
    const key = who.shown();
    const anchor = key && !host2.off() ? anchorOf(key) : void 0;
    const row = anchor?.closest(".party") ?? anchor;
    const r = row?.getBoundingClientRect();
    const top = Math.max(0, document.getElementById("bar")?.getBoundingClientRect().bottom ?? 0);
    const say = key && r?.width && r.bottom > top && r.top < innerHeight ? host2.words(key) : void 0;
    if (!key || !anchor || !r || !say) {
      card.hidden = true;
      describe();
      who.letGo();
      return;
    }
    const sig = JSON.stringify([key, say]);
    if (card.dataset.sig !== sig) {
      card.dataset.sig = sig;
      fill(key, say);
    }
    card.classList.toggle("kept", who.kept() !== void 0);
    card.hidden = false;
    card.style.maxHeight = "";
    const own = anchor.matches(".party .t");
    const next = row?.nextElementSibling?.getBoundingClientRect();
    const at = { left: own ? r.left - HANDLE : r.left, right: own ? r.right + HANDLE : r.right, top: r.top, bottom: r.bottom, ...next?.height && next.top >= r.bottom - 1 && { next: next.bottom } };
    const spot = peekAt(at, { w: card.offsetWidth, h: card.offsetHeight }, { w: document.documentElement.clientWidth, h: innerHeight, top }, anchor.matches(".chip, .party .t") && !anchor.closest(".solo"));
    Object.assign(card.style, { left: `${spot.x}px`, top: `${spot.y}px`, maxHeight: `${spot.h}px` });
    describe(anchor.querySelector("input") ?? anchor);
  };
  const who = peeker(paint);
  let last = { x: -1, y: -1 };
  document.addEventListener("pointermove", (event) => {
    last = { x: event.clientX, y: event.clientY };
  }, { passive: true });
  document.addEventListener("pointerover", (event) => {
    if (who.hushed() && event.clientX === last.x && event.clientY === last.y) return;
    who.point(keyAt(event.target));
  });
  document.documentElement.addEventListener("pointerleave", () => who.point(void 0));
  const onFocus = () => {
    const at = document.activeElement;
    who.focus(at?.matches(":focus-visible") ? keyAt(at) : void 0);
  };
  document.addEventListener("focusin", onFocus);
  document.addEventListener("focusout", () => queueMicrotask(onFocus));
  let pointer = "";
  document.addEventListener("pointerdown", (event) => {
    pointer = event.pointerType;
    if (!card.contains(event.target) && keyAt(event.target) !== who.kept()) who.letGo();
  });
  document.addEventListener("click", (event) => {
    const key = event.target.closest?.("button[data-peek]") && keyAt(event.target);
    if (!key) return;
    const say = host2.words(key);
    if (goesThere(say, event, pointer)) {
      who.close();
      host2.open(say.about);
      return;
    }
    who.press(key);
    paint();
    if (!event.detail) (card.querySelector(".btn") ?? card.querySelector(".close"))?.focus();
  });
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const all = [...card.querySelectorAll("button")].filter((b) => b.offsetParent);
    if (document.activeElement !== (event.shiftKey ? all[0] : all.at(-1))) return;
    event.preventDefault();
    close();
  });
  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !card.hidden && close()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  addEventListener("scroll", () => {
    if (!card.hidden) paint();
  }, { passive: true, capture: true });
  return { paint };
}

// src/board/page/sea.ts
var FEW = 14;
var FEW_AGAIN = 11;
var BESIDE_MIN = 560;
var COLUMN_MIN = 270;
var COLUMN_GAP = 64;
var COLUMNS_MAX = 4;
var MANY = 20;
var ROW = 50;
var HEAD = 50;
function seaView(ui2) {
  const cards = /* @__PURE__ */ new Map();
  const zoneCache = /* @__PURE__ */ new Map();
  const columnCache = /* @__PURE__ */ new Map();
  const cutCache = /* @__PURE__ */ new Map();
  let put = { columns: 0, in: /* @__PURE__ */ new Map() };
  let packed = false;
  let routes = [];
  let drawnFor = "";
  function packs(board) {
    const n = board.parties.length;
    packed = n > (packed ? FEW_AGAIN : FEW);
    return packed;
  }
  function startsOf(input) {
    const names = /* @__PURE__ */ new Map();
    for (const p of input.board.parties) names.set(p.project, [...names.get(p.project) ?? [], inProject(input.names.get(p.key) ?? p.name, p.project)]);
    return new Map([...names].map(([project, list]) => [project, sharedStart(list)]));
  }
  function rows(zone, keys, input, parties, starts) {
    return keys.map((key) => {
      const party = parties.get(key);
      const ask2 = input.asks.get(key);
      const look = {
        board: input.board,
        names: input.names,
        now: input.now,
        start: starts.get(party.project),
        hue: input.hue(key),
        hovered: input.hover === key,
        miss: !input.hit(input.names.get(key) ?? party.name),
        lead: key === zone.lead,
        under: party.under !== void 0 && party.under !== zone.lead && keys.includes(party.under),
        ...zone.mixed && { project: party.project },
        ...ask2 && { ask: ask2 }
      };
      return partyRow(party, look);
    });
  }
  const zoneKeyed = (zone) => ({
    key: zone.key,
    sig: zone.label,
    make: () => {
      const el = element("section", "zone");
      const [solo, card] = [element("div", "solo"), element("div", "card")];
      card.append(element("h3"), element("div", "rows"));
      el.append(solo, card);
      return el;
    },
    fill: (el) => {
      el.setAttribute("aria-label", zone.label);
      el.querySelector("h3").textContent = zone.label;
    }
  });
  function columnsOf2(zones, n) {
    if (put.columns !== n) put = { columns: n, in: /* @__PURE__ */ new Map() };
    const out = Array.from({ length: n }, () => []);
    const high = Array.from({ length: n }, () => 0);
    const size = (z) => HEAD + ROW * (z.rows.length + (z.lead ? 1 : 0));
    for (const key of put.in.keys()) if (!zones.some((z) => z.key === key)) put.in.delete(key);
    for (const z of zones) {
      const c = put.in.get(z.key);
      if (c !== void 0) high[c] += size(z);
    }
    for (const z of zones) {
      let c = put.in.get(z.key);
      if (c === void 0) {
        c = high.indexOf(Math.min(...high));
        put.in.set(z.key, c);
        high[c] += size(z);
      }
      out[c].push(z);
    }
    return out;
  }
  function paintZones(input) {
    const { zones } = input.layout;
    const parties = new Map(input.board.parties.map((p) => [p.key, p]));
    const width = ui2.zones.clientWidth;
    const beside = !packed && width >= BESIDE_MIN && zones.some((z) => z.lead);
    const n = beside ? 1 : Math.max(1, Math.min(zones.length, COLUMNS_MAX, Math.floor((width + COLUMN_GAP) / (COLUMN_MIN + COLUMN_GAP))));
    ui2.zones.className = beside ? "beside" : "packed";
    const starts = startsOf(input);
    const split = columnsOf2(zones, n);
    const els = reconcile(ui2.zones, split.map((_, i) => ({ key: `column:${i}`, sig: "", make: () => element("div", "column"), fill: () => void 0 })), columnCache);
    split.forEach((list, i) => {
      reconcile(els[i], list.map(zoneKeyed), zoneCache).forEach((el, j) => {
        const zone = list[j];
        const [solo, card] = [el.querySelector(".solo"), el.querySelector(".card")];
        const all = rows(zone, [...zone.lead ? [zone.lead] : [], ...zone.rows], input, parties, starts);
        el.hidden = zone.rows.concat(zone.lead ?? []).every((k) => !input.hit(input.names.get(k) ?? parties.get(k).name));
        const apart2 = beside && zone.lead ? 1 : 0;
        for (const [box2, on] of [[solo, apart2], [card, all.length - apart2]]) {
          box2.hidden = !on;
          box2.toggleAttribute("data-card", Boolean(on));
        }
        reconcile(solo, all.slice(0, apart2), cards);
        reconcile(card.querySelector(".rows"), all.slice(apart2), cards);
      });
    });
    const { apps = [], contacts = [] } = input.board;
    const outside = input.layout.outside.flatMap((key) => {
      const [app, contact] = [apps.find((a) => a.key === key), contacts.find((c) => c.key === key)];
      return app ? [appRow(app, input.names, input.now)] : contact ? [contactRow(contact, input.now)] : [];
    });
    const finds = Boolean(input.find);
    for (const mach of ui2.machines.children) {
      const chips = [...mach.querySelectorAll(".chip")];
      for (const chip of chips) chip.hidden = finds && !(chip.dataset.chip && input.hit(chip.querySelector("b").textContent));
      mach.hidden = finds && chips.every((c) => c.hidden);
    }
    const others = reconcile(ui2.outside.querySelector(".rows"), outside, cards);
    for (const el of others) el.hidden = finds && !input.hit(el.querySelector(".name").textContent);
    ui2.outside.hidden = others.every((el) => el.hidden);
    ui2.none.hidden = !finds || [...zoneCache.values(), ...ui2.machines.children, ui2.outside].some((el) => !el.hidden);
    const none = `No session is named \u201C${input.find}\u201D.`;
    if (!ui2.none.hidden && ui2.none.textContent !== none) ui2.none.textContent = none;
  }
  function paintLines(ties, lit, input, slim) {
    const ends2 = /* @__PURE__ */ new Map();
    for (const el of ui2.machines.querySelectorAll("[data-chip]")) ends2.set(el.dataset.chip, el);
    const order = inOrder(ties);
    for (const key of new Set(order.flatMap((t) => [t.a, t.b]))) {
      const el = cards.get(key);
      if (el) ends2.set(key, el);
    }
    const { boxes, cards: walls } = order.length ? measure(ui2.sea, ends2) : { boxes: /* @__PURE__ */ new Map(), cards: [] };
    const ground = { cards: walls, width: ui2.sea.clientWidth, slim };
    const sig = JSON.stringify([order.map((t) => [t.a, t.b, t.kind, t.cut, t.waiting]), [...boxes], ground]);
    if (sig !== drawnFor) {
      drawnFor = sig;
      routes = routesOf(order, boxes, ground);
    }
    const looks = lineLooks(routes, new Map(order.map((t) => [`${t.a}|${t.b}`, t])), { ...lit !== void 0 && { lit }, now: input.now, slim, hue: input.tieHue });
    const drawn = JSON.stringify(looks);
    if (ui2.lines.dataset.sig !== drawn) {
      const dots = [...ui2.lines.querySelectorAll(".dot")];
      ui2.lines.replaceChildren(...looks.map(lineOf), ...dots);
      ui2.lines.dataset.sig = drawn;
    }
    ui2.lines.classList.toggle("many", routes.length >= MANY);
    reconcile(ui2.cuts, routes.filter((r) => r.tie.cut).map((r) => cutKeyed(r, input.names)), cutCache);
  }
  return { packs, paintZones, paintLines, cards, routes: () => routes };
}
var cutWords = (tie, names) => {
  const [a, b] = [names.get(tie.a) ?? tie.a, names.get(tie.b) ?? tie.b];
  return tie.cut?.app ? `Cut: ${b} may no longer ask ${a}` : `Cut the link between ${a} and ${b}`;
};
function cutKeyed(route, names) {
  const words = cutWords(route.tie, names);
  return {
    key: `${route.a}|${route.b}`,
    sig: [route.cut.x, route.cut.y, route.cut.shift, words].join("|"),
    make: () => {
      const b = Object.assign(element("button", "cut"), { type: "button" });
      b.append(element("span", "", "Cut"));
      return b;
    },
    fill: (el) => {
      const { a, b, cut } = route.tie;
      Object.assign(el.dataset, { on: cut.on, a, b, ...cut.conversation && { conversation: cut.conversation }, ...cut.app && { app: cut.app } });
      el.style.transform = `translate(${route.cut.x + route.cut.shift}px, ${route.cut.y}px)`;
      el.style.setProperty("--shift", `${route.cut.shift}px`);
      el.dataset.tip = `${words}: press, or pull the dot off the cable`;
      el.setAttribute("aria-label", words);
    }
  };
}

// src/board/page/talk.ts
var ROWS_MAX = 60;
var TINT_MS = 4e3;
var READ_FROM = 40;
function talker(list, side2, fresh, still2) {
  const cache = /* @__PURE__ */ new Map();
  let known = /* @__PURE__ */ new Set();
  let painted = false;
  let all = false;
  let count = 0;
  rove(list);
  const scroller = () => getComputedStyle(side2).position === "sticky" ? side2 : void 0;
  const top = () => scroller()?.scrollTop ?? scrollY;
  const show = () => {
    fresh.hidden = !count;
    fresh.textContent = `${count} new \u2191`;
  };
  const onScroll = () => {
    if (count && top() < READ_FROM) {
      count = 0;
      show();
    }
  };
  addEventListener("scroll", onScroll, { passive: true });
  side2.addEventListener("scroll", onScroll, { passive: true });
  fresh.addEventListener("click", () => {
    count = 0;
    show();
    (scroller() ?? window).scrollTo({ top: 0, behavior: still2.matches ? "auto" : "smooth" });
  });
  function reading() {
    if (top() < READ_FROM) return void 0;
    const inset = scroller() ? side2.getBoundingClientRect().top : document.getElementById("bar")?.getBoundingClientRect().bottom ?? 0;
    const el = [...list.querySelectorAll(".row")].find((row) => row.getBoundingClientRect().bottom > inset);
    return el && { el, top: el.getBoundingClientRect().top };
  }
  let marked = null;
  function hold() {
    marked = reading();
  }
  function paint(board, seen, view) {
    const place2 = marked === null ? reading() : marked;
    marked = null;
    const items = talkItems(board.talk, seen);
    const rows = items.filter((item) => item.type === "row").length;
    let shown = items;
    const held = place2 ? [] : [...cache].filter(([, el]) => el.contains(document.activeElement)).map(([key]) => key);
    const rowIds = items.flatMap((item) => item.type === "row" ? [item.id] : []);
    const limit = place2 ? Infinity : Math.max(ROWS_MAX, ...held.map((key) => rowIds.indexOf(key) + 1));
    if (!all && rows > limit) {
      let n = 0;
      shown = items.filter((item) => item.type !== "row" || ++n <= limit);
    }
    const rowView = { ...view };
    const more = shown.length < items.length ? [{
      key: "more",
      sig: String(rows - limit),
      make: () => {
        const li = element("li", "row more");
        const button3 = Object.assign(element("button", "link"), { type: "button" });
        button3.addEventListener("click", () => {
          all = true;
          document.dispatchEvent(new Event("board-redraw"));
        });
        li.append(button3);
        return li;
      },
      fill: (el) => {
        el.firstElementChild.textContent = `${rows - limit} older`;
      }
    }] : [];
    const els = reconcile(list, [...shown.map((item) => itemKeyed(item, rowView)), ...more], cache);
    const arrived = [];
    const landed = [];
    const ids = /* @__PURE__ */ new Set();
    shown.forEach((item, i) => {
      if (item.type !== "row") return;
      ids.add(item.id);
      if (known.has(item.id) || !painted || view.now - item.row.at >= MINUTE) return;
      arrived.push(item.row);
      landed.push(els[i]);
      const el = els[i];
      el.classList.add("in");
      setTimeout(() => el.classList.remove("in"), TINT_MS);
    });
    known = ids;
    painted = true;
    keepStop(list);
    if (place2?.el.isConnected) {
      const moved = place2.el.getBoundingClientRect().top - place2.top;
      if (moved) (scroller() ?? window).scrollBy(0, moved);
      count += landed.filter((el) => el.getBoundingClientRect().bottom <= place2.el.getBoundingClientRect().top).length;
      show();
    }
    return arrived.reverse();
  }
  return { hold, paint };
}

// src/board/page/you.ts
var HOLD_MS = 5e3;
var NARROW_MAX = 2;
function youBox(ui2, narrow2, redraw) {
  const cache = /* @__PURE__ */ new Map();
  let whole = false;
  let over2 = false;
  let pressed = -Infinity;
  let pressedAsk = null;
  let drawn;
  let held;
  const aim = (on) => {
    over2 = on;
    if (!on && held) redraw();
  };
  document.addEventListener("pointerover", (event) => {
    const at = event.target;
    const ask2 = at.closest?.(".ask");
    if (ask2 && ask2 !== pressedAsk) pressed = -Infinity;
    aim(event.pointerType === "mouse" && Boolean(at.closest?.("main, #you, .peek")));
  });
  document.documentElement.addEventListener("pointerleave", () => aim(false));
  ui2.you.addEventListener("click", (event) => {
    pressed = Date.now();
    pressedAsk = event.target.closest(".ask");
  });
  ui2.moreAsks.addEventListener("click", () => {
    whole = !whole;
    redraw();
  });
  function settle(all, now) {
    const same = drawn && drawn.length === all.length && drawn.every((d) => all.some((a) => a.key === d.key));
    if (drawn && !same && over2 && now - pressed > HOLD_MS && !held?.due) {
      held ??= { timer: setTimeout(() => {
        held.due = true;
        redraw();
      }, HOLD_MS) };
      return drawn.map((d) => all.find((a) => a.key === d.key) ?? d);
    }
    clearTimeout(held?.timer);
    held = void 0;
    return all;
  }
  return {
    at: (key) => cache.get(key),
    /** With nothing waiting the box is gone. */
    paint(waiting2, now, lost) {
      const all = settle(waiting2, now);
      drawn = all;
      ui2.you.hidden = lost || !all.length;
      const few = narrow2.matches && !whole;
      const more = all.length - NARROW_MAX;
      ui2.you.classList.toggle("few", few);
      ui2.moreAsks.hidden = !narrow2.matches || more <= 0;
      const words = few ? `+${more} more` : "Fewer";
      if (ui2.moreAsks.textContent !== words) ui2.moreAsks.textContent = words;
      ui2.moreAsks.setAttribute("aria-expanded", String(!few));
      const one = all.length === 1;
      const what = all.every((a) => a.session) ? ` session${one ? "" : "s"}` : "";
      const text = `${all.length}${what} wait${one ? "s" : ""} for you`;
      const count = ui2.you.querySelector("small");
      if (count.textContent !== text) count.textContent = text;
      reconcile(ui2.asks, few ? all.slice(0, NARROW_MAX) : all, cache);
    },
    /** says: why nobody answers, and what to do; from: how old what the page still shows is. */
    lost(says, from2) {
      document.body.classList.toggle("lost", Boolean(says));
      ui2.note.hidden = !says;
      if (says && ui2.note.textContent !== says + from2) ui2.note.replaceChildren(element("b", "", says), from2);
    }
  };
}

// src/board/page/main.ts
var TICK_MS = 3e4;
var SEEN_EVERY_MS = 3e4;
var LOOK_MS = 6e4;
var ARRIVALS_MAX = 8;
var OVER_PAD = 16;
var $ = (id) => document.getElementById(id);
var ui = {
  bar: $("bar"),
  you: $("you"),
  asks: $("asks"),
  moreAsks: $("more-asks"),
  head: $("head"),
  find: $("find"),
  theme: $("theme"),
  sea: $("sea"),
  note: $("note"),
  empty: $("empty"),
  here: $("here"),
  tools: $("tools"),
  zones: $("zones"),
  frame: $("frame"),
  none: $("none"),
  away: $("away"),
  outside: $("outside"),
  machines: $("machines"),
  cuts: $("cuts"),
  result: $("result"),
  invite: $("invite"),
  talk: $("talk"),
  side: $("side"),
  unsaid: $("unsaid"),
  fresh: $("fresh"),
  lines: document.getElementById("lines")
};
var host = transport();
document.documentElement.classList.toggle("orca", Boolean(globalThis.orca));
var still = matchMedia("(prefers-reduced-motion: reduce)");
var narrow = matchMedia("(max-width: 759px)");
var state = {
  board: void 0,
  at: 0,
  failed: false,
  again: false,
  firstSeen: void 0,
  savedSeen: 0,
  savedAt: 0,
  open: /* @__PURE__ */ new Set(),
  hover: void 0,
  lit: void 0,
  names: /* @__PURE__ */ new Map(),
  looked: Date.now(),
  confirming: void 0,
  renaming: false,
  invite: { open: false },
  bringInvite: false,
  kept: ""
};
var store = (() => {
  try {
    return localStorage;
  } catch {
    return void 0;
  }
})();
var mem = keptMemory(store);
var joins = joinHold();
var wanted = /* @__PURE__ */ new Map();
var joinedAt = /* @__PURE__ */ new Map();
var caches = { machines: /* @__PURE__ */ new Map() };
var sea = seaView(ui);
var toRestart = restarts();
var you = youBox(ui, narrow, () => render());
var talk = talker(ui.talk, ui.side, ui.fresh, still);
var head = header(ui, store, () => render(), () => ui.sea.querySelector("#zones .party:not([hidden]) .t, .chip:not([hidden])")?.focus());
var nameOf = (key) => state.names.get(key) ?? state.board?.parties.find((p) => p.key === key)?.name ?? state.board?.machines?.find((m) => m.key === key)?.name ?? key;
var hereAt = () => caches.machines.get(TOOLS) ?? caches.machines.get("m:here");
var where = (key) => (key === "invite" && !ui.invite.hidden ? ui.invite : key === "m:here" ? hereAt() : void 0) ?? sea.cards.get(key) ?? caches.machines.get(key) ?? you.at(key) ?? (/^[mfqn]:/.test(key) ? hereAt() : void 0);
var acts2 = sender(ui.result, host, () => render(), where, (line) => {
  state.invite = { open: true, line, ...state.invite.stale !== void 0 && { stale: state.invite.stale }, ...state.invite.making && { making: true } };
  navigator.clipboard.writeText(line).then(() => {
    if (state.invite.line === line) {
      state.invite.copied = "yes";
      render();
    }
  }, () => void 0);
  queueMicrotask(() => {
    render();
    focusInvite(".line button");
  });
}, async () => {
  await load();
  return state.failed ? host.lost : void 0;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.invite.open && !link.picking()) closeInvite();
});
function focusInvite(selector) {
  const at = document.activeElement;
  if (at && at !== document.body && at.id !== "add-machine" && !ui.invite.contains(at)) return;
  (ui.invite.querySelector(selector) ?? ui.invite.querySelector(".close"))?.focus();
}
function closeInvite(refocus = true) {
  state.invite = { open: false };
  render();
  if (refocus) document.getElementById("add-machine")?.focus();
}
document.addEventListener("pointerdown", (event) => {
  const at = event.target;
  if (state.invite.open && !ui.invite.contains(at) && !ui.result.contains(at) && !at.closest("#add-machine")) closeInvite(false);
});
function addMachine(here) {
  const live = here.card?.state === "open" && state.invite.ended !== here.card.until;
  state.invite = { ...state.invite, open: true, copied: void 0, ended: void 0 };
  state.bringInvite = true;
  if (live && state.invite.line && state.invite.until === here.card?.until) copyLine();
  else if (live && here.acts.includes("machine-line")) inviteSend({ input: { act: "machine-line", on: "m:here" }, names: [], doing: "Getting the invite\u2026", anchor: "invite" });
  else inviteSend({ input: { act: "machine-invite", on: "m:here", kind: "one" }, names: [], doing: "Making the invite\u2026", anchor: "invite" });
  render();
  focusInvite(".line button");
}
function inviteSend(act) {
  state.invite = beforeSend(state.invite, act.input.act, state.board?.machines?.find((m) => m.key === "m:here")?.card?.until);
  state.bringInvite = state.invite.open;
  acts2.send(act);
}
function copyLine(code) {
  const line = state.invite.line;
  if (!line) return;
  navigator.clipboard.writeText(line).then(() => {
    state.invite.copied = "yes";
    render();
  }, () => {
    if (code) getSelection()?.selectAllChildren(code);
    state.invite.copied = "selected";
    render();
  });
}
var roaming = roam(ui.sea);
var rowOf = (key) => ui.sea.querySelector(`.t[data-party="${CSS.escape(key)}"]`);
var gripOf = (key) => ui.sea.querySelector(`[data-grip="${CSS.escape(key)}"]`);
var link = linker(ui.sea, [ui.bar, ui.side, ui.here, ui.tools, ui.zones, ui.outside, ui.machines, ui.cuts], {
  board: () => state.board,
  name: nameOf,
  busy: () => acts2.busy() || state.failed,
  drop(from2, to, drop) {
    const [a, b] = [nameOf(from2.key), nameOf(to.key)];
    if (drop.act === "unpair") acts2.ask({ ...cutQuestion({ on: from2.key, a: from2.key, b: to.key, conversation: drop.conversation }, nameOf), at: () => where(to.key), back: gripOf(from2.key) });
    else if (drop.act === "pair") acts2.send({ input: { act: "pair", on: from2.key, to: to.key }, names: [a], doing: `Asking ${a} to link with ${b}\u2026`, anchor: to.key }, gripOf(from2.key));
    else {
      acts2.words({
        title: `Introduce ${a} and ${b}`,
        told: "Starts a turn in both right away and can't be taken back. Each is told who the other is and how to message it, with your note if you write one.",
        anchor: to.key,
        back: gripOf(from2.key),
        act: (text) => ({ input: { act: "introduce", on: from2.key, to: to.key, text }, names: [a, b], doing: `Introducing ${a} and ${b}\u2026`, done: `${a} and ${b} were introduced`, anchor: to.key })
      });
    }
  },
  cut(el, sure) {
    const { a, b } = el.dataset;
    const cut = cutQuestion(el.dataset, nameOf);
    if (cut && sure) acts2.send(cut.act);
    else if (cut) acts2.ask({ ...cut, at: () => [...document.querySelectorAll(".cut")].find((c) => c.dataset.a === a && c.dataset.b === b) });
  }
});
var peek = peekCard({
  words: (key) => state.board ? peekWords(key, state.board, state.names, Date.now()) : void 0,
  off: () => link.picking() || acts2.asking() || state.invite.open,
  open,
  cut: (cut, row) => {
    const q = cutQuestion(cut, nameOf);
    if (q && !acts2.busy()) acts2.ask({ ...q, at: () => where(row), back: rowOf(row) });
  }
});
var loading;
function load() {
  if (loading) {
    state.again = true;
    return loading;
  }
  loading = ask();
  return loading;
}
async function ask() {
  try {
    const board = await host.ask("board");
    if (!state.board || board.revision >= state.board.revision) state.board = board;
    state.firstSeen ??= board.seen ?? 0;
    state.failed = false;
    state.at = Date.now();
    acts2.unsay(host.lost);
  } catch {
    state.failed = true;
  }
  loading = void 0;
  render();
  if (state.again) {
    state.again = false;
    void load();
  }
}
async function open(key) {
  const from2 = acts2.pressed();
  const went = await host.ask("open", key).then((r) => r?.focused !== false, () => false);
  if (went) return;
  await load();
  acts2.say(state.failed ? host.lost : `${nameOf(key)}'s terminal could not be opened.`, key, from2);
}
for (const type of ["click", "submit"]) {
  addEventListener(type, (event) => {
    const at = event.target;
    if (!state.failed || !at.closest("main, .peek") || !at.closest("button, input, label, summary, form") || at.closest(".close")) return;
    event.preventDefault();
    event.stopPropagation();
    acts2.say(host.lost);
    void load();
  }, true);
}
function partyAt(target) {
  const at = target instanceof Element ? target.closest("[data-party], [data-about]")?.dataset : void 0;
  return at?.party ?? at?.about;
}
function render() {
  talk.hold();
  const board = state.board;
  const now = Date.now();
  state.lit = state.hover ?? partyAt(document.activeElement);
  you.lost(state.failed ? host.lost : void 0, state.at ? ` What you see is from ${agoWords(now - state.at)}.` : "");
  if (!board) {
    ui.empty.hidden = state.failed;
    return;
  }
  const names = displayNames(board, board.parties);
  for (const app of board.apps ?? []) names.set(app.key, app.name);
  for (const contact of board.contacts ?? []) names.set(contact.key, contact.name);
  state.names = names;
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const old = toRestart(board.parties, now);
  ui.unsaid.hidden = !unsaid(board, old);
  document.body.classList.toggle("side", board.talk.length > 0 || !ui.unsaid.hidden);
  ui.frame.hidden = !board.parties.length && !board.machines?.some((m) => m.key === "m:here");
  const ask2 = { send: acts2.send, busy: acts2.busy(), now, open: (key) => void open(key) };
  const waiting2 = [...invitations(board.machines, { ...ask2, twins: twinsOf(board.machines) }), ...waitings(board, names, parties, ask2)].sort((a, b) => a.since - b.since);
  you.paint(waiting2, now, state.failed);
  head.paint(board, state.failed ? 0 : waiting2.length);
  const layout = boardLayout(board, mem, now, sea.packs(board));
  const leads = new Set(layout.zones.flatMap((z) => z.lead ? [z.lead] : []));
  const hueOfTie = (tie) => tieHue(tie, mem, leads);
  if (!link.picking()) {
    const keys = new Set([...board.parties, ...board.apps ?? [], ...board.contacts ?? []].map((p) => p.key));
    for (const p of board.parties) keys.add(zoneKey(p.project));
    state.kept = keepMemory(mem, store, keys, state.kept);
    const pointed = state.hover ?? document.activeElement?.closest("[data-about]")?.dataset.about;
    const asks = new Map(board.asks.flatMap((a) => a.kind === "pairing" ? [] : [[a.key, a]]));
    const input = { board, layout, names, now, asks, hit: head.hit, find: head.sought(), hue: (key) => mem.hues.get(key) ?? PLAIN, tieHue: hueOfTie, ...pointed && { hover: pointed } };
    renderMachines(board, names, now);
    sea.paintZones(input);
    paintEmpty(ui.empty, board, old, names);
    cables = () => sea.paintLines(layout.ties, state.lit, input, narrow.matches);
    stand();
    cables();
    roaming();
  }
  const arrived = talk.paint(board, state.firstSeen || void 0, { names, parties, now, ...state.lit && { lit: state.lit } });
  if (!still.matches) arrivals(arrived.slice(-ARRIVALS_MAX), hueOfTie);
  acts2.paint(board, now);
  link.paint();
  peek.paint();
  fitOver();
  saveSeen(board);
}
var cables = () => void 0;
var stood = 0;
function stand() {
  const on = !narrow.matches && ui.bar.offsetHeight + ui.away.offsetHeight + 2 * OVER_PAD <= innerHeight;
  ui.sea.classList.toggle("stays", on);
  stood = ui.away.offsetTop;
}
function fitOver() {
  const top = ui.sea.getBoundingClientRect().top;
  const low = Math.max(0, ...[ui.invite, ui.result].filter((el) => !el.hidden).map((el) => el.getBoundingClientRect().bottom - top + OVER_PAD));
  const min = low ? `${Math.ceil(low)}px` : "";
  if (ui.sea.style.minHeight !== min) ui.sea.style.minHeight = min;
  state.bringInvite &&= !ui.invite.hidden;
  if (state.bringInvite) ui.invite.scrollIntoView({ block: "nearest" });
}
function arrivals(rows, hue) {
  const spots = new Map((state.board?.contacts ?? []).map((c) => [c.key, spotOf(c)]));
  for (const row of rows) {
    for (const to of row.to) {
      if (!to.key) continue;
      const [a, b] = [spots.get(row.from) ?? row.from, spots.get(to.key) ?? to.key];
      const route = sea.routes().find((r) => r.a === a && r.b === b || r.b === a && r.a === b);
      if (route) run(ui.lines, route.d, route.b === a, hue(route.tie));
    }
  }
}
function twinsOf(machines) {
  const seen = /* @__PURE__ */ new Set();
  const twins = /* @__PURE__ */ new Set();
  for (const m of machines ?? []) if (m.key !== "m:here") (seen.has(m.name) ? twins : seen).add(m.name);
  return twins;
}
function renderMachines(board, names, now) {
  if (!acts2.busy()) wanted.clear();
  const held = joins.with(board.machines ?? [], now);
  const here = held.list.find((m) => m.key === "m:here");
  for (const j of here?.card?.joined ?? []) joinedAt.set(j.machine, Math.max(joinedAt.get(j.machine) ?? 0, j.at));
  for (const name of joinedAt.keys()) if (!held.list.some((m) => m.name === name && m.key.startsWith("m:") && m.key !== "m:here")) joinedAt.delete(name);
  const all = held.list.filter((m) => !standsAlready(m, held.list, joinedAt, now));
  const invites = new Set(held.list.filter((m) => m.state === "invites").map((m) => m.key.slice(2)));
  const list = all.filter((m) => m.state !== "invites" && m.state !== "asking" && !(m.invited?.state === "joined" && !m.acts.includes("machine-invite")) && !(m.key.startsWith("n:") && invites.has(m.key.slice(2))));
  const joining = held.joining;
  const twins = twinsOf(all);
  const card = here?.card;
  const kept = card?.state === "open" && here?.acts.includes("machine-invite-end") && !state.invite.open && !(acts2.busy() && state.invite.ended === card.until);
  const mui = {
    board,
    names,
    ...state.lit && { lit: state.lit },
    send: acts2.send,
    busy: acts2.busy(),
    now,
    hold: (m) => joins.hold(m),
    add: () => {
      if (here) addMachine(here);
    },
    twins,
    alone: here?.state === "alone",
    waits: Boolean(here?.waits),
    here: here?.name ?? "this machine",
    // What the person looks for may be behind a fold.
    wanted,
    open: head.sought() ? new Set(list.map((m) => m.key)) : state.open,
    met: new Map((board.contacts ?? []).map((c) => [spotOf(c), c])),
    ...kept && { invite: { says: cardSays(card, now), end: () => inviteSend({ input: { act: "machine-invite-end", on: "m:here" }, names: [], doing: "Ending the invite\u2026", anchor: "m:here", done: "The invite is ended; machines already in stay in" }) } },
    others: held.list.filter((m) => m.key.startsWith("m:") && m.key !== "m:here").length,
    renaming: state.renaming,
    rename: (on) => {
      if (state.renaming === on) return;
      state.renaming = on;
      render();
      if (!on) setTimeout(() => {
        if (document.activeElement === document.body) document.querySelector("#here .name-btn")?.focus();
      });
    },
    nearby: held.list.length > 1,
    narrow: narrow.matches,
    ...state.confirming && { confirming: state.confirming },
    confirm: (what) => {
      state.confirming = what;
      render();
    }
  };
  const [top, tools] = hereKeyed(here, mui);
  reconcile(ui.here, [top], caches.machines);
  reconcile(ui.tools, tools ? [tools] : [], caches.machines);
  reconcile(ui.machines, machineBoxes(list, joining, mui), caches.machines);
  ui.sea.classList.toggle("two", ui.machines.childElementCount > 0 || (board.apps ?? []).length > 0 || (board.contacts ?? []).some((c) => !c.in));
  paintInvite(ui.invite, here, state.invite, { send: inviteSend, busy: acts2.busy(), now, close: closeInvite, copy: copyLine }, [...document.querySelectorAll("#add-machine")].find((b) => b.offsetParent) ?? where("m:here"));
}
function saveSeen(board) {
  const newest = board.talk.reduce((max, row) => Math.max(max, row.at), 0);
  const looking = document.visibilityState === "visible" && Date.now() - state.looked < LOOK_MS;
  if (!looking || !newest || newest <= state.savedSeen || Date.now() - state.savedAt < SEEN_EVERY_MS) return;
  state.savedSeen = newest;
  state.savedAt = Date.now();
  host.ask("seen", newest).catch(() => void 0);
}
function relight() {
  if ((state.hover ?? partyAt(document.activeElement)) !== state.lit) render();
}
document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-party], [data-project]");
  if (!target || target.dataset.peek) return;
  const { party, project } = target.dataset;
  if (party) {
    if (state.board?.parties.find((p) => p.key === party)?.opens) void open(party);
    return;
  }
  if (state.open.has(project)) state.open.delete(project);
  else state.open.add(project);
  render();
  document.querySelector(`[data-project="${CSS.escape(project)}"]`)?.focus();
});
document.addEventListener("board-redraw", () => render());
document.addEventListener("pointerover", (event) => {
  const path = event.target.closest?.("#lines path[data-a]");
  for (const cut of ui.cuts.children) cut.classList.toggle("near", Boolean(path) && cut.dataset.a === path.getAttribute("data-a") && cut.dataset.b === path.getAttribute("data-b"));
  state.hover = partyAt(event.target);
  relight();
});
document.documentElement.addEventListener("pointerleave", () => {
  state.hover = void 0;
  relight();
});
document.addEventListener("focusin", relight);
document.addEventListener("focusout", () => queueMicrotask(relight));
for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) addEventListener(type, () => {
  state.bringInvite = false;
}, { passive: true, capture: true });
for (const type of ["pointermove", "keydown", "scroll", "focus"]) addEventListener(type, () => {
  state.looked = Date.now();
}, { passive: true, capture: true });
var onSize = (el, then) => new ResizeObserver(() => requestAnimationFrame(then)).observe(el);
var follow = () => {
  if (ui.away.offsetTop !== stood) {
    stood = ui.away.offsetTop;
    cables();
    link.paint();
  }
};
onSize(ui.bar, () => {
  document.documentElement.style.setProperty("--bar", `${ui.bar.offsetHeight}px`);
  follow();
});
var lastSize = "";
onSize(ui.sea, () => {
  const size = `${document.documentElement.clientWidth}x${ui.sea.clientHeight}`;
  if (size !== lastSize) {
    lastSize = size;
    render();
  }
});
var moving = false;
addEventListener("scroll", () => {
  if (!moving) {
    moving = true;
    requestAnimationFrame(() => {
      moving = false;
      follow();
    });
  }
}, { passive: true });
var visible = () => document.visibilityState === "visible";
setInterval(() => {
  if (visible()) void load();
}, TICK_MS);
document.addEventListener("visibilitychange", () => {
  if (visible()) void load();
});
host.listen("changed", (revision) => {
  if (!visible()) return;
  if (typeof revision !== "number" || !state.board || revision > state.board.revision || state.failed) void load();
});
void load();
