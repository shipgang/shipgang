import { spawn, type ChildProcess } from "node:child_process";
import { basename } from "node:path";
import { Refusal, sandboxIssue, StartupIssue } from "./startup.ts";
import { launchPath } from "./path.ts";
import { Readable, Writable } from "node:stream";
import { client, ndJsonStream, PROTOCOL_VERSION, type ClientConnection, type InitializeResponse, type ResumeSessionResponse } from "@agentclientprotocol/sdk";
import { createWebSocketStream } from "@agentclientprotocol/sdk/experimental/ws-client";
import type { AgentSpec } from "../config.ts";

const CANCEL_TIMEOUT_MS = 1000;
const CONFIG_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_MS = 3000;
const REAP_TIMEOUT_MS = 1000;
const STDERR_LINES = 20;
const STDERR_LINE_LIMIT = 4096;
const START_ERROR_LINES = 10;
const MAX_ERROR_DATA = 500;

const INHERITED = [
  "HOME", "USER", "LOGNAME", "SHELL", "PATH", "TERM", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR",
];

const NETWORK_ENV = new Set([
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "SSH_AUTH_SOCK",
]);

function childEnv(spec: AgentSpec, command: string, sandbox?: string) {
  const extra = spec.inheritEnv ?? [];
  if (!Array.isArray(extra) || extra.some(key => !NETWORK_ENV.has(key))) {
    throw new Refusal("inheritEnv accepts only the documented proxy, CA and SSH agent variable names");
  }
  const keys = INHERITED.concat(extra);
  if (command === "grok") keys.push("GROK_HOME", "GROK_AUTH_PATH", "XAI_API_KEY", "GROK_CODE_XAI_API_KEY");
  if (command === "codex-acp" || (command === "npx" && spec.args?.some(a => a.startsWith("@agentclientprotocol/codex-acp@")))) {
    keys.push("CODEX_HOME", "OPENAI_API_KEY", "CODEX_API_KEY");
  }
  const env: NodeJS.ProcessEnv = Object.create(null);
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined && !value.startsWith("()")) env[key] = value;
  }
  env.PATH = launchPath(env.PATH);
  Object.assign(env, spec.env);
  if (spec.sandboxEnv && sandbox) env[spec.sandboxEnv] = sandbox;
  delete env.CLAUDE_CODE_MESSAGING_TOKEN;
  delete env.CLAUDE_CODE_MESSAGING_SOCKET;
  if (process.env.SHIPGANG_ALLOW_NESTED === "1") env.SHIPGANG_ALLOW_NESTED = "1";
  env.SHIPGANG_CHILD = "1";
  return env;
}

