import type { ResumeSessionResponse, SessionConfigOption } from "@agentclientprotocol/sdk";
import type { ConfigChoice } from "../../plugin/types/index.d.ts";
import { display, redact } from "../redaction.ts";
import { ModeEvidence, modeOffer, verifiedMode } from "./mode-evidence.ts";
import { errText, ModePinError, TimeoutError, type Link } from "./link.ts";

const MAX_SELECTS = 16;
const MAX_VALUES = 128;
const MAX_TOTAL = 256;
const MAX_LABEL = 96;
const MAX_INPUT = 512;
const IDENTIFIER = /^[a-zA-Z0-9_][a-zA-Z0-9_.:+/@-]{0,127}$/;
const SAFE = new Set(["model", "model_config", "thought_level", "reasoning_effort"]);
const POLICY = /mode(?!l)|access|approv|perm|policy|sandbox|yolo|bypass|danger|trust|allow|auth|secur|confirm|exec|tool|network|credential|secret|token|password|apikey|privileg|admin|root|unsafe|guard|autoaccept|elevat/i;

function identifier(s: unknown): s is string {
  return typeof s === "string" && IDENTIFIER.test(s) && !s.includes("://") && redact(s) === s;
}

function label(s: unknown, fallback: string) {
  if (typeof s !== "string" || s.length > MAX_INPUT) return fallback;
  const clean = display(s).replace(/\p{Cf}/gu, "");
  return clean && clean.length <= MAX_LABEL && !clean.includes("://") ? clean : fallback;
}

type Select = Extract<SessionConfigOption, { type: "select" }>;
function values(raw: Select["options"]) {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_VALUES) return;
  const options: ConfigChoice["options"] = [];
  const seen = new Set<string>();
  const grouped = !!raw[0] && typeof raw[0] === "object" && "options" in raw[0];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || grouped !== ("options" in entry)) return;
    const items = "options" in entry ? entry.options : [entry];
    if (!Array.isArray(items) || !items.length || items.length + options.length > MAX_VALUES) return;
    let prefix = "";
    if ("options" in entry) {
      if (!identifier(entry.group) || "value" in entry) return;
      prefix = label(entry.name, entry.group) + " / ";
    }
    for (const item of items) {
      if (!identifier(item?.value) || seen.has(item.value) || "options" in item) return;
      seen.add(item.value);
      const name = label(item.name, item.value);
      options.push({ value: item.value, name: prefix.length + name.length <= MAX_LABEL ? prefix + name : name });
    }
  }
  return options;
}

function parse(raw: SessionConfigOption[] | null | undefined, modeId?: string) {
  const choices: ConfigChoice[] = [];
  const models = new Set<string>();
  let count = 0;
  if (!Array.isArray(raw) || raw.length > MAX_SELECTS) return { choices, models, modeId };
  const mode = raw.find(item => item?.category === "mode" || item?.id === "mode");
  const advertisedMode = identifier(mode?.id) ? mode.id : modeId;
  for (const item of raw) {
    if (item?.type !== "select" || !identifier(item.id) || !identifier(item.currentValue)) continue;
    const { id, category, currentValue: current } = item;
    if (raw.filter(other => other?.id === id).length !== 1) continue;
    const options = values(item.options);
    if (!options?.some(o => o.value === current) || (count += options.length) > MAX_TOTAL) continue;
    const writable = id !== modeId && id !== advertisedMode && SAFE.has(category ?? id) && !POLICY.test(id.replace(/[^a-z]/gi, ""));
    if (writable && (category ?? id) === "model") models.add(id);
    choices.push({ id, name: label(item.name, id), current, writable, options });
  }
  return { choices, models, modeId: advertisedMode };
}

