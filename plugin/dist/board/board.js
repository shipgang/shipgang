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
  let at2 = parent.firstElementChild;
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
    if (el === at2) at2 = at2.nextElementSibling;
    else parent.insertBefore(el, at2);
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
  const button2 = element("button", party.opens ? "name opens" : "name", name);
  button2.type = "button";
  button2.dataset.party = key;
  button2.title = party.opens ? `Press to open ${party.name}'s terminal. Pointing lights what it said.` : `${party.name} has no terminal here to open. Pointing lights what it said.`;
  return button2;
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
    return { key: item.id, sig: text, make: () => element("li", "here"), fill: (el) => {
      el.textContent = text;
    } };
  }
  const { row } = item;
  const lit = view.lit && (row.from === view.lit || row.to.some((to) => to.key === view.lit));
  const sig = [row.text, row.delivered, row.unsent, ago(view.now - row.at), view.names.get(row.from), row.to.map((to) => `${targetKey(to)} ${view.names.get(targetKey(to)) ?? to.name}`).join(), view.hue(row.from)].join("|");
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
  sender2.style.setProperty("--hue", String(view.hue(row.from)));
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
function roam(box) {
  const all = () => [...box.querySelectorAll("[data-roam]")].filter((el) => el.offsetParent);
  const settle = (current) => {
    const list = all();
    const stop = current && list.includes(current) ? current : list.find((el) => el.tabIndex === 0) ?? list[0];
    for (const el of list) el.tabIndex = el === stop ? 0 : -1;
    for (const port2 of box.querySelectorAll(".card .port")) port2.tabIndex = stop && port2.closest(".card") === stop.closest(".card") ? 0 : -1;
  };
  box.addEventListener("keydown", (event) => {
    const dir = MOVES[event.key];
    const current = document.activeElement;
    if (!dir || !current?.hasAttribute("data-roam") || !box.contains(current)) return;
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
  box.addEventListener("focusin", (event) => {
    if (event.target.hasAttribute?.("data-roam")) settle(event.target);
  });
  return void Object.assign(box, { settle: () => settle(void 0) });
}
function focusOnly(list, target, focus = true) {
  for (const button2 of list.querySelectorAll("button")) button2.tabIndex = button2 === target ? 0 : -1;
  if (focus) target?.focus();
}
function keepStop(list) {
  const buttons = [...list.querySelectorAll("button")];
  const stop = buttons.find((button2) => button2.tabIndex === 0) ?? buttons[0] ?? null;
  for (const button2 of buttons) button2.tabIndex = button2 === stop ? 0 : -1;
}
function choice(text, on, change, sw = false, key = text) {
  const label = element("label", "opt");
  const box = Object.assign(element("input"), { type: "checkbox", checked: on });
  if (sw) box.setAttribute("role", "switch");
  box.dataset.f = key;
  box.addEventListener("change", () => change(box.checked));
  label.append(box, text);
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
  const waiting = sides.filter((s) => s.ok === void 0);
  if (waiting.length) {
    const who = both(waiting.map((s) => s.name).filter(Boolean));
    const text2 = waiting.length === sides.length || !who ? sent.doing : `${both(sides.filter((s) => s.ok).map((s) => s.name))} got it; waiting for ${who}\u2026`;
    return { text: text2, busy: true, late: [] };
  }
  const good = sides.filter((s) => s.ok);
  const bad = sides.filter((s) => !s.ok);
  const line = good.find((s) => s.line)?.line;
  const said2 = good.map((s) => s.name && s.say ? `${s.name}: ${s.say}` : s.say ?? "").filter(Boolean).join("; ");
  if (!bad.length) return { text: line && !said2 ? "" : sentence(sent.done || said2 || "Done"), busy: false, line, late: [] };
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
var ADD = "Add a machine with an invite";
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
function paintInvite(box, here, s, ui2, under) {
  box.hidden = !s.open || !here;
  if (box.hidden || !here) return;
  const card = here.card;
  const old = oldCard(s, card, ui2.busy);
  const line = old ? void 0 : lineFor(s, card);
  const sig = JSON.stringify([card && { ...card, until: 0 }, line, s.copied, here.acts, old]);
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    const kept = document.activeElement?.closest("#invite") ? document.activeElement.dataset.f : void 0;
    box.replaceChildren(...parts(here, card, line, s, ui2, old));
    if (kept) box.querySelector(`[data-f="${CSS.escape(kept)}"]`)?.focus();
  }
  const left = box.querySelector(".left");
  if (left && card) left.textContent = cardSays(card, ui2.now);
  const at2 = document.activeElement;
  const off = ui2.busy || Boolean(here.waits);
  if (off && at2 && box.contains(at2) && at2.dataset.f) box.dataset.back = at2.dataset.f;
  for (const el of box.querySelectorAll("button:not(.close), input")) el.disabled = ui2.busy || off && !el.closest(".line");
  if (!off && box.dataset.back) {
    if (!at2 || at2 === document.body || at2.id === "result") box.querySelector(`[data-f="${CSS.escape(box.dataset.back)}"]`)?.focus();
    delete box.dataset.back;
  }
  place(box, under);
}
function parts(here, card, line, s, ui2, old) {
  const act = (input, doing, done) => ui2.send({ input: { on: "m:here", ...input }, names: [], doing, anchor: "invite", ...done && { done } });
  const button2 = (text, cls, on) => {
    const b = Object.assign(element("button", cls, text), { type: "button" });
    b.dataset.f = text;
    b.addEventListener("click", on);
    return b;
  };
  const head = element("div", "head");
  const close = button2("\xD7", "close", ui2.close);
  close.setAttribute("aria-label", "Close");
  head.append(element("h2", "", ADD), close);
  const out = [head];
  if (line) {
    const code = element("code", "", line);
    out.push(element("p", "", PASTE));
    const row = element("div", "line");
    row.append(code, button2(s.copied === "yes" ? "Copied" : s.copied === "selected" ? "Selected: copy it with your keys" : "Copy", "quiet-btn", () => ui2.copy(code)));
    out.push(row);
  } else if (!old && offersLine(s, card, here)) {
    out.push(button2("Show the invite", "btn", () => act({ act: "machine-line" }, "Getting the invite\u2026")));
  }
  if (card && !old) out.push(element("p", "left"));
  if (card && !old && card.state !== "open" && here.acts.includes("machine-invite")) {
    out.push(button2("Make a new invite", "btn", () => act({ act: "machine-invite", kind: card.kind }, "Making the invite\u2026")));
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
    out.push(button2("End now", "faint-btn", () => act({ act: "machine-invite-end" }, "Ending the invite\u2026", "The invite is ended; machines already in stay in")));
  }
  return out;
}
var GAP = 8;
function place(box, under) {
  const sea2 = box.offsetParent;
  if (!under || !sea2) return;
  const o = sea2.getBoundingClientRect();
  const r = under.getBoundingClientRect();
  const width = Math.min(box.offsetWidth, sea2.clientWidth - 2 * GAP);
  box.style.left = `${Math.max(GAP, Math.min(sea2.clientWidth - width - GAP, r.left - o.left))}px`;
  box.style.top = `${r.bottom - o.top + GAP}px`;
}

// src/board/page/route.ts
var TOUCH = 3;
var CHIP_HEIGHT = 40;
var NEAR_CHIP = 4;
var NEAR_CARD = 6;
var FAR_CHIP = 10;
var FAR_CARD = 11;
var BETWEEN = 8;
var CLOSE_COST = 1.3;
var SHARED_COST = 4;
var TURN_COST = 60;
var EDGE = 4;
var CORNER = 16;
var SAME = 2.5;
var BESIDE = 5;
var SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
var nearOf = (r) => r.bottom - r.top < CHIP_HEIGHT ? NEAR_CHIP : NEAR_CARD;
var farOf = (r) => r.bottom - r.top < CHIP_HEIGHT ? FAR_CHIP : FAR_CARD;
var touches = (r, p) => p.x > r.left - TOUCH && p.x < r.right + TOUCH && p.y > r.top - TOUCH && p.y < r.bottom + TOUCH;
var holds = (r, o) => r.left <= o.left && r.right >= o.right && r.top <= o.top && r.bottom >= o.bottom;
var between = (a, b, walls) => walls.filter((w) => !holds(w, a) && !holds(w, b) && !holds(a, w) && !holds(b, w));
var edgesOf = ({ left, right, top, bottom }) => [
  { across: true, at: top, from: left, to: right, wide: true },
  { across: true, at: bottom, from: left, to: right, wide: true },
  { across: false, at: left, from: top, to: bottom, wide: true },
  { across: false, at: right, from: top, to: bottom, wide: true }
];
function keepRun(runs, p, q) {
  if (Math.abs(p.y - q.y) < SAME) runs.push({ across: true, at: (p.y + q.y) / 2, from: Math.min(p.x, q.x), to: Math.max(p.x, q.x) });
  else if (Math.abs(p.x - q.x) < SAME) runs.push({ across: false, at: (p.x + q.x) / 2, from: Math.min(p.y, q.y), to: Math.max(p.y, q.y) });
}
function heap() {
  const list = [];
  const swap = (i, j) => {
    const was = list[i];
    list[i] = list[j];
    list[j] = was;
  };
  return {
    push(item) {
      let i = list.push(item) - 1;
      for (let up = i - 1 >> 1; i > 0 && list[i].cost < list[up].cost; i = up, up = i - 1 >> 1) swap(i, up);
    },
    pop() {
      const top = list[0];
      const last = list.pop();
      if (!list.length || !last) return top;
      list[0] = last;
      for (let i = 0; ; ) {
        const [l, r] = [2 * i + 1, 2 * i + 2];
        let least = i;
        if (l < list.length && list[l].cost < list[least].cost) least = l;
        if (r < list.length && list[r].cost < list[least].cost) least = r;
        if (least === i) return top;
        swap(i, least);
        i = least;
      }
    }
  };
}
var lanes = (values, max) => [...new Set(values.map(Math.round))].filter((v) => v >= EDGE && v <= max - EDGE).sort((a, b) => a - b);
function costs(xs, ys, walls, taken) {
  const [wide, high] = [xs.length, ys.length];
  const at2 = (i, j) => i * high + j;
  const right = new Float64Array(wide * high).fill(1);
  const down = new Float64Array(wide * high).fill(1);
  const around = (r, by, cost) => {
    for (let i = 0; i < wide && xs[i] < r.right + by; i++) for (let j = 0; j < high && ys[j] < r.bottom + by; j++) {
      if (ys[j] > r.top - by && xs[i + 1] > r.left - by) right[at2(i, j)] = cost;
      if (xs[i] > r.left - by && ys[j + 1] > r.top - by) down[at2(i, j)] = cost;
    }
  };
  for (const r of walls) around(r, farOf(r) - 1, CLOSE_COST);
  for (const r of taken) {
    const [lines, along, cost] = r.across ? [ys, xs, right] : [xs, ys, down];
    lines.forEach((line, n) => {
      if (Math.abs(r.at - line) >= (r.wide ? BESIDE : SAME)) return;
      for (let m = 0; m + 1 < along.length && along[m] < r.to; m++) {
        const k = r.across ? at2(m, n) : at2(n, m);
        if (along[m + 1] > r.from && cost[k] < SHARED_COST) cost[k] *= SHARED_COST;
      }
    });
  }
  for (const r of walls) around(r, TOUCH, 0);
  return (i, j, i2, j2) => (j === j2 ? right : down)[at2(Math.min(i, i2), Math.min(j, j2))];
}
function wayRound(a, b, { walls, zones, width, height }, runs) {
  const all = [...between(a, b, walls), a, b];
  const mid = (r) => ({ x: Math.round((r.left + r.right) / 2), y: Math.round((r.top + r.bottom) / 2) });
  const [ma, mb] = [mid(a), mid(b)];
  const beside = (low, high) => [
    ...all.flatMap((r) => [r[low] - nearOf(r), r[low] - farOf(r), r[high] + nearOf(r), r[high] + farOf(r)]),
    ...zones.flatMap((r) => [r[low] - BETWEEN, r[high] + BETWEEN])
  ];
  const taken = [...runs, ...zones.flatMap(edgesOf)];
  const xs = lanes([...beside("left", "right"), ma.x, mb.x], width);
  const ys = lanes([...beside("top", "bottom"), ma.y, mb.y], height);
  const door = (r, m, [dx, dy]) => {
    const edge2 = { x: dx ? dx > 0 ? r.right : r.left : m.x, y: dy ? dy > 0 ? r.bottom : r.top : m.y };
    return { edge: edge2, i: xs.indexOf(Math.round(edge2.x + dx * nearOf(r))), j: ys.indexOf(Math.round(edge2.y + dy * nearOf(r))) };
  };
  const costOf = costs(xs, ys, all, taken);
  const left = (i, j) => {
    const [x, y, n] = [xs[i], ys[j], nearOf(b) + 1];
    return Math.max(0, b.left - n - x, x - b.right - n) + Math.max(0, b.top - n - y, y - b.bottom - n);
  };
  const queue = heap();
  const idOf = (i, j, d) => (i * ys.length + j) * SIDES.length + d;
  const ends2 = /* @__PURE__ */ new Map();
  SIDES.forEach((side2, d) => {
    const out = door(a, ma, side2);
    if (out.i >= 0 && out.j >= 0 && !all.some((r) => touches(r, { x: xs[out.i], y: ys[out.j] }))) queue.push({ i: out.i, j: out.j, d, spent: 0, cost: left(out.i, out.j) });
    const into = door(b, mb, side2);
    if (into.i >= 0 && into.j >= 0) ends2.set(idOf(into.i, into.j, d ^ 1), into.edge);
  });
  const done = /* @__PURE__ */ new Set();
  for (let s = queue.pop(); s; s = queue.pop()) {
    const id = idOf(s.i, s.j, s.d);
    if (done.has(id)) continue;
    done.add(id);
    const end = ends2.get(id);
    if (end) {
      const points = [end];
      let first = s;
      for (let p = s; p; p = p.was) {
        points.unshift({ x: xs[p.i], y: ys[p.j] });
        first = p;
      }
      points.unshift(door(a, ma, SIDES[first.d]).edge);
      const way = points.filter((p, i) => {
        const [u, v] = [points[i - 1], points[i + 1]];
        return !u || !v || !(u.x === p.x && p.x === v.x || u.y === p.y && p.y === v.y);
      });
      way.forEach((p, i) => {
        const q = way[i + 1];
        if (q) keepRun(runs, p, q);
      });
      return way;
    }
    SIDES.forEach(([dx, dy], d) => {
      if (d === (s.d ^ 1)) return;
      const [i, j] = [s.i + dx, s.j + dy];
      if (!(i in xs) || !(j in ys) || done.has(idOf(i, j, d))) return;
      const cost = costOf(s.i, s.j, i, j);
      if (!cost) return;
      const spent = s.spent + (Math.abs(xs[i] - xs[s.i]) + Math.abs(ys[j] - ys[s.j])) * cost + (d === s.d ? 0 : TURN_COST);
      queue.push({ i, j, d, was: s, spent, cost: spent + left(i, j) });
    });
  }
  return void 0;
}
var gap = (p, q) => Math.hypot(q.x - p.x, q.y - p.y);
var toward = (p, q, by) => {
  const d = gap(p, q) || 1;
  return { x: p.x + (q.x - p.x) * by / d, y: p.y + (q.y - p.y) * by / d };
};
function roundPath(way) {
  return way.map((p, i) => {
    const [u, v] = [way[i - 1], way[i + 1]];
    if (!u) return `M${p.x} ${p.y}`;
    if (!v) return `L${p.x} ${p.y}`;
    const r = Math.min(CORNER, gap(u, p) / 2, gap(p, v) / 2);
    const [s, e] = [toward(p, u, r), toward(p, v, r)];
    return `L${s.x} ${s.y}Q${p.x} ${p.y} ${e.x} ${e.y}`;
  }).join("");
}
function middle(way) {
  let best = [way[0], way[1]];
  way.forEach((p, i) => {
    const q = way[i + 1];
    if (q && gap(p, q) > gap(...best)) best = [p, q];
  });
  return { x: (best[0].x + best[1].x) / 2, y: (best[0].y + best[1].y) / 2 };
}

// src/board/page/lines.ts
var LOOP = 48;
var DIP = 24;
var ACROSS_MIN = 40;
var DRAW_MS = 750;
var FADE_MS = 5200;
var HOLD = 0.6;
var WALLS = "#zones .card, #low .card, #low .pill, #zones .fold .pill, #machines > .zone, #machines > .zone > :not(.pills, .port), #top, #asks > *, #note, #empty";
var WORDS = "#zones h2, #idle h2";
function groundOf(sea2) {
  const o = sea2.getBoundingClientRect();
  const words = [...sea2.querySelectorAll(WORDS)].map((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range;
  });
  const on = (all) => all.map((x) => x.getBoundingClientRect()).filter((r) => r.width && r.height).map((r) => ({ left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top }));
  return { walls: on([...sea2.querySelectorAll(WALLS), ...words]), zones: on([...sea2.querySelectorAll("#zones > .zone, #idle, #machines > .zone")]), width: sea2.clientWidth, height: sea2.scrollHeight };
}
function boxesOf(origin, cards) {
  const o = origin.getBoundingClientRect();
  const out = /* @__PURE__ */ new Map();
  for (const [key, el] of cards) {
    if (!el.isConnected || !el.offsetParent) continue;
    const r = el.getBoundingClientRect();
    out.set(key, { left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top, side: sideOf(el) });
  }
  return out;
}
var sideOf = (el) => el.classList.contains("mach") ? "zone" : el.classList.contains("left") ? "left" : el.classList.contains("hub") ? "mid" : "right";
var cy = (b) => (b.top + b.bottom) / 2;
function curve(a, b) {
  if (a.side === "zone" && b.side === "zone") {
    const ax = (a.left + a.right) / 2;
    const bx = (b.left + b.right) / 2;
    if (b.top >= a.bottom || a.top >= b.bottom) {
      const [u, v] = b.top >= a.bottom ? [a, b] : [b, a];
      const m2 = (v.top - u.bottom) / 2;
      const [ux, vx] = u === a ? [ax, bx] : [bx, ax];
      return [ux, u.bottom, ux, u.bottom + m2, vx, v.top - m2, vx, v.top];
    }
    const low = Math.max(a.bottom, b.bottom) + DIP;
    return [ax, a.bottom, ax, low, bx, low, bx, b.bottom];
  }
  if (Math.abs(a.left - b.left) < ACROSS_MIN / 2 && Math.abs(a.right - b.right) < ACROSS_MIN / 2) {
    const out = a.side === "left";
    const x = out ? a.right : a.left;
    const d = out ? LOOP : -LOOP;
    return [x, cy(a), x + d, cy(a), x + d, cy(b), x, cy(b)];
  }
  const right = b.left > a.left;
  const x1 = right ? a.right : a.left;
  const x2 = right ? b.left : b.right;
  if (Math.abs(x2 - x1) < ACROSS_MIN || (right ? x2 < x1 : x2 > x1)) {
    const down = b.top > a.top;
    const y1 = down ? a.bottom : a.top;
    const y2 = down ? b.top : b.bottom;
    const ax = (a.left + a.right) / 2;
    const bx = (b.left + b.right) / 2;
    const m2 = (y2 - y1) / 2;
    return [ax, y1, ax, y1 + m2, bx, y2 - m2, bx, y2];
  }
  const m = (x2 - x1) / 2;
  return [x1, cy(a), x1 + m, cy(a), x2 - m, cy(b), x2, cy(b)];
}
var at = (p, t, axis) => {
  const [a, b, c, d] = p.filter((_, j) => j % 2 === axis);
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
};
var TENTHS = 10;
var HALF = 0.5;
var LOOKS = 48;
var tenth = (n) => Math.round(n * TENTHS) / TENTHS;
var pathOf = (p) => `M${tenth(p[0])} ${tenth(p[1])}C${p.slice(2).map(tenth).join(" ")}`;
function plain(a, b, walls) {
  const p = curve(a, b);
  const inWay = between(a, b, walls);
  const [x1, y1, , , , , x2, y2] = p;
  const spots = Array.from({ length: LOOKS }, (_, i) => ({ x: at(p, i / LOOKS, 0), y: at(p, i / LOOKS, 1) }));
  if (spots.some((spot) => inWay.some((w) => touches(w, spot)))) return void 0;
  return { d: pathOf(p), mid: { x: at(p, HALF, 0), y: at(p, HALF, 1) }, ends: [{ x: x1, y: y1 }, { x: x2, y: y2 }] };
}
function round(a, b, ground, runs) {
  const way = wayRound(a, b, ground, runs);
  return way ? { d: roundPath(way), mid: middle(way) } : plain(a, b, []);
}
var inOrder = (ties) => ties.map((tie) => ({ ...tie, at: 0 })).sort((x, y) => `${x.a}|${x.b}` < `${y.a}|${y.b}` ? -1 : 1);
function routesOf(ties, boxes, ground) {
  const drawn = ties.flatMap((tie) => {
    const [a, b] = [boxes.get(tie.a), boxes.get(tie.b)];
    return a && b ? [{ tie, a, b, line: plain(a, b, ground.walls) }] : [];
  });
  const runs = [];
  for (const { line } of drawn) if (line) keepRun(runs, ...line.ends);
  return drawn.map(({ tie, a, b, line }) => {
    const { d, mid } = line ?? round(a, b, ground, runs);
    return { a: tie.a, b: tie.b, d, mid, tie };
  });
}
var CLASS = { talk: "old", link: "tie", wire: "tie", asking: "asking" };
function linesMarkup(routes, lit, hueOf2) {
  const order = [...routes].sort((x, y) => Number(x.tie.kind !== "talk") - Number(y.tie.kind !== "talk"));
  return order.map((r) => {
    const on = lit !== void 0 && (r.a === lit || r.b === lit);
    const cls = `${CLASS[r.tie.kind]}${r.tie.waiting ? " waiting" : ""}${on ? " lit" : ""}`;
    const hue = r.tie.kind === "talk" ? ` data-hue="${hueOf2(r.a)}"` : "";
    return `<path class="${cls}" data-a="${r.a}" data-b="${r.b}" d="${r.d}"${hue}/>`;
  }).join("");
}
var SVG2 = "http://www.w3.org/2000/svg";
function run(svg, d, back, landed) {
  const path = document.createElementNS(SVG2, "path");
  path.setAttribute("class", "new");
  path.setAttribute("d", d);
  svg.append(path);
  const length = path.getTotalLength();
  path.style.strokeDasharray = String(length);
  path.animate([{ strokeDashoffset: back ? -length : length }, { strokeDashoffset: 0 }], { duration: DRAW_MS, easing: "ease-in-out" });
  path.animate([{ opacity: 1 }, { opacity: 1, offset: HOLD }, { opacity: 0 }], { duration: FADE_MS, fill: "forwards" }).onfinish = () => path.remove();
  const dot = document.createElementNS(SVG2, "circle");
  dot.setAttribute("class", "pkt");
  dot.setAttribute("r", "5");
  dot.style.offsetPath = `path("${d}")`;
  svg.append(dot);
  dot.animate([{ offsetDistance: back ? "100%" : "0%" }, { offsetDistance: back ? "0%" : "100%" }], { duration: DRAW_MS, easing: "ease-in-out", fill: "forwards" }).onfinish = () => {
    dot.remove();
    landed();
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
var HOLD_MS = 450;
var ARROWS = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
var near = (event) => ({ x: event.clientX + NEAR_X, y: event.clientY + NEAR_Y });
var boxOf = (el) => {
  const r = el.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, side: sideOf(el) };
};
function edge(r, x, middle2) {
  const out = x < r.left || x > r.right ? x > r.right : r.left + r.width / 2 < middle2;
  return { x: out ? r.right : r.left, y: r.top + r.height / 2, ux: out ? 1 : -1 };
}
var tipHolds = (from2) => from2.el.isConnected && from2.el.getClientRects().length > 0 && from2.el.dataset.tip === from2.tip;
function linker(box, fenced, host2) {
  const bar = element("div", "pickbar");
  bar.hidden = true;
  const layer = element("div", "picks");
  layer.hidden = true;
  box.prepend(bar);
  box.append(layer);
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
  let held;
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
  const machine = (key) => host2.board()?.machines?.find((m) => m.key === key);
  const machineDrag = () => pick?.from === "m:here";
  const called = (key) => box.querySelector(`[data-chip="${CSS.escape(key)}"]`)?.firstChild?.textContent ?? host2.name(key);
  const gripOf2 = (key) => box.querySelector(key === "m:here" ? "[data-machine-grip]" : `[data-grip="${CSS.escape(key)}"]`);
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
    const sel = machineDrag() ? "#machines > .zone[data-key]" : "#zones .card[data-key], #idle .card[data-key], [data-more][aria-expanded=false], #machines [data-chip]";
    for (const el of box.querySelectorAll(sel)) {
      const key = el.dataset.key ?? el.dataset.project ?? el.dataset.chip;
      if (key && el.offsetParent) out.push({ key, el });
    }
    return out;
  }
  function reachTo(key) {
    if (machineDrag()) {
      const m = machine(key);
      if (!m || key === "m:here") return { why: "That is this machine." };
      if (machine("m:here")?.waits) return { why: "No session here can do that now. Try again in a moment." };
      if (m.acts.includes("machine-invite")) return { act: "introduce", words: `Invite ${m.name}` };
      if (m.acts.includes("machine-join")) return { act: "introduce", words: `Connect this machine to ${m.name}` };
      return { why: m.state === "blocked" ? `You blocked ${m.name}: unblock it first.` : m.hosts && machine("m:here")?.state === "alone" ? `Press Invite on ${m.name}.` : m.inviter ? `${m.inviter} can invite it.` : m.invited?.state === "open" ? `Waiting for ${m.name} to press Accept.` : m.state === "found" ? `It is on another Tailscale account: press ${ADD} there and paste what it shows here.` : "It is already one of these machines." };
    }
    const from2 = party(pick.from);
    const to = party(key);
    if (from2 && to) return reachOf(from2, to);
    const more = box.querySelector(`[data-project="${CSS.escape(key)}"]`)?.dataset.more;
    if (more) return { act: "unfold", words: more };
    if (!from2 || host2.board()?.apps?.some((a) => a.key === key)) return { why: "An app asks to pair by itself; it cannot be linked from here." };
    return { why: `it needs no link. Tell ${named(from2)} what to ask it.` };
  }
  function paint() {
    if (tipped && !tipHolds(tipped)) hide();
    const board = host2.board();
    const from2 = pick && (machineDrag() ? machine(pick.from) : party(pick.from));
    if (!pick || !board || !from2) {
      if (pick) end(false);
      return;
    }
    const origin = box.getBoundingClientRect();
    const seen = /* @__PURE__ */ new Set();
    for (const { key, el } of spots()) {
      if (seen.has(key)) continue;
      seen.add(key);
      const result = reachTo(key);
      let button2 = picks.get(key);
      if (!button2) {
        button2 = element("button", "pick");
        button2.type = "button";
        button2.dataset.pick = key;
        picks.set(key, button2);
        layer.append(button2);
      }
      const r = el.getBoundingClientRect();
      const can = !("why" in result);
      const self2 = key === from2.key;
      button2.className = `pick ${self2 ? "self" : can ? "can" : "no"}`;
      Object.assign(button2.style, { left: `${r.left - origin.left}px`, top: `${r.top - origin.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      const words = "why" in result ? `${called(key)}: ${result.why}` : result.words;
      button2.dataset.tip = words;
      button2.setAttribute("aria-label", can ? words : `${called(key)}: not this one. ${"why" in result ? result.why : ""}`);
      if (can) button2.removeAttribute("aria-disabled");
      else button2.setAttribute("aria-disabled", "true");
      button2.tabIndex = self2 ? -1 : 0;
    }
    for (const [key, button2] of picks) if (!seen.has(key)) {
      button2.remove();
      picks.delete(key);
    }
  }
  function start(from2, keys) {
    pick = { from: from2, keys };
    const name = host2.name(from2);
    bar.replaceChildren(
      element("span", "say", machineDrag() ? keys ? "Connect this machine: pick a machine, then press Enter." : "Connect this machine: let go on a machine." : keys ? `Link ${name}: press a session, or pick one with the arrows and press Enter.` : `Link ${name}: let go on a session.`),
      Object.assign(element("button", "stop", "Stop"), { type: "button" })
    );
    bar.hidden = !keys;
    layer.hidden = false;
    box.classList.add("picking");
    if (keys) for (const el of fenced) el.inert = true;
    paint();
    if (keys) (layer.querySelector(".pick.can") ?? layer.querySelector(".pick.no") ?? bar.querySelector(".stop"))?.focus();
  }
  function hold(key) {
    if (held?.key === key) return;
    clearTimeout(held?.timer);
    held = void 0;
    if (!key) return;
    const result = reachTo(key);
    if (!("why" in result) && result.act === "unfold") held = { key, timer: setTimeout(() => {
      held = void 0;
      if (drag && pick) host2.unfold(key);
    }, HOLD_MS) };
  }
  function end(refocus) {
    hold(void 0);
    const from2 = pick?.from;
    if (pick) queueMicrotask(() => document.dispatchEvent(new Event("board-redraw")));
    pick = void 0;
    drag = void 0;
    for (const el of fenced) el.inert = false;
    bar.hidden = true;
    layer.hidden = true;
    layer.replaceChildren();
    picks.clear();
    box.classList.remove("picking");
    ghost.style.display = "none";
    hide();
    if (refocus && from2) gripOf2(from2)?.focus();
  }
  function choose(key) {
    if (!pick) return;
    const result = reachTo(key);
    if ("why" in result) {
      say(`${called(key)}: ${result.why}`);
      return;
    }
    if (result.act === "unfold") {
      const had = new Set(picks.keys());
      host2.unfold(key);
      [...picks].find(([k, b]) => !had.has(k) && b.classList.contains("can"))?.[1].focus();
      return;
    }
    if (machineDrag()) {
      const m = machine(key);
      end(false);
      host2.connect(m);
      return;
    }
    const from2 = party(pick.from);
    const to = party(key);
    if (!from2 || !to) return;
    end(false);
    host2.drop(from2, to, result);
  }
  const over2 = (x, y) => document.elementFromPoint(x, y)?.closest(".pick")?.dataset.pick;
  box.addEventListener("pointerdown", (event) => {
    const el = event.target.closest(".port:not(.off)");
    if (!el || event.button !== 0 || host2.busy()) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, from: el.dataset.grip ?? el.dataset.machineGrip };
  });
  box.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_PX) return;
      drag.moved = true;
      start(drag.from, false);
      ghost.style.display = "";
    }
    const key = over2(event.clientX, event.clientY);
    const hit = key ? picks.get(key) : void 0;
    const ownEl = gripOf2(drag.from)?.closest(".card, .zone");
    const hitEl = key ? spots().find((s) => s.key === key)?.el : void 0;
    if (ownEl && hitEl) {
      const o = box.getBoundingClientRect();
      const on = (el) => {
        const b = boxOf(el);
        return { left: b.left - o.left, right: b.right - o.left, top: b.top - o.top, bottom: b.bottom - o.top, side: b.side };
      };
      beam.setAttribute("d", pathOf(curve(on(ownEl), on(hitEl))));
      beam.setAttribute("transform", `translate(${o.left} ${o.top})`);
    } else {
      const o = box.getBoundingClientRect();
      beam.removeAttribute("transform");
      const a = ownEl ? edge(ownEl.getBoundingClientRect(), event.clientX, o.left + o.width / 2) : { x: drag.x, y: drag.y, ux: 0 };
      const bend = Math.max(BEND_MIN, Math.abs(event.clientX - a.x) / 2);
      beam.setAttribute("d", `M${a.x} ${a.y}C${a.x + a.ux * bend} ${a.y} ${event.clientX} ${event.clientY} ${event.clientX} ${event.clientY}`);
    }
    for (const [k, button2] of picks) button2.classList.toggle("over", k === key);
    hold(key);
    const group = key ? box.querySelector(`[data-more][data-project="${CSS.escape(key)}"]`) : void 0;
    const tipWords = key ? picks.get(key)?.dataset.tip : void 0;
    const words = tipWords && group ? `${tipWords}: hold here` : tipWords;
    if (words && hit) show(words, hit);
    else show(machineDrag() ? "Let go on a machine" : "Let go on a session to link it", near(event));
  });
  const release = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const moved = drag.moved;
    drag = void 0;
    if (!moved) return;
    swallow = true;
    const key = event.type === "pointerup" ? over2(event.clientX, event.clientY) : void 0;
    const result = key && pick ? reachTo(key) : void 0;
    if (result && !("why" in result) && result.act === "unfold") {
      hold(void 0);
      ghost.style.display = "none";
      hide();
      start(pick.from, true);
    }
    if (key && result && !("why" in result)) choose(key);
    else end(false);
  };
  box.addEventListener("pointerup", release);
  box.addEventListener("pointercancel", release);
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
      const from2 = gripEl.dataset.grip ?? gripEl.dataset.machineGrip;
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
    const el = event.target.closest?.(event.type === "pointerover" ? ".port, .pick, .cut, .tag" : ".port, .pick, .cut, .tag, .card .t");
    if (!el?.dataset.tip || drag) return;
    if (event.type === "focusin" && !el.matches(":focus-visible")) return;
    if (el.classList.contains("pick")) say(pick?.keys && el.classList.contains("can") ? `${el.dataset.tip}: press Enter` : el.dataset.tip);
    else show(el.dataset.tip, el);
  };
  document.addEventListener("focusin", tipFor);
  document.addEventListener("pointerover", tipFor);
  document.addEventListener("click", (event) => {
    const t = event.target.closest?.(".card .t");
    if (t?.dataset.tip && !drag) show(t.dataset.tip, t);
  });
  document.addEventListener("focusout", () => {
    if (!drag && !pull) hide();
  });
  document.addEventListener("pointerout", (event) => {
    if (!drag && !pull && event.target.closest?.(".port, .pick, .cut, .tag")) hide();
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
  box.addEventListener("pointerdown", (event) => {
    const el = event.target.closest(".cut");
    if (!el || event.button !== 0) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    pulledFrom = void 0;
    pull = { id: event.pointerId, x: event.clientX, y: event.clientY, el, pulled: false, moved: false };
  });
  box.addEventListener("pointermove", (event) => {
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
  box.addEventListener("pointerup", letGo);
  box.addEventListener("pointercancel", letGo);
  box.addEventListener("click", (event) => {
    const el = event.target.closest(".cut, .unlink");
    if (!el) return;
    if (el === pulledFrom) {
      pulledFrom = void 0;
      return;
    }
    cutFrom(el);
  });
  return { paint, picking: () => pick !== void 0, end: () => end(false) };
}

// src/board/page/cards.ts
var RESTART = "Its messages show here once it restarts: in its terminal, quit, then run claude --resume. It keeps the conversation.";
function whyNot(party) {
  if (party.kind === "claude") return gripWhy(party);
  if (party.kind === "agent") return "It runs inside another session; link that session instead.";
  return party.pairs ? void 0 : "ShipGang cannot see this terminal's conversation, so it cannot be linked.";
}
function partyLine(party, board, names, now) {
  const since = party.since === void 0 ? "" : lasted(now - party.since);
  const pair = (board.pairs ?? []).find((p) => p.to.key === party.key && (p.state === "joined" || p.state === "waiting"));
  const under = party.under ? `in ${names.get(party.under) ?? party.under} \xB7 ` : "";
  if (pair) return `${pair.state === "waiting" ? "linking to" : "linked to"} ${names.get(pair.from) ?? pair.from}`;
  if (party.state === "working") return `${under}working${since}`;
  if (party.state === "waiting") return `${under}waits for you${party.opens ? "" : party.under ? " there" : " in its terminal"}${since}`;
  return `${under}idle${since}`;
}
function port(party, name) {
  if (party.kind !== "claude" || !party.live) return [];
  const why = gripWhy(party);
  const button2 = element("button", why ? "port off" : "port");
  button2.type = "button";
  button2.dataset.grip = party.key;
  if (why) {
    button2.setAttribute("aria-disabled", "true");
    button2.dataset.tip = why;
    button2.setAttribute("aria-label", `Link ${name}: not now. ${why}`);
  } else {
    button2.dataset.tip = "Drag onto another session, or press and pick one";
    button2.setAttribute("aria-label", `Link ${name} with another session`);
  }
  return [button2];
}
function shell(el, look, state2) {
  el.className = `card ${state2}${look.hub ? " hub" : ""}${look.side === "left" ? " left" : ""}`;
  el.style.setProperty("--hue", String(look.hue));
}
function partyCard(party, name, line, look) {
  const state2 = party.state === "working" ? "work" : party.state === "waiting" ? "wait" : "rest";
  const why = whyNot(party);
  return {
    key: party.key,
    sig: [name, line, state2, look.side, look.hub, look.hue, look.unheard, party.live, party.takes, party.opens, why, party.agent].join("|"),
    make: () => element("div", "card"),
    mark: (el) => el.classList.toggle("lit", look.hovered),
    fill: (el) => {
      shell(el, look, state2);
      const main = element("button", party.opens ? "t opens" : "t");
      main.type = "button";
      main.dataset.party = party.key;
      main.dataset.roam = "";
      main.title = party.opens ? `Press to open ${party.name}'s terminal. Pointing lights what it said.` : `${party.name} has no terminal here to open. Pointing lights what it said.`;
      if (why) main.dataset.tip = why;
      main.append(element("b", "", name), element("small", "", line));
      if (party.opens) main.append(Object.assign(element("span", "go", "Open terminal"), { ariaHidden: "true" }));
      const av = element("span", "av");
      av.append(markOf(party));
      const tag = look.unheard ? [Object.assign(element("button", "tag", "messages not shown"), { type: "button", title: RESTART })] : [];
      for (const t of tag) {
        t.dataset.tip = RESTART;
        t.setAttribute("aria-label", `${name}: messages not shown. ${RESTART}`);
      }
      el.replaceChildren(av, main, ...tag, ...port(party, name));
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
function appCard(app, names, now, look) {
  const line = wireWords(app, names, now);
  const live = app.wires.some((w) => w.connected);
  const asks = app.wires.some((w) => w.state === "asking") ? " asks" : "";
  return {
    key: app.key,
    sig: [app.name, line, live, asks, look.side, look.hue].join("|"),
    make: () => element("div", "card"),
    fill: (el) => {
      shell(el, look, `rest app${live ? "" : " off"}${asks}`);
      const av = element("span", "av");
      av.append(icon("app"));
      const main = element("span", "t");
      main.append(element("b", "", app.name), element("small", "", line));
      el.replaceChildren(av, main);
    }
  };
}
var asksWords = (asks, now) => `asks${lasted(now - asks, ", waiting ")}`;
function contactCard(contact, now, look) {
  const line = contact.asks ? asksWords(contact.asks, now) : `${contact.supplier ? `${contact.supplier} \xB7 ` : ""}talked ${agoShort(now - contact.at)}`;
  return {
    key: contact.key,
    sig: [contact.name, line, look.side, look.hue].join("|"),
    make: () => element("div", "card"),
    fill: (el) => {
      shell(el, look, contact.asks ? "wait contact" : "rest contact");
      const av = element("span", "av");
      av.append(icon("contact"));
      const main = element("span", "t");
      main.append(element("b", "", contact.name), element("small", "", line));
      el.replaceChildren(av, main);
    }
  };
}

// src/board/page/zones.ts
var ACTIVE_MINUTES = 30;
var ACTIVE_MS = ACTIVE_MINUTES * MINUTE;
var ZONE_IDLE_MAX = 6;
var ZONE_IDLE_NARROW = 3;
var HUES = "255 305 140 0 280 330 115 225".split(" ").map(Number);
var DJB2 = 33;
var JUST_AFTER = 0.5;
var HUB_LEAD = 2;
var OUTSIDE = "z:*";
var chipKey = (machine, session) => `${machine}/${session}`;
var spotOf = (c) => c.in ? chipKey(c.in.machine, c.in.session) : c.key;
var zoneKey = (project) => `z:${project}`;
var memory = () => ({ rank: /* @__PURE__ */ new Map(), sides: /* @__PURE__ */ new Map(), hubs: /* @__PURE__ */ new Map(), late: /* @__PURE__ */ new Map(), frames: /* @__PURE__ */ new Map() });
var KEPT = "shipgang.board.memory";
var SIDES2 = /* @__PURE__ */ new Set(["left", "mid", "right"]);
function keptMemory(store2) {
  const mem2 = memory();
  try {
    const kept = JSON.parse(store2?.getItem(KEPT) ?? "{}");
    for (const [k, v] of kept.rank ?? []) if (typeof v === "number") mem2.rank.set(k, v);
    for (const [k, v] of kept.sides ?? []) if (SIDES2.has(v)) mem2.sides.set(k, v);
    for (const [k, v] of kept.hubs ?? []) if (typeof v === "string") mem2.hubs.set(k, v);
  } catch {
  }
  return mem2;
}
function keepMemory(mem2, store2, keys, was) {
  const text = JSON.stringify({ rank: [...mem2.rank].filter(([k]) => keys.has(k)), sides: [...mem2.sides].filter(([k]) => keys.has(k)), hubs: [...mem2.hubs].filter(([, v]) => keys.has(v)) });
  if (text === was) return was;
  try {
    store2?.setItem(KEPT, text);
  } catch {
  }
  return text;
}
function hueOf(name) {
  let h = 5381;
  for (const c of name) h = h * DJB2 + c.charCodeAt(0) >>> 0;
  return HUES[h % HUES.length];
}
var ends = (row) => row.from.startsWith(GONE) ? [] : row.to.flatMap((to) => to.key ? [[row.from, to.key]] : []);
function tiesOf(board, now) {
  const out = /* @__PURE__ */ new Map();
  const spots = new Map((board.contacts ?? []).map((c) => [c.key, spotOf(c)]));
  const at2 = (key) => spots.get(key) ?? key;
  const put = (tie) => {
    const id = [tie.a, tie.b].sort().join("|");
    const had = out.get(id);
    if (!had || had.kind === "talk" && tie.kind !== "talk" || had.kind === tie.kind && had.at < tie.at) out.set(id, tie);
  };
  for (const row of board.talk) if (now - row.at < ACTIVE_MS) {
    for (const [a, b] of ends(row)) if (a !== b) {
      const [x, y] = spots.has(a) || !spots.has(b) && b < a ? [b, a] : [a, b];
      put({ a: at2(x), b: at2(y), kind: "talk", at: row.at });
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
var weightOf = (p, now) => !p || p.state === "quiet" ? 0 : p.state === "waiting" && p.since !== void 0 && now - p.since >= DAY ? 1 : 2;
var others = (board) => [...(board.apps ?? []).map((a) => a.key), ...(board.contacts ?? []).filter((c) => !c.in).map((c) => c.key)];
function boardLayout(board, mem2, open2, now, idleMax = ZONE_IDLE_MAX) {
  const ties = tiesOf(board, now);
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const partners = /* @__PURE__ */ new Map();
  for (const tie of ties) for (const [x, y] of [[tie.a, tie.b], [tie.b, tie.a]]) partners.set(x, (partners.get(x) ?? /* @__PURE__ */ new Set()).add(y));
  const tied = (key) => (partners.get(key)?.size ?? 0) > 0;
  const projectOf = new Map(board.parties.map((p) => [p.key, p.project]));
  const talksHome = (p) => [...partners.get(p.key) ?? []].some((k) => projectOf.get(k) === p.project);
  const active = new Set(board.parties.filter((p) => p.state !== "quiet" || talksHome(p)).map((p) => p.project));
  const fresh = [...board.parties].filter((p) => !mem2.rank.has(p.key)).sort((a, b) => weightOf(b, now) - weightOf(a, now) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  let top = Math.max(-1, ...mem2.rank.values());
  const meet = (key) => {
    if (!mem2.rank.has(key)) mem2.rank.set(key, ++top);
  };
  for (const p of fresh) meet(p.key);
  const cards = others(board);
  for (const key of cards) meet(key);
  const rank = (key) => mem2.rank.get(key) ?? Infinity;
  for (const p of [...board.parties].sort((a, b) => rank(a.key) - rank(b.key))) {
    const near2 = [...partners.get(p.key) ?? []];
    if (near2.length && !active.has(p.project) && !near2.some((k) => cards.includes(k) || active.has(projectOf.get(k) ?? ""))) active.add(p.project);
  }
  const zoneOf = /* @__PURE__ */ new Map();
  for (const p of board.parties) if (active.has(p.project)) zoneOf.set(p.key, zoneKey(p.project));
  const follow = (key) => {
    if (zoneOf.has(key)) return;
    const under = parties.get(key)?.under;
    const near2 = [...under ? [under] : [], ...[...partners.get(key) ?? []].sort((a, b) => rank(a) - rank(b))].find((k) => zoneOf.has(k) && parties.has(k));
    zoneOf.set(key, near2 ? zoneOf.get(near2) : OUTSIDE);
  };
  for (const p of board.parties) if (!zoneOf.has(p.key) && (tied(p.key) || p.under && zoneOf.has(p.under))) follow(p.key);
  for (const key of cards) follow(key);
  const hosts = /* @__PURE__ */ new Map();
  for (const [key, zone2] of zoneOf) hosts.set(zone2, [...hosts.get(zone2) ?? [], key]);
  const members = /* @__PURE__ */ new Map();
  for (const [zone2, keys] of hosts) {
    const guests = [...new Set(keys.flatMap((k) => {
      const p = parties.get(k);
      return p ? [zoneKey(p.project)] : [];
    }))].filter((z) => z !== zone2);
    const was = mem2.frames.get(zone2);
    const frame = zone2 !== OUTSIDE && was && guests.includes(was) && !hosts.has(was) && !members.has(was) ? was : zone2;
    members.set(frame, keys);
    if (zone2 !== OUTSIDE && frame === zone2) for (const g of guests) mem2.frames.set(g, frame);
  }
  for (const zone2 of members.keys()) meet(zone2);
  for (const zone2 of mem2.late.keys()) if (!members.has(zone2)) mem2.late.delete(zone2);
  for (const [zone2, keys] of members) if (!mem2.late.has(zone2)) mem2.late.set(zone2, keys.some((k) => parties.has(k)) && !keys.some((k) => weightOf(parties.get(k), now) === 2 || tied(k)));
  const late = (zone2) => Number(mem2.late.get(zone2));
  const zones = [...members].sort((a, b) => late(a[0]) - late(b[0]) || rank(a[0]) - rank(b[0])).map(([key, keys]) => zoneLayout(key, keys, parties, partners, (k) => zoneOf.has(k), mem2, open2, now, idleMax));
  const pills = /* @__PURE__ */ new Map();
  for (const p of board.parties) if (!zoneOf.has(p.key)) pills.set(p.project, [...pills.get(p.project) ?? [], p]);
  const pillList = [...pills].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1)).map(([project, list]) => ({ key: `project:${project}`, label: project, hue: hueOf(project), parties: list.sort((a, b) => rank(a.key) - rank(b.key)) }));
  return { zones, pills: pillList, ties };
}
var NAMED_MAX = 3;
function titleOf(own, projects) {
  const names = [own, ...[...new Set(projects)].filter((p) => p !== own).sort()];
  return (names.length <= NAMED_MAX + 1 ? names : [...names.slice(0, NAMED_MAX), `${names.length - NAMED_MAX} more`]).join(", ");
}
function zoneLayout(key, keys, parties, partners, carded, mem2, open2, now, idleMax) {
  const rank = (k) => mem2.rank.get(k) ?? Infinity;
  const label = key === OUTSIDE ? "Apps and contacts" : key.slice(2);
  const people = keys.filter((k) => parties.has(k));
  const title = key === OUTSIDE ? label : titleOf(label, people.map((k) => parties.get(k).project));
  const degree = (k) => partners.get(k)?.size ?? 0;
  const busy = (k) => parties.has(k) ? weightOf(parties.get(k), now) : 2;
  const spokes = (k) => [...partners.get(k) ?? []].filter(carded).length;
  const best = [...people].sort((a, b) => spokes(b) - spokes(a) || busy(b) - busy(a) || rank(a) - rank(b))[0];
  const was = mem2.hubs.get(key);
  const hub = !best || spokes(best) === 0 ? void 0 : was && people.includes(was) && spokes(was) * HUB_LEAD >= spokes(best) ? was : best;
  if (hub) mem2.hubs.set(key, hub);
  const anchor = (k) => {
    const under = parties.get(k)?.under;
    if (under && keys.includes(under)) return under;
    const near2 = [...partners.get(k) ?? []];
    return parties.get(k)?.kind !== "claude" && near2.length === 1 && keys.includes(near2[0]) ? near2[0] : void 0;
  };
  const order = (k) => {
    const a = anchor(k);
    return a ? rank(a) + JUST_AFTER : rank(k);
  };
  const rest = keys.filter((k) => k !== hub).sort((a, b) => order(a) - order(b) || rank(a) - rank(b));
  const quiet = (k) => parties.get(k)?.state === "quiet" && degree(k) === 0;
  const idle = rest.filter(quiet);
  const folded = open2.has(key) || idle.length <= idleMax + 1 ? [] : idle.slice(idleMax);
  const shown = rest.filter((k) => !folded.includes(k));
  if (!hub) {
    const flat = [...shown].sort((a, b) => busy(b) - busy(a) || order(a) - order(b));
    return { key, label, title, hue: hueOf(label), left: [], right: flat, folded, parties: people.length };
  }
  for (const k of shown) {
    const near2 = parties.has(k) ? void 0 : anchor(k);
    const side2 = near2 && near2 !== hub ? mem2.sides.get(near2) : void 0;
    if (side2 && side2 !== "mid") mem2.sides.set(k, side2);
  }
  const count = { left: 0, right: 0 };
  for (const k of shown) {
    const s = mem2.sides.get(k);
    if (s === "left" || s === "right") count[s]++;
  }
  for (const k of shown) {
    if (mem2.sides.get(k) === "left" || mem2.sides.get(k) === "right") continue;
    const near2 = anchor(k);
    const side2 = near2 && near2 !== hub && mem2.sides.has(near2) && mem2.sides.get(near2) !== "mid" ? mem2.sides.get(near2) : !parties.has(k) || count.right <= count.left ? "right" : "left";
    mem2.sides.set(k, side2);
    count[side2]++;
  }
  if (hub) mem2.sides.set(hub, "mid");
  const on = (side2) => shown.filter((k) => mem2.sides.get(k) === side2);
  return { key, label, title, hue: hueOf(label), ...hub && { hub }, left: on("left"), right: on("right"), folded, parties: people.length };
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
function nearbyText(m, now, alone = true) {
  if (m.state === "blocked") return { words: "blocked", note: `You refused it, so it cannot invite this machine or ask to join it until you unblock it.` };
  const i = standing(m, now);
  if (i?.state === "open") return { words: "invited", note: `Waiting for ${m.name} to press Accept, ${timeLeft(i.until, now)}. ${compared(i)}${i.check === "failed" ? " Press Invite again for new digits." : ""}` };
  if (i?.state === "refused") return { words: "refused", note: `${m.name} refused the invitation.` };
  if (i?.state === "expired") return { words: "invitation ran out", note: `${m.name} did not answer in time.` };
  if (i?.state === "joined") return { words: "joined", note: "" };
  if (m.inviter) return { words: "nearby", note: `${m.inviter} can invite it.` };
  if (m.hosts && alone) return { words: "nearby", note: `Press Invite on ${m.name}.` };
  return { words: "nearby", note: "" };
}
function findSwitch(here, send) {
  if (!here.find) return [];
  const on = here.find.on;
  const box = element("div", "find");
  box.append(choice("See machines nearby and be seen by them", on, (next) => send({
    input: { act: "machine-find", on: "m:here", find: next },
    names: [],
    anchor: "m:here",
    doing: next ? "Looking for machines nearby\u2026" : "Stopping\u2026",
    done: next ? "Machines nearby and this one see each other" : "Machines nearby and this one no longer see each other"
  }), true));
  if (here.find.note) box.append(element("p", "hint", here.find.note));
  return [box];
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
  return asks.sort((a, b) => (a.since ?? 0) - (b.since ?? 0)).map((m) => {
    const invites = m.state === "invites";
    const when = m.since ? agoShort(ui2.now - m.since) : "";
    const left = m.until ? timeLeft(m.until, ui2.now) : when;
    const route = m.route ? ROUTE[m.route] : "";
    const act = (a, doing, done) => ui2.send({ input: { act: a, on: m.key }, names: [], doing, anchor: m.key, ...done && { done }, ...invites && a === "machine-accept" && { until: joinedHere } });
    const given = m.acts.includes("machine-accept") ? gives(m, here) : "";
    const came = m.near ? "You invited it. " : m.invite ? "It has your invite. " : "";
    const button2 = (text, cls, on) => {
      const b = Object.assign(element("button", cls, text), { type: "button" });
      b.addEventListener("click", on);
      return b;
    };
    return {
      key: m.key,
      sig: [m.name, route, m.code, m.check, m.acts.join(), left, from(m), came, given, ui2.twins.has(m.name)].join("|"),
      make: () => element("section", "ask invitation"),
      mark: (el) => {
        for (const b of el.querySelectorAll("button")) b.disabled = off;
      },
      fill: (el) => {
        el.setAttribute("aria-label", invites ? `${m.name} invites this machine` : `${m.name} asks to join`);
        const head = element("span", "ask-head");
        head.append(element("b", "", m.name), [invites ? " invites this machine to join" : " asks to join these machines", invites && !ui2.twins.has(m.name) ? "" : from(m), route, left].filter(Boolean).join(" \xB7 "));
        const text = element("span", "ask-text");
        if (invites && m.code) text.append(`Accept only if you pressed Invite on ${m.name}. Both screens show `, element("b", "code", spaced(m.code)), ".");
        else if (m.check) text.append(`${invites ? `Accept only if you pressed Invite on ${m.name}. ` : came}${compared(m)}`);
        else if (m.code) text.append(`${came}Accept only if its screen shows `, element("b", "code", spaced(m.code)), ".");
        else text.append(`${came}Accept only if you know this machine.`);
        if (given) text.append(" ", element("span", "gives", given));
        const row = element("span", "ask-acts");
        if (m.acts.includes("machine-accept")) row.append(button2("Accept", "btn", () => act("machine-accept", invites ? `Joining ${m.name}\u2026` : `Letting ${m.name} in\u2026`)));
        if (m.acts.includes("machine-refuse")) {
          row.append(button2("Refuse", "quiet-btn", () => act("machine-refuse", "Refusing\u2026", invites ? `${m.name}'s invitation was refused` : `${m.name} was refused`)));
        }
        el.replaceChildren(head, text, row);
      }
    };
  });
}

// plugin/shared/share-words.ts
var SHARE_NEW = "Share new sessions automatically";
var shareNewHint = (where2) => "Each session you open later can get messages from your other machines." + (where2 ? ` The ones ${where2} keep their own setting.` : "");

// src/board/page/shares.ts
var plural2 = (n) => `${n} session${n === 1 ? "" : "s"}`;
var sharesWords = (on, all, seen) => seen ? `Shares ${on} of ${plural2(all)}` : `Will share ${on} of ${plural2(all)}`;
var sharedWords = (name, on, seen) => !on ? `${name} shows on this machine only` : seen ? `The other machines see ${name}` : `${name} is shared once this machine is connected`;
var LOST = "Not found on this board. It may have closed.";
var peekOfShare = (id) => `share:${id}`;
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
  const box = element("details", "shares");
  const left = s.more ?? { on: 0, off: 0 };
  const count = s.rows.filter((r) => r.on).length + left.on;
  const seen = seenBy(here, ui2);
  box.append(element("summary", "", sharesWords(count, s.rows.length + left.on + left.off, seen)));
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
    row.dataset.peek = peekOfShare(r.id);
    const words = element("span", "t");
    words.append(element("b"), element("small"), ...r.as && seen ? [element("small", "", `others see ${r.as}`)] : []);
    row.append(words);
    return row;
  });
  box.append(later, ...rows, ...s.more ? [element("p", "", `${left.on + left.off} more, too many to list: ${left.on} shared.`)] : []);
  return [box];
}
var unbroken = (line) => line.replaceAll(" \xB7 ", "\xA0\xB7 ").replace(/ (?=\d+[mhd]$)/, "\xA0");
function markShares(el, here, ui2) {
  for (const input of el.querySelectorAll(".shares input")) input.disabled = ui2.waits || !here.acts.includes("machine-share");
  const lines = shareLines(here.shares?.rows ?? [], ui2.board, ui2.names, ui2.now);
  el.querySelectorAll(".shares [data-peek]").forEach((row, i) => {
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
var LINE_MAX = 1100;
var OPEN_MAX = 5;
var JOIN_HOLD_MS = 9e4;
var SESSIONS_SHOWN = 6;
var NAME_MAX = 32;
var STATE = {
  alone: "alone",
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
var machinesShown = (machines) => Boolean(machines && (machines.length > 1 || machines.some((m) => m.state === "found" || m.state === "nearby" || m.state === "blocked")));
function paste(send, quiet) {
  const form = element("form", "paste");
  const label = element("label", "", "Have an invite?");
  const input = element("input");
  input.maxLength = LINE_MAX;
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
  const act = (a, doing, done) => ui2.send({
    input: { act: a, on: machine.key },
    names: [],
    doing,
    anchor: machine.key,
    ...done && { done },
    ...a === "machine-join" && { until: joinedHere }
  });
  const asked = (what, words, yes, go) => {
    if (ui2.confirming !== what) return [button(yes, yes === "Leave" ? "faint-btn" : "quiet-btn", () => ui2.confirm(what))];
    return [element("span", "confirm", words), button(yes, "btn", () => {
      ui2.confirm();
      go();
    }), button("Keep", "quiet-btn", () => ui2.confirm())];
  };
  const here = machine.key === "m:here";
  for (const a of ORDER.filter((o) => machine.acts.includes(o))) {
    if (a === "machine-paste") out.push(paste(ui2.send, ui2.nearby));
    else if (a === "machine-join") out.push(button("Connect", "btn", () => {
      ui2.hold(machine);
      act(a, `Connecting to ${machine.name}\u2026`);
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
  const open2 = el.querySelector("details.shares")?.open;
  const typed = el.querySelector("input.rename")?.value;
  const at2 = document.activeElement;
  const kept = at2 && el.contains(at2) ? at2.dataset.f : void 0;
  el.replaceChildren(...parts2);
  const details = el.querySelector("details.shares");
  if (details && open2) details.open = true;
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
var hereSig = (here, ui2) => [ui2.invite?.says, here.note, JSON.stringify(here.shares), JSON.stringify([...ui2.wanted]), ui2.renaming, ui2.others].join("|");
function zone(machine, ui2, joining) {
  const here = machine.key === "m:here";
  const found = machine.state === "found";
  const near2 = machine.state === "nearby" || machine.state === "blocked" ? nearbyText(machine, ui2.now, ui2.alone) : void 0;
  const twin = ui2.twins.has(machine.name) && machine.from ? `from ${address(machine.from.address)}` : "";
  const route = machine.route ? ROUTE[machine.route] : "";
  const words = joining ? "connecting: waiting for the other machine to let it in" : here && machine.state === "removed" ? "removed" : machine.code && here ? `waiting to be let in: check the other screen shows ${spaced(machine.code)}` : near2 ? near2.words : found && !machine.acts.includes("machine-join") ? `on another Tailscale account: press ${ADD} there and paste what it shows here` : found && route ? `has ShipGang, on your ${route}` : STATE[machine.state];
  const when = machine.since ? agoShort(ui2.now - machine.since) : "";
  const state2 = [here && self(machine), words, !found && route, twin, when].filter(Boolean).join(" \xB7 ");
  const key = [
    machine.name,
    state2,
    machine.acts.join(),
    machine.sessions.join(),
    machine.sessions.map((s) => {
      const c = ui2.met.get(chipKey(machine.key, s));
      return c ? `+${c.asks ? asksWords(c.asks, ui2.now) : ""}` : "";
    }).join(),
    machine.more,
    ui2.open.has(machine.key),
    ui2.confirming,
    joining,
    machine.code,
    near2?.note,
    ui2.nearby,
    here && JSON.stringify(machine.find),
    here && hereSig(machine, ui2)
  ].join("|");
  const most = new Set([...machine.sessions].sort((a, b) => Number(ui2.met.has(chipKey(machine.key, b))) - Number(ui2.met.has(chipKey(machine.key, a)))).slice(0, SESSIONS_SHOWN));
  return {
    key: machine.key,
    sig: key,
    make: () => element("section", "zone mach"),
    mark: (el) => {
      for (const b of el.querySelectorAll("button")) b.disabled = ui2.waits ? !b.matches(".pill") : ui2.busy && !b.matches(".port, .pill");
      if (here) markShares(el, machine, ui2);
    },
    fill: (el) => {
      el.className = `zone mach${(found || near2) && machine.state !== "blocked" ? " found" : ""}${machine.state === "blocked" ? " blocked" : ""}${near2?.words === "refused" ? " refused" : ""}${machine.state === "offline" || machine.state === "removed" ? " quiet" : ""}${joining ? " joining" : ""}`;
      el.setAttribute("aria-label", [machine.name, here && self(machine)].filter(Boolean).join(", "));
      const h = nameLine(machine, state2, here ? ui2 : void 0);
      const f = found ? from(machine) : "";
      const where2 = [near2?.note, f && `${f[0].toUpperCase()}${f.slice(1)}.`, here && noteOf(machine)].filter(Boolean).join(" ");
      const more = machine.more ?? 0;
      const many = machine.sessions.length > SESSIONS_SHOWN + 1;
      const all = !many || ui2.open.has(machine.key);
      const names = machine.sessions.filter((s) => all || most.has(s)).map((s) => {
        const at2 = chipKey(machine.key, s);
        const chip = Object.assign(element("button", "pill", s), { type: "button" });
        Object.assign(chip.dataset, { chip: at2, peek: at2, f: at2, roam: "" });
        const asks = ui2.met.get(at2)?.asks;
        if (asks) {
          chip.classList.add("asks");
          chip.append(element("span", "", asksWords(asks, ui2.now)));
        }
        return chip;
      });
      if (many) {
        if (all && more) names.push(element("span", "pill", `and ${more} more`));
        const fold = Object.assign(element("button", "pill", all ? "Fewer" : `${machine.sessions.length - SESSIONS_SHOWN + more} more`), { type: "button" });
        fold.dataset.project = machine.key;
        fold.setAttribute("aria-expanded", String(all));
        names.push(fold);
      }
      const pills = element("div", "pills");
      pills.append(...names);
      const row = element("div", "machine-acts");
      row.append(...joining ? [] : acts(machine, ui2));
      refill(el, [
        h,
        ...where2 ? [element("p", "", where2)] : [],
        ...names.length ? [pills] : [],
        ...here ? [...shares(machine, ui2), ...openInvite(ui2)] : [],
        ...row.childElementCount ? [row] : [],
        ...here ? findSwitch(machine, ui2.send) : []
      ]);
      if (here) {
        const port2 = element("button", "port");
        port2.type = "button";
        port2.dataset.machineGrip = "m:here";
        port2.dataset.tip = "Drag onto a machine nearby to invite it";
        port2.setAttribute("aria-label", "Invite or connect to another machine: drag onto it, or press and pick one");
        el.append(port2);
      }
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
var RANK = (m) => m.key === "m:here" ? 0 : m.key.startsWith("m:") ? m.state === "online" ? 1 : 2 : 3;
function machineZones(all, joining, ui2) {
  const machines = [...all].sort((a, b) => RANK(a) - RANK(b));
  const quiet = machines.filter((m) => m.state === "offline" || m.state === "removed");
  const fold = machines.length > OPEN_MAX && quiet.length > 1;
  const open2 = fold ? machines.filter((m) => !quiet.includes(m)) : machines;
  const zones = open2.map((m) => zone(m, ui2, joining.has(m.key)));
  if (fold) {
    zones.push({
      key: "m:*",
      sig: quiet.map((m) => m.name + m.state).join(","),
      make: () => element("section", "zone mach quiet"),
      fill: (el) => {
        const h = element("h2", "", "Other machines");
        h.prepend(machineMark());
        h.append(element("span", "", `${quiet.length} not connected now`));
        const pills = element("div", "pills");
        pills.append(...quiet.map((m) => element("span", "pill", `${m.name} \xB7 ${STATE[m.state]}`)));
        el.replaceChildren(h, pills);
      }
    });
  }
  return zones;
}
function machineTies(machines) {
  if (!machines.some((m) => m.key === "m:here")) return [];
  return machines.flatMap((m) => {
    if (m.key === "m:here") return [];
    if (m.key.startsWith("m:")) return [{ a: "m:here", b: m.key, kind: "link", at: 0, ...m.state !== "online" && { waiting: true } }];
    if (!m.key.startsWith("f:")) return [];
    return [{ a: "m:here", b: m.key, kind: "asking", at: 0 }];
  });
}
function aloneKeyed(here, ui2) {
  if (!here || !here.acts.length && !here.code && !noteOf(here)) return [];
  return [{
    key: "m:here",
    sig: [here.name, here.state, here.host, here.acts.join(), here.code, ui2.confirming, ui2.nearby, JSON.stringify(here.find), hereSig(here, ui2)].join("|"),
    make: () => element("div", "alone"),
    mark: (d) => {
      for (const b of d.querySelectorAll("button")) b.disabled = ui2.busy || ui2.waits;
      markShares(d, here, ui2);
    },
    fill: (d) => {
      const row = element("div", "machine-acts");
      row.append(...acts(here, ui2));
      const note = noteOf(here);
      const said2 = note ? [element("p", "note", note)] : here.code ? [element("p", "", `Waiting to be let in: check the other screen shows ${spaced(here.code)}.`)] : [];
      const state2 = [self(here), here.state !== "alone" && (here.state === "removed" ? "removed" : STATE[here.state])].filter(Boolean).join(" \xB7 ");
      refill(d, [nameLine(here, state2, ui2), ...said2, ...shares(here, ui2), ...openInvite(ui2), row, ...findSwitch(here, ui2.send)]);
    }
  }];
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
var rectsOf = (sea2, pop, sel) => [...sea2.querySelectorAll(sel)].filter((el) => !pop.contains(el)).map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0);
var PRESSED = "#top, .ask, .mach, .alone, .invite";
var SESSIONS = ".card, .zone h2, .pill, .link-row";
function placer(pop) {
  let stood;
  return {
    forget() {
      stood = void 0;
    },
    at(anchor) {
      const sea2 = pop.offsetParent;
      if (!sea2) return;
      const o = sea2.getBoundingClientRect();
      const size = { w: Math.min(pop.offsetWidth, sea2.clientWidth - 2 * GAP2), h: pop.offsetHeight };
      const room = { left: o.left + GAP2, right: o.left + sea2.clientWidth - GAP2, top: GAP2, bottom: innerHeight - GAP2 };
      const pressed = rectsOf(sea2, pop, PRESSED);
      const { sig } = pop.dataset;
      if (stood) {
        const p = { x: o.left + stood.x, y: o.top + stood.y };
        if (!pressed.some((r2) => over(p, size, r2)) && (stood.sig === sig || inside(p, size, room))) {
          stood.sig = sig;
          return;
        }
      }
      const r = (anchor ?? document.getElementById("top"))?.getBoundingClientRect();
      if (!r) return;
      const want = { x: Math.max(room.left, Math.min(room.right - size.w, r.left)), y: r.bottom + GAP2 };
      const spot = freeSpot(want, size, room, [...pressed, ...rectsOf(sea2, pop, SESSIONS)]) ?? freeSpot(want, size, room, pressed) ?? freeSpot(want, size, room, rectsOf(sea2, pop, "#top, .ask, .invite, button, input, summary, label")) ?? want;
      stood = { sig, x: spot.x - o.left, y: spot.y - o.top };
      pop.style.left = `${stood.x}px`;
      pop.style.top = `${stood.y}px`;
    }
  };
}

// src/board/page/send.ts
var SENTENCE_MAX = 500;
var LATE_PAD_MS = 500;
var HIDE_MS = 6e3;
var HIDDEN = /[\p{Cc}\p{Cf}]/gu;
var reason = (error) => (error instanceof Error ? error.message : String(error)).replace(/^invalid_params:?\s*/, "");
function sender(pop, host2, redraw, where2, onLine) {
  let sent;
  let seen;
  let said2;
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
  const place2 = (anchor) => spot.at(anchor ? where2(anchor) : void 0);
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
  async function send(act, back) {
    words = void 0;
    question = void 0;
    asking = act;
    sent = void 0;
    said2 = void 0;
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
      said2 = { text: `Not sent: ${reason(error)}`, failed: true, ...act.anchor && { anchor: act.anchor } };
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
      said2 = { text: "Stopped before it was taken.", ...sent?.anchor && { anchor: sent.anchor } };
      sent = void 0;
    } else late = true;
    redraw();
  }
  function form(w) {
    const box = element("form", "words");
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
    box.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        no.click();
      }
    });
    box.addEventListener("submit", (event) => {
      event.preventDefault();
      void send(w.act(input.value.replace(HIDDEN, "").trim()), w.back);
    });
    const row = element("span", "acts");
    row.append(go, no);
    const told = element("p", "told", w.told);
    told.id = "told";
    input.setAttribute("aria-describedby", told.id);
    box.append(label, told, row);
    queueMicrotask(() => {
      input.focus({ preventScroll: true });
      pop.scrollIntoView({ block: "nearest" });
    });
    return box;
  }
  function asks(q) {
    const box = element("div", "words");
    const button2 = (text, cls, on) => {
      const b = Object.assign(element("button", cls, text), { type: "button" });
      b.addEventListener("click", on);
      return b;
    };
    const keep = button2("Keep", "quiet-btn", (event) => {
      const to = q.back ?? q.at();
      question = void 0;
      redraw();
      if (!event.detail) to?.focus();
    });
    const row = element("span", "acts");
    row.append(button2(q.yes, "btn", () => void send(q.act, q.back)), keep);
    box.append(element("p", "", q.text), row);
    box.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        keep.click();
      }
    });
    queueMicrotask(() => keep.focus({ preventScroll: true }));
    return box;
  }
  function stay() {
    if (hiding) clearTimeout(hiding.timer);
    hiding = void 0;
  }
  function clear() {
    stay();
    sent = void 0;
    said2 = void 0;
    redraw();
  }
  function hideLater(sig) {
    if (hiding?.sig === sig) return;
    stay();
    const due = () => {
      const at2 = document.activeElement;
      if (Date.now() - touched >= HIDE_MS && !(at2 !== pop && pop.contains(at2))) return clear();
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
    const text = asking ? asking.doing : result ? `${late && result.busy ? "Too late to stop: it was already taken. " : ""}${result.text}` : said2?.text;
    const failed = result ? Boolean(result.failed) : Boolean(said2?.failed);
    const anchor = asking?.anchor ?? sent?.anchor ?? said2?.anchor;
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
    if (pop.hidden) spot.forget();
    else place2(anchor);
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
      void send(queue.shift());
    });
  }
  return {
    send: (act, back) => {
      if (act.queue && (last.busy || asking || queue.length)) queue.push(act);
      else void send(act, back);
    },
    /** Asks for the person's own sentence, at the card it goes to; an empty one sends the plain introduction. */
    words: (asked) => {
      words = asked;
      question = void 0;
      redraw();
    },
    /** Asks before an act, where it was pressed: only its own button sends it. */
    ask: (asked) => {
      question = asked;
      sent = void 0;
      said2 = void 0;
      redraw();
    },
    busy: () => last.busy || Boolean(asking) || queue.length > 0 || words !== void 0,
    /** A failure the page itself met, such as a terminal that would not open: it stays until the next act. */
    say: (text, anchor) => {
      words = void 0;
      question = void 0;
      sent = void 0;
      said2 = { text, failed: true, ...anchor && { anchor } };
      redraw();
    },
    /** The machine an act is about, while it is under way. */
    pending: () => asking?.anchor ?? sent?.anchor,
    paint
  };
}

// src/board/page/asks.ts
var VERB = { permission: "asks to go ahead", question: "asks", pairing: "has an app asking to pair" };
function answerWhere(ask, names, parties) {
  const party = parties.get(ask.key);
  const at2 = party?.under ?? ask.key;
  const project = parties.get(at2)?.project ?? party?.project;
  return `Answer it in ${names.get(at2) ?? at2}'s terminal${project ? ` (project ${project})` : ""}`;
}
function appAnswer(ask, who, allow) {
  const { app } = ask;
  return {
    input: { act: "app-answer", on: ask.key, ask: ask.id, allow },
    names: [who],
    anchor: ask.key,
    doing: allow ? `Allowing ${app}\u2026` : `Telling ${app} no\u2026`,
    done: allow ? `${app} may ask ${who} now` : `${app} was told no`
  };
}
var askKey = (ask, opens) => ask.kind === "pairing" ? `${ask.key}/${ask.id}` : `${ask.key}|${ask.kind}|${ask.since}|${opens ? "opens" : "where"}`;
function askKeyed(ask, names, parties, ui2) {
  const who = names.get(ask.key) ?? ask.key;
  const party = parties.get(ask.key);
  const under = party?.under;
  const head = ` ${VERB[ask.kind]}${under ? ` in ${names.get(under) ?? under}` : ""} \xB7 ${ago(ui2.now - ask.since)}`;
  const app = ask.kind === "pairing" ? ask : void 0;
  const opens = !app && Boolean(party?.opens);
  const where2 = app || opens ? "" : answerWhere(ask, names, parties);
  const button2 = (text, cls, on) => {
    const b = Object.assign(element("button", cls, text), { type: "button" });
    b.addEventListener("click", on);
    return b;
  };
  return {
    key: askKey(ask, opens),
    sig: [head, ask.text, app?.code, where2].join("|"),
    // Only an ask whose whole card does one thing is one button; one with two answers, or none here, is a card.
    make: () => opens ? Object.assign(element("button", "ask"), { type: "button" }) : element("section", "ask still"),
    mark: (el) => {
      for (const b of el.querySelectorAll(".ask-acts button")) b.disabled = ui2.busy;
    },
    fill: (el) => {
      const line = element("span", "ask-head");
      line.append(element("b", "", who), head);
      const text = element("span", "ask-text", ask.text);
      if (app) {
        const reply = (allow) => ui2.send(appAnswer(app, who, allow));
        text.append(". It can ask and start work here, also in later sessions.");
        if (app.code) text.append(` Allow only if ${app.app} shows `, element("b", "code", spaced(app.code)), "; if you did not start it, press No.");
        const row = element("span", "ask-acts");
        row.append(button2("Allow", "btn", () => reply(true)), button2("No", "quiet-btn", () => reply(false)));
        el.replaceChildren(line, text, row);
      } else if (opens) {
        el.onclick = () => ui2.open(ask.key);
        const go = element("span", "ask-go", "Answer \u2192");
        go.setAttribute("aria-hidden", "true");
        el.replaceChildren(line, text, go, element("span", "sr", ". Opens its terminal to answer"));
      } else {
        el.replaceChildren(line, text, element("span", "ask-where", where2));
      }
    }
  };
}

// src/board/page/peek.ts
var POINT_MS = 200;
var SAID_MAX = 3;
var GAP3 = 6;
var EDGE2 = 8;
function peeker(show) {
  let over2, focused, shown;
  let hushed = false;
  let timer;
  const settle = () => {
    clearTimeout(timer);
    const next = hushed ? void 0 : over2 ?? focused;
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
    /** A press asks for it now. */
    press(key) {
      over2 = key;
      hushed = false;
      settle();
    },
    /** True when there was a card to close, so the key does nothing else. */
    escape() {
      if (!shown) return false;
      hushed = true;
      settle();
      return true;
    },
    hushed: () => hushed,
    shown: () => shown
  };
}
var clock = (at2, now) => new Date(at2).toLocaleString([], { ...now - at2 >= DAY && { day: "numeric", month: "short" }, hour: "numeric", minute: "2-digit" });
function lastSaid(key, board, names, now) {
  return board.talk.filter((row) => row.from === key || row.to.some((to) => to.key === key)).sort((a, b) => b.at - a.at).slice(0, SAID_MAX).map((row) => ({ row, head: `${row.from === key ? `to ${receivers(row, names)}` : `from ${names.get(row.from) ?? row.from}`} \xB7 ${agoShort(now - row.at)}` }));
}
function sessionWords(party, board, names, now) {
  const since = party.since === void 0 ? "" : `, since ${clock(party.since, now)}`;
  const last = lastSaid(party.key, board, names, now);
  return {
    title: names.get(party.key) ?? party.name,
    about: party.key,
    lines: [party.folder ?? party.project, partyLine(party, board, names, now) + since].filter(Boolean),
    said: last,
    // One whose ShipGang reports nothing may well have talked.
    ...!last.length && { none: party.live ? "No messages yet" : "Its messages do not show here" }
  };
}
function peekWords(key, board, names, now) {
  const row = board.machines?.find((m) => m.key === "m:here")?.shares?.rows.find((r) => peekOfShare(r.id) === key);
  if (row) {
    const party = board.parties.find((p) => p.key === row.party);
    return party ? sessionWords(party, board, names, now) : { title: row.name, lines: [LOST], said: [] };
  }
  for (const m of board.machines ?? []) for (const session of m.sessions) {
    if (chipKey(m.key, session) !== key) continue;
    const contact = board.contacts?.find((c) => spotOf(c) === key);
    const last = contact ? lastSaid(contact.key, board, names, now) : [];
    return { title: session, lines: [`on ${m.name} \xB7 ${STATE[m.state]}`, ...contact?.asks ? [asksWords(contact.asks, now)] : []], said: last, ...!last.length && { none: "No messages yet" } };
  }
  return void 0;
}
function peekAt(at2, size, view, beside) {
  const fit = (v, max) => Math.max(EDGE2, Math.min(max - EDGE2, v));
  if (beside) {
    const y = fit(at2.top, view.h - size.h);
    if (at2.right + GAP3 + size.w <= view.w - EDGE2) return { x: at2.right + GAP3, y };
    if (at2.left - GAP3 - size.w >= EDGE2) return { x: at2.left - GAP3 - size.w, y };
  }
  const x = fit(at2.left, view.w - size.w);
  const above = at2.top - GAP3 - size.h;
  return { x, y: above >= EDGE2 ? above : fit(at2.bottom + GAP3, view.h - size.h) };
}
function peekCard(words, off) {
  const card = element("div", "peek");
  card.id = "peek";
  card.hidden = true;
  card.setAttribute("role", "tooltip");
  document.body.append(card);
  const keyAt = (el) => el instanceof Element ? el.closest("[data-peek]")?.dataset.peek : void 0;
  const anchorOf = (key) => document.querySelector(`#sea [data-peek="${CSS.escape(key)}"]`);
  let described;
  const hide = () => {
    card.hidden = true;
    described?.removeAttribute("aria-describedby");
    described = void 0;
  };
  const paint = () => {
    const key = who.shown();
    const anchor = key && !off() ? anchorOf(key) : void 0;
    const r = anchor?.getBoundingClientRect();
    const say = key && r?.width && r.bottom > 0 && r.top < innerHeight ? words(key) : void 0;
    if (!key || !anchor || !r || !say) {
      hide();
      return;
    }
    const sig = JSON.stringify([key, say]);
    if (card.dataset.sig !== sig) {
      card.dataset.sig = sig;
      card.dataset.peek = key;
      if (say.about) card.dataset.about = say.about;
      else delete card.dataset.about;
      card.replaceChildren(
        element("b", "", say.title),
        ...say.lines.map((line) => element("small", "", line)),
        ...say.said.map((s) => {
          const one = element("div", "msg");
          one.append(element("small", "", s.head), said(s.row));
          return one;
        }),
        ...say.none ? [element("small", "none", say.none)] : []
      );
    }
    card.hidden = false;
    const spot = peekAt(r, { w: card.offsetWidth, h: card.offsetHeight }, { w: document.documentElement.clientWidth, h: innerHeight }, anchor.matches(".opt"));
    Object.assign(card.style, { left: `${spot.x}px`, top: `${spot.y}px` });
    const field = anchor.querySelector("input") ?? anchor;
    if (field === described) return;
    described?.removeAttribute("aria-describedby");
    described = field;
    field.setAttribute("aria-describedby", card.id);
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
    const at2 = document.activeElement;
    who.focus(at2?.matches(":focus-visible") ? keyAt(at2) : void 0);
  };
  document.addEventListener("focusin", onFocus);
  document.addEventListener("focusout", () => queueMicrotask(onFocus));
  document.addEventListener("click", (event) => {
    const key = event.target.closest?.("button[data-peek]") && keyAt(event.target);
    if (key) who.press(key);
  });
  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !card.hidden && who.escape()) {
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
var MARKS_MAX = 3;
function marks(parties) {
  const count = /* @__PURE__ */ new Map();
  for (const p of parties) {
    const id = p.agent ?? p.kind;
    const c = count.get(id);
    count.set(id, { n: (c?.n ?? 0) + 1, party: c?.party ?? p });
  }
  const box = element("span", "marks");
  box.append(...[...count.values()].sort((a, b) => b.n - a.n).slice(0, MARKS_MAX).map((c) => markOf(c.party, true)));
  return box;
}
function seaView(ui2) {
  const cards = /* @__PURE__ */ new Map();
  const zoneCache = /* @__PURE__ */ new Map();
  const idleCache = /* @__PURE__ */ new Map();
  const cutCache = /* @__PURE__ */ new Map();
  const linkCache = /* @__PURE__ */ new Map();
  let routes = [];
  let drawnFor = "";
  const single = (pill, input) => {
    const party = pill.parties[0];
    const name = input.names.get(party.key) ?? party.name;
    return partyCard(party, name, name === pill.label || name.includes(` \xB7 ${pill.label}`) ? "" : pill.label, { side: "right", hub: false, hue: pill.hue, unheard: false, hovered: input.hover === party.key });
  };
  function cardFor(key, side2, hue, project, input) {
    const { board, names, now } = input;
    const look = { side: side2, hub: side2 === "mid", hue, unheard: false, hovered: input.hover === key };
    const party = board.parties.find((p) => p.key === key);
    if (party) return partyCard(party, inProject(names.get(key) ?? party.name, project), partyLine(party, board, names, now), { ...look, unheard: input.unheard(party) });
    const app = board.apps?.find((a) => a.key === key);
    if (app) return appCard(app, names, now, look);
    const contact = board.contacts?.find((c) => c.key === key);
    return contact && contactCard(contact, now, look);
  }
  const column = (el, keys, side2, hue, project, input) => reconcile(el, keys.flatMap((k) => {
    const c = cardFor(k, side2, hue, project, input);
    return c ? [c] : [];
  }), cards);
  function zoneKeyed(zone2, input) {
    const { working, waiting } = counts(input.board.parties.filter((p) => [zone2.hub, ...zone2.left, ...zone2.right].includes(p.key)));
    const head = zone2.parties < 2 ? "" : `${zone2.parties} here${working ? ` \xB7 ${working} working` : ""}${waiting ? " \xB7 " : ""}`;
    const waits = head && waiting ? `${waiting} waiting` : "";
    return {
      key: zone2.key,
      sig: [zone2.title, head, waits, zone2.hue].join("|"),
      make: () => {
        const el = element("section", "zone");
        const gang = element("div", "gang");
        gang.append(element("div", "col left"), element("div", "col mid"), element("div", "col right"));
        el.append(element("h2"), gang, element("div", "fold"));
        return el;
      },
      fill: (el) => {
        el.style.setProperty("--hue", String(zone2.hue));
        el.classList.toggle("flat", !zone2.hub);
        el.classList.toggle("small", zone2.left.length + zone2.right.length + (zone2.hub ? 1 : 0) <= 3);
        el.setAttribute("aria-label", zone2.title);
        const h = el.querySelector("h2");
        const count = element("span", "", head);
        if (waits) count.append(element("span", "waits", waits));
        h.replaceChildren(zone2.title, ...head ? [count] : []);
      }
    };
  }
  function paintZones(input) {
    const els = reconcile(ui2.zones, input.zones.map((z) => zoneKeyed(z, input)), zoneCache);
    input.zones.forEach((zone2, i) => {
      const el = els[i];
      const [left, mid, right] = el.querySelectorAll(".col");
      el.querySelector(".gang").className = `gang${zone2.left.length ? " l" : ""}${zone2.right.length ? " r" : ""}${zone2.hub ? "" : " flat"}`;
      column(left, zone2.left, "left", zone2.hue, zone2.label, input);
      column(mid, zone2.hub ? [zone2.hub] : [], "mid", zone2.hue, zone2.label, input);
      column(right, zone2.right, "right", zone2.hue, zone2.label, input);
      const fold = el.querySelector(".fold");
      const opened = input.open.has(zone2.key);
      const more = zone2.folded.length || opened;
      fold.hidden = !more;
      if (more) {
        const sig = `${zone2.folded.length}|${opened}`;
        if (fold.dataset.sig !== sig) {
          fold.dataset.sig = sig;
          const b = Object.assign(element("button", "pill", opened ? "Fewer" : `${zone2.folded.length} more idle`), { type: "button" });
          b.dataset.project = zone2.key;
          b.dataset.more = `See ${zone2.folded.length} more of ${zone2.title}`;
          b.setAttribute("aria-expanded", String(opened));
          fold.replaceChildren(b);
        }
      }
    });
  }
  function paintIdle(input) {
    const total = input.pills.reduce((n, p) => n + p.parties.length, 0);
    ui2.idle.hidden = !total;
    const h = ui2.idle.querySelector("h2");
    const text = `${total}`;
    if (h.dataset.sig !== text) {
      h.dataset.sig = text;
      h.replaceChildren("Idle", element("span", "", text));
    }
    const items = input.pills.map((pill) => {
      const opened = input.open.has(pill.key);
      if (pill.parties.length === 1) return { key: pill.key, sig: "one", make: () => element("div", "idle-project"), fill: (el) => {
        el.className = "idle-project";
        el.replaceChildren(element("div", "one"));
      } };
      return {
        key: pill.key,
        sig: [pill.label, pill.parties.length, opened, pill.hue, pill.parties.map((p) => p.agent ?? p.kind).join()].join("|"),
        make: () => element("div", "idle-project"),
        fill: (el) => {
          el.classList.toggle("open", opened);
          el.style.setProperty("--hue", String(pill.hue));
          const b = Object.assign(element("button", "pill"), { type: "button" });
          b.dataset.project = pill.key;
          b.setAttribute("aria-expanded", String(opened));
          b.title = opened ? "Fold these back" : `Show these ${pill.parties.length}`;
          b.dataset.more = `See the ${pill.parties.length} sessions of ${pill.label}`;
          b.append(marks(pill.parties), pill.label, element("span", "", String(pill.parties.length)));
          el.replaceChildren(b, ...opened ? [element("div", "col opened")] : []);
        }
      };
    });
    const els = reconcile(ui2.idle.querySelector(".pills"), items, idleCache);
    input.pills.forEach((pill, i) => {
      const one = els[i].querySelector(".one");
      if (one) reconcile(one, [single(pill, input)], cards);
      const list = els[i].querySelector(".opened");
      if (list) column(list, pill.parties.map((p) => p.key), "right", pill.hue, pill.label, input);
    });
  }
  function paintLines(ties, zones, lit, input, drawn) {
    const w = ui2.sea.clientWidth;
    ui2.lines.setAttribute("height", "0");
    const h = ui2.sea.scrollHeight;
    ui2.lines.setAttribute("viewBox", `0 0 ${w} ${h}`);
    ui2.lines.setAttribute("width", String(w));
    ui2.lines.setAttribute("height", String(h));
    const chips = new Map([...ui2.sea.querySelectorAll("#machines .pill[data-chip]")].map((el) => [el.dataset.chip, el]));
    const boxes = drawn ? boxesOf(ui2.sea, new Map([...cards, ...zones, ...chips])) : /* @__PURE__ */ new Map();
    const ground = { ...groundOf(ui2.sea), width: w, height: h };
    const pairs = inOrder(ties);
    const sig = JSON.stringify([pairs, [...boxes], ground]);
    if (sig !== drawnFor) {
      drawnFor = sig;
      routes = routesOf(pairs, boxes, ground);
    }
    const markup = linesMarkup(routes, lit, input.hue);
    if (ui2.lines.dataset.sig !== markup) {
      ui2.lines.innerHTML = markup;
      ui2.lines.dataset.sig = markup;
      for (const p of ui2.lines.querySelectorAll("path[data-hue]")) p.style.setProperty("--hue", p.dataset.hue);
    }
    const cuts = routes.filter((r) => r.tie.cut);
    reconcile(ui2.cuts, cuts.map((r) => cutKeyed(r, input.names)), cutCache);
    const cuttable = drawn ? [] : ties.filter((t) => t.cut);
    reconcile(ui2.links, cuttable.map((t) => linkKeyed(t, input.names)), linkCache);
    return routes;
  }
  return { paintZones, paintIdle, paintLines, cards, routes: () => routes };
}
var cutWords = (tie, names) => {
  const [a, b] = [names.get(tie.a) ?? tie.a, names.get(tie.b) ?? tie.b];
  return tie.cut?.app ? `Cut: ${b} may no longer ask ${a}` : `Cut the link between ${a} and ${b}`;
};
function cutData(el, tie) {
  el.dataset.on = tie.cut.on;
  if (tie.cut.conversation) el.dataset.conversation = tie.cut.conversation;
  if (tie.cut.app) el.dataset.app = tie.cut.app;
  el.dataset.a = tie.a;
  el.dataset.b = tie.b;
}
function cutKeyed(route, names) {
  const words = cutWords(route.tie, names);
  return {
    key: `${route.a}|${route.b}`,
    sig: [route.mid.x, route.mid.y, words].join("|"),
    make: () => {
      const b = Object.assign(element("button", "cut"), { type: "button" });
      b.append(element("span", "", "Cut"));
      return b;
    },
    fill: (el) => {
      cutData(el, route.tie);
      el.style.transform = `translate(${route.mid.x}px, ${route.mid.y}px)`;
      el.dataset.tip = `${words}: press, or pull the dot off the line`;
      el.setAttribute("aria-label", words);
    }
  };
}
function linkKeyed(tie, names) {
  const [a, b] = [names.get(tie.a) ?? tie.a, names.get(tie.b) ?? tie.b];
  return {
    key: `${tie.a}|${tie.b}`,
    sig: [a, b, tie.waiting].join("|"),
    make: () => element("li", "link-row"),
    fill: (el) => {
      const cut = Object.assign(element("button", "unlink link", "Cut"), { type: "button" });
      cutData(cut, tie);
      cut.setAttribute("aria-label", cutWords(tie, names));
      el.replaceChildren(element("span", "", `${a} \u2192 ${b} \xB7 ${tie.waiting ? "linking" : "linked"}`), cut);
    }
  };
}

// src/board/page/talk.ts
var ROWS_MAX = 60;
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
    const inset = scroller() ? side2.getBoundingClientRect().top : document.getElementById("asks")?.getBoundingClientRect().bottom ?? 0;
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
        const button2 = Object.assign(element("button", "link"), { type: "button" });
        button2.addEventListener("click", () => {
          all = true;
          document.dispatchEvent(new Event("board-redraw"));
        });
        li.append(button2);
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
      if (!still2.matches) els[i].classList.add("in");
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

// src/board/page/main.ts
var TICK_MS = 3e4;
var SEEN_EVERY_MS = 3e4;
var LOOK_MS = 6e4;
var ARRIVALS_MAX = 8;
var HEARD_MS = 3200;
var OVER_PAD = 16;
var $ = (id) => document.getElementById(id);
var ui = {
  sea: $("sea"),
  asks: $("asks"),
  head: $("head"),
  note: $("note"),
  empty: $("empty"),
  zones: $("zones"),
  links: $("links"),
  idle: $("idle"),
  machines: $("machines"),
  cuts: $("cuts"),
  result: $("result"),
  invite: $("invite"),
  talk: $("talk"),
  side: $("side"),
  fresh: $("fresh"),
  lines: document.getElementById("lines")
};
var host = transport();
document.documentElement.classList.toggle("orca", Boolean(globalThis.orca));
var still = matchMedia("(prefers-reduced-motion: reduce)");
var narrow = matchMedia("(max-width: 699px)");
var state = {
  board: void 0,
  at: 0,
  failed: false,
  loading: false,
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
  kept: "",
  unfolding: false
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
var caches = { asks: /* @__PURE__ */ new Map(), machines: /* @__PURE__ */ new Map() };
var sea = seaView(ui);
var talk = talker(ui.talk, ui.side, ui.fresh, still);
var nameOf = (key) => state.names.get(key) ?? state.board?.parties.find((p) => p.key === key)?.name ?? state.board?.machines?.find((m) => m.key === key)?.name ?? key;
var where = (key) => (key === "invite" && !ui.invite.hidden ? ui.invite : void 0) ?? sea.cards.get(key) ?? caches.machines.get(key) ?? caches.asks.get(key) ?? (/^[mfqn]:/.test(key) ? caches.machines.get("m:here") : void 0);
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
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.invite.open && !link.picking()) closeInvite();
});
function focusInvite(selector) {
  const at2 = document.activeElement;
  if (at2 && at2 !== document.body && at2.id !== "add-machine" && !ui.invite.contains(at2)) return;
  (ui.invite.querySelector(selector) ?? ui.invite.querySelector(".close"))?.focus();
}
function closeInvite(refocus = true) {
  state.invite = { open: false };
  render();
  if (refocus) document.getElementById("add-machine")?.focus();
}
document.addEventListener("pointerdown", (event) => {
  const at2 = event.target;
  if (state.invite.open && !ui.invite.contains(at2) && !ui.result.contains(at2) && !at2.closest("#add-machine")) closeInvite(false);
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
var gripOf = (key) => ui.sea.querySelector(`[data-grip="${CSS.escape(key)}"]`);
var link = linker(ui.sea, [ui.asks, ui.side, ui.zones, ui.idle, ui.machines, ui.cuts, ui.links], {
  board: () => state.board,
  name: nameOf,
  busy: () => acts2.busy(),
  drop(from2, to, drop) {
    const [a, b] = [nameOf(from2.key), nameOf(to.key)];
    if (drop.act === "unpair") acts2.ask({ ...cutQuestion({ on: from2.key, a: from2.key, b: to.key, conversation: drop.conversation }, nameOf), at: () => where(to.key), back: gripOf(from2.key) });
    else if (drop.act === "pair") acts2.send({ input: { act: "pair", on: from2.key, to: to.key }, names: [a], doing: `Asking ${a} to link with ${b}\u2026`, anchor: to.key }, gripOf(from2.key));
    else {
      acts2.words({
        title: `Introduce ${a} and ${b}`,
        told: "Each gets a prompt that says who the other is and how to message it, with your note if you write one.",
        anchor: to.key,
        back: gripOf(from2.key),
        act: (text) => ({ input: { act: "introduce", on: from2.key, to: to.key, text }, names: [a, b], doing: `Introducing ${a} and ${b}\u2026`, done: `${a} and ${b} were introduced`, anchor: to.key })
      });
    }
  },
  unfold(key) {
    state.open.add(key);
    state.unfolding = true;
    render();
    state.unfolding = false;
  },
  connect(to) {
    if (to.acts.includes("machine-invite")) {
      acts2.send(inviteAct(to));
      return;
    }
    joins.hold(to);
    acts2.send({ input: { act: "machine-join", on: to.key }, names: [], doing: `Connecting to ${to.name}\u2026`, anchor: to.key, until: joinedHere });
  },
  cut(el, sure) {
    const { a, b } = el.dataset;
    const cut = cutQuestion(el.dataset, nameOf);
    if (cut && sure) acts2.send(cut.act);
    else if (cut) acts2.ask({ ...cut, at: () => [...document.querySelectorAll(".cut, .unlink")].find((c) => c.dataset.a === a && c.dataset.b === b) });
  }
});
var peek = peekCard((key) => state.board ? peekWords(key, state.board, state.names, Date.now()) : void 0, () => link.picking());
async function load() {
  if (state.loading) {
    state.again = true;
    return;
  }
  state.loading = true;
  try {
    const board = await host.ask("board");
    if (!state.board || board.revision >= state.board.revision) state.board = board;
    state.firstSeen ??= board.seen ?? 0;
    state.failed = false;
    state.at = Date.now();
  } catch {
    state.failed = true;
  } finally {
    state.loading = false;
  }
  render();
  if (state.again) {
    state.again = false;
    void load();
  }
}
function open(key) {
  host.ask("open", key).catch(() => acts2.say(`${nameOf(key)}'s terminal could not be opened.`, key));
}
function partyAt(target) {
  const at2 = target instanceof Element ? target.closest("[data-party], [data-about]")?.dataset : void 0;
  return at2?.party ?? at2?.about;
}
function hueOfParty(board) {
  const project = new Map(board.parties.map((p) => [p.key, p.project]));
  return (key) => hueOf(project.get(key) ?? OUTSIDE.slice(2));
}
function render() {
  talk.hold();
  const board = state.board;
  const now = Date.now();
  state.lit = state.hover ?? partyAt(document.activeElement);
  fillNote(now);
  if (!board) return;
  const names = displayNames(board, board.parties);
  for (const app of board.apps ?? []) names.set(app.key, app.name);
  for (const contact of board.contacts ?? []) names.set(contact.key, contact.name);
  state.names = names;
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const hue = hueOfParty(board);
  document.body.classList.toggle("side", board.talk.length > 0);
  renderAsks(board, names, parties, now);
  renderHead(board);
  if (!link.picking() || state.unfolding) {
    const layout = boardLayout(board, mem, state.open, now, narrow.matches ? ZONE_IDLE_NARROW : ZONE_IDLE_MAX);
    const keys = new Set([...board.parties, ...board.apps ?? [], ...board.contacts ?? [], ...layout.zones].map((p) => p.key));
    for (const p of board.parties) keys.add(zoneKey(p.project));
    state.kept = keepMemory(mem, store, keys, state.kept);
    const live = board.parties.some((p) => p.live);
    const unheard = (p) => live && p.kind === "claude" && !p.live && p.state !== "quiet";
    const pointed = state.hover ?? document.activeElement?.closest("[data-about]")?.dataset.about;
    const input = { board, zones: layout.zones, pills: layout.pills, names, now, open: state.open, unheard, hue, ...pointed && { hover: pointed } };
    sea.paintZones(input);
    sea.paintIdle(input);
    const machines = renderMachines(board, names, now);
    renderEmpty(board);
    sea.paintLines([...layout.ties, ...machineTies(machines)], caches.machines, state.lit, input, !narrow.matches);
  }
  const arrived = talk.paint(board, state.firstSeen || void 0, { names, parties, now, hue, ...state.lit && { lit: state.lit } });
  if (!still.matches) arrivals(arrived.slice(-ARRIVALS_MAX));
  acts2.paint(board, now);
  link.paint();
  peek.paint();
  fitOver();
  saveSeen(board);
}
function fitOver() {
  const top = ui.sea.getBoundingClientRect().top;
  const low = Math.max(0, ...[ui.invite, ui.result].filter((el) => !el.hidden).map((el) => el.getBoundingClientRect().bottom - top + OVER_PAD));
  const min = low ? `${Math.ceil(low)}px` : "";
  if (ui.sea.style.minHeight !== min) ui.sea.style.minHeight = min;
  state.bringInvite &&= !ui.invite.hidden;
  if (state.bringInvite) ui.invite.scrollIntoView({ block: "nearest" });
}
function arrivals(rows) {
  const spots = new Map((state.board?.contacts ?? []).map((c) => [c.key, spotOf(c)]));
  for (const row of rows) {
    for (const to of row.to) {
      if (!to.key) continue;
      const [a, b] = [spots.get(row.from) ?? row.from, spots.get(to.key) ?? to.key];
      const route = sea.routes().find((r) => r.a === a && r.b === b || r.b === a && r.a === b);
      const heard = () => hear(b, `${nameOf(row.from)}: ${row.text ?? ""}`);
      if (route) run(ui.lines, route.d, route.b === a, heard);
      else heard();
    }
  }
}
function hear(key, words) {
  const chip = ui.machines.querySelector(`[data-chip="${CSS.escape(key)}"]`);
  if (chip) {
    chip.classList.add("hit");
    setTimeout(() => chip.classList.remove("hit"), HEARD_MS);
    return;
  }
  const card = sea.cards.get(key);
  const small = card?.querySelector("small");
  if (!card || !small) return;
  small.dataset.was ??= small.textContent ?? "";
  small.style.height = `${small.getBoundingClientRect().height}px`;
  card.classList.add("hit");
  small.textContent = words;
  small.classList.remove("swap");
  void small.offsetWidth;
  small.classList.add("swap");
  setTimeout(() => {
    if (!small.isConnected || small.textContent !== words) return;
    card.classList.remove("hit");
    small.textContent = small.dataset.was ?? "";
    delete small.dataset.was;
    small.style.height = "";
  }, HEARD_MS);
}
function renderHead(board) {
  const { working, waiting, quiet } = counts(board.parties);
  const joined = (board.machines ?? []).filter((m) => m.key.startsWith("m:")).length;
  const machines = joined > 1 ? joined : 0;
  const parts2 = [[working, "working"], [waiting, "waiting"], [quiet, "idle"], [machines, "machines"]].filter(([n, word]) => n || word === "working" || word === "idle");
  const sig = parts2.flat().join("|");
  if (ui.head.dataset.sig === sig) return;
  ui.head.dataset.sig = sig;
  ui.head.replaceChildren(...parts2.map(([n, word]) => {
    const span = element("span", word === "waiting" ? "waits" : "");
    if (word === "working" || word === "waiting") span.append(element("i"));
    span.append(element("strong", "", String(n)), ` ${word}`);
    return span;
  }));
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
    wanted,
    open: state.open,
    met: new Map((board.contacts ?? []).map((c) => [spotOf(c), c])),
    ...kept && { invite: { says: cardSays(card, now), end: () => inviteSend({ input: { act: "machine-invite-end", on: "m:here" }, names: [], doing: "Ending the invite\u2026", anchor: "m:here", done: "The invite is ended; machines already in stay in" }) } },
    others: held.list.filter((m) => m.key.startsWith("m:") && m.key !== "m:here").length,
    renaming: state.renaming,
    rename: (on) => {
      if (state.renaming === on) return;
      state.renaming = on;
      render();
      if (!on) setTimeout(() => {
        if (document.activeElement === document.body) document.querySelector("#machines .name-btn")?.focus();
      });
    },
    nearby: held.list.length > 1,
    ...state.confirming && { confirming: state.confirming },
    confirm: (what) => {
      state.confirming = what;
      render();
    }
  };
  const shown = machinesShown(list);
  reconcile(ui.machines, shown ? machineZones(list, joining, mui) : aloneKeyed(here, mui), caches.machines);
  paintInvite(ui.invite, here, state.invite, { send: inviteSend, busy: acts2.busy(), now, close: closeInvite, copy: copyLine }, caches.machines.get("m:here"));
  return shown ? list : [];
}
function fillNote(now) {
  ui.note.hidden = !state.failed;
  const text = state.failed ? `${host.lost}${state.at ? ` What you see is from ${agoWords(now - state.at)}.` : ""}` : "";
  if (ui.note.textContent !== text) ui.note.textContent = text;
}
function renderAsks(board, names, parties, now) {
  const sorted = [...board.asks].sort((a, b) => a.since - b.since);
  const ask = { send: acts2.send, busy: acts2.busy(), now, open };
  reconcile(ui.asks, [...invitations(board.machines, { ...ask, twins: twinsOf(board.machines) }), ...sorted.map((a) => askKeyed(a, names, parties, ask))], caches.asks);
}
function renderEmpty(board) {
  const quiet = !board.talk.length;
  ui.empty.hidden = !quiet;
  if (!quiet) return;
  const sig = !board.parties.length ? "none" : board.parties.some((p) => p.live) ? "live" : "first";
  if (ui.empty.dataset.sig === sig) return;
  ui.empty.dataset.sig = sig;
  if (sig === "none") ui.empty.replaceChildren(element("strong", "", "No Claude Code session is running yet."), element("p", "", "Start one and it shows here."));
  else if (sig === "first") ui.empty.replaceChildren(element("strong", "", "No messages yet."), element("p", "", "To see what your sessions say to each other, quit each one in its terminal, then run"), element("code", "", "claude --resume"), element("p", "", "It keeps the conversation."));
  else ui.empty.replaceChildren(element("strong", "", "Nothing said yet."), element("p", "", "When one session messages another, or hands work to Codex or Grok, it shows here."));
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
  if (!target) return;
  const { party, project } = target.dataset;
  if (party) {
    if (state.board?.parties.find((p) => p.key === party)?.opens) open(party);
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
roam(ui.sea);
for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) addEventListener(type, () => {
  state.bringInvite = false;
}, { passive: true, capture: true });
for (const type of ["pointermove", "keydown", "scroll", "focus"]) addEventListener(type, () => {
  state.looked = Date.now();
}, { passive: true, capture: true });
var onSize = (el, then) => new ResizeObserver(() => requestAnimationFrame(then)).observe(el);
onSize(ui.asks, () => document.documentElement.style.setProperty("--asks-h", getComputedStyle(ui.asks).position === "sticky" ? `${ui.asks.offsetHeight}px` : "0px"));
var lastSize = "";
onSize(ui.sea, () => {
  const size = `${document.documentElement.clientWidth}x${ui.sea.clientHeight}`;
  if (size !== lastSize) {
    lastSize = size;
    render();
  }
});
setInterval(() => {
  if (document.visibilityState === "visible") void load();
}, TICK_MS);
host.listen("changed", (revision) => {
  if (typeof revision !== "number" || !state.board || revision > state.board.revision || state.failed) void load();
});
void load();
