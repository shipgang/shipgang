import type { ResumeSessionResponse } from "@agentclientprotocol/sdk";
import type { ConfigChoice } from "../../plugin/types/index.d.ts";
import { StartupIssue } from "./startup.ts";

const MAX_EARLY = 16;
const MAX_ID = 512;
type Offer = { id?: string; current: string };
type Evidence = Offer | "missing" | "catalog";

export function verifiedMode(agent: string, want?: string, specialist?: boolean) {
  return !specialist && ["agy", "muse", "codex"].includes(agent) ? want : undefined;
}

export function modeOffer(want: string, mode?: ConfigChoice): Evidence {
  if (!mode) return "catalog";
  return mode.options.some(o => o.value === want) ? { id: mode.id, current: mode.current } : "missing";
}

function merge(prior: Evidence | undefined, next: Evidence): Evidence {
  if (!prior || typeof next === "string") return next;
  if (typeof prior === "string") return prior;
  if (prior.current !== next.current || (prior.id && next.id && prior.id !== next.id)) return "catalog";
  return prior.id ? prior : next;
}

// Notifications can precede session/new's reply. Keep only bounded mode facts, never whole vendor catalogs.
export class ModeEvidence {
  private readonly early = new Map<string, Evidence>();
  private overflow = false;
  private expected?: string;
  invalid = false;

  readonly want: string;
  constructor(want: string) { this.want = want; }

  issue(kind: "missing" | "catalog" = "catalog") {
    return new StartupIssue(this.want === "auto" ? kind === "missing" ? "auto" : "catalog" : "permission");
  }

  observe(session: string, next: Evidence) {
    if (session.length > MAX_ID || (!this.early.has(session) && this.early.size >= MAX_EARLY)) {
      this.overflow = true;
      return;
    }
    this.early.set(session, merge(this.early.get(session), next));
  }

  check(session: string, legacy: ResumeSessionResponse["modes"], catalog?: Evidence, cached?: string) {
    if (this.overflow) throw this.issue();
    let offer = this.early.get(session);
    this.early.clear();
    if (catalog) offer = merge(offer, catalog);
    if (legacy) {
      const ids = legacy.availableModes.map(m => m.id);
      if (!ids.includes(this.want)) throw this.issue("missing");
      if (!ids.includes(legacy.currentModeId) || new Set(ids).size !== ids.length) throw this.issue();
      offer = merge(offer, { current: legacy.currentModeId });
    }
    if (typeof offer === "string") throw this.issue(offer);
    // A bare current-mode notification is not an offer. A cached ID still requires a fresh setter response.
    if (!offer?.id && !legacy && !cached) throw this.issue();
    this.expected = offer?.id ?? (legacy ? undefined : cached);
    return this.expected;
  }

  confirm(offer: Evidence) {
    if (typeof offer === "string" || offer.id !== this.expected || offer.current !== this.want) this.invalid = true;
  }
}
