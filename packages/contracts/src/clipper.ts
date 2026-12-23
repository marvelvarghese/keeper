// keeper-automation KU-8 (design §6): how the app's /clipper/connect page and
// the web clipper extension's content script on it talk, by
// `window.postMessage` to the page's own origin. The page makes a token only
// after the extension has answered with the nonce it opened the page with.

export const CLIPPER_CONNECT_PATH = "/clipper/connect";
/** The label of the session, as Settings → My account shows it. */
export const CLIPPER_LABEL = "Web clipper";

/**
 * hello: the page asks who is there. ready: the extension opened this page.
 * token: the session, for the extension. saved: it has it.
 */
export type ClipperMessage =
  | { type: "keeper-clipper-hello" | "keeper-clipper-ready" | "keeper-clipper-saved"; nonce: string }
  | { type: "keeper-clipper"; nonce: string; token: string };

const NONCE_RE = /^[A-Za-z0-9_-]{32,64}$/;
export function isClipperNonce(raw: unknown): raw is string {
  return typeof raw === "string" && NONCE_RE.test(raw);
}

/** A message of `type` with this nonce, sent by the page's own window. */
export function isClipperMessage<T extends ClipperMessage["type"]>(
  event: { data: unknown; origin: string; source: unknown },
  win: { location: { origin: string } },
  type: T,
  nonce: string,
): event is { data: Extract<ClipperMessage, { type: T }>; origin: string; source: unknown } {
  if (event.source !== win || event.origin !== win.location.origin) return false;
  const data = event.data as Partial<Extract<ClipperMessage, { type: "keeper-clipper" }>> | null;
  if (typeof data !== "object" || data === null || data.type !== type || data.nonce !== nonce) return false;
  return type !== "keeper-clipper" || (typeof data.token === "string" && data.token.length > 0);
}
