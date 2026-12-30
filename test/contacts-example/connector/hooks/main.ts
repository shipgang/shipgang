import type { EngineInterface, Register } from "claude-code";
import type { ContactIn, ContactState } from "../../../../contacts/types/index";

// Settings come from the environment, so a trial needs no file: the relay, who signs in, which project it serves.
const POLL_MS = 4000;
const HTTP_MS = 5000;
const PREFIX = "example:";
type Reply = { status: number; body?: unknown };

async function post($: EngineInterface, base: string, token: string, path: string, body: object): Promise<Reply> {
  const r = await $.http.fetch(base + path, {
    method: "POST", body: JSON.stringify(body), timeoutMs: HTTP_MS,
    headers: { "content-type": "application/json", authorization: "Bearer " + token },
  });
  return { status: r.status, body: r.ok ? JSON.parse(r.text) : undefined };
}

/** Worktrees and second clones share a remote; spellings of one remote compare equal. */
function sameRemote(url: string) {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/](.+?)(?:\.git)?\/*$/i.exec(url.trim());
  return (m ? m[1] + "/" + m[2] : url.trim()).toLowerCase();
}

async function poll($: EngineInterface, base: string, token: string, machine: string) {
  const inbox = await post($, base, token, "/inbox", { machine });
  for (const m of (inbox.body ?? []) as ContactIn[]) {
    let status: string;
    // A throw means it may have been shown: leave the reservation to run out instead of offering it elsewhere.
    try { status = (await $.contacts.deliver(m)).status; } catch { continue; }
    if (status === "waiting") continue;
    await post($, base, token, status === "delivered" ? "/ack" : "/release", { id: m.id, machine });
  }
}

export const register: Register = (on) => {
  const config = { base: "", token: "", machine: "" };
  let polling = false;

  on("contacts.list", async ($, e, next) => {
    const under = await next(e);
    if (under.deny !== undefined || !config.token) return under;
    const r = await post($, config.base, config.token, "/people", {}).catch(() => undefined);
    return { value: [...under.value, ...((r?.body ?? []) as { id: string; name: string }[])] };
  });
  on("contacts.send", async ($, e, next) => {
    if (!e.to.startsWith(PREFIX) || !config.token) return next(e);
    const r = await post($, config.base, config.token, "/send", e).catch(() => undefined);
    if (!r || r.status >= 500) return { value: { status: "unknown", say: "The relay did not confirm it." } };
    if (r.status === 401) return { value: { status: "signin", say: "Sign in to the example relay first." } };
    if (r.status === 403) return { value: { status: "denied", say: "This person may not be written to." } };
    if (r.status === 409) return { value: { status: "denied", say: "That question already has its answer." } };
    return { value: r.body as { status: "sent" } };
  });
  on("contacts.status", async ($, e, next) => {
    if (!config.token) return next(e);
    const r = await post($, config.base, config.token, "/status", e).catch(() => undefined);
    return r?.body ? { value: r.body as ContactState } : next(e);
  });

  on("session.start", async ($, e, next) => {
    const started = await next(e);
    const [url, token, project, machine, sendOnly] = await Promise.all([
      $.env.get("CONTACTS_EXAMPLE_URL"), $.env.get("CONTACTS_EXAMPLE_TOKEN"), $.env.get("CONTACTS_EXAMPLE_PROJECT"),
      $.env.get("CONTACTS_EXAMPLE_MACHINE"), $.env.get("CONTACTS_EXAMPLE_SEND_ONLY")]);
    if (!url || !token) return started;
    Object.assign(config, { base: url, token, machine: machine || "this-machine" });
    // A first message may only reach a checkout of its project, so other folders never ask for one.
    const remote = (await $.session.repo())?.remote;
    if (sendOnly || !project || !remote || sameRemote(remote) !== sameRemote(project)) return started;
    $.clock.every(POLL_MS, () => {
      if (polling) return;
      polling = true;
      void poll($, config.base, config.token, config.machine).catch(() => undefined).finally(() => { polling = false; });
    });
    return started;
  });
};
