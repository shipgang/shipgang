// The only part that differs between the doors: Orca's bridge when the page runs in Orca, else the local web server.

type OrcaBridge = {
  plugin: {
    request(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
    on(event: string, handler: (payload: unknown) => void): unknown;
  };
};

export type Transport = {
  ask(name: string, input?: unknown): Promise<unknown>;
  listen(event: string, fn: (payload: unknown) => void): void;
  /** Said when asking fails: who is not answering, and what to do. */
  lost: string;
};

/** Long enough for a worker that is starting; short enough to say it is not answering. */
const ASK_MS = 8000;

export function transport(): Transport {
  const orca = (globalThis as { orca?: OrcaBridge }).orca;
  if (orca) {
    return {
      ask: (name, input) => orca.plugin.request(name, input, { timeoutMs: ASK_MS }),
      listen: (event, fn) => void orca.plugin.on(event, fn),
      lost: "ShipGang is not answering. Trying again.",
    };
  }
  let events: EventSource | undefined;
  return {
    async ask(name, input) {
      const response = await fetch(`./ask/${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input }),
        signal: AbortSignal.timeout(ASK_MS),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => undefined)) as { error?: { message?: string } } | undefined;
        throw new Error(body?.error?.message ?? `${name}: ${response.status}`);
      }
      return ((await response.json()) as { output?: unknown }).output;
    },
    listen(event, fn) {
      events ??= new EventSource("./events");
      // A dropped stream retries by itself; asking now shows at once whether the server is gone.
      if (event === "changed") events.addEventListener("error", () => fn(undefined));
      events.addEventListener(event, (message) => fn(JSON.parse((message as MessageEvent<string>).data)));
    },
    lost: "Board closed. Run /shipgang web to open it again.",
  };
}
