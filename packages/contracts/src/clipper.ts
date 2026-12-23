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

// ── The recording notice in a Google Meet chat (keeper-consent KW-6) ─────────
//
// The same way of talking, on any of the app's pages. A recording with others
// has started and the app offers a notice for them: it hands the extension the
// text. Only where the person turned this on in the extension is there an
// answer.

/** Why it was not posted, or that it was; `already`: earlier, for this meeting. */
export const MEET_NOTICE_OUTCOMES = ["posted", "already", "no_call", "several_calls", "no_chat", "draft", "too_long", "failed", "unsure"] as const;
export type MeetNoticeOutcome = (typeof MEET_NOTICE_OUTCOMES)[number];

/** heard: it is there and turned on, and tries. done: how it went. */
export type MeetNoticeMessage =
  | { type: "keeper-notice"; nonce: string; meetingId: string; text: string }
  | { type: "keeper-notice-heard"; nonce: string }
  | { type: "keeper-notice-done"; nonce: string; outcome: MeetNoticeOutcome };

/** The longest notice it takes: a member's own text, and the link. */
export const MEET_NOTICE_MAX_LENGTH = 1_200;

/** One of these messages, whole, sent by the page's own window; else null. */
export function readMeetNoticeMessage(event: { data: unknown; origin: string; source: unknown }, win: { location: { origin: string } }): MeetNoticeMessage | null {
  if (event.source !== win || event.origin !== win.location.origin) return null;
  const data = event.data as Record<string, unknown> | null;
  if (typeof data !== "object" || data === null || !isClipperNonce(data.nonce)) return null;
  const { type, nonce } = data;
  if (type === "keeper-notice-heard") return { type, nonce };
  if (type === "keeper-notice-done" && (MEET_NOTICE_OUTCOMES as readonly unknown[]).includes(data.outcome)) return { type, nonce, outcome: data.outcome as MeetNoticeOutcome };
  if (type === "keeper-notice" && isNoticeFor(data)) return { type, nonce, meetingId: data.meetingId, text: data.text };
  return null;
}

/** A meeting and a text that can be posted for it. */
export function isNoticeFor(raw: { meetingId?: unknown; text?: unknown }): raw is { meetingId: string; text: string } {
  return typeof raw.meetingId === "string" && /^mtg_[0-9a-f]{32}$/.test(raw.meetingId) && typeof raw.text === "string" && raw.text.trim().length > 0 && raw.text.length <= MEET_NOTICE_MAX_LENGTH;
}
