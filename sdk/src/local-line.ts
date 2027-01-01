// One request line and one response line per connection, each UTF-8 JSON of at most LINE_BYTES.
import type { Socket } from "node:net";
import { LINE_BYTES, ShipGangError } from "./protocol.ts";

export type Line = { line: string } | { fault: "large" | "text" | "closed" };

export function readLine(socket: Socket, limit = LINE_BYTES): Promise<Line> {
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    let size = 0;
    const done = (result: Line) => {
      socket.off("data", data).off("end", end).off("close", closed).off("error", closed);
      resolve(result);
    };
    const decode = () => {
      try {
        done({ line: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)) });
      } catch {
        done({ fault: "text" });
      }
    };
    function data(chunk: Buffer) {
      const at = chunk.indexOf(10);
      const part = at === -1 ? chunk : chunk.subarray(0, at);
      size += part.length;
      if (size > limit) {
        done({ fault: "large" });
        return;
      }
      chunks.push(part);
      if (at !== -1) decode();
    }
    function end() {
      if (size > 0) decode();
      else done({ fault: "closed" });
    }
    function closed() {
      done({ fault: "closed" });
    }
    socket.on("data", data).once("end", end).once("close", closed).once("error", closed);
  });
}

// Getters stay getters, so a field read as the line is written, such as age, is not read before.
export function withFields<T extends Record<string, unknown>>(body: Record<string, unknown>, extra: T): T {
  const kept = Object.entries(Object.getOwnPropertyDescriptors(body)).filter(([field]) => !(field in extra));
  return Object.defineProperties({ ...extra }, Object.fromEntries(kept));
}

export function parseLine(read: Line): unknown {
  if ("fault" in read) {
    const rule = { large: "is longer than " + LINE_BYTES + " bytes", text: "is not UTF-8 text", closed: "ended before a request" }[read.fault];
    throw new ShipGangError("invalid", "the line " + rule);
  }
  try {
    return JSON.parse(read.line);
  } catch {
    throw new ShipGangError("invalid", "the line is not JSON");
  }
}

// False when the value is too long to send; the caller then closes without an answer.
export function writeLine(socket: Socket, value: object, limit = LINE_BYTES): boolean {
  const line = JSON.stringify(value);
  if (Buffer.byteLength(line) > limit) return false;
  socket.end(line + "\n");
  return true;
}
