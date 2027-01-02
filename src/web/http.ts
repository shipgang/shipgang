import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { Door } from "../board/board.ts";
import { redirect } from "./redirect.ts";

const LOOPBACK = "127.0.0.1";
const IDLE_MS = 60_000;
const BODY_LIMIT = 4096;
const KEY_BYTES = 32;
const BAD = 400, DENIED = 403, MISSING = 404, GONE = 410;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; worker-src 'none'";
const key = () => randomBytes(KEY_BYTES).toString("base64url");

// The browser never sends the fragment to HTTP. Forget it before making even the first board request.
const START = `const ticket = location.hash.slice(1);
history.replaceState(null, "", "/");
try {
  const result = await fetch("/enter", { method: "POST", body: ticket });
  if (!result.ok) throw Error();
  location.replace(await result.text());
} catch {
  document.body.textContent = "Board closed. Run /shipgang web to open it again.";
}`;

async function body(req: IncomingMessage) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new Error("Request too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Read once: a running server keeps its own page, even when an update changes or removes its folder. */
export function readPage(folder: string) {
  const [html, js, css] = ["index.html", "board.js", "board.css"].map(name => readFileSync(join(folder, name)));
  return { html, js, css };
}

export async function serve({ html, js, css }: ReturnType<typeof readPage>, connect: (changed: (revision: number) => void) => Door, onClose: () => void,
  idleMs = IDLE_MS) {
  const clients = new Set<ServerResponse>();
  const tickets = new Map<string, { until: number; end(): void }>();
  // Cookies ignore ports. Scope this one to a path unique to this listener.
  const base = "/board/" + key() + "/";
  const cookie = "shipgang=" + key();
  const door = connect(revision => {
    for (const client of clients) {
      if (!client.write("event: changed\ndata: " + revision + "\n\n")) client.destroy();
    }
  });
  let origin: string;
  let idle: NodeJS.Timeout;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(idle);
    for (const ticket of tickets.values()) ticket.end();
    server.close();
    server.closeAllConnections();
    door.close();
    onClose();
  }
  function touch() {
    clearTimeout(idle);
    if (!closed && !clients.size) idle = setTimeout(close, idleMs);
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const { headers, method, url } = req;
    const fail = (status: number) => res.writeHead(status).end();
    const send = (type: string, value: string | Buffer) => {
      res.setHeader("Content-Type", type + "; charset=utf-8");
      res.end(value);
    };
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    const site = headers["sec-fetch-site"];
    if ("http://" + headers.host !== origin || (headers.origin !== undefined && headers.origin !== origin) ||
      (method === "POST" && headers.origin !== origin)) return fail(DENIED);
    // file: → loopback is a cross-site navigation. Only the public, empty entry page needs it.
    const entryPage = method === "GET" && url === "/" && headers["sec-fetch-mode"] === "navigate" && headers["sec-fetch-dest"] === "document";
    if (site && site !== "none" && site !== "same-origin" && !entryPage) return fail(DENIED);
    if (method === "GET" && url === "/") return send("text/html", '<!doctype html><title>ShipGang</title><body><script type="module" src="/start.js"></script>');
    if (method === "GET" && url === "/start.js") return send("text/javascript", START);
    if (method === "POST" && url === "/enter") {
      const ticket = await body(req);
      const entry = tickets.get(ticket);
      if (!entry) return fail(DENIED);
      entry.end();
      if (entry.until <= Date.now()) return fail(DENIED);
      touch();
      res.setHeader("Set-Cookie", cookie + "; Path=" + base + "; HttpOnly; SameSite=Strict");
      return send("text/plain", base);
    }
    if (!url?.startsWith(base) || !headers.cookie?.split(/;\s*/).includes(cookie)) return fail(DENIED);
    const path = url.slice(base.length);
    if (method === "GET") {
      if (path === "") return send("text/html", html);
      if (path === "board.js") return send("text/javascript", js);
      if (path === "board.css") return send("text/css", css);
      if (path === "events") {
        clients.add(res);
        touch();
        res.once("close", () => { clients.delete(res); touch(); });
        return sendStream(res);
      }
    }
    if (method !== "POST" || headers["content-type"] !== "application/json") return fail(MISSING);
    const { input } = JSON.parse(await body(req));
    let output;
    try {
      switch (path) {
        case "ask/board": output = await door.board(); break;
        case "ask/seen": output = door.seen(input); break;
        case "ask/open":
          output = await door.open(input);
          if (!output.focused) return fail(GONE);
          break;
        case "ask/act": output = door.act(input); break;
        case "ask/withdraw": output = door.withdraw(input); break;
        default: return fail(MISSING);
      }
    } catch (error) {
      // The same answer Orca gives a panel for a handler's invalid_params.
      if ((error as { code?: unknown }).code !== "invalid_params") throw error;
      res.statusCode = BAD;
      return send("application/json", JSON.stringify({ error: { code: "invalid_params", message: (error as Error).message } }));
    }
    send("application/json", JSON.stringify({ output }));
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch(() => res.writeHead(BAD).end());
  });
  server.listen(0, LOOPBACK);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local port");
  origin = "http://" + LOOPBACK + ":" + address.port;
  touch();
  return {
    close,
    launch(folder?: string) {
      touch();
      const ticket = key();
      const url = origin + "/#" + ticket;
      const remove = folder ? redirect(folder, url) : undefined;
      const timer = setTimeout(end, idleMs).unref();
      function end() {
        clearTimeout(timer);
        tickets.delete(ticket);
        remove?.();
      }
      tickets.set(ticket, { until: Date.now() + idleMs, end });
      return url;
    },
  };
}

function sendStream(res: ServerResponse) {
  res.setHeader("Content-Type", "text/event-stream");
  res.write(": connected\n\n");
}
