export const LOCAL_APP = "@local";
export const CHANNEL_DIR = ".shipgang-v1";
export const CHANNEL_PREFIX = "v1:";
export const WAKE = "ShipGang question v1: ";
export const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
export const CODE = /^[a-f0-9]{24}$/;
export const QUESTION_MS = 300_000;
export const MAX_QUESTION_MS = 1_800_000;
export const MAX_QUESTION = 8000;
export const MAX_SEARCH_LINES = 100;
export const MAX_REPLY = 8000;
export const MAX_APPS = 8;
export const MAX_OFFERS = 32;
export const OFFER_MS = 300_000;
export type PairOffer = { app: string; alias: string; code: string; expires: number; pid: number };
export function isOffer(x: unknown): x is PairOffer {
  if (!x || typeof x !== "object" || "kind" in x) return false;
  const { app, alias, code, expires, pid } = x as PairOffer;
  return typeof app === "string" && NAME.test(app) && typeof alias === "string" && NAME.test(alias)
    && typeof code === "string" && CODE.test(code) && Number.isSafeInteger(expires) && Number.isSafeInteger(pid) && pid > 0;
}
export function matchCode(code: string) {
  const visible = 12;
  return code.slice(0, visible).toUpperCase().match(/.{4}/g)!.join("-");
}
