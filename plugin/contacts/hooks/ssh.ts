// Joining by ssh: the person's own ssh, which checks host keys and logins, does the copy of the docs' for loop.
import type { EngineInterface } from "claude-code";
import { withoutHidden } from "../../shared/characters";

export type JoinLine = { address: string; key: string; pin: string };
// [user@]host as the person types it to ssh: never an option ("-"), a token ("%") or anything a shell would expand.
const NAME = /^(?:[\w.-]+@)?[A-Za-z0-9][\w.-]*$/;
const NAME_MAX = 255;
const CONNECT_S = 15;
// An install clones the plugin, and may run npm.
const SSH_MS = 180_000;
const PLACE_MS = 30_000;
const AT_ONCE = 4;
const LOST = 255;
// The last release that looks for the join file only when a session starts, not once a minute.
const READS_AT_START = [0, 6, 6];
const FILE = "~/.shipgang-machines/join";
export const usable = (name: string) => name.length <= NAME_MAX && NAME.test(name);
type Ran = { exitCode: number; stdout: string; stderr: string; late: boolean };
// Flags of our own only, the name after "--" and a fixed command; the key and the script go on stdin, as VS Code Remote
// does. No forward: this call needs none.
async function ssh($: EngineInterface, name: string, stdin: string): Promise<Ran> {
  const argv = ["ssh", "-a", "-x", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=" + CONNECT_S, "-T", "--", name, "sh -s"];
  const start = await $.clock.now();
  const r = await $.process.run(argv, { stdin, timeoutMs: SSH_MS }).catch(async (error: Error) => {
    if (await $.clock.now() - start < SSH_MS) throw error;
  });
  // Cut off at our timeout, what ran there may have gone on past what it printed.
  const late = !r || await $.clock.now() - start >= SSH_MS;
  return { ...r ?? { exitCode: -1, stdout: "", stderr: "" }, late };
}

// Puts the join file on the machine it runs on. stdin: the line, the address ssh came by, push or pull, "end"; $1: the
// folder, $2: the memberships. The address is the first of the relay's that answers a pinned hello from there, the
// file's own first, as a tailnet address outlives a change of network. No single quote: over ssh it runs inside one.
const PLACE = [
  "set -uf; umask 077",
  'say() { printf "shipgang %s\\n" "$*"; }',
  // Only an address the joining side takes, as privateIp in relay-where.ts: an IP, no name, no zone, nothing public.
  "priv() (",
  "  case $1 in 127.0.0.1|::1) exit 0;; *:*) case $1 in *[!0-9a-fA-F:]*) exit 1;; [fF][cCdD][0-9a-fA-F][0-9a-fA-F]:*) exit 0;; esac; exit 1;; esac",
  "  case $1 in *[!0-9.]*|.*|*.|*..*|*.*.*.*.*) exit 1;; *.*.*.*) ;; *) exit 1;; esac",
  // A leading zero reads as octal to some URL parsers.
  '  IFS=.; set -- $1; for o in "$@"; do case $o in 0|[1-9]|[1-9][0-9]|[1-9][0-9][0-9]) [ "$o" -le 255 ] || exit 1;; *) exit 1;; esac; done',
  '  [ "$1" = 10 ] || { [ "$1" = 192 ] && [ "$2" = 168 ]; } || { [ "$1" = 172 ] && [ "$2" -ge 16 ] && [ "$2" -lt 32 ]; } || { [ "$1" = 100 ] && [ "$2" -ge 64 ] && [ "$2" -lt 128 ]; }',
  ")",
  "read -r line || :; read -r via || :; read -r mode || :; read -r end || :",
  // A stream cut short ends a here-document early, and sh still runs the command.
  '[ "$end" = end ] || { say cut; exit 7; }',
  'd=${1:-$HOME/.shipgang-machines}; d=${d%/}; f=$d/join',
  "r=${2:-$HOME/.shipgang/v1/relays}; took=",
  "set -- $line; addr=${1-} key=${2-} pin=${3-}",
  // The line came from another machine: curl goes to nothing but a relay's own kind of address.
  "case $addr in \\[*\\]:*) h=${addr%%\\]*}; h=${h#\\[};; *:*:*) h=;; *) h=${addr%:*};; esac; p=${addr##*:}",
  'case $p in ""|*[!0-9]*) h=;; esac',
  '[ -n "$h" ] && [ "$p" -ge 1 ] && [ "$p" -le 65535 ] && priv "$h" || { say public "$addr"; exit 8; }',
  'sum256() { printf "%s" "$1" | { sha256sum 2>/dev/null || shasum -a 256 2>/dev/null || openssl dgst -sha256 -r 2>/dev/null; } | cut -c1-32; }',
  'run() { [ -f "$1" ] && [ -x "$1" ]; }',
  '[ -n "$via" ] || via=${SSH_CONNECTION:-}; via=${via%% *}; via=${via#::ffff:}',
  'priv "$via" || via=',
  "case $via in *:*) via=[$via];; esac",
  'alt=${via:+$via:${addr##*:}}; [ "$alt" != "$addr" ] || alt=',
  '[ ! -L "$d" ] || { say link folder; exit 3; }',
  'e=$(mkdir -p "$d" 2>&1) || { say unwritten "$e"; exit 3; }',
  '[ -O "$d" ] || { say folder; exit 3; }',
  'e=$(chmod 700 "$d" 2>&1) || { say unwritten "$e"; exit 3; }',
  '[ ! -L "$f" ] || { say link join; exit 3; }',
  'if [ -e "$f" ]; then',
  '  [ -f "$f" ] && [ -O "$f" ] || { say folder; exit 3; }',
  '  l=; read -r l < "$f" || :; set -- $l; bad=',
  '  [ $# -ge 3 ] && [ ${#3} -eq 44 ] || bad=1',
  "  case ${3-} in *[!A-Za-z0-9+/=]*) bad=1;; esac",
  '  if [ -n "$bad" ]; then took=broken',
  '  elif [ "$3" != "$pin" ]; then',
  // A machine that left that relay, or never joined it, takes this one; one still in it keeps it.
  '    h=$(sum256 "$3"); m=$r/$h.json',
  '    if [ -z "$h" ] || { [ -e "$m" ] && ! grep -q "\\"left\\": *true" "$m"; }; then say other "$1"; exit 5; fi',
  '    [ -e "$m" ] && took="left $1" || took="new $1"',
  "  fi",
  "fi",
  'hello() { printf "%s" "{\\"v\\":1,\\"op\\":\\"hello\\"}" | curl -q -g -s -o /dev/null -w "%{http_code}" --max-time 5 --insecure --pinnedpubkey "sha256//$pin" ' +
    '--proto =https --noproxy "*" -H "content-type: application/json" --data-binary @- "https://$1/v1" 2>/dev/null; }',
  "use=",
  "if command -v curl >/dev/null 2>&1; then",
  '  for a in "$addr" "$alt"; do [ -n "$a" ] && [ "$(hello "$a")" = 200 ] && { use=$a; break; }; done',
  '  [ -n "$use" ] || { say unreachable "$addr" "$alt"; exit 6; }',
  "else use=$addr; say nocurl; fi",
  't=$d/.join-$$; trap "rm -f \\"\\$t\\"" EXIT',
  'e=$({ printf "%s %s %s\\n" "$use" "$key" "$pin" > "$t" && mv -f "$t" "$f"; } 2>&1) || { say unwritten "$e"; exit 3; }',
  'say wrote "$use"; [ -z "$took" ] || say took $took',
  // Adding is a fresh wish of the person, as a typed join is: what a leave of this relay left there goes.
  'h=$(sum256 "$pin"); m=$r/$h.json',
  '[ -n "$h" ] && [ -f "$m" ] && [ ! -L "$m" ] && grep -q "\\"left\\": *true" "$m" && rm -f "$m" && say rejoined',
  '[ "$mode" = push ] || exit 0',
  "c=$(command -v claude 2>/dev/null) || c=",
  'run "$c" || c=$("${SHELL:-/bin/sh}" -lc "command -v claude" </dev/null 2>/dev/null | tail -n 1) || c=',
  'run "$c" || for p in "$HOME/.local/bin/claude" "$HOME/.claude/local/claude"; do run "$p" && { c=$p; break; }; done',
  'run "$c" || { say noclaude; exit 0; }',
  'l=$("$c" plugin list </dev/null 2>/dev/null) || l=',
  "case $l in",
  '  *shipgang@shipgang*) say had "$(printf "%s\\n" "$l" | awk "/shipgang@shipgang/ { f = 1 } f && /Version:/ { print \\$2; exit }")";;',
  '  *) if out=$("$c" plugin marketplace add shipgang/shipgang </dev/null 2>&1 && "$c" plugin install shipgang@shipgang </dev/null 2>&1); then say installed',
  '     else say failed "$(printf "%s" "$out" | tail -n 1)"; fi;;',
  "esac",
].join("\n");
// The other side's file, and the address this ssh reached it at. In braces: sh runs none of it unless all of it came.
const READ = [
  "{",
  "set -uf; f=$HOME/.shipgang-machines/join",
  '[ -f "$f" ] || { printf "shipgang nofile\\n"; exit 4; }',
  'l=; read -r l < "$f" || :; printf "shipgang line %s\\n" "$l"',
  'set -- ${SSH_CONNECTION:-}; printf "shipgang via %s\\n" "${3:-}"',
  "}",
].join("\n") + "\n";
const data = (j: JoinLine, via: string, mode: "push" | "pull") => j.address + " " + j.key + " " + j.pin + "\n" + via + "\n" + mode + "\nend\n";
// What the other machine says reaches the screen and the model: nothing hidden, no control characters, and a bound.
const SAID_MAX = 400;
const clean = (text: string) => withoutHidden(text).replace(/\p{Cc}/gu, "").slice(0, SAID_MAX);
const said = (out: string) => new Map(out.split("\n").filter(l => l.startsWith("shipgang ")).map(l => [l.split(" ")[1]!, clean(l.split(" ").slice(2).join(" "))]));
const last = (text: string) => clean(text.trim().split("\n").at(-1) ?? "");
const lost = (name: string, stderr: string) => "ssh could not log in to " + name + (last(stderr) ? ": " + last(stderr) : ".") + " Run ssh " + name + " once yourself to see why.";
const noSh = (name: string) => "sh did not answer on " + name + ": ShipGang adds only machines with a POSIX shell, such as macOS and Linux.";
const late = (name: string) => "ssh to " + name + " did not end within " + SSH_MS / 60_000 + " minutes.";
const HERE = "this machine";
const NOT_NAME = " is not an ssh name ([user@]host of letters, digits, . _ -).";
/** undefined: no version could be read. */
const newer = (version: string) => {
  const v = /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
  if (!v) return undefined;
  const i = READS_AT_START.findIndex((n, k) => v[k] !== n);
  return i >= 0 && v[i]! > READS_AT_START[i]!;
};

/** Why a place did not take the file; undefined when it did. */
function refusal(s: Map<string, string>, where: string) {
  const there = where === HERE ? "here" : "there";
  if (s.has("public")) return FILE + " names " + s.get("public") + ", not a private or Tailscale address of a relay, so nothing was written on " + where + ".";
  if (s.has("other")) return where + "'s " + FILE + " is for the relay at " + s.get("other") + ". To use this one, run /shipgang leave " + there + " first.";
  if (s.has("unreachable")) return where + " cannot reach the relay at " + s.get("unreachable")!.trim().split(" ").join(" or ") + ".";
  if (s.has("link")) return where + "'s " + (s.get("link") === "folder" ? "~/.shipgang-machines" : FILE) + " is a link: ShipGang writes only a folder and file of its own there.";
  if (s.has("folder")) return where + "'s ~/.shipgang-machines or its join file is not this user's own folder and file.";
  if (s.has("cut")) return "what came to " + where + " was cut short, so nothing was written.";
  if (!s.has("wrote")) return "could not write " + FILE + " on " + where + (s.get("unwritten") ? ": " + s.get("unwritten") : "") + ".";
}

function installed(s: Map<string, string>) {
  const had = s.get("had");
  if (had !== undefined) {
    const late = newer(had);
    if (late === undefined) return " ShipGang was there.";
    return " ShipGang " + had + " was there: " + (late ? "its open sessions join within a minute" : "its sessions join when they start")
      + ", unless it is in another relay by a code.";
  }
  if (s.has("installed")) return " Installed ShipGang there with claude plugin install: sessions started there from now on join.";
  if (s.has("noclaude")) return " No Claude Code there: once it and ShipGang are installed, it joins.";
  if (s.has("failed")) return " Installing ShipGang failed: " + s.get("failed");
}

/** What the file took the place of, there or on this machine. */
function replaced(s: Map<string, string>, here: boolean) {
  const [how, address] = s.get("took")?.split(" ") ?? [];
  const it = here ? "this machine" : "it";
  return (!how ? "" : how === "broken" ? " It replaced one " + (here ? "here" : "there") + " that was not a join line."
    : " It replaced the one" + (here ? " here" : "") + " for the relay at " + address + ", which " + it + (how === "left" ? " had left." : " had not joined."))
    + (s.has("rejoined") ? " " + (here ? "This machine" : "It") + " had left this relay: that leave is undone " + (here ? "here" : "there") + ", so it joins again." : "");
}

async function addOne($: EngineInterface, name: string, j: JoinLine) {
  if (!usable(name)) return name + NOT_NAME;
  const r = await ssh($, name, "sh -c '" + PLACE + "' sh <<'SHIPGANG_JOIN'\n" + data(j, "", "push") + "SHIPGANG_JOIN\n");
  const s = said(r.stdout);
  if (r.late && !s.has("wrote")) return name + ": " + late(name) + " Run /shipgang add " + name + " again to see whether its " + FILE + " was written.";
  if (!s.size) return name + ": " + (r.exitCode === LOST ? lost(name, r.stderr) : noSh(name));
  const no = refusal(s, name);
  if (no) return name + ": not added; " + no;
  return name + ": wrote " + FILE + " there (only that user can read it), for the relay at " + s.get("wrote") + "." + replaced(s, false)
    + (s.has("nocurl") ? " It has no curl, which ShipGang needs." : "")
    + (installed(s) ?? (r.late ? " Installing ShipGang there did not end within " + SSH_MS / 60_000 + " minutes" : " ssh ended before ShipGang was installed")
      + ": /shipgang add " + name + " again goes on from there.");
}

/** Each name on a line of its own; one that fails never stops the others. */
export async function addBySsh($: EngineInterface, names: string[], j: JoinLine) {
  const out: string[] = Array.from({ length: names.length });
  let next = 0;
  const lane = async () => {
    for (let i = next++; i < names.length; i = next++) out[i] = await addOne($, names[i]!, j).catch((error: Error) => names[i] + ": " + error.message);
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, names.length) }, lane));
  return out.join("\n");
}

/** Another machine's join file, read over ssh and placed in folder: why not, or what it took the place of here. */
export async function fetchBySsh($: EngineInterface, name: string, folder: string, relays: string,
  parse: (text: string) => JoinLine | null | undefined): Promise<{ no: string } | { replaced: string }> {
  if (!usable(name)) return { no: name + NOT_NAME };
  const r = await ssh($, name, READ);
  const s = said(r.stdout);
  if (r.late) return { no: late(name) };
  if (!s.size) return { no: r.exitCode === LOST ? lost(name, r.stderr) : noSh(name) };
  if (s.has("nofile")) return { no: name + " has no " + FILE + ": the machine that hosts writes it while it hosts, unless its key is off." };
  const j = parse(s.get("line") ?? "");
  if (!j) return { no: name + "'s " + FILE + " is not \"<address>:<port> <key> <pin>\"." };
  // PLACE takes it only as an address of a private range or Tailscale.
  const p = said((await $.process.run(["sh", "-c", PLACE, "sh", folder, relays], { stdin: data(j, s.get("via") ?? "", "pull"), timeoutMs: PLACE_MS })).stdout);
  const no = refusal(p, HERE);
  return no ? { no } : { replaced: replaced(p, true) };
}
