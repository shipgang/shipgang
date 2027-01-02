// What a relay may be reached at: no name, no zone, nothing public.
export function privateIp(ip: string) {
  if (ip === "127.0.0.1" || ip === "::1") return true;
  // A leading zero reads as octal to some URL parsers: 010.0.0.5 would be 8.0.0.5.
  if (/^(?:(?:0|[1-9]\d{0,2})\.){3}(?:0|[1-9]\d{0,2})$/.test(ip)) {
    const [a = 0, b = 0, ...rest] = ip.split(".").map(Number);
    if ([a, b, ...rest].some(n => n > 255)) return false;
    return (a === 100 && b >= 64 && b < 128) || a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168);
  }
  return /^f[cd][0-9a-f]{2}:/i.test(ip);
}

const ROUTE = /^(?:\[([0-9a-f:]+)\]|((?:\d{1,3}\.){3}\d{1,3})):(\d{1,5})$/i;
const MAX_PORT = 65_535;

/** A relay's address as it tells them, host:port, as the base of its URL; undefined for anything else. */
export function routeBase(route: unknown) {
  const m = typeof route === "string" ? ROUTE.exec(route) : null;
  const port = Number(m?.[3]);
  return m && port && port <= MAX_PORT && privateIp(m[1] ?? m[2]!) ? "https://" + m[0].toLowerCase() : undefined;
}
