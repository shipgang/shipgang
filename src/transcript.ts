import { appendFileSync, mkdirSync } from "node:fs";
import { Preview } from "./turns/preview.ts";
import { dirname, join } from "node:path";
import { display, redact, RedactedStream, singleLine } from "./redaction.ts";
export { display, lines, redact, RedactedStream, singleLine, terminalText } from "./redaction.ts";

export type Origin = "claude" | "user";
export type TurnOrigin = Origin | "team";
const author = (origin: TurnOrigin) => ({ user: "YOU", claude: "CLAUDE", team: "TEAM" })[origin];
export const teamText = (s: string) => s.replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu, "");
const MAX_AGENT_NAME = 64;
const TIME_LENGTH = 8;
const INPUT_LENGTH = 300;
export const RECENT_TOOLS = 5;
export const LOG_HEADER = "════ [shipgang-v2] ";
const MAX_BLOCK_LINES = 120;
const MAX_TOOL_TEXT = 8000;
const DIFF_SIDE_LINES = 60;

function localStamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const time = () => new Date().toTimeString().slice(0, TIME_LENGTH);
// Only ShipGang may create a line that looks like a transcript marker.
const quoted = (s: string) => s.replace(/^(?= {2,}(?:[+│-]|---) |[^\S\n]*(?:════|▶|◆|💭|⚙|\?|↳|■|☰|·|✓|✗|… unfinished:|──))/gmu, "│ ");
const indent = (s: string, pad = "  ") => quoted(redact(s)).replace(/\n$/, "").split("\n").map((l) => pad + l).join("\n");

/** Compact diff: trims common head/tail, keeps 2 lines of context, caps each side. Not a real LCS diff. */
export function renderDiff(path: string, oldText: string | null | undefined, newText: string): string[] {
  const a = oldText ? redact(oldText).split("\n") : [];
  const b = redact(newText).split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const ctx = 2;
  const from = Math.max(0, head - ctx);
  const side = (lines: string[], mark: string, label: string) =>
    lines.length <= DIFF_SIDE_LINES ? lines.map((l) => `${mark} ${l}`)
      : [...lines.slice(0, DIFF_SIDE_LINES).map((l) => `${mark} ${l}`), `… ${lines.length - DIFF_SIDE_LINES} more ${label} lines`];
  return [
    `--- ${singleLine(path)}${oldText == null || oldText === "" ? " (new file)" : ""}  @@ line ${from + 1}`,
    ...a.slice(from, head).map((l) => `  ${l}`),
    ...side(a.slice(head, a.length - tail), "-", "removed"),
    ...side(b.slice(head, b.length - tail), "+", "added"),
    ...b.slice(b.length - tail, b.length - tail + ctx).map((l) => `  ${l}`),
  ];
}

/** Short description of what a tool call is about to do, from its raw input. */
export function summarizeInput(raw: any, preview = false): string {
  if (!raw || typeof raw !== "object") return "";
  // agy uses PascalCase keys (CommandLine, Path).
  const lower: Record<string, unknown> = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v]));
  const flag = lower.bypasssandbox === true ? "⚠ outside sandbox: " : "";
  const clip = (s: string) => s.length > INPUT_LENGTH ? s.slice(0, INPUT_LENGTH) + "…" : s;
  for (const k of ["command", "commandline", "cmd", "file_path", "path", "pattern", "query", "url"]) {
    const v = lower[k];
    if (typeof v === "string" && v) return flag + (v.length > MAX_TOOL_TEXT ? "[large input omitted]" : clip(singleLine(v)));
  }
  if (preview) return ""; // Never mirror arbitrary argument objects into the pane.
  const s = JSON.stringify(raw);
  return s === "{}" ? "" : clip(singleLine(s));
}

const textOf = (content: any[] | undefined) =>
  (content ?? []).filter((c) => c.type === "content" && c.content?.type === "text").map((c) => c.content.text as string).join("");

type ToolState = {
  title: string; kind?: string; status?: string; content?: any[]; detail?: string; preview?: string;
  detailShown: boolean; firstTitle: string;
  stream: RedactedStream; snapshots?: boolean; shown: number; tail: string; final?: false;
};
// A finished call keeps what the overview reads. Its output is in the log, and a kept tail would pin the whole result.
type FinishedTool = { final: true; title: string; status?: string };

type Channel = "message" | "thought";

export class Transcript {
  readonly preview = new Preview();
  private mode: Channel | null = null;
  private team = false;
  private lastChannel?: Channel;
  private streams = new Map<Channel, RedactedStream>();
  private tools = new Map<string, ToolState | FinishedTool>();
  private retired = new Set<string>();
  readonly path: string;
  private readonly agent: string;
  /** Writes that failed. The transcript is a record, not something a turn depends on: the session carries on. */
  lost = 0;
  private cause = "";
  private unmarked = false;

