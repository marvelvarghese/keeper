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

/** What the page shows. `ask` is one step on from `recording`: nothing stops without it. */
export type RecordingView =
  | { kind: "recording" | "ask"; recorder: string; since: string; failed: boolean }
  | { kind: "stopped" }
  | { kind: "over" };

/**
 * What to show for the server's word and the address's query. Only the server
 * says a recording is stopped: an address that claims it changes nothing.
 */
export function recordingView(data: PublicRecordingResponse | null, query: { stop?: unknown; failed?: unknown }): RecordingView {
  if (!data) return { kind: "over" };
  if (data.state === "stopped") return { kind: "stopped" };
  const failed = query.failed === "1";
  // A name is one line of someone else's text: flattened, and never empty.
  const recorder = data.recorder?.replace(/\s+/g, " ").trim().slice(0, 80) || "Someone";
  return { kind: query.stop === "1" || failed ? "ask" : "recording", recorder, since: data.since, failed };
}

/** `Started 12 minutes ago, at 14:05 UTC.` The page runs no script, so it cannot know the reader's clock. */
export function sinceLine(since: string, now: number): string {
  const at = Date.parse(since);
  if (!Number.isFinite(at)) return "";
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  const hours = Math.floor(minutes / 60);
  const ago =
    minutes < 1 ? "just now" : minutes < 60 ? `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago` : `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  return `Started ${ago}, at ${new Date(at).toISOString().slice(11, 16)} UTC.`;
}
