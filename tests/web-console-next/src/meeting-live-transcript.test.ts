import type { TranscriptSegment } from "@saas/contracts/meetings";
import {
  LiveTranscriptStore,
  isNearBottom,
  liveStatusLine,
  liveToSegment,
  mergeTranscript,
} from "@web-console-next/lib/meetings/live-transcript";

// What the transcript panel shows while recording (KG-7): the stored
// transcript and the live segments, merged; the status line; auto-scroll.

function seg(seq: number, startMs: number, text: string, source: TranscriptSegment["source"] = "batch"): TranscriptSegment {
  return { seq, startMs, endMs: startMs + 4_000, speaker: null, text, source };
}

describe("mergeTranscript", () => {
  it("keeps one entry per seq: what was last said of a live line, the stored one of any other", () => {
    const stored = [seg(0, 0, "Stored batch"), seg(500, 1, "It is …", "live"), seg(502, 8_000, "In 2026", "live")];
    const live = [seg(0, 0, "Heard here", "device"), seg(500, 1, "It is [card number]", "live"), seg(501, 4_000, "Next", "live"), seg(502, 8_000, "In …", "live")];
    expect(mergeTranscript(stored, live).map((s) => s.text)).toEqual(["Stored batch", "It is [card number]", "Next", "In 2026"]);
  });

  it("KW-5: a number one of the two hides stays hidden, and the stored speaker stands", () => {
    const at = (text: string, speaker: string) => [{ ...seg(500, 0, text, "live"), speaker }];
    const both = (stored: string, live: string) => mergeTranscript(at(stored, "s1"), at(live, "them")).map((s) => [s.text, s.speaker]);
    expect(both("my card is [card number]", "my card is 4242")).toEqual([["my card is [card number]", "s1"]]);
    expect(both("my card is 4242", "my card is [card number]")).toEqual([["my card is [card number]", "s1"]]);
    expect(both("four two four two, thanks", ", thanks")).toEqual([[", thanks", "s1"]]);
    expect(both("Hello", "Hello")).toEqual([["Hello", "s1"]]);
  });

  it("leaves out empty text (coverage markers)", () => {
    const live = [seg(500, 0, "", "live"), seg(501, 4_000, "  ", "live"), seg(502, 8_000, "Words", "live")];
    expect(mergeTranscript([], live).map((s) => s.seq)).toEqual([502]);
  });

  it("orders by time, then seq — live and gap-filled batch segments interleave", () => {
    // Bucket 0 was live; chunk 1 (30–60 s) was transcribed whole after a drop.
    const stored = [seg(1_000, 30_000, "batch a"), seg(1_001, 36_000, "batch b"), seg(500, 0, "live a", "live")];
    const live = [seg(501, 5_000, "live b", "live"), seg(2_500, 60_000, "live c", "live")];
    expect(mergeTranscript(stored, live).map((s) => s.text)).toEqual(["live a", "live b", "batch a", "batch b", "live c"]);
    // Same start: seq decides.
    expect(mergeTranscript([seg(2, 0, "b"), seg(1, 0, "a")], []).map((s) => s.text)).toEqual(["a", "b"]);
  });

  it("does not change its inputs", () => {
    const stored = [seg(2, 10, "b"), seg(1, 0, "a")];
    mergeTranscript(stored, []);
    expect(stored.map((s) => s.seq)).toEqual([2, 1]);
  });
});

describe("LiveTranscriptStore", () => {
  it("adds segments once per seq and tells its listeners", () => {
    const store = new LiveTranscriptStore();
    let calls = 0;
    const off = store.subscribe(() => calls++);
    const before = store.getSnapshot();
    expect(store.addSegment(liveToSegment({ type: "segment", seq: 500, startMs: 0, endMs: 4_000, text: "Hi", source: "live" }))).toBe(true);
    expect(store.addSegment(seg(500, 0, "Hi", "live"))).toBe(false);
    expect(store.addSegment(seg(500, 0, "Heard here", "device"))).toBe(false);
    expect(store.getSnapshot().segments.map((s) => s.text)).toEqual(["Hi"]);
    expect(store.getSnapshot().segments[0]).toMatchObject({ speaker: null, source: "live" });
    // A new snapshot object on change (useSyncExternalStore compares them).
    expect(store.getSnapshot()).not.toBe(before);
    expect(calls).toBe(1);
    // KW-5: a line is said again once it is known whether it held a number.
    expect(store.addSegment(seg(500, 0, "Hi there", "live"))).toBe(true);
    expect(store.getSnapshot().segments.map((s) => s.text)).toEqual(["Hi there"]);
    expect(calls).toBe(2);
    off();
    store.addSegment(seg(501, 4_000, "x", "live"));
    expect(calls).toBe(2);
  });

  it("keeps the same snapshot when nothing changed", () => {
    const store = new LiveTranscriptStore();
    store.setConnection("writer", "live", null);
    const snap = store.getSnapshot();
    store.setConnection("writer", "live", null);
    store.setRecordingHere(false);
    store.clearSegments();
    expect(store.getSnapshot()).toBe(snap);
  });

  it("clears segments, and takes a cleared seq again", () => {
    const store = new LiveTranscriptStore();
    store.addSegment(seg(500, 0, "a", "live"));
    store.clearSegments();
    expect(store.getSnapshot().segments).toEqual([]);
    expect(store.addSegment(seg(500, 0, "a", "live"))).toBe(true);
  });
});

describe("liveStatusLine", () => {
  it("says what the socket is doing", () => {
    expect(liveStatusLine({ status: "live", offlineReason: null, role: "writer" })).toEqual({ text: "Live", tone: "live" });
    expect(liveStatusLine({ status: "connecting", offlineReason: null, role: "writer" })?.text).toBe("Connecting…");
    expect(liveStatusLine({ status: "reconnecting", offlineReason: null, role: "writer" })?.text).toBe("Reconnecting…");
    expect(liveStatusLine({ status: "offline", offlineReason: "gave_up", role: "writer" })?.text).toBe(
      "Offline — the transcript will be filled from the recording",
    );
    expect(liveStatusLine({ status: "offline", offlineReason: "unavailable", role: "writer" })?.text).toMatch(
      /^Live transcript unavailable/,
    );
    expect(liveStatusLine({ status: "offline", offlineReason: "idle", role: "viewer" })?.text).toMatch(/refreshing/);
    // KG-12: no socket, because this computer transcribes the recording itself.
    expect(liveStatusLine({ status: "offline", offlineReason: "on_device", role: "writer" })).toEqual({
      text: "Transcribing on this computer — the text appears every 30 seconds",
      tone: "live",
    });
    expect(liveStatusLine({ status: null, offlineReason: null, role: null })).toBeNull();
    expect(liveStatusLine({ status: "ended", offlineReason: null, role: "writer" })).toBeNull();
  });
});

describe("isNearBottom", () => {
  it("follows only a reader at the bottom", () => {
    expect(isNearBottom({ scrollTop: 600, scrollHeight: 1_000, clientHeight: 400 })).toBe(true);
    expect(isNearBottom({ scrollTop: 560, scrollHeight: 1_000, clientHeight: 400 })).toBe(true);
    expect(isNearBottom({ scrollTop: 300, scrollHeight: 1_000, clientHeight: 400 })).toBe(false);
    // Nothing to scroll yet.
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 200, clientHeight: 400 })).toBe(true);
  });
});