// Policy must not depend on whether a select fits in the Settings picker.
function restricted(raw: ResumeSessionResponse["configOptions"], want: string | undefined, pinned?: string, initial = false) {
  if (raw == null && initial && !pinned) return;
  if (!Array.isArray(raw) || raw.length > MAX_SELECTS) throw new ModePinError("Unverifiable specialist options");
  // These profiles advertise no independent access controls. Unknown ones cannot be confirmed by a mode pin.
  for (const option of raw) {
    if (option?.category === "mode" || option?.id === "mode") continue;
    // codex-acp 2.13.0 advertises its planning preference separately from its access mode.
    if (option?.id === "collaboration_mode" && option.category === "collaboration_mode"
      && (option.currentValue === "default" || option.currentValue === "plan")) continue;
    for (const field of [option?.id, option?.category]) {
      if (field && POLICY.test(field.replace(/[^a-z]/gi, ""))) {
        throw new ModePinError("Unexpected specialist access control");
      }
    }
  }
  const modes = raw.filter(o => o?.category === "mode" || o?.id === "mode" || (pinned && o?.id === pinned));
  if (!modes.length && !pinned) return;
  const mode = modes[0];
  if (!want || modes.length !== 1 || mode?.type !== "select" || !identifier(mode.id) || (pinned && mode.id !== pinned)
    || raw.filter(o => o?.id === mode.id).length !== 1 || !values(mode.options)?.some(o => o.value === want)
    || (!initial && mode.currentValue !== want)) throw new ModePinError("Unconfirmed specialist mode");
  return mode.id;
}

function modeCatalog(want: string, raw: ResumeSessionResponse["configOptions"]) {
  if (!Array.isArray(raw) || raw.length > MAX_SELECTS || raw.filter(o => o?.category === "mode" || o?.id === "mode").length > 1) {
    return modeOffer(want);
  }
  const { choices, modeId } = parse(raw);
  return modeOffer(want, choices.find(c => c.id === modeId));
}

export class Options {
  private evidence?: ModeEvidence;
  epoch = 0;
  private live = parse([]);
  private expected = new Map<string, string>();
  private defaults = new Map<string, string>();
  private changing = false;
  private modeId?: string;
  private want?: string;
  private modeChanged = false;
  private updatedFor?: string;
  private connected = false;
  private restrictedId?: string;
  private confirmed?: string;

  verify(raw: ResumeSessionResponse["configOptions"], want?: string) {
    try {
      this.restrictedId = restricted(raw, want, this.restrictedId);
      return true;
    } catch { return false; }
  }

  summary() {
    const current = (key: string) => this.live.choices.find(c => c.id === key)?.current;
    return {
      model: this.live.choices.find(c => this.live.models.has(c.id))?.current,
      effort: current("reasoning_effort") ?? current("thought_level") ?? current("effort"),
      mode: current(this.live.modeId ?? "mode"),
    };
  }

  list(): ConfigChoice[] { return structuredClone(this.live.choices); }

  get notice() {
    if (!this.connected && this.expected.size) return "Connection lost; settings must be verified on resume.";
    if (this.modeChanged || this.evidence?.invalid) return "Pinned mode changed; start a new session.";
    for (const [id, value] of this.defaults) {
      const model = this.live.choices.find(o => o.id === id);
      if (model && model.current !== value) return "Session configuration changed. Confirm the model in Settings.";
    }
    for (const [id, value] of this.expected) {
      if (!this.live.choices.some(o => o.id === id && o.writable && o.current === value)) {
        return "Session configuration changed or is unavailable. Select settings again or start a new session.";
      }
    }
  }

  disconnect() {
    // Resume may omit untouched defaults. An explicit or interrupted selection must still be verified.
    if (this.connected && !this.notice) {
      for (const c of this.live.choices) {
        if (!this.live.models.has(c.id) || this.expected.has(c.id)) continue;
        if (this.changing) this.expected.set(c.id, c.current);
        else this.defaults.set(c.id, c.current);
      }
    }
    this.live = parse([]);
    this.connected = false;
    this.modeChanged = false;
    this.updatedFor = undefined;
    this.evidence = undefined;
    this.confirmed = undefined;
    this.epoch++;
  }

  private replace(raw: ResumeSessionResponse["configOptions"]) {
    this.epoch++;
    this.live = parse(raw, this.modeId);
    const mode = this.live.modeId && Array.isArray(raw) && raw.length <= MAX_SELECTS && raw.find(o => o?.id === this.live.modeId);
    if (this.want && mode) this.modeChanged = mode.currentValue !== this.want;
  }

  update(sessionId: string, raw: ResumeSessionResponse["configOptions"], expected?: string) {
    if (expected && !this.connected) {
      (this.evidence ??= new ModeEvidence(expected)).observe(sessionId, modeCatalog(expected, raw));
      return;
    }
    this.updatedFor = sessionId;
    this.evidence?.confirm(modeCatalog(this.evidence.want, raw));
    this.replace(raw);
  }

