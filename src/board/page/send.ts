// Sends what the person asked for, then keeps one line at the card it is about, saying what truly became of it.
import type { Board } from "../view.ts";
import { outcome, type Placed, REQUEST_MS, type Sent } from "./acts.ts";
import { element } from "./dom.ts";
import { placer, type Rect } from "./place.ts";
import type { Transport } from "./transport.ts";

const SENTENCE_MAX = 500;
/** Redraw just after a request would count as not taken. */
const LATE_PAD_MS = 500;
/** A line that says what went well goes by itself after this long; one that says what failed waits for the next act. */
const HIDE_MS = 6000;
/** What goes out this soon after a press came of it. */
const PRESS_MS = 1000;
/** The session refuses control and format characters; they are invisible, so the page drops them rather than refuse. */
const HIDDEN = /[\p{Cc}\p{Cf}]/gu;

/** doing: what is going on until a side answers; anchor: the card or zone the line sits at. */
/** until: the board shows what became of it, so its line goes without waiting for Close. */
export type Act = { input: Record<string, unknown>; names: string[]; doing: string; done?: string; anchor?: string; until?: (board: Board) => boolean;
  /** Waits its turn behind the act under way: a session takes one request at a time, and switches are pressed several in a row. */
  queue?: true };
/** told: what pressing says and to whom, as an empty note still says something. */
type Words = { title: string; told: string; act: (text: string) => Act; back?: HTMLElement | null; anchor: string };
/** One press that undoes something is asked about first. at: what it was pressed on, as it stands now; gone, there is nothing left to ask.
 * back: where the focus came from, when that is not it. */
type Question = { text: string; yes: string; act: Act; at: () => HTMLElement | undefined; back?: HTMLElement | null };

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^invalid_params:?\s*/, "");

