// What each thing on the board is, as a mark: a CLI's own, else a plain one.
import type { Party } from "../view.ts";

const SVG = "http://www.w3.org/2000/svg";

export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

const MARKS: Record<string, string> = { claude: "claude", codex: "codex", grok: "grok", agy: "agy", antigravity: "agy", muse: "muse", opencode: "opencode", pi: "pi" };

/** The CLI's own mark; one we have no mark for shows its first letter, and a plain terminal the prompt. */
export function markOf(party: Pick<Party, "kind" | "agent" | "name">, small = false): Element {
  const id = party.agent ? MARKS[party.agent.toLowerCase()] : party.kind === "claude" ? "claude" : undefined;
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

/** For a sender the board lists no party for: a contact, an app, or someone gone. */
export function keyMark(key: string): Element {
  const svg = icon(key.startsWith("c:") ? "contact" : key.startsWith("p:") ? "app" : "agent");
  svg.classList.add("ic");
  return svg;
}
