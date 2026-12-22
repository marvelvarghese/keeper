import { awaitsNotes, runProblem, WATCH_NOTES_MS } from "@web-console-next/lib/meetings/auto-notes";
import { needsScaling, PHOTO_MAX_BYTES, PHOTO_MAX_SIDE, scaledSize } from "@web-console-next/lib/meetings/photo";

// KV-5: what the page shows of notes that write themselves, and photos
// scaled for the model that reads them.

describe("awaitsNotes", () => {
  const now = Date.parse("2026-12-22T10:00:00Z");
  const meeting = { state: "ready" as const, updatedAt: "2026-12-22T09:59:00Z", recordedBy: "usr_1", transcriptDeletedAt: null };
  const me = { id: "usr_1", autoEnhance: true };

  it("looks for the reader's own, just after it is transcribed", () => {
    expect(awaitsNotes(meeting, undefined, me, now)).toBe(true);
    expect(awaitsNotes(meeting, undefined, me, now + WATCH_NOTES_MS)).toBe(false);
    expect(awaitsNotes({ ...meeting, state: "recording" }, undefined, me, now)).toBe(false);
    expect(awaitsNotes({ ...meeting, transcriptDeletedAt: "2026-12-22T09:59:30Z" }, undefined, me, now)).toBe(false);
    expect(awaitsNotes(meeting, undefined, { ...me, autoEnhance: false }, now)).toBe(false);
    expect(awaitsNotes(meeting, undefined, { ...me, id: "usr_2" }, now)).toBe(false);
    expect(awaitsNotes(meeting, undefined, { id: undefined, autoEnhance: undefined }, now)).toBe(false);
  });

  it("watches a run to its end, anyone's, and then stops", () => {
    expect(awaitsNotes(meeting, { state: "running" }, { id: "usr_2", autoEnhance: false }, now + WATCH_NOTES_MS)).toBe(true);
    expect(awaitsNotes(meeting, { state: "succeeded" }, me, now)).toBe(false);
    expect(awaitsNotes(meeting, { state: "failed" }, me, now)).toBe(false);
  });
});

describe("runProblem", () => {
  it("says why the last run wrote nothing", () => {
    expect(runProblem({ state: "failed", error: "refusal:bio" })).toContain("declined");
    expect(runProblem({ state: "failed", error: "abandoned" })).toBe("The notes couldn't be written.");
    expect(runProblem({ state: "succeeded", error: null })).toBeNull();
    expect(runProblem({ state: "running", error: null })).toBeNull();
    expect(runProblem(undefined)).toBeNull();
  });
});

describe("photos", () => {
  it("only large ones the browser can redraw are scaled", () => {
    expect(needsScaling({ type: "image/jpeg", size: PHOTO_MAX_BYTES + 1 })).toBe(true);
    expect(needsScaling({ type: "image/jpeg", size: PHOTO_MAX_BYTES })).toBe(false);
    expect(needsScaling({ type: "image/gif", size: PHOTO_MAX_BYTES + 1 })).toBe(false);
    expect(needsScaling({ type: "application/pdf", size: PHOTO_MAX_BYTES + 1 })).toBe(false);
  });

  it("keep their shape", () => {
    expect(scaledSize(4032, 3024)).toEqual({ width: PHOTO_MAX_SIDE, height: 1932 });
    expect(scaledSize(3024, 4032)).toEqual({ width: 1932, height: PHOTO_MAX_SIDE });
    expect(scaledSize(800, 600)).toEqual({ width: 800, height: 600 });
  });
});
