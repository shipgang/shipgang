// Plays the replay built by model.ts: swaps the pre-rendered frames on a clock, types the request, moves the pointer,
// marks each of the crew busy or done, and lights the step under the window. Without JS, or with reduced motion, the
// server-rendered still stays.
import type { Agent, Hand, Point, Step } from "./model.ts";

type Part = "chat" | "pane" | "bottom";
type Timeline = { steps: Step[]; loop: number; request: string[]; frames: Record<string, Record<Part, string>>; still: { frame: string; view: string; crew: Record<Agent, Hand> } };

export function start(root: HTMLElement) {
  if (root.dataset.started) return;
  root.dataset.started = "1";
  const data: Timeline = JSON.parse(root.dataset.timeline ?? "{}");
  const steps = [...data.steps].sort((a, b) => a.at - b.at);
  const tpl = (id: string) => root.querySelector<HTMLTemplateElement>('template[data-part="' + id + '"]')?.innerHTML ?? "";
  const parts = { chat: ".sg-replay__chat", pane: ".sg-replay__pane", bottom: ".sg-replay__bottom" } as const;
  const boxes = Object.fromEntries(Object.entries(parts).map(([k, sel]) => [k, root.querySelector<HTMLElement>(sel)!])) as Record<Part, HTMLElement>;
  const pointer = root.querySelector<HTMLElement>(".sg-replay__pointer")!;
  const toggle = root.querySelector<HTMLButtonElement>(".sg-replay__toggle")!;
  const screen = root.querySelector<HTMLElement>(".sg-replay__screen")!;
  const hands = Object.fromEntries([...root.querySelectorAll<HTMLElement>(".sg-replay__hand")].map(h => [h.dataset.agent, h]));

  const shown: Record<Part, string> = { ...data.frames[data.still.frame] };
  function show(frame: string) {
    for (const part of Object.keys(parts) as Part[]) {
      const id = data.frames[frame][part];
      if (id !== shown[part]) { boxes[part].innerHTML = tpl(id); shown[part] = id; }
    }
  }
  function aim(p: Point | null) {
    root.classList.toggle("is-pointing", !!p);
    if (p) { pointer.style.setProperty("--row", String(p.row)); pointer.style.setProperty("--col", String(p.col)); }
  }
  function place(crew: Record<string, Hand>) {
    for (const [agent, hand] of Object.entries(crew)) {
      const h = hands[agent];
      if (!h) continue;
      for (const key of ["post", "left", "busy", "done"] as const) h.toggleAttribute("data-" + key, !!hand[key]);
    }
  }

  // State at time t of a round: the last value each kind of step set; the crew merges per agent.
  function stateAt(t: number) {
    const s = { frame: steps[0].frame!, typed: 0, pointer: null as Point | null, press: false, view: "chat", lit: 1, crew: {} as Record<string, Hand> };
    for (const step of steps) {
      if (step.at > t) break;
      for (const key of ["frame", "typed", "pointer", "press", "view", "lit"] as const) {
        if (step[key] !== undefined) (s as Record<string, unknown>)[key] = step[key];
      }
      for (const [agent, hand] of Object.entries(step.crew ?? {})) s.crew[agent] = { ...s.crew[agent], ...hand };
    }
    return s;
  }
  let t = 0, prev = 0, raf = 0, paused = false, visible = false, lastKey = "";
  // Finish the current gag once typing starts. A new one could run into the first call.
  const scenes = ["bug", "ball", "beat"] as const;
  let scene = 0;
  function playScene() {
    if (scenes[scene] === "ball" && root.clientWidth <= 608) scene++;
    root.dataset.scene = scenes[scene];
    scene = (scene + 1) % scenes.length;
  }
  root.addEventListener("animationend", e => {
    if (!["sg-bug", "sg-ball", "sg-embarrassed"].includes(e.animationName)) return;
    if (t === 0) playScene();
    else delete root.dataset.scene;
  });
  function draw() {
    const s = stateAt(t);
    const key = JSON.stringify(s);
    if (key === lastKey) return;
    lastKey = key;
    show(s.frame);
    // A span shows its own line of the request: the letters typed so far, less the lines before it.
    const typed = boxes.bottom.querySelector<HTMLElement>(".sg-replay__typed");
    if (typed) {
      const n = Number(typed.dataset.line);
      typed.textContent = data.request[n]!.slice(0, Math.max(0, s.typed - data.request.slice(0, n).join("").length));
    }
    aim(s.pointer);
    root.classList.toggle("is-pressing", s.press);
    root.dataset.view = s.view;
    root.dataset.lit = String(s.lit);
    if (s.frame.startsWith("new-")) delete root.dataset.scene;
    place(s.crew);
  }
  // A jump (the first frame, a restart) shows its state at once, without the fade between steps.
  function jump() {
    root.classList.add("is-jump");
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("is-jump")));
  }
  function frame(now: number) {
    const running = !paused && visible && !document.hidden;
    // Long gaps (a background tab) are capped; short ones count in full, so a slow page keeps real time.
    if (running && prev) t += Math.min(now - prev, 1000);
    prev = running ? now : 0;
    if (t >= data.loop) {
      t = 0;
      playScene();
      screen.classList.add("is-cut");
      setTimeout(() => screen.classList.remove("is-cut"), 200);
    }
    draw();
    raf = requestAnimationFrame(frame);
  }
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  function still() {
    cancelAnimationFrame(raf);
    show(data.still.frame);
    const typed = boxes.bottom.querySelector(".sg-replay__typed");
    if (typed) typed.textContent = "";
    aim(null);
    root.classList.remove("is-pressing");
    root.dataset.view = data.still.view;
    delete root.dataset.lit;
    delete root.dataset.scene;
    place(data.still.crew);
    toggle.hidden = true;
    lastKey = "";
  }
  function play() {
    toggle.hidden = false;
    playScene();
    t = 0; prev = 0; lastKey = "";
    jump();
    raf = requestAnimationFrame(frame);
  }
  function pause(on: boolean) {
    paused = on;
    toggle.textContent = paused ? "Play" : "Pause";
    toggle.setAttribute("aria-pressed", String(paused));
    root.classList.toggle("is-paused", paused);
  }
  toggle.addEventListener("click", () => pause(!paused));
  // The round starts once half the screen is in view, so the typing is not spent above the fold; on a short screen
  // that cannot show half of it (a phone held sideways), once it fills half the viewport.
  new IntersectionObserver(([e]) => {
    const fills = e.intersectionRect.height >= 0.5 * (e.rootBounds?.height ?? innerHeight);
    visible = e.isIntersecting && (e.intersectionRatio >= 0.5 || fills);
  }, { threshold: Array.from({ length: 21 }, (_, i) => i / 20) }).observe(screen);
  // "See it in action" plays the round from the start, even when the demo is already on screen.
  const id = root.closest("[id]")?.id;
  if (id) for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href="#' + id + '"]')) {
    link.addEventListener("click", () => { if (!reduce.matches) { t = 0; lastKey = ""; jump(); pause(false); } });
  }
  reduce.addEventListener("change", () => (reduce.matches ? still() : play()));
  if (reduce.matches) still(); else play();
}
