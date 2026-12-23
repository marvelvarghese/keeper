/** What a workspace chose for its meetings (KW-4), in words. Pure TypeScript, no DOM. */

import type { TranscriptSharing } from "@saas/contracts/meetings";

export const AI_NOTES_OFF = "Your workspace has turned AI notes off.";
export const TRANSCRIPT_PRIVATE = "In this workspace, only whoever made or recorded a meeting reads its transcript.";

export const SHARING_OPTIONS: ReadonlyArray<{ value: TranscriptSharing; label: string }> = [
  { value: "page", label: "Everyone who can open the meeting's page" },
  { value: "recorder", label: "Only who made or recorded the meeting" },
];
