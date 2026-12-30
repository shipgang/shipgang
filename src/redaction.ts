import { stripVTControlCharacters } from "node:util";

const MAX_DISPLAY = 180;
const MAX_PENDING = 131_072;

// Strip controls before matching secrets: escape sequences can bisect tokens too.
export const terminalText = (s: string) => stripVTControlCharacters(s).replace(/\t/g, " ")
  .replace(/(?!\n)[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, "");
const NOTICE_LINES = 128;
const BEGIN = /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?)-----/;
const KEY_MARKER = "[redacted private key]";

// A quoted delimiter in prose is not the beginning of a multiline secret.
class PrivateKeys {
  private footer = "";
  private possibleFooter = "";
  private withheld = 0;
  get open() { return !!this.footer || !!this.possibleFooter; }

  mask(text: string, final: boolean) {
    if (!this.open && !text.includes("-----BEGIN ")) return text;
    let result = "";
    for (const line of text.split(/(?<=\n)/)) {
      if (!line) continue;
      let rest = line;
      // A header embedded in code can be followed by a string method, then the actual key on the next line.
      if (this.possibleFooter && line.trim()) {
        if (/^[^a-zA-Z0-9]*(?:\d+[\s→:]+)?[A-Za-z0-9+/]{16,}/u.test(line)) this.footer = this.possibleFooter;
        this.possibleFooter = "";
      }
      if (this.footer) {
        const end = line.indexOf(this.footer);
        if (end === -1) {
          // Diff prefixes and PEM metadata aren't base64 either. Only resume at clear report boundaries.
          if (!/^(?:#{1,6} )?\p{Lu}\p{Ll}{1,24}(?: #?\d+\b|(?: \p{Ll}{1,24}){2,}[.!?]($| ))/u.test(line)) {
            this.withheld++;
            if (this.withheld % NOTICE_LINES === 0) result += this.notice();
            continue;
          }
          result += this.notice();
        } else rest = line.slice(end + this.footer.length);
        this.footer = "";
        this.withheld = 0;
      }
      for (let match; (match = BEGIN.exec(rest));) {
        const prefix = rest.slice(0, match.index);
        const tail = rest.slice(match.index + match[0].length);
        const footer = "-----END " + match[1] + "-----";
        const end = tail.indexOf(footer);
        result += prefix + KEY_MARKER;
        if (end !== -1) rest = tail.slice(end + footer.length);
        else if (/^[\s\\"',\x60\]}+;)|]*(?:<\/pre>\s*)?$/i.test(tail) || /^\s*(?:[A-Za-z0-9+/]{12,}|[A-Za-z0-9+/]+=*\s*$|\\[rn])/.test(tail)) {
          this.footer = footer;
          rest = "";
        } else {
          this.possibleFooter = footer;
          rest = tail;
        }
      }
      result += rest;
    }
    if (final) this.possibleFooter = "";
    if (final && this.footer) {
      result += this.notice();
      this.footer = "";
      this.withheld = 0;
    }
    return result;
  }

  // Report periodically rather than leaking the tail of an unusually long key.
  private notice() { return "\n[" + this.withheld + " lines withheld: unterminated key block]\n"; }
}
const ENV_NAME = /\b(?=[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY))[A-Z0-9_]+/;
const LOGIN_FIELD = /\b(?:DB_PASS|MYSQL_PWD|STRIPE_KEY) *=(?!=)/;
const ENV_FIELD = new RegExp("(?:" + ENV_NAME.source + " *[=:]|" + LOGIN_FIELD.source + ")");
const JSON_FIELD = /["'](?:[\w-]*[_-])?(?:accessToken|refreshToken|clientSecret|token|secret|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key|DB_PASS|MYSQL_PWD|STRIPE_KEY|authorization|cookie|set-cookie)\\*["']\s*(?:[=:]|$)/i;
export const credentialKey = (key: string) => JSON_FIELD.test(JSON.stringify(key) + ":");
const QUERY_FIELD = /[?&#](?:key|api[_-]?key|(?:access_|refresh_|id_)?token|client_secret|password|signature)=/i;
const BEARER = /\bBearer(?=\s|$)/i;
// Config files (INI, YAML, .env, shell) also write these keys in lower or mixed case. Code assigns expressions to the
// same names, so an unquoted value is masked only when the whole value, less closing punctuation, looks like a literal.
// A quoted value is always a literal.
const CONFIG_KEY = String.raw`(?<![\w$.'"-])[_-]*(?:[A-Za-z0-9]+[_-])*[A-Za-z0-9]*?(?:secret|token|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key)[ \t]*[=:]`;
const CONFIG_VALUE = new RegExp("(" + CONFIG_KEY + String.raw`[ \t]*)(?:"((?:\\.|[^"\\\n]){4,})(?:"|$)|'((?:\\.|[^'\\\n]){4,})(?:'|$)|((?:[^\s"'\`,;()[\]{}<>&\\]|&(?![\w.-]*=)(?=[A-Za-z0-9]))+)(\()?)`, "gi");
// An & that starts the next query parameter ends the value. Member access, operators, URLs and assignments are
// code or references, not values.
const EXPRESSION = /^[=:>$*|?~^@]|\?\.|->|:\/\/|^[A-Za-z_][\w.-]*=[^=]|^(?:!+|\+\+|--)?[A-Za-z_$][\w$]*(?:!?\.#?[\w$]+)+(?:!|\+\+|--)?$/;
// A name with an operator (x!, !!x, x++) or a Rust path is judged by its parts, not by its symbols.
const OPERAND = /^(?:!+|\+\+|--)?[A-Za-z_$][\w$]*(?:::[A-Za-z_$][\w$]*)*(?:!|\+\+|--)?$/;
// Digits inside a camelCase or PascalCase name (Uint8Array, getOAuth2Token, KeyV4) are part of the name, not evidence.
const NAME = /^(?=[^a-z]*[a-z])[A-Za-z][a-z]*(?:[A-Z][a-z]*|\d+(?=[A-Z]))*(?:(?<=[A-Z])\d+)?$/;
const MIN_BARE = 8;
// Random strings fit NAME's shape but have about as many capitals as lower-case letters.
const UPPER_SHARE = 3;
const named = (part: string) => NAME.test(part) && part.replace(/[^A-Z]/g, "").length * UPPER_SHARE <= part.replace(/[^a-z]/g, "").length;
function literal(value: string) {
  if (value.length < MIN_BARE || /^[0-9.:/-]+$/.test(value) || EXPRESSION.test(value)) return false;
  if (!OPERAND.test(value) && /[^\w./:-]/.test(value)) return true;
  // Base32 secrets can lack digits; constants that long are split by underscores.
  return value.split(/[^A-Za-z0-9]+/).some(part => /\d/.test(part) && !named(part) || /^[A-Z]{16,}$/.test(part));
}
function configValue(match: string, field: string, double: string | undefined, single: string | undefined, bare: string | undefined, call: string | undefined) {
  // Upper-case names have their own rule above.
  if (!/[a-z]/.test(field)) return match;
  const quoted = double ?? single;
  if (quoted !== undefined) {
    const quote = double !== undefined ? '"' : "'";
    return quoted.startsWith("[redacted") ? match : field + quote + "[redacted]" + (match.endsWith(quote) && match.length > field.length + 1 ? quote : "");
  }
  // A regex anchored at the end would rescan every run of dots that is not at the end.
  let end = bare!.length;
  while (end && (bare![end - 1] === "." || bare![end - 1] === ":")) end--;
  if (call || EXPRESSION.test(bare!) || !literal(bare!.slice(0, end))) return match;
  return field + "[redacted]" + bare!.slice(end);
}
const FIELD = new RegExp([ENV_FIELD, JSON_FIELD, QUERY_FIELD, BEARER].map(re => re.source).join("|"), "gi");

function quoteEnd(text: string, start: number, quote: string) {
  // Each layer of JSON doubles the delimiter width. Embedded quotes have an even number of widths.
  let slashes = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") { slashes++; continue; }
    if (text[i] === quote.at(-1) && (slashes + 1) % (2 * quote.length) === quote.length) return i + 1;
    slashes = 0;
  }
  return -1;
}

// Invalid opening tokens are prose, not a reason to withhold the rest of a report.
// Never impose a line limit on a value that could still be valid multiline JSON.
function possibleContainer(text: string, start: number) {
  const next = text.slice(start + 1).trimStart();
  if (!next || next.startsWith('"') || next.startsWith("\\")) return true;
  if (next.startsWith("'")) return quoteEnd(next, 1, "'") !== -1;
  return text[start] === "[" && /^(?:[[{0-9-]|(?:true|false|null)(?=\s|,|$))/.test(next);
}

// A line break can occur between a field and its value, or inside the quotes.
class QuotedValues {
  private quote = "";
  private depth = 0;
  private expected = "";
  private withheld = 0;
  notice() { return this.quote || this.depth ? "\n[unterminated quoted credential; text withheld]\n" : ""; }
  get open() { return !!this.expected || !!this.quote || !!this.depth; }

  private containerEnd(text: string, start: number) {
    for (let i = start; i < text.length; i++) {
      if (this.quote) {
        const end = quoteEnd(text, i, this.quote);
        if (end < 0) return -1;
        this.quote = "";
        i = end - 1;
      } else if (text[i] === "{" || text[i] === "[") this.depth++;
      else if (text[i] === "}" || text[i] === "]") {
        if (!--this.depth) return i + 1;
      } else if (text[i] === "\\" || text[i] === '"' || text[i] === "'") {
        if (text[i] === "'" && i > 0 && /[\p{L}\p{N}]/u.test(text[i - 1])) continue;
        const quote = /^\\*["']/.exec(text.slice(i))?.[0];
        if (quote) { this.quote = quote; i += quote.length - 1; }
        else while (text[i + 1] === "\\") i++;
      }
    }
    return -1;
  }

  mask(text: string) {
    let from = 0;
    let result = "";
    if (this.quote || this.depth) {
      const end = this.depth ? this.containerEnd(text, 0) : quoteEnd(text, 0, this.quote);
      if (end === -1) return ++this.withheld % NOTICE_LINES === 0 ? this.notice() : "";
      if (this.withheld) result += "\n[" + this.withheld + " lines withheld: quoted credential]\n";
      this.withheld = 0;
      this.quote = "";
      from = end;
    }
    FIELD.lastIndex = from;
    while (true) {
      const field = this.expected || FIELD.exec(text)?.[0];
      if (!field) break;
      // Upper-case assignments only, so code like token = getToken() stays readable.
      const json = JSON_FIELD.test(field);
      if (!json && !QUERY_FIELD.test(field) && !BEARER.test(field) && !ENV_FIELD.test(field)) continue;
      let i = FIELD.lastIndex;
      while (i < text.length && /\s/.test(text[i])) i++;
      if (this.expected && json && !/[=:]$/.test(field) && i < text.length) {
        this.expected = "";
        if (!/[=:]/.test(text[i])) continue;
        this.expected = field.trimEnd() + text[i];
        FIELD.lastIndex = i + 1;
        continue;
      }
      if (i === text.length) {
        this.expected = field;
        break;
      }
      const continued = !!this.expected;
      this.expected = "";
      const quote = /^\\*["']/.exec(text.slice(i))?.[0];
      if (quote) {
        // The second quote in grep "API_KEY=" closes the pattern, including inside JSON.
        const before = FIELD.lastIndex - field.length - quote.length;
        if (!continued && !json && before >= 0 && text.startsWith(quote, before)
          && /^(?:[\s,;.)|&"'\]}]|$)/.test(text.slice(i + quote.length))) continue;
        const end = quoteEnd(text, i + quote.length, quote);
        result += text.slice(from, i) + (json ? quote + "[redacted]" + quote : "[redacted]");
        if (end === -1) {
          this.quote = quote;
          return result;
        }
        from = end;
      } else if (json && (text[i] === "[" || text[i] === "{")) {
        result += text.slice(from, i) + "[redacted]";
        from = this.containerEnd(text, i);
        if (from < 0) {
          if (!possibleContainer(text, i)) {
            this.depth = 0;
            this.quote = "";
            return result + " [malformed credential; line withheld]\n";
          }
          return result;
        }
      } else if (json && /[0-9-]/.test(text[i])) {
        result += text.slice(from, i) + "[redacted]";
        from = i;
        while (from < text.length && /[0-9.eE+-]/.test(text[from])) from++;
      } else if (continued) {
        result += text.slice(from, i) + "[redacted]";
        from = i;
        while (from < text.length && !/\s/.test(text[from])) from++;
        if (BEARER.test(text.slice(i, from))) this.expected = "Bearer";
      } else continue;
      FIELD.lastIndex = from;
    }
    return result + text.slice(from);
  }
}
const BASIC = /\bAuthorization: *Basic +/i;
const COOKIE = /\b(?:Set-)?Cookie: */i;
const CURL_USER = /(?<![\w-])curl(?: +-[\w-]+)* +(?:-u +|--user(?: +|=))/;
function envValue(match: string, field: string, value: string) {
  if (LOGIN_FIELD.test(field) && /^(?:[\w$]+\.)*[\w$]+(?:\(\)|\.[A-Z_]+);?$/.test(value)) return match;
  return field + "[redacted]";
}
const SECRET_PATTERNS: [RegExp, string | typeof configValue | typeof envValue][] = [
  // A bounded scheme keeps a long run of word characters linear.
  [/(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/:@]+:)[^\s/@]+@/gi, "$1[redacted]@"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[redacted]"],
  [new RegExp("(" + BASIC.source + String.raw`)(?!auth(?:entication)?\b)[A-Za-z0-9+/]{4,}={0,2}`, "gi"), "$1[redacted]"],
  [new RegExp("(" + COOKIE.source + String.raw`)(?=[\w.-]+=)[^\n]+`, "gi"), "$1[redacted]"],
  [new RegExp("(" + CURL_USER.source + String.raw`)(?:"[^":\n]*:[^"\n]*"|'[^':\n]*:[^'\n]*'|[^\s:'"]*:[^\s'"]+)`, "g"), "$1[redacted]"],
  [/(https:\/\/hooks\.slack\.com\/services\/)[\w-]+\/[\w-]+\/[\w-]+/gi, "$1[redacted]"],
  [/\b(sk-[A-Za-z0-9_-]{16,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{20,}|xai-[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|npm_[A-Za-z0-9]{30,})/g, "[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted jwt]"],
  [new RegExp("(" + QUERY_FIELD.source + String.raw`)(?!\\["'])[^&#\s"'<>]+`, "gi"), "$1[redacted]"],
  [new RegExp("(" + ENV_FIELD.source + String.raw`\s*)(?!\\["'])([^\s"']+)`, "g"), envValue],
  [CONFIG_VALUE, configValue],
];
function mask(body: string, values = new QuotedValues(), final = true) {
  return SECRET_PATTERNS.reduce((acc, [re, rep]) => acc.replace(re, rep as string), values.mask(body)) + (final ? values.notice() : "");
}
export function redact(s: string) {
  const body = new PrivateKeys().mask(terminalText(s), true);
  if (!body.includes("\n")) return mask(body);
  const values = new QuotedValues();
  return body.split(/(?<=\n)/).map((line, i, all) => mask(line, values, i === all.length - 1)).join("");
}

// Only publish prefixes that cannot be rewritten by a later chunk. A URL may
// still gain an @, and a short token may not yet meet the masking threshold.
const TOKEN_STARTS = ["sk-", "sk_", "rk_", "glpat-", "hf_", "xai-", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_",
  "xoxa-", "xoxb-", "xoxp-", "xoxr-", "xoxs-", "AKIA", "AIza", "eyJ", "npm_"];
const RISK = new RegExp([FIELD.source, BASIC.source, COOKIE.source, CURL_USER.source, CONFIG_KEY, "-----", "://", "\\b(?:" + TOKEN_STARTS.join("|") + ")"].join("|"), "i");
function stablePrefix(text: string) {
  const escape = text.search(/\p{Cc}/u);
  const clean = terminalText(escape < 0 ? text : text.slice(0, escape));
  const boundary = clean.search(RISK);
  if (boundary >= 0) return clean.slice(0, boundary);
  const tail = /\b\w+$/.exec(clean)?.[0];
  if (tail && TOKEN_STARTS.some(prefix => prefix.startsWith(tail))) return clean.slice(0, -tail.length);
  return clean.replace(/-{1,4}$|[\uD800-\uDBFF]$/, "");
}

export class RedactedStream {
  private pending = "";
  private published = 0;
  private keys = new PrivateKeys();
  private values = new QuotedValues();
  private omitted = false;
  get overflowed() { return this.omitted; }

  get preview() {
    if (this.keys.open || this.values.open) return "";
    return stablePrefix(this.pending).slice(this.published);
  }

  checkpoint() {
    const safe = this.preview;
    this.published += safe.length;
    return safe;
  }

  push(text: string, final = false): string {
    if (this.omitted) return "";
    let output = "";
    let start = 0;
    while (start < text.length || final) {
      const newline = text.indexOf("\n", start);
      const end = newline === -1 ? text.length : newline;
      if (this.pending.length + end - start > MAX_PENDING) {
        this.pending = "";
        this.omitted = true;
        return output + this.keys.mask("", true) + "[oversized line; remaining stream omitted]\n";
      }
      const cut = newline === -1 ? end : end + 1;
      this.pending += text.slice(start, cut);
      if (newline === -1 && !final) break;
      // Retain the whole line through checkpoints so every matcher sees its original context.
      const clean = mask(this.keys.mask(terminalText(this.pending), newline === -1), this.values, newline === -1);
      output += clean.slice(this.published);
      this.pending = "";
      this.published = 0;
      if (newline === -1) break;
      start = cut;
    }
    return output;
  }
}

export const singleLine = (s: string) => redact(s).replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, " ").trim();
export const display = (s: string) => singleLine(s).slice(0, MAX_DISPLAY);
// An agent's own line breaks stay; runs of blank lines shrink to one.
export const lines = (s: string) => redact(s).split(/\r\n?|\n/)
  .map(line => line.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, " ").trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
