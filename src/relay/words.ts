// What the relay says to a key it does not let in, and how it writes and compares what it is given.
import { timingSafeEqual } from "node:crypto";

export { machineName } from "../../sdk/src/machine-name.ts";
export const REMOVED = "This machine was removed from the relay.";
// Begins as REMOVED does: an older program knows by that to forget its key.
export const GROUP_ENDED = "This machine was removed from the relay: its machine ended the group.";
export const UNKNOWN = "This machine has not joined, or was removed.";
export function same(a: unknown, b: unknown) {
  const [x, y] = [Buffer.from(String(a)), Buffer.from(String(b))];
  return x.length === y.length && timingSafeEqual(x, y);
}
