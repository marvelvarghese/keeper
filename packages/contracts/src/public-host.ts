/**
 * Whether a server of ours may send a request to `hostname`, as `URL` spells
 * it: a dotted public name, never an address, `localhost`, or an internal
 * name. Link previews (KF-F) and webhook endpoints (KU-3) both ask it.
 */
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const NUMERIC_HOST_RE = /^(?:\d+|0x[0-9a-f]+|0[0-7]+)$/i;

export function isPublicHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (host.endsWith(".local") || host.endsWith(".internal")) return false;
  // IPv6 literals appear as `[::1]` or contain `:`
  if (host.startsWith("[") || host.includes(":")) return false;
  // IPv4 literals or single-integer/hex/octal IP representations
  if (IPV4_LITERAL_RE.test(host) || NUMERIC_HOST_RE.test(host)) return false;
  // Dotless single-label internal hostnames (e.g. `metadata`, `intranet`)
  return host.includes(".");
}
