// Rules for Cloudflare Workers static assets (_headers, _redirects); kept pure so tests can read them.
const YEAR = 31_536_000;

export interface Hashes { scripts: readonly string[]; styles: readonly string[] }

const list = (...parts: readonly string[]) => parts.join(" ").trim();

export function csp({ scripts, styles }: Hashes): string {
  return [
    "default-src 'none'",
    // Search runs Pagefind's WebAssembly; nothing else needs more than same-origin files.
    list("script-src 'self' 'wasm-unsafe-eval'", ...scripts),
    list("style-src 'self'", ...styles),
    // Starlight and Expressive Code set CSS properties in style attributes. The pages are static with no user input,
    // and a hash per value made the header outgrow Cloudflare's line limit as the docs grew; scripts stay hashed.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

// Cloudflare skips header lines longer than this, which would drop the whole CSP.
export const MAX_LINE = 2000;

export function headers(hashes: Hashes): string {
  const text = render(hashes);
  const long = text.split("\n").find(line => line.length > MAX_LINE);
  if (long) throw new Error(`_headers line is ${long.length} characters, over Cloudflare's ${MAX_LINE}: ${long.slice(0, 60)}…`);
  return text;
}

function render(hashes: Hashes): string {
  return `/*
  Content-Security-Policy: ${csp(hashes)}
  Strict-Transport-Security: max-age=63072000; includeSubDomains
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()

/_astro/*
  Cache-Control: public, max-age=${YEAR}, immutable

/pagefind/fragment/*
  Cache-Control: public, max-age=${YEAR}, immutable

/pagefind/index/*
  Cache-Control: public, max-age=${YEAR}, immutable

/*.md
  Content-Type: text/markdown; charset=utf-8

https://:sub.:account.workers.dev/*
  X-Robots-Tag: noindex

https://www.shipgang.dev/*
  X-Robots-Tag: noindex
`;
}

/** 301 for other spellings of each page, ahead of the 307s that html_handling would send. */
export function redirects(htmlFiles: readonly string[]): string {
  const lines: string[] = ["/index.html / 301"];
  for (const file of htmlFiles) {
    if (!file.endsWith("/index.html") || file === "/index.html") continue;
    const page = file.slice(0, -"index.html".length);
    lines.push(`${page.slice(0, -1)} ${page} 301`, `${page.slice(0, -1)}.html ${page} 301`, `${file} ${page} 301`);
  }
  return lines.join("\n") + "\n";
}
