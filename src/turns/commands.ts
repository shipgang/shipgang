import { redact } from "../transcript.ts";

const MAX_COMMANDS = 64;
const COMMAND = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

/** Session/update can race the session/new response. Only use a list bound to the returned id. */
export class Commands {
  private sessionId?: string;
  private names = new Set<string>();

  replace(sessionId: string, advertised: unknown) {
    this.sessionId = sessionId;
    this.names.clear();
    if (!Array.isArray(advertised)) return;
    for (const command of advertised) {
      const name: unknown = command?.name;
      if (typeof name === "string" && COMMAND.test(name) && name === redact(name)) this.names.add(name);
    }
  }

  list(sessionId: string) {
    if (this.sessionId !== sessionId) return [];
    const shown: string[] = [];
    for (const name of this.names) {
      shown.push(name);
      if (shown.length === MAX_COMMANDS) break;
    }
    return shown;
  }

  check(sessionId: string, text: string) {
    if (!text.trim()) throw new Error("message cannot be empty");
    const first = text.trimStart().split(/\s/, 1)[0];
    if (first.startsWith("/") && (this.sessionId !== sessionId || !this.names.has(first.slice(1)))) {
      throw new Error("slash command not advertised by this agent");
    }
  }
}
