// keeper-consent KW-2: the page of a recording at /r/<token>, for the people
// in the meeting. Plain helpers, so the DOM-less suite can test them.

import { PARTICIPANT_TOKEN_PATTERN, type PublicRecordingResponse } from "@saas/contracts/meetings";

/** The edge path of a recording, or null when the address cannot be one. */
export function publicRecordingPath(token: string, stop = false): string | null {
  return PARTICIPANT_TOKEN_PATTERN.test(token) ? `/v1/public/recordings/${token}${stop ? "/stop" : ""}` : null;
}

/** The address a member gives the others. */
export function participantUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, "")}/r/${token}`;
}

/** A recording sends something every half minute. Silent this long, it may be over, or its device offline. */
const QUIET_AFTER_MS = 5 * 60_000;

/** What the page shows. `ask` is one step on from `recording`: nothing stops without it. */
export type RecordingView =
  | { kind: "recording" | "quiet" | "ask"; recorder: string; since: string; heardAt: string; failed: boolean; pictures: boolean }
  /** The server could not say: Stop is offered all the same. */
  | { kind: "unknown"; failed: boolean }
  | { kind: "stopped" }
  | { kind: "over" };

/**
 * What to show for the server's word and the address's query. Only the server
 * says a recording is stopped: an address that claims it changes nothing.
 */
export function recordingView(data: PublicRecordingResponse | null | "unknown", query: { stop?: unknown; failed?: unknown }, now: number): RecordingView {
  if (!data) return { kind: "over" };
  if (data === "unknown") return { kind: "unknown", failed: query.failed === "1" };
  if (data.state === "stopped") return { kind: "stopped" };
  const failed = query.failed === "1";
  // A name is one line of someone else's text: flattened, and never empty.
  const recorder = data.recorder?.replace(/\s+/g, " ").trim().slice(0, 80) || "Someone";
  const quiet = now - Date.parse(data.heardAt) >= QUIET_AFTER_MS;
  return { kind: query.stop === "1" || failed ? "ask" : quiet ? "quiet" : "recording", recorder, since: data.since, heardAt: data.heardAt, failed, pictures: data.pictures === true };
}

/** `Started 12 minutes ago, at 14:05 UTC.` The page runs no script, so it cannot know the reader's clock. */
export function sinceLine(since: string, now: number): string {
  const at = Date.parse(since);
  if (!Number.isFinite(at)) return "";
  return `Started ${agoAt(at, now)}.`;
}

/** `The last of it arrived 12 minutes ago, at 14:05 UTC.` */
export function heardLine(heardAt: string, now: number): string {
  const at = Date.parse(heardAt);
  return Number.isFinite(at) ? `The last of it arrived ${agoAt(at, now)}.` : "";
}

function agoAt(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  const hours = Math.floor(minutes / 60);
  const ago =
    minutes < 1 ? "just now" : minutes < 60 ? `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago` : `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  return `${ago}, at ${new Date(at).toISOString().slice(11, 16)} UTC`;
}