/** onLine: an answer that carries a line to copy; the invite card shows it. gone: asked after a failure, why nobody answers any more. */
export function sender(pop: HTMLElement, host: Transport, redraw: () => void, where: (key: string) => HTMLElement | undefined, onLine: (line: string) => void, gone: () => Promise<string | undefined>) {
  let sent: (Sent & { anchor?: string; until?: (board: Board) => boolean }) | undefined;
  let seen: Board | undefined;
  let said: { text: string; anchor?: string; failed?: boolean } | undefined;
  let hiding: { sig: string; timer: ReturnType<typeof setTimeout> } | undefined;
  let asking: Act | undefined;
  let words: Words | undefined;
  let question: Question | undefined;
  let late = false;
  const withdrawn = new Set<string>();
  const queue: { act: Act; from: typeof pressed }[] = [];
  let leaving = false;
  let touched = -Infinity;
  let last = { busy: false };
  const spot = placer(pop);
  let pressed: { at: number; scroll: number; rect: Rect } | undefined;
  let press: typeof pressed;
  addEventListener("click", (event) => {
    const at = event.target as Element;
    // A switch is pressed by its whole line.
    const el = at.closest?.("label") ?? at.closest?.("button, input, summary");
    if (!el || pop.contains(el)) return;
    const words = document.createRange();
    words.selectNodeContents(el);
    const { left, top, right, bottom } = (el.matches("label") ? words : el).getBoundingClientRect();
    pressed = { at: Date.now(), scroll: scrollY, rect: { left, top, right, bottom } };
  }, true);
  const justPressed = () => (pressed && Date.now() - pressed.at < PRESS_MS ? pressed : undefined);
  /** What is said next belongs there; a press inside the line itself leaves it where it is. */
  const near = (from = justPressed()) => { if (from) { press = from; spot.forget(); } };
  const place = (anchor: string | undefined) => {
    const by = press && press.scroll - scrollY;
    spot.at(anchor ? where(anchor) : undefined, by === undefined ? undefined : { ...press!.rect, top: press!.rect.top + by, bottom: press!.rect.bottom + by });
  };
  pop.tabIndex = -1;
  pop.addEventListener("pointermove", () => { touched = Date.now(); });
  document.addEventListener("pointerdown", (event) => { if (question && !pop.contains(event.target as Node)) { question = undefined; redraw(); } });

  async function send(act: Act, back?: HTMLElement | null, from = justPressed()): Promise<void> {
    near(from);
    words = undefined;
    question = undefined;
    asking = act;
    sent = undefined;
    said = undefined;
    late = false;
    redraw();
    try {
      const receipt = (await host.ask("act", act.input)) as { placed: Placed[] };
      sent = { placed: receipt.placed, names: receipt.placed.map((_, i) => act.names[i] ?? ""), at: Date.now(), done: act.done ?? "", doing: act.doing, ...(act.anchor && { anchor: act.anchor }),
        // One that already holds would take the line away at once.
        ...(act.until && !(seen && act.until(seen)) && { until: act.until }) };
      setTimeout(redraw, REQUEST_MS + LATE_PAD_MS);
    } catch (error) {
      said = { text: (await gone()) ?? `Not sent: ${reason(error)}`, failed: true, ...(act.anchor && { anchor: act.anchor }) };
    }
    asking = undefined;
    redraw();
    // Focus stays by what was done: back where it started, else on this line, never lost to the page.
    const lost = !document.activeElement || document.activeElement === document.body;
    if (back?.isConnected && lost) back.focus();
    else if (lost && !pop.hidden) pop.focus();
  }

  async function stop(ids: string[]): Promise<void> {
    const answers = await Promise.all(ids.map((id) => host.ask("withdraw", id).then((r) => (r as { withdrawn?: boolean }).withdrawn === true, () => false)));
    if (answers.every(Boolean)) { said = { text: "Stopped before it was taken.", ...(sent?.anchor && { anchor: sent.anchor }) }; sent = undefined; }
    else late = true;
    redraw();
  }

  function form(w: Words): HTMLElement {
    const box = element("form", "words");
    const label = element("label", "", w.title);
    const input = element("input");
    input.maxLength = SENTENCE_MAX;
    input.placeholder = "Optional note";
    label.append(input);
    const go = Object.assign(element("button", "go", "Introduce"), { type: "submit" });
    const no = Object.assign(element("button", "", "Cancel"), { type: "button" });
    no.addEventListener("click", () => { words = undefined; redraw(); w.back?.focus(); });
    box.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.stopPropagation(); no.click(); } });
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
    // Focus alone would bring only the field into view and leave the buttons under it below the window.
    queueMicrotask(() => { input.focus({ preventScroll: true }); pop.scrollIntoView({ block: "nearest" }); });
    return box;
  }

  function asks(q: Question): HTMLElement {
    const box = element("div", "words");
    const button = (text: string, cls: string, on: (event: MouseEvent) => void) => {
      const b = Object.assign(element("button", cls, text), { type: "button" as const });
      b.addEventListener("click", on);
      return b;
    };
    // By keyboard, as detail 0 says, the focus goes back; after a mouse it would only bring up the dot's words.
    const keep = button("Keep", "quiet-btn", (event) => { const to = q.back ?? q.at(); question = undefined; redraw(); if (!event.detail) to?.focus(); });
    const row = element("span", "acts");
    row.append(button(q.yes, "btn", () => void send(q.act, q.back)), keep);
    box.append(element("p", "", q.text), row);
    box.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.stopPropagation(); keep.click(); } });
    // The harmless answer has the focus, so a second press of the same key changes nothing.
    queueMicrotask(() => keep.focus({ preventScroll: true }));
    return box;
  }

  function stay(): void {
    if (hiding) clearTimeout(hiding.timer);
    hiding = undefined;
  }

  function clear(): void {
    stay();
    sent = undefined;
    said = undefined;
    redraw();
  }

  /** It waits for who moves over it or has its × focused. A pointer that only rests where the pressed button was, or the focus
   * the page put on the line itself, is nobody reading. */
  function hideLater(sig: string): void {
    if (hiding?.sig === sig) return;
    stay();
    const due = () => {
      const at = document.activeElement;
      if (Date.now() - touched >= HIDE_MS && !(at !== pop && pop.contains(at))) return clear();
      hiding = { sig, timer: setTimeout(due, HIDE_MS) };
    };
    hiding = { sig, timer: setTimeout(due, HIDE_MS) };
  }

  function paint(board: Board | undefined, now: number): void {
    if (words || question) stay();
    if (question && !question.at()) question = undefined;
    if (question) {
      const sig = `asks:${question.text}`;
      if (pop.dataset.sig !== sig) pop.replaceChildren(asks(question));
      pop.hidden = false;
      pop.dataset.sig = sig;
      pop.classList.add("form");
      spot.at(question.at());
      return;
    }
    if (words) {
      if (!pop.querySelector("form.words") || pop.dataset.sig !== `words:${words.anchor}`) pop.replaceChildren(form(words));
      pop.hidden = false;
      pop.dataset.sig = `words:${words.anchor}`;
      pop.classList.add("form");
      place(words.anchor);
      return;
    }
    pop.classList.remove("form");
    seen = board;
    if (board && sent?.until?.(board)) sent = undefined;
    let result = sent && outcome(sent, board?.answers ?? [], now);
    if (result?.line) { onLine(result.line); sent = undefined; result = undefined; }
    if (result) for (const id of result.late) if (!withdrawn.has(id)) { withdrawn.add(id); void host.ask("withdraw", id).catch(() => undefined); }
    const was = last.busy;
    last = { busy: Boolean(asking) || Boolean(result?.busy) };
    // What was drawn before this line still shows the act under way.
    if (was !== last.busy && !queue.length) queueMicrotask(redraw);
    const text = asking ? asking.doing : result ? `${late && result.busy ? "Too late to stop: it was already taken. " : ""}${result.text}` : said?.text;
    const failed = result ? Boolean(result.failed) : Boolean(said?.failed);
    const anchor = asking?.anchor ?? sent?.anchor ?? said?.anchor;
    pop.hidden = !text;
    pop.setAttribute("aria-busy", String(last.busy));
    const ids = sent?.placed.flatMap((p) => ("id" in p ? [p.id] : [])) ?? [];
    // Stop only while every side can still give it back: once one took it, nothing can.
    const answered = ids.some((id) => board?.answers?.some((a) => a.id === id));
    const stoppable = Boolean(result?.busy && ids.length && !answered && !late);
    const sig = [text, last.busy, stoppable].join("|");
    if (pop.dataset.sig !== sig) {
      pop.dataset.sig = sig;
      const parts: HTMLElement[] = [element("span", "", text ?? "")];
      if (stoppable) {
        const cancel = Object.assign(element("button", "link", "Stop"), { type: "button" });
        cancel.addEventListener("click", () => void stop(ids));
        parts.push(cancel);
      }
      if (!last.busy) {
        const close = Object.assign(element("button", "close", "×"), { type: "button" });
        close.setAttribute("aria-label", "Close");
        close.addEventListener("click", clear);
        parts.push(close);
      }
      pop.replaceChildren(...parts);
    }
    if (pop.hidden) { press = undefined; spot.forget(); }
    else place(anchor);
    if (text && !last.busy && !asking && !failed) hideLater(sig);
    else stay();
    if (last.busy || !queue.length || leaving) return;
    // After a failure the rest do not go: their line would take its place.
    if (failed) { queue.length = 0; queueMicrotask(redraw); return; }
    // One at a time, however often the page is drawn before it goes.
    leaving = true;
    queueMicrotask(() => { leaving = false; const next = queue.shift()!; void send(next.act, undefined, next.from); });
  }

  return {
    send: (act: Act, back?: HTMLElement | null) => { if (act.queue && (last.busy || asking || queue.length)) queue.push({ act, from: justPressed() }); else void send(act, back); },
    /** Asks for the person's own sentence, at the card it goes to; an empty one sends the plain introduction. */
    words: (asked: Words) => { press = undefined; spot.forget(); words = asked; question = undefined; redraw(); },
    /** Asks before an act, where it was pressed: only its own button sends it. */
    ask: (asked: Question) => { press = undefined; spot.forget(); question = asked; sent = undefined; said = undefined; redraw(); },
    /** A box of its own waits for the person. */
    asking: () => words !== undefined || question !== undefined,
    busy: () => last.busy || Boolean(asking) || queue.length > 0 || words !== undefined,
    /** Where the press of a moment ago stood, for what is said of it later. */
    pressed: justPressed,
    /** A failure the page itself met, such as a terminal that would not open: it stays until the next act. */
    say: (text: string, anchor?: string, from = justPressed()) => { near(from); words = undefined; question = undefined; sent = undefined; said = { text, failed: true, ...(anchor && { anchor }) }; redraw(); },
    /** Takes back what it said, once that is so no more. */
    unsay: (text: string) => { if (said?.text === text) said = undefined; },
    /** The machine an act is about, while it is under way. */
    pending: () => (asking?.anchor ?? sent?.anchor),
    paint,
  };
}
