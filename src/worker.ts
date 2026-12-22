import { connect } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { AUTH_MS, endpoint, frames, MAX_INPUT, MAX_OUTPUT, MAX_PENDING, workerTools } from "./mcp/worker-protocol.ts";

const TIMEOUT_MS = 10_000;
const denied: CallToolResult = { isError: true, content: [{ type: "text", text: "Worker request denied or binding expired." }] };
const stop = () => process.exit(0);

function serve() {
  const { SHIPGANG_WORKER_SOCKET: path, SHIPGANG_WORKER_IDENTITY: identity, SHIPGANG_WORKER_TOKEN: token } = process.env;
  delete process.env.SHIPGANG_WORKER_TOKEN;
  if (!path || !token || !/^Bearer [a-f0-9]{64}$/.test(token) || !identity || endpoint(path) !== identity) return stop();
  const socket = connect(path);
  const timeout = setTimeout(stop, AUTH_MS).unref();
  socket.on("error", stop).on("close", stop).on("end", stop);
  process.stdin.on("error", stop).on("end", stop);
  process.stdout.on("error", stop);
  socket.once("connect", () => {
    try {
      if (endpoint(path) !== identity) return stop();
      socket.write(token + "\n");
    } catch { stop(); }
  });

  const server = new McpServer({ name: "team-worker", version: "1" });
  const pending = new Map<number, (reply: CallToolResult) => void>();
  let counter = 0;
  for (const { op, description, inputSchema } of workerTools) {
    server.registerTool("worker_" + op, { description, inputSchema }, (args: object) => {
      if (pending.size >= MAX_PENDING) return denied;
      const index = ++counter;
      const line = JSON.stringify({ ...args, op, index });
      if (Buffer.byteLength(line) > MAX_INPUT) return denied;
      return new Promise<CallToolResult>(resolve => {
        const timer = setTimeout(stop, TIMEOUT_MS).unref();
        pending.set(index, reply => { clearTimeout(timer); resolve(reply); });
        socket.write(line + "\n");
      });
    });
  }
  let ready = false;
  frames(socket, MAX_OUTPUT, line => {
    if (!ready) {
      if (line !== "ready") return stop();
      ready = true;
      clearTimeout(timeout);
      server.server.onclose = stop;
      const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: MAX_INPUT });
      void server.connect(transport).catch(stop);
      return;
    }
    const { index, result } = JSON.parse(line);
    const finish = pending.get(index);
    if (!finish) return stop();
    pending.delete(index);
    finish(result === undefined ? denied : { content: [{ type: "text", text: JSON.stringify(result) }] });
  });
}

try { serve(); } catch { stop(); }