  mode(value: string, sessionId?: string, expected?: string) {
    if (expected && sessionId !== undefined && !this.connected) {
      (this.evidence ??= new ModeEvidence(expected)).observe(sessionId,
        identifier(value) ? { current: value } : "catalog");
      return;
    }
    if (this.evidence && value !== this.evidence.want) this.evidence.invalid = true;
    this.epoch++;
    this.confirmed = value;
    if (this.want) this.modeChanged = value !== this.want;
    const choice = this.live.choices.find(o => o.id === this.live.modeId);
    if (!choice) return;
    if (choice.options.some(o => o.value === value)) choice.current = value;
    else this.live.choices = this.live.choices.filter(o => o !== choice);
  }

  async initialize(link: Link, id: string, agent: string, want: string | undefined, state: ResumeSessionResponse, specialist = false) {
    if (specialist) {
      this.restrictedId = restricted(state.configOptions, want, this.restrictedId, true);
      if ((!want && state.modes) || (want && !this.restrictedId && !state.modes?.availableModes.some(m => m.id === want))) {
        throw new ModePinError("Specialist mode not advertised");
      }
    }
    const expected = verifiedMode(agent, want, specialist);
    const evidence = expected ? (this.evidence ??= new ModeEvidence(expected)) : undefined;
    const cached = evidence ? evidence.check(id, state.modes,
      state.configOptions == null ? undefined : modeCatalog(evidence.want, state.configOptions), this.modeId) : this.modeId;
    this.want = want;
    this.connected = true;
    if (this.updatedFor !== id) this.replace(state.configOptions);
    const epoch = this.epoch;
    if (evidence) this.updatedFor = undefined;
    const pinned = await link.pinMode(id, agent, want, state, cached, raw => {
      if (specialist && want) restricted(raw, want, this.restrictedId);
      evidence?.confirm(modeCatalog(evidence.want, raw));
      if (this.connected && (evidence ? !this.updatedFor : this.epoch === epoch)) this.replace(raw);
    }).catch(error => { throw new ModePinError(errText(error)); });
    if (evidence?.invalid) throw evidence.issue();
    if (this.connected) {
      this.modeId = pinned;
      const mode = this.live.choices.find(o => o.id === pinned);
      if (evidence && pinned && (!mode || mode.current !== want || !mode.options.some(o => o.value === want))) {
        throw evidence.issue();
      }
      if (mode) mode.writable = false;
    }
    if (evidence && !pinned && state.modes?.currentModeId !== want && this.confirmed !== want) throw evidence.issue();
    if (specialist && want && !pinned && state.modes?.currentModeId !== want && this.confirmed !== want) {
      throw new ModePinError("Missing specialist mode confirmation");
    }
    if (this.modeChanged) throw new ModePinError("agent did not confirm the pinned mode");
  }

  async change(link: Link, sessionId: string, id: string, value: string) {
    const option = this.live.choices.find(o => o.id === id);
    if (!option?.writable || id === this.modeId || !option.options.some(o => o.value === value)) {
      throw new Error("Setting is read-only or no longer offered; refresh before configuring");
    }
    if (this.expected.size >= MAX_SELECTS && !this.expected.has(id)) throw new Error("Settings changed; start a new session");
    this.epoch++;
    const previous = this.live;
    this.changing = true;
    const response = await link.setOption(sessionId, id, value).catch(error => {
      if (error instanceof TimeoutError) {
        this.expected.set(id, option.current);
        throw error;
      }
      throw new Error("agent rejected the configuration request; refresh before retrying");
    }).finally(() => { this.changing = false; });
    if (!this.connected) throw new Error("session connection closed during configuration");
    // A notification can arrive while the RPC is in flight. Never roll back a newer offer.
    const confirms = (choices: ConfigChoice[]) => choices.some(c => c.id === id && c.writable && c.current === value);
    const raw = response?.configOptions;
    const conflict = previous !== this.live && raw != null && !confirms(parse(raw, this.modeId).choices);
    if (raw != null || previous === this.live) this.evidence?.confirm(modeCatalog(this.evidence.want, raw));
    if (previous === this.live) this.replace(raw);
    if (conflict || !confirms(this.live.choices) || this.modeChanged || this.evidence?.invalid) {
      throw new Error("agent did not confirm the requested configuration; refresh before retrying");
    }
    this.defaults.delete(id);
    this.expected.set(id, value);
  }
}
