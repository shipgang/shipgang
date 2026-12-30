import type { PermissionOption } from "@agentclientprotocol/sdk";
import { credentialKey, redact, singleLine } from "../redaction.ts";

const MAX_INPUT = 2000;
const MAX_DEPTH = 32;
const HIDDEN = "[redacted · approval disabled]";
const TOO_LARGE = "[truncated · approval disabled]";
// Already-masked input can be unchanged by a second redaction pass.
const INCOMPLETE = /[[<]\s*(?:redacted|masked|hidden|truncated|omitted|withheld)\b|\bapproval disabled\b|\p{Default_Ignorable_Code_Point}|\p{Cs}|\u2800/iu;
export const incomplete = (text: string) => INCOMPLETE.test(text) || redact(text) !== text;
const decisions = ["allow", "reject"] as const;
type Decision = typeof decisions[number];
type Params = { toolCall?: { title?: string; rawInput?: unknown; content?: unknown; locations?: unknown }; options?: PermissionOption[] };

// Check leaf strings before JSON escaping can disguise control characters and quoted secrets.
function inspect(raw: unknown) {
  let remaining = MAX_INPUT;
  function visit(value: unknown, depth: number): string | undefined {
    if (--remaining < 0 || depth > MAX_DEPTH) return TOO_LARGE;
    if (typeof value === "string") {
      remaining -= value.length;
      if (remaining < 0) return TOO_LARGE;
      if (incomplete(value)) return HIDDEN;
    } else if (value && typeof value === "object") {
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        const issue = visit(key, depth + 1);
        if (issue) return issue;
        if (credentialKey(key)) return HIDDEN;
        const nested = visit((value as Record<string, unknown>)[key], depth + 1);
        if (nested) return nested;
      }
    }
  }
  const issue = visit(raw, 0);
  if (issue) return issue;
  const json = JSON.stringify(raw);
  if (!json || json.length > MAX_INPUT) return TOO_LARGE;
  return redact(json) === json ? json : HIDDEN;
}

function prepare({ toolCall, options = [] }: Params) {
  const raw = toolCall?.rawInput;
  const bypass = raw && typeof raw === "object" && "BypassSandbox" in raw && raw.BypassSandbox === true;
  const name = toolCall?.title ?? (raw === undefined ? HIDDEN : "Tool permission");
  const title = typeof name !== "string" || name.length > MAX_INPUT ? TOO_LARGE
    : !name || singleLine(name) !== name || INCOMPLETE.test(name) ? HIDDEN : name;
  const { content, locations } = toolCall ?? {};
  const input = content === undefined && locations === undefined ? (raw == null ? "" : inspect(raw))
    : inspect({ rawInput: raw, content, locations });
  const missing = raw == null || (input !== TOO_LARGE && (typeof raw === "string" ? !raw.trim() : typeof raw !== "object" || !Object.keys(raw).length));
  const body = title + (input ? " · " + input : "");
  const tooLarge = body.length > MAX_INPUT || input === TOO_LARGE || title === TOO_LARGE;
  const hidden = title === HIDDEN || input === HIDDEN || incomplete(body);
  const complete = !tooLarge && !hidden && !missing;
  // Only the shown text changes: an input that is just the title's own command is printed once.
  const echo = complete && toolCall?.title === title && content === undefined && locations === undefined
    && !!raw && typeof raw === "object" && !Array.isArray(raw) && Object.keys(raw).join() === "command"
    && (raw as Record<string, unknown>).command === title;
  const shown = echo ? title : title + (input ? "\n" + input : "");
  const review = tooLarge ? TOO_LARGE : hidden ? HIDDEN : missing ? "[missing raw input · approval disabled]" : shown;
  const text = (bypass ? "⚠ OUTSIDE sandbox · " : "") + review;
  const ids = new Map<Decision, string>();
  for (const decision of decisions) {
    if (!complete && decision === "allow") continue;
    const hits = options.filter(o => o.kind === decision + "_once");
    const id = hits[0]?.optionId;
    if (hits.length === 1 && id && options.filter(o => o.optionId === id).length === 1) ids.set(decision, id);
  }
  const choices = [...ids.keys()];
  const description = "Permission request for: " + (complete ? title + (input ? "\nInput: " + input : "") : text) +
    (bypass ? "\n⚠ The agent asks to run this OUTSIDE its sandbox (BypassSandbox)." : "") +
    "\nOne-shot options: " + (choices.join(" or ") || "none; use agent_cancel") + ".";
  function reply(answer: string) {
    const decision = answer.trim().toLowerCase().replace(/_once$/, "");
    const optionId = ids.get(decision as Decision);
    if (!optionId) throw new Error("Choose an offered one-shot permission: " + (choices.join(" or ") || "none; use agent_cancel"));
    return { outcome: { outcome: "selected", optionId } };
  }
  return { title, text, description, choices, reply };
}

// ACP delivers a fresh object for each request. Freeze the decision mapping at first presentation.
const reviews = new WeakMap<Params, ReturnType<typeof prepare>>();
export function permissionReview(params: Params) {
  const cached = reviews.get(params);
  if (cached) return cached;
  const review = prepare(params);
  reviews.set(params, review);
  return review;
}
