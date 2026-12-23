/** What a workspace chose for its meetings (KW-4), in words. Pure TypeScript, no DOM. */

import type { TranscriptSharing } from "@saas/contracts/meetings";

export const AI_NOTES_OFF = "Your workspace has turned AI notes off.";
export const TRANSCRIPT_PRIVATE = "In this workspace, only whoever made or recorded a meeting reads its transcript.";

export const SHARING_OPTIONS: ReadonlyArray<{ value: TranscriptSharing; label: string }> = [
  { value: "page", label: "Everyone who can open the meeting's page" },
  { value: "recorder", label: "Only who made or recorded the meeting" },
];

/** KW-5: what hiding does and does not, the same wherever it is offered. */
export const HIDE_NUMBERS_HELP =
  "Phone numbers and email addresses too. They are taken out before the transcript is saved and can't be brought back; [card number] stands in their place. It misses some, most of all numbers spoken in other languages than English, and now and then hides something else. Transcripts already saved stay as they are, as do your own notes.";