// Detached groups can outlive their launcher, even while initialize is still in flight.
const groups = new Set<number>();
function killGroup(pid: number) {
  try { process.kill(-pid, "SIGKILL"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") console.error("[shipgang] cannot stop process group", pid, e);
  }
}
process.once("exit", () => { for (const pid of groups) killGroup(pid); });

function ownGroup(child: ChildProcess) {
  const pid = child.pid;
  if (!pid) return;
  groups.add(pid);
  child.once("exit", () => {
    groups.delete(pid);
    // A surviving descendant may still hold stdout open, so never wait for 'close' here.
    killGroup(pid);
  });
}

export type Sink = {
  notify(method: string, params: any): void;
  request(method: string, params: any): Promise<unknown>;
};

/** One ACP connection (and, for stdio, one agent process) per session: the sandbox is per process. */
export class Link {
  conn!: ClientConnection;
  child?: ChildProcess;
  stderrTail: string[] = [];
  init!: InitializeResponse;

  static async open(spec: AgentSpec, cwd: string, sandbox: string | undefined, sink: Sink, startMs: number, opening?: (link: Link) => void): Promise<Link> {
    const l = new Link();
    const app = client({ name: "shipgang" })
      .onNotification("*", ({ method, params }) => sink.notify(method, params))
      .onRequest("*", ({ method, params }) => sink.request(method, params));

    if (spec.command) {
      const command = basename(spec.command) === "npx-cli.js" ? "npx" : basename(spec.command);
      const env = childEnv(spec, command, sandbox);
      const args = [...(spec.args ?? []), ...((sandbox && spec.sandboxArgs?.[sandbox]) || [])];
      // npx consults the launch directory's .npmrc and local packages. ACP carries the real cwd.
      const launchCwd = command === "npx" ? "/" : cwd;
      const child = spawn(spec.command, args, { cwd: launchCwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
      l.child = child;
      ownGroup(child);
      let partial = false;
      let overflow = false;
      child.stderr!.setEncoding("utf8").on("data", (d: string) => {
        // Pipe chunks need not end on line boundaries. Never expose a detached suffix of an oversized line.
        const prefix = partial ? l.stderrTail.pop() : "";
        const lines = ((prefix ?? "") + d).split("\n");
        for (const [index, line] of lines.entries()) {
          overflow = overflow || line.length > STDERR_LINE_LIMIT;
          if (line) l.stderrTail.push(overflow ? "[long line omitted]" : line);
          if (index < lines.length - 1) overflow = false;
        }
        partial = !d.endsWith("\n");
        l.stderrTail = l.stderrTail.slice(-STDERR_LINES);
      });
      await new Promise<void>((res, rej) => { child.once("spawn", res); child.once("error", rej); });
      try {
        l.conn = app.connect(ndJsonStream(Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>));
        void l.closed.then(() => l.kill());
      } catch (e) {
        await l.kill();
        throw e;
      }
    } else if (spec.url) {
      const secret = spec.secretEnv ? process.env[spec.secretEnv] : undefined;
      if (spec.secretEnv && !secret) throw new Refusal(`${spec.secretEnv} is not set in ShipGang's environment`);
      // Node's WebSocket takes headers in its options object, not as a third argument.
      const NodeWs = function (url: string, protocols?: string | string[], opts?: { headers?: Record<string, string> }) {
        return new (WebSocket as any)(url, { protocols, headers: opts?.headers });
      } as any;
      l.conn = app.connect(createWebSocketStream(spec.url, { WebSocket: NodeWs, headers: secret ? { Authorization: `Bearer ${secret}` } : {} }) as any);
    } else throw new Refusal("agent spec needs `command` or `url`");

    try {
      opening?.(l);
      l.init = await withTimeout(l.conn.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "shipgang", version: "0.6.6" },
        ...(spec.initMeta && { _meta: spec.initMeta }),
      }), startMs, "initialize");
    } catch (e) {
      await l.kill();
      const issue = l.sandboxIssue(spec, sandbox);
      if (issue) throw issue;
      const hint = spec.url ? ` (is the server running at ${spec.url} and ${spec.secretEnv ?? "the secret"} correct?)` : "";
      throw new Error(`${errText(e)}${slowStart(e)}${hint}${l.stderrTail.length ? "\nagent stderr:\n" + l.stderrTail.join("\n") : ""}`);
    }
    return l;
  }

  sandboxIssue(spec: AgentSpec, sandbox?: string) {
    return sandboxIssue(spec, sandbox, this.stderrTail);
  }

  startError(error: unknown) {
    if (error instanceof StartupIssue) return error;
    const Failure = error instanceof ModePinError ? ModePinError : Error;
    const detail = this.stderrTail.length ? "\nagent stderr:\n" + this.stderrTail.slice(-START_ERROR_LINES).join("\n") : "";
    return new Failure(errText(error) + slowStart(error) + detail);
  }

  setOption(sessionId: string, configId: string, value: string) {
    return withTimeout(this.conn.agent.request("session/set_config_option", { sessionId, configId, value }),
      CONFIG_TIMEOUT_MS, "session/set_config_option");
  }

  // A resume can omit configOptions. Reuse the id, never the old process's mode value.
  async pinMode(sessionId: string, agent: string, want: string | undefined, state: ResumeSessionResponse,
    cachedId?: string, observe?: (options: ResumeSessionResponse["configOptions"]) => void) {
    if (!want) return;
    const option = state.configOptions?.find(o => o?.type === "select" && (o.category === "mode" || o.id === "mode"));
    const configId = state.configOptions ? option?.id : cachedId;
    if (configId) {
      if (option?.currentValue === want) return configId;
      const r = await this.setOption(sessionId, configId, want);
      const now = r?.configOptions?.find(o => o?.id === configId)?.currentValue;
      if (now === undefined) throw new Error("agent did not confirm the pinned mode");
      if (now !== want) throw new Error(`${agent} kept mode "${now}" after asking for "${want}"`);
      observe?.(r.configOptions);
      return configId;
    }
    if (state.modes?.currentModeId !== want) {
      await withTimeout(this.conn.agent.request("session/set_mode", { sessionId, modeId: want }), CONFIG_TIMEOUT_MS, "session/set_mode");
    }
  }

  async cancel(sessionId: string, meta: AgentSpec["cancelMeta"]) {
    await withTimeout(this.conn.agent.notify("session/cancel", { sessionId, ...(meta && { _meta: meta }) }),
      CANCEL_TIMEOUT_MS, "session/cancel");
  }

  async closeSession(sessionId: string) {
    if (sessionId && this.init?.agentCapabilities?.sessionCapabilities?.close) {
      await withTimeout(this.conn.agent.request("session/close", { sessionId }), CLOSE_TIMEOUT_MS, "session/close");
    }
  }

  get closed() { return this.conn.closed; }

  private stopping?: Promise<void>;
  kill(graceMs = CLOSE_TIMEOUT_MS) { return this.stopping ??= this.stop(graceMs); }

  private async stop(graceMs: number) {
    const c = this.child;
    const pid = c?.pid;
    if (c && pid && c.exitCode === null && c.signalCode === null) {
      // Grok needs SIGTERM to reap background tasks in separate groups.
      const exited = new Promise<void>(resolve => c.once("exit", () => resolve()));
      c.kill("SIGTERM");
      const timer = setTimeout(() => killGroup(pid), graceMs);
      await withTimeout(exited, graceMs + REAP_TIMEOUT_MS, "agent exit").catch(error => {
        // Retain group ownership for the synchronous exit hook even if reaping stalls.
        console.error("[shipgang]", pid, errText(error));
      });
      clearTimeout(timer);
    }
    this.conn?.close();
  }
}

export function errText(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) {
    const data = "data" in e ? e.data : undefined;
    return String(e.message) + (data ? ` ${JSON.stringify(data).slice(0, MAX_ERROR_DATA)}` : "");
  }
  return String(e);
}

export class ModePinError extends Error {}
export class TimeoutError extends Error {}

// The first run of an npx agent downloads it, which can outlast the default start timeout.
const slowStart = (error: unknown) => error instanceof TimeoutError
  ? ". If the agent needs longer to download or start, set SHIPGANG_START_TIMEOUT_MS to more milliseconds" : "";

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new TimeoutError(`${what} timed out after ${ms} ms`)), ms); })]).finally(() => clearTimeout(t));
}
