/**
 * Notes that write themselves (KV-5), as the meeting's page sees them: the
 * server writes them after Stop without telling the app, so the page watches
 * the meeting's runs for a while, and says when one is being written or why
 * one failed. Pure TypeScript, no DOM.
 */

import type { PublicEnhanceRun, PublicMeeting } from "@saas/contracts/meetings";

/** How long after a transcript is ready its notes are looked for: the sweeper asks within two minutes, and writing takes one. */
export const WATCH_NOTES_MS = 5 * 60_000;
export const WATCH_NOTES_EVERY_MS = 3_000;

/** The member's own recording, just transcribed, whose notes may be on their way. */
export function awaitsNotes(
  meeting: Pick<PublicMeeting, "state" | "updatedAt" | "recordedBy" | "transcriptDeletedAt">,
  latest: Pick<PublicEnhanceRun, "state"> | undefined,
  reader: { id: string | undefined; autoEnhance: boolean | undefined },
  now: number,
): boolean {
  if (latest) return latest.state === "running";
  if (meeting.state !== "ready" || meeting.transcriptDeletedAt || !reader.autoEnhance) return false;
  if (!reader.id || meeting.recordedBy !== reader.id) return false;
  return now - Date.parse(meeting.updatedAt) < WATCH_NOTES_MS;
}

/** Why the last run wrote nothing, in words; null when it did write, or runs. */
export function runProblem(latest: Pick<PublicEnhanceRun, "state" | "error"> | undefined): string | null {
  if (latest?.state !== "failed") return null;
  switch (latest.error?.split(":")[0]) {
    case "refusal":
      return "The notes weren't written: the model declined this meeting.";
    case "output_too_long":
      return "The notes weren't written: they came out too long.";
    case "rate_limited":
      return "The notes weren't written: too many requests at once.";
    case "page_write_failed":
      return "The notes weren't written: the page couldn't be changed.";
    default:
      return "The notes couldn't be written.";
  }
}
