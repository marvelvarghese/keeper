// The link an invitation email carries (KP-6): `<app origin>/invite/<token>`.
//
// membership-worker does not know where the app is served. api-edge does: it
// already holds the allow-list of app origins it answers CORS for, and it
// passes the one this request came from (or the environment's default) in
// `x-app-origin`. The header is set by the edge and is not one a client can
// send through it; this module still checks it is a bare origin before a link
// is built on it, so a malformed value yields no link rather than a bad one.
//
// The raw token exists in the URL this builds and nowhere else outside the
// request that created it: the database keeps its SHA-256, and the URL travels
// to notifications-worker as send-only data that is rendered and not stored.

export const APP_ORIGIN_HEADER = "x-app-origin";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

/**
 * The origin `raw` names, or null when it is not exactly one: `https://host`
 * (optionally with a port), or `http://` for a local development host. No
 * path, query, fragment or credentials.
 */
export function parseAppOrigin(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 255) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.origin !== raw) return null;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)) return url.origin;
  return null;
}

/** The address that accepts an invitation: `<origin>/invite/<token>`. */
export function buildInviteUrl(appOrigin: string, rawToken: string): string {
  return `${appOrigin}/invite/${encodeURIComponent(rawToken)}`;
}

/** An address with the local part hidden: `ada@example.com` → `a***@example.com`. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  return `${email[0]}***${email.slice(at)}`;
}
