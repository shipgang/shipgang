// What the relay says to a key it does not let in, and how it writes and compares what it is given.
import { timingSafeEqual } from "node:crypto";

const NAME_MAX = 32;
export const REMOVED = "This machine was removed from the relay.";
// Begins as REMOVED does: an older program knows by that to forget its key.
export const GROUP_ENDED = "This machine was removed from the relay: its machine ended the group.";
export const UNKNOWN = "This machine has not joined, or was removed.";
export function same(a: unknown, b: unknown) {
  const [x, y] = [Buffer.from(String(a)), Buffer.from(String(b))];
  return x.length === y.length && timingSafeEqual(x, y);
}

// Accents go first, so "Máy Của Tôi" is may-cua-toi rather than m-y-c-a-t-i.
export const machineName = (raw: unknown) => String(raw ?? "").normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase()
  .replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, NAME_MAX) || "machine";
