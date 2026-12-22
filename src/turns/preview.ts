import { display, singleLine } from "../redaction.ts";
import type { AgentRow } from "../../types/index.d.ts";

const MAX_EVENTS = 6;
const MAX_TURNS = 6;
const MAX_PATHS = 16;
const MAX_PATH = 1024;
const MAX_PROMPT = 16_384;
const MAX_REPLY = 768;

type Exchange = NonNullable<AgentRow["chat"]>[number];

export class Preview {
  readonly events: { at: number; text: string }[] = [];
  record(text: string) {
    this.events.unshift({ at: Date.now(), text: display(text) });
    if (this.events.length > MAX_EVENTS) this.events.pop();
  }

  readonly chat: Exchange[] = [];
  readonly files = new Set<string>();
  private current?: Exchange;

  begin(text: string, origin: NonNullable<AgentRow["origin"]>) {
    // A raw prefix could end inside a credential. Omit large values as a unit.
    const prompt = text.length > MAX_PROMPT ? "[large prompt omitted]" : display(text);
    this.record({ user: "Direct message", claude: "Claude delegated", team: "Team dispatch" }[origin]);
    this.current = { origin, prompt, response: "" };
    this.chat.push(this.current);
    if (this.chat.length > MAX_TURNS) this.chat.shift();
  }

  append(safe: string) {
    if (!this.current || this.current.response.length >= MAX_REPLY) return;
    this.current.response += safe.slice(0, MAX_REPLY - this.current.response.length);
  }

  finish() { this.current = undefined; }

  paths(items: unknown, diffs = false) {
    if (!Array.isArray(items)) return;
    for (const entry of items.slice(0, MAX_PATHS)) {
      if (diffs && entry?.type !== "diff") continue;
      if (!entry?.path || typeof entry.path !== "string" || entry.path.length > MAX_PATH) continue;
      const path = singleLine(entry.path);
      if (!path) continue;
      this.files.delete(path);
      this.files.add(path);
      if (this.files.size > MAX_PATHS) this.files.delete(this.files.values().next().value!);
    }
  }
}
