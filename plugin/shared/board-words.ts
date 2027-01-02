// What a session reads when the board introduces it: the framing is ours, only the sentence is the person's.
const NAME_MAX = 60;
const ADDRESS = /^uds:\/[^\s"'\u201c\u201d]{1,200}$/;

// A session name is text anyone on the machine can choose.
export const cleanName = (name: string) => name.replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX) || "another session";

export function introduction(peer: { name: string; address: string }, sentence: string) {
  if (!ADDRESS.test(peer.address)) return;
  // The name is data the other session chose: quoted, and cleanName leaves no quote mark to close it.
  return "From the ShipGang board: the person introduced you to another Claude session on this machine, named \u201c" + cleanName(peer.name) + "\u201d. "
    + "Reach it with SendMessage to " + peer.address + "; it got the same words with your name."
    + (sentence ? " The person's words: \u201c" + sentence + "\u201d" : "");
}
