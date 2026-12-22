// Plays the replay built by model.ts: swaps the pre-rendered pane and chat states on a clock, moves the pointer and
// tells the page each time the pane changes. Without JS, or with reduced motion, the server-rendered still frame stays.
import type { PaneMeta, Point, Step } from "./model.ts";

type Timeline = { steps: Step[]; loop: number; first: number; metas: Record<string, PaneMeta>; still: { pane: string; chat: string } };

export function start(root: HTMLElement) {
  if (root.dataset.started) return;
  root.dataset.started = "1";
  const data: Timeline = JSON.parse(root.dataset.timeline ?? "{}");
  const steps = [...data.steps].sort((a, b) => a.at - b.at);
  const tpl = (attr: string, key: string) => root.querySelector<HTMLTemplateElement>("template[" + attr + '="' + key + '"]')?.innerHTML ?? "";
  const pane = root.querySelector<HTMLElement>(".sg-replay__pane")!;
  const chat = root.querySelector<HTMLElement>(".sg-replay__chat")!;
  const pointer = root.querySelector<HTMLElement>(".sg-replay__pointer")!;
  const toggle = root.querySelector<HTMLButtonElement>(".sg-replay__toggle")!;
  const screen = root.querySelector<HTMLElement>(".sg-replay__screen")!;

  let shownPane = data.still.pane, shownChat = data.still.chat, lastEvent = "";
  function announce(key: string) {
    const meta = data.metas[key];
    const id = JSON.stringify(meta);
    if (!meta || id === lastEvent) return;
    lastEvent = id;
    root.dataset.asks = String(meta.asks);
    root.style.setProperty("--sg-warm", String(meta.asks === 0 ? 0 : meta.asks === 1 ? 0.6 : 1));
    root.dispatchEvent(new CustomEvent("shipgang:replay", { bubbles: true, detail: meta }));
  }
  function show(paneKey: string, chatKey: string) {
    if (paneKey !== shownPane) { pane.innerHTML = tpl("data-pane", paneKey); shownPane = paneKey; }
    if (chatKey !== shownChat) { chat.innerHTML = tpl("data-chat", chatKey); shownChat = chatKey; }
    announce(paneKey);
  }
  function aim(p: Point | null) {
    root.classList.toggle("is-pointing", !!p);
    if (p) { pointer.style.setProperty("--row", String(p.row)); pointer.style.setProperty("--col", String(p.col)); }
  }

  // State at time t of a round: the last value each kind of step set.
  function stateAt(t: number) {
    let p = steps[0].pane!, c = steps[0].chat!, point: Point | null = null, press = false;
    for (const s of steps) {
      if (s.at > t) break;
      if (s.pane) p = s.pane;
      if (s.chat) c = s.chat;
      if (s.pointer !== undefined) point = s.pointer;
      if (s.press !== undefined) press = s.press;
    }
    return { p, c, point, press };
  }
  let t = data.first, prev = 0, raf = 0, paused = false, visible = true, lastKey = "";
  function draw() {
    const s = stateAt(t);
    const key = s.p + s.c + JSON.stringify(s.point) + s.press;
    if (key === lastKey) return;
    lastKey = key;
    show(s.p, s.c);
    aim(s.point);
    root.classList.toggle("is-pressing", s.press);
  }
  function frame(now: number) {
    const running = !paused && visible && !document.hidden;
    // Long gaps (a background tab) are capped; short ones count in full, so a slow page keeps real time.
    if (running && prev) t += Math.min(now - prev, 1000);
    prev = running ? now : 0;
    if (t >= data.loop) {
      t = 0;
      screen.classList.add("is-cut");
      setTimeout(() => screen.classList.remove("is-cut"), 200);
    }
    draw();
    raf = requestAnimationFrame(frame);
  }
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  function still() {
    cancelAnimationFrame(raf);
    show(data.still.pane, data.still.chat);
    aim(null);
    root.classList.remove("is-pressing");
    toggle.hidden = true;
  }
  function play() {
    toggle.hidden = false;
    t = data.first; prev = 0; lastKey = "";
    raf = requestAnimationFrame(frame);
  }
  toggle.addEventListener("click", () => {
    paused = !paused;
    toggle.textContent = paused ? "Play" : "Pause";
    toggle.setAttribute("aria-pressed", String(paused));
    root.classList.toggle("is-paused", paused);
  });
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(root);
  reduce.addEventListener("change", () => (reduce.matches ? still() : play()));
  announce(data.still.pane);
  if (reduce.matches) still(); else play();
}