  static create(dir: string, name: string, shortId: string, nonce: string) {
    const agent = name.slice(0, MAX_AGENT_NAME).replace(/[^a-zA-Z0-9_-]+/g, "_");
    return new Transcript(join(dir, `${localStamp()}-${agent}-${shortId}-${nonce}.log`), name);
  }

  constructor(path: string, agent: string) {
    this.path = path;
    this.agent = singleLine(agent.toUpperCase());
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  }

  /** Why the file is missing output, once a write has failed. */
  get incomplete() { return this.lost ? this.cause : undefined; }
  /** The path, with a warning once anything is missing from the file. */
  get where() { return this.lost ? `${this.path} (incomplete: could not be written, ${this.cause})` : this.path; }

  // 0600: transcripts hold whatever the agent read.
  private write(s: string) {
    const text = redact(this.team ? teamText(s) : s);
    const gap = this.unmarked ? `\n· transcript incomplete: output was lost here (${this.cause})\n` : "";
    try {
      appendFileSync(this.path, gap + text, { mode: 0o600 });
      this.unmarked = false;
    } catch (error) {
      this.cause = (error as NodeJS.ErrnoException).code ?? "write error";
      if (!this.lost++) console.error("[shipgang] transcript cannot be written:", this.cause, this.path);
      this.unmarked = true;
      // Put a removed folder back, so later lines and the note about the gap have a file to go to.
      if (this.cause === "ENOENT") try { mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 }); } catch { /* the next write reports it */ }
    }
  }
  private line(s: string) {
    this.checkpoint();
    if (this.mode) { this.write("\n"); this.mode = null; }
    this.write(s + "\n");
  }

  header(info: Record<string, string | undefined>) {
    const rest = Object.entries(info).filter(([, v]) => v).map(([k, v]) => `${singleLine(k)}: ${singleLine(v!)}`).join("\n");
    this.line(`${LOG_HEADER}${this.agent} session · ${new Date().toLocaleString()}\n${rest}`);
    // Later gaps are reported; a session with no transcript at all is refused while it can still be.
    if (this.lost) throw new Error(`cannot write the transcript (${this.cause}); check ${dirname(this.path)}`);
  }

  prompt(text: string, origin: TurnOrigin = "claude") {
    this.endStreams();
    this.team = origin === "team";
    if (this.team) text = teamText(text);
    this.preview.begin(text, origin);
    // Keep only IDs so late updates cannot resurrect old tools in the new turn.
    for (const id of this.tools.keys()) this.retired.add(id);
    this.tools.clear();
    this.line(`\n▶ ${author(origin)} → ${this.agent}  ${time()}\n${indent(text)}`);
  }
  answer(text: string, origin: TurnOrigin = "claude") {
    const who = origin === "team" ? "YOU (TEAM)" : author(origin);
    this.line(`↳ ${who} answered: ${singleLine(this.team ? teamText(text) : text)}`);
  }
  note(text: string) { this.line(`· ${singleLine(text)}`); }

  chunk(kind: Channel, text: string) {
    if (!text) return;
    if (kind !== this.lastChannel) this.checkpoint();
    this.lastChannel = kind;
    const stream = this.streams.get(kind) ?? new RedactedStream();
    this.streams.set(kind, stream);
    this.emit(kind, stream.push(this.team ? teamText(text) : text));
  }

  private emit(kind: Channel, safe: string) {
    if (!safe) return;
    if (this.mode !== kind) {
      if (this.mode) this.write("\n");
      this.write(kind === "message" ? `\n◆ ${this.agent}  ${time()}\n` : `\n💭 `);
      this.mode = kind;
    }
    if (kind === "message") this.preview.append(safe);
    this.write(quoted(safe));
  }

  private checkpoint() {
    if (!this.lastChannel) return;
    const kind = this.lastChannel;
    this.lastChannel = undefined;
    this.emit(kind, this.streams.get(kind)!.checkpoint());
  }

  private endStreams() {
    this.lastChannel = undefined;
    for (const [kind, stream] of this.streams) this.emit(kind, stream.push("", true));
    this.streams.clear();
  }

  question(summary: string, origin?: TurnOrigin) {
    const waiting = origin === "team" ? "waiting for the user in Team" : "waiting for a reply";
    this.line(`\n? ${this.agent} ASKS (${waiting})  ${time()}\n${indent(this.team ? teamText(summary) : summary)}`);
  }

  turnEnd(stopReason: string, extra = "") {
    this.endStreams();
    this.preview.finish();
    this.line(`\n■ ${singleLine(stopReason)}${extra ? " · " + singleLine(extra) : ""}  ${time()}\n`);
  }

  /** Feeds tool_call / tool_call_update; returns a one-line summary when the call reaches a final status. */
  tool(u: any): string | undefined {
    const id = u.toolCallId as string;
    if (u.sessionUpdate === "tool_call") this.retired.delete(id);
    else if (this.retired.has(id)) return;
    let t = this.tools.get(id);
    if (t?.final) return;
    const isNew = !t;
    t ??= { title: "tool", firstTitle: "", detailShown: false, stream: new RedactedStream(), shown: 0, tail: "" };
    const previous = u.content ? textOf(t.content) : "";
    this.preview.paths(u.locations);
    this.preview.paths(u.content, true);
    if (u.rawInput != null) {
      t.preview = summarizeInput(u.rawInput, true);
      t.detail = t.preview || summarizeInput(u.rawInput);
    }
    for (const k of ["status", "content"] as const) if (u[k] !== undefined && u[k] !== null) (t as any)[k] = u[k];
    if (typeof u.title === "string") t.title = singleLine(u.title);
    if (typeof u.kind === "string") t.kind = singleLine(u.kind);
    this.tools.set(id, t);

    const detail = t.detail;
    if (isNew) {
      t.firstTitle = t.title;
      t.detailShown = !!detail;
      this.line(`⚙ ${t.kind ? t.kind + "  " : ""}${t.title}${detail ? "  — " + detail : ""}`);
    } else if (!t.detailShown && (detail || t.title !== t.firstTitle)) {
      t.detailShown = true;
      this.line(`  ↳ ${t.title !== t.firstTitle ? t.title : ""}${detail ? (t.title !== t.firstTitle ? "  — " : "") + detail : ""}`);
    }

    const out = textOf(u.content);
    const finished = t.status === "completed" || t.status === "failed";
    // Some providers resend the entire snapshot; others send only a delta.
    if (previous && out && previous !== out) t.snapshots ??= out.startsWith(previous);
    // Deduplicate snapshots even before a newline, but preserve a split PEM delimiter.
    const snapshot = t.snapshots ?? (!out.endsWith("\n") && !/^-+$/.test(out));
    const delta = snapshot && out.startsWith(previous) ? out.slice(previous.length) : out;
    const safe = t.stream.push(delta, finished);
    if (!finished && !safe) return;
    t.shown += safe.length;
    if (t.shown > MAX_TOOL_TEXT && t.shown - safe.length <= MAX_TOOL_TEXT) {
      this.line("    │ … (output continues; its tail is shown when the call ends)");
    }
    t.tail = (t.tail + safe).slice(-MAX_TOOL_TEXT);
    if (!finished) {
      if (t.shown <= MAX_TOOL_TEXT) {
        this.line(indent(t.tail, "    │ "));
        t.tail = "";
      }
      return;
    }

    this.tools.set(id, { final: true, title: t.title, status: t.status });
    const mark = t.status === "completed" ? "✓" : "✗";
    const body = [
      ...(t.content ?? []).filter((c) => c.type === "diff").flatMap((c) => renderDiff(c.path, c.oldText, c.newText ?? "")),
      ...(t.content ?? []).filter((c) => c.type === "terminal").map((c) => `(terminal ${singleLine(String(c.terminalId))})`),
      ...outputLines(t.tail),
    ];
    this.line(`  ${mark} ${t.title}${body.length ? "\n" + body.map((l) => "    " + l).join("\n") : ""}`);
    return `${mark} ${t.title}`;
  }

  /** Only tool metadata belongs in the pane, never streamed output, thoughts or prompt text. */
  overview() {
    const active: string[] = [];
    const recent: string[] = [];
    for (const t of this.tools.values()) {
      if (t.final) {
        const icon = t.status === "completed" ? "✓" : t.status === "failed" ? "×" : "–";
        recent.push(icon + " " + t.title);
      } else if (active.length <= RECENT_TOOLS) {
        const detail = t.preview;
        const verb = t.kind === "read" ? "Read " : t.kind === "edit" ? "Edit " : t.kind === "search" ? "Search " : "";
        active.push(display(detail && !t.title.includes(detail) ? verb + detail : t.title));
      }
    }
    return { active, recent: recent.slice(-RECENT_TOOLS).reverse().map(display) };
  }

  /** Calls the agent never finished (e.g. the turn was cancelled mid-tool) would otherwise never show an end. */
  flushUnfinished() {
    for (const [id, t] of this.tools) {
      if (t.final) continue;
      this.tools.set(id, { final: true, title: t.title, status: t.status });
      this.line(`  … unfinished: ${t.title}`);
    }
  }

  plan(entries: any[]) {
    const marks: Record<string, string> = { completed: "[x]", in_progress: "[~]", pending: "[ ]" };
    this.line(`☰ plan\n${entries.map((e) => `  ${marks[e.status] ?? "[ ]"} ${singleLine(e.content)}`).join("\n")}`);
  }
}

function outputLines(text: string): string[] {
  const t = text.replace(/\n$/, "");
  if (!t.trim()) return [];
  const lines = t.split("\n");
  return (lines.length > MAX_BLOCK_LINES ? [`… ${lines.length - MAX_BLOCK_LINES} lines omitted`, ...lines.slice(-MAX_BLOCK_LINES)] : lines).map((l) => "│ " + l);
}
