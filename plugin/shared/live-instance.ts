// The live file's name, the same in the hooks and in the server: the hooks need it at SessionStart, before the server is up.
// The messaging socket is unique to one running Claude Code, and a later one on the same path overwrites a dead one's file.
const FNV_PRIME = 0x01000193;
const HEX = 16;
const SEEDS = "811c9dc5 01000193 9e3779b9 85ebca6b".split(" ").map(s => parseInt(s, HEX));
const WORD = 8;

export function liveInstance(socket: string) {
  const path = socket.replace(/^uds:/, "");
  const hex = SEEDS.map(seed => {
    let h = seed;
    for (let i = 0; i < path.length; i++) h = Math.imul(h ^ path.charCodeAt(i), FNV_PRIME) >>> 0;
    return h.toString(HEX).padStart(WORD, "0");
  }).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}
