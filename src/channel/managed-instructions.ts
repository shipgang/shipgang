import { createHash } from "node:crypto";
import type { AutoAction, AutoCLI, AutoPreview, AutoRequest, AutoResult, AutoRow, InstructionTarget } from "../../plugin/shared/auto-connect.ts";
import { knownPolicy } from "./auto-policy.ts";
import { EditError, MAX_BYTES, publish, snapshot, StaleEdit, UnavailableEdit, UnconfirmedEdit } from "./managed-files.ts";

const START = "<!-- shipgang:start -->";
const END = "<!-- shipgang:end -->";
const MARKER = /<!--\s*ship[-_ ]?gang\b|ship[-_ ]?gang\s*:\s*(?:start|end)/i;
const MALFORMED = "Managed instructions are incomplete, duplicated or changed. Review the file manually.";
type Supported = Extract<InstructionTarget, { path: string }>;

function block(body: string, eol: string) {
  return [START, ...body.split("\n"), END].join(eol);
}

function locate(text: string, body: string, cli: AutoCLI) {
  const start = text.indexOf(START);
  if (start === -1) {
    if (MARKER.test(text)) throw new EditError(MALFORMED);
    return;
  }
  const prefix = text.slice(0, start);
  if (prefix && prefix !== "﻿" && !prefix.endsWith("\n")) throw new EditError(MALFORMED);
  const eol = text.startsWith("\r\n", start + START.length) ? "\r\n" : "\n";
  const close = text.indexOf(END, start + START.length);
  const end = close + END.length;
  if (close === -1 || (end !== text.length && !text.startsWith(eol, end))) throw new EditError(MALFORMED);
  const candidate = text.slice(start + START.length + eol.length, close - eol.length).replaceAll("\r\n", "\n");
  const recognized = candidate === body ? body : knownPolicy(candidate, cli);
  if (!recognized || text.slice(start, end) !== block(recognized, eol)) throw new EditError(MALFORMED);
  const trailing = end === text.length ? "" : eol;
  const removed = block(recognized, eol) + trailing;
  const suffix = text.slice(start + removed.length);
  if (MARKER.test(prefix) || MARKER.test(suffix)) throw new EditError(MALFORMED);
  return { removed, replacement: block(body, eol) + trailing, at: start, outdated: recognized !== body };
}

// Own the following newline, never a separator borrowed from user text. Keep BOM and front matter first.
function insertion(text: string) {
  const offset = text.startsWith("﻿") ? 1 : 0;
  const content = text.slice(offset);
  const opener = /^(---|\+\+\+)[ \t]*\r?\n/.exec(content);
  if (!opener) return offset;
  const close = opener[1] === "---" ? /^(?:---|\.\.\.)[ \t]*\r?\n/m : /^\+\+\+[ \t]*\r?\n/m;
  const match = close.exec(content.slice(opener[0].length));
  if (!match) throw new EditError("Cannot safely insert after possible front matter. Review the file manually.");
  return offset + opener[0].length + match.index + match[0].length;
}

function inspect(home: string, target: Supported, body: string) {
  const file = snapshot(home, target.path);
  const current = locate(file.text, body, target.cli);
  if (current) return { file, state: current.outdated ? "outdated" : "on", at: current.at,
    addition: current.replacement, removal: current.removed } as const;
  const at = insertion(file.text);
  const eol = /\r?\n/.exec(file.text)?.[0] ?? "\n";
  const addition = block(body, eol) + eol;
  if (Buffer.byteLength(file.text) + Buffer.byteLength(addition) > MAX_BYTES) {
    throw new EditError("Instructions would exceed the 1 MiB edit limit.");
  }
  return { file, state: "off", at, addition, removal: "" } as const;
}

function plan(home: string, target: Supported, body: string, action: AutoAction) {
  const { cli, path, activation } = target;
  const { file, state, at, addition, removal: removed } = inspect(home, target, body);
  if ((action === "enable" && state !== "off") || (action === "disable" && state === "off")
    || (action === "update" && state !== "outdated")) throw new StaleEdit();
  const added = action === "disable" ? "" : addition;
  const next = file.text.slice(0, at) + added + file.text.slice(at + removed.length);
  if (Buffer.byteLength(next) > MAX_BYTES) throw new EditError("Instructions would exceed the 1 MiB edit limit.");
  const creates = !file.version && !!added;
  const delta = { cli, path, activation, action, creates, added, removed };
  const token = createHash("sha256").update(JSON.stringify([file, delta, body, next])).digest("hex");
  const preview: AutoPreview = { op: "preview", ...delta, token };
  return { file, next, preview };
}

function message(error: unknown) {
  return error instanceof EditError ? error.message : "Instructions unavailable. Check path, ownership, permissions and file type.";
}

function row(home: string, target: InstructionTarget, body: string): AutoRow {
  if (target.path === undefined) return { ...target, state: "unsupported" };
  try {
    return { ...target, state: inspect(home, target, body).state };
  } catch (error) {
    return { ...target, state: "blocked", reason: message(error) };
  }
}

export async function managedInstructions(home: string, targets: InstructionTarget[], policy: (target: InstructionTarget) => string, request: AutoRequest): Promise<AutoResult> {
  if (request.op === "list") return { op: "list", rows: targets.map(target => row(home, target, policy(target))) };
  const target = targets.find(t => t.cli === request.cli);
  if (target?.path === undefined) return { op: "error", message: target?.reason ?? "No supported instruction target." };
  try {
    const { file, next, preview } = plan(home, target, policy(target), request.action);
    if (request.op === "preview") return preview;
    if (preview.token !== request.token) throw new StaleEdit();
    const backup = await publish(home, target.path, file, next);
    const state = request.action === "disable" ? "off" : "on";
    return { op: "applied", row: { ...target, state }, ...(backup && { backup }) };
  } catch (error) {
    if (error instanceof UnconfirmedEdit) return { op: "unconfirmed", ...(error.recovery && { recovery: error.recovery }) };
    if (error instanceof UnavailableEdit) return { op: "error", unavailable: true, message: error.message };
    if (error instanceof StaleEdit) return { op: "error", stale: true, message: error.message };
    return { op: "error", message: message(error) };
  }
}
