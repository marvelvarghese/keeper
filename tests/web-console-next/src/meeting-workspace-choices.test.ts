import type { OutboxEntry, OutboxOp } from "@web-console-next/lib/outbox";
import { dependentsOf } from "@web-console-next/lib/outbox";
import { askFailure } from "@web-console-next/lib/meetings/ask";
import { enhanceOutcome } from "@web-console-next/lib/meetings/meeting-flow";
import { meetingRefusalMessage } from "@web-console-next/lib/meetings/offline-meeting";
import { AI_NOTES_OFF, SHARING_OPTIONS, TRANSCRIPT_PRIVATE } from "@web-console-next/lib/meetings/workspace-choices";
import { TRANSCRIPT_SHARING } from "@saas/contracts/meetings";

// KW-4: what a workspace turned off says so where it is met, once, with no Retry.

const off = (setting: string) => ({ code: "turned_off_by_workspace", status: 403, details: { setting } });

it("Enhance says which choice stopped it, and offers no retry", () => {
  expect(enhanceOutcome(off("aiNotes"))).toEqual({ kind: "message", text: AI_NOTES_OFF, retry: false });
  expect(enhanceOutcome(off("transcriptSharing"))).toEqual({ kind: "message", text: TRANSCRIPT_PRIVATE, retry: false });
});

it("a question says so too", () => {
  expect(askFailure(off("aiChat"))).toBe("Your workspace has turned AI questions off.");
});

it("an Enhance queued offline is dropped alone: the meeting's recording still goes up", () => {
  const e = (seq: number, op: OutboxOp): OutboxEntry => ({ seq, op, idempotencyKey: `k${seq}`, createdAt: 0, attempts: 0, lastError: null, context: { label: "Weekly" } });
  const enhance = e(1, { kind: "meeting.enhance", id: "mtg_1", pageId: "pg_1" });
  const chunk = e(2, { kind: "audio.upload", id: "mtg_1", pageId: "pg_1", seq: 9, durationMs: 1, contentType: "audio/webm" });
  expect(dependentsOf(enhance, [chunk], 403)).toEqual([]);
  // Gone is still gone, and a chunk refused so still ends its meeting.
  expect(dependentsOf(enhance, [chunk], 404)).toEqual([chunk]);
  expect(dependentsOf(chunk, [enhance], 403)).toEqual([enhance]);
  expect(meetingRefusalMessage(enhance, [], off("aiNotes"))).toBe("Your workspace doesn't allow AI notes for 'Weekly'");
});

it("Settings offers every way of sharing there is", () => {
  expect(SHARING_OPTIONS.map((o) => o.value)).toEqual([...TRANSCRIPT_SHARING]);
});
