// The head of the page: what each session does, in numbers, the field that finds one by name, and light or dark.
import type { Board } from "../view.ts";
import { element } from "./dom.ts";
import { icon } from "./marks.ts";
import { counts } from "./model.ts";

/** From this many sessions on a name is quicker to type than to look for. */
const FIND_FROM = 15;
const THEME = "shipgang.board.theme";

export type HeadUi = { head: HTMLElement; find: HTMLInputElement; theme: HTMLElement; away: HTMLElement; side: HTMLElement };

/** What is further down the page, brought under what stays in view at the top. */
function jump(words: readonly (Node | string)[], to: HTMLElement): HTMLElement {
  const b = Object.assign(element("button", "jump"), { type: "button" as const });
  b.append(...words);
  b.addEventListener("click", () => {
    to.tabIndex = -1;
    to.focus({ preventScroll: true });
    to.scrollIntoView();
  });
  return b;
}

export function header(ui: HeadUi, store: Storage | undefined, found: () => void, enter: () => void) {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const isDark = () => (root.classList.contains("dark") || (!root.classList.contains("light") && dark.matches));
  const tell = () => ui.theme.setAttribute("aria-checked", String(isDark()));
  const wear = (theme: unknown) => { root.classList.toggle("dark", theme === "dark"); root.classList.toggle("light", theme === "light"); tell(); };
  const kept = () => { try { return store?.getItem(THEME); } catch { return undefined; } };
  // In Orca the page wears Orca's theme, and the switch is not shown.
  if (root.classList.contains("orca")) ui.theme.hidden = true;
  else wear(kept());
  dark.addEventListener("change", tell);
  ui.theme.addEventListener("click", () => {
    const theme = isDark() ? "light" : "dark";
    wear(theme);
    try { store?.setItem(THEME, theme); } catch { /* It holds while the page is open. */ }
  });

  ui.find.addEventListener("input", found);
  ui.find.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.stopPropagation(); ui.find.value = ""; ui.find.blur(); found(); }
    if (event.key === "Enter" || event.key === "ArrowDown") { event.preventDefault(); enter(); }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || ui.find.hidden || (event.target as Element).closest?.("input, textarea")) return;
    event.preventDefault();
    ui.find.select();
  });

  /** Where the other machines, and where Talk, stand under the sessions; as in the page's styles. */
  const narrow = matchMedia("(max-width: 759px)");
  const under = matchMedia("(max-width: 1179px)");

  return {
    /** What the person looks for. */
    sought: () => ui.find.value.trim(),
    /** Whether the name is one the person looks for; with nothing typed everyone is. */
    hit(name: string): boolean { return name.toLowerCase().includes(ui.find.value.trim().toLowerCase()); },
    /** waiting: how many, which the box under this lists and only the page's title counts again. */
    paint(board: Board, waiting: number): void {
      const n = counts(board.parties);
      ui.find.hidden = board.parties.length < FIND_FROM && !ui.find.value;
      // Only machines that joined count: one nearby, found or asking is not one of them yet.
      const joined = (board.machines ?? []).filter((m) => m.key.startsWith("m:")).length;
      const parts = ([[n.working, "working"], [n.waiting, "waiting"], [n.quiet, "idle"], [joined > 1 ? joined : 0, "machines"]] as const).filter(([many]) => many);
      const talk = under.matches && board.talk.length > 0;
      const sig = [waiting, narrow.matches, talk, ...parts.flat()].join("|");
      if (ui.head.dataset.sig === sig) return;
      ui.head.dataset.sig = sig;
      document.title = `${waiting ? `(${waiting}) ` : ""}ShipGang`;
      ui.head.replaceChildren(...parts.map(([many, word]) => {
        const words = [element("strong", "", String(many)), ` ${word}`];
        if (word === "machines" && narrow.matches) return jump(words, ui.away);
        const span = element("span");
        if (word === "working") span.append(icon("run"));
        span.append(...words);
        return span;
      }), ...(talk ? [jump(["Talk"], ui.side)] : []));
    },
  };
}
