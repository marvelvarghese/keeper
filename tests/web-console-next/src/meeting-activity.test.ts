// KV-2: who was loud, measured in the browser. The worklet's own source runs
// here on two real signals, and the tracker turns its levels into the
// intervals a chunk carries and the source a live frame has.

import { ACTIVITY_FRAME_MS } from "@saas/contracts/meetings-activity";
import { ActivityTracker, LEVELS_WORKLET_SOURCE, type LevelFrame } from "@web-console-next/lib/meetings/activity";
import { transcriptSpeaker } from "@web-console-next/lib/meetings/live-transcript";

/** Run the worklet over `[mic level, call level, ms]` parts; an input that is `null` is not connected. */
function measure(parts: Array<[number, number | null, number]>, rate = 16_000): LevelFrame[] {
  const posted: LevelFrame[] = [];
  let Processor: (new () => { process(inputs: Float32Array[][]): boolean }) | null = null;
  const scope = { currentFrame: 0 };
  const source = LEVELS_WORKLET_SOURCE.replace("(currentFrame +", "(scope.currentFrame +");
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", "scope", source)(
    class {
      port = { postMessage: (frame: LevelFrame) => posted.push(frame) };
    },
    (_name: string, ctor: typeof Processor) => (Processor = ctor),
    rate,
    scope,
  );
  const node = new Processor!();
  for (const [mic, call, ms] of parts) {
    for (let left = Math.round((ms * rate) / 1000); left > 0; left -= 128) {
      const n = Math.min(128, left);
      node.process([[new Float32Array(n).fill(mic)], call === null ? [] : [new Float32Array(n).fill(call)]]);
      scope.currentFrame += n;
    }
  }
  return posted;
}

/** A tracker fed those levels, each message `lateMs` late, on a page clock that starts at `epoch`. */
function track(frames: LevelFrame[], epoch = 1_000_000, lateMs: (i: number) => number = () => 0): ActivityTracker {
  const tracker = new ActivityTracker();
  frames.forEach((frame, i) => tracker.push(frame, epoch + frame.atMs + lateMs(i)));
  return tracker;
}

describe("the levels worklet", () => {
  it.each([16_000, 48_000])("posts each source's level every 100 ms at %i Hz", (rate) => {
    const frames = measure([[0.2, 0, 300], [0, 0.1, 200]], rate);
    expect(frames.map((f) => [f.mic.toFixed(2), f.call.toFixed(2), Math.round(f.atMs)])).toEqual([
      ["0.20", "0.00", 100],
      ["0.20", "0.00", 200],
      ["0.20", "0.00", 300],
      ["0.00", "0.10", 400],
      ["0.00", "0.10", 500],
    ]);
  });

  it("goes on when the tab has nothing playing", () => {
    expect(measure([[0.2, null, 200]]).map((f) => f.call)).toEqual([0, 0]);
  });
});

describe("ActivityTracker", () => {
  it("gives a chunk its own stretch, from its own start", () => {
    const tracker = track(measure([[0.2, 0, 2000], [0, 0, 500], [0, 0.2, 2500]]));
    expect(tracker.between(1_000_000, 1_003_000)).toEqual([
      { fromMs: 0, toMs: 2000, source: "mic" },
      { fromMs: 2500, toMs: 3000, source: "call" },
    ]);
    expect(tracker.between(1_003_000, 1_005_000)).toEqual([{ fromMs: 0, toMs: 2000, source: "call" }]);
  });

  it("is not moved by messages that arrive late", () => {
    const tracker = track(measure([[0.2, 0, 1000], [0, 0.2, 1000]]), 1_000_000, (i) => (i % 3 === 1 ? 40 : 0));
    expect(tracker.between(1_000_000, 1_002_000)).toEqual([
      { fromMs: 0, toMs: 1000, source: "mic" },
      { fromMs: 1000, toMs: 2000, source: "call" },
    ]);
  });

  it("stays in step when the audio clock stops and the page's does not (sleep, an interruption)", () => {
    const frames = measure([[0.2, 0, 60_000], [0.2, 0, 15_000], [0, 0.2, 15_000]]);
    const tracker = track(frames, 0, (i) => (i < 600 ? 0 : 8_000));
    expect(tracker.between(70_000, 98_000)).toEqual([
      { fromMs: 0, toMs: 13_000, source: "mic" },
      { fromMs: 13_000, toMs: 28_000, source: "call" },
    ]);
  });

  it("without headphones, the call is not taken for the member", () => {
    // The mic hears the call at 80 %, 200 ms longer than it lasts.
    const tracker = track(measure([[0.08, 0.1, 1000], [0.08, 0, 200], [0, 0, 300], [0.1, 0, 500]]));
    expect(tracker.between(1_000_000, 1_002_000)).toEqual([
      { fromMs: 0, toMs: 1000, source: "call" },
      { fromMs: 1500, toMs: 2000, source: "mic" },
    ]);
  });

  it("two people at once: the call, unless the member is clearly louder", () => {
    expect(track(measure([[0.1, 0.1, 500]])).between(1_000_000, 1_000_500)).toEqual([{ fromMs: 0, toMs: 500, source: "call" }]);
    expect(track(measure([[0.5, 0.1, 500]])).between(1_000_000, 1_000_500)).toEqual([{ fromMs: 0, toMs: 500, source: "mic" }]);
  });

  it("gives a live frame the source of the last 250 ms", () => {
    expect(track(measure([[0, 0.2, 500], [0.2, 0, 600]])).lately(250)).toBe("mic");
    expect(track(measure([[0.2, 0, 500], [0, 0, 500]])).lately(250)).toBeNull();
    expect(new ActivityTracker().lately(250)).toBeNull();
    expect(new ActivityTracker().between(0, 1000)).toEqual([]);
  });

  it("forgets what no chunk can still ask for", () => {
    const tracker = new ActivityTracker();
    for (let at = ACTIVITY_FRAME_MS; at <= 11 * 60_000; at += ACTIVITY_FRAME_MS) tracker.push({ mic: 0.2, call: 0, atMs: at }, at);
    expect(tracker.between(0, 60_000)).toEqual([]);
    expect(tracker.between(10 * 60_000, 11 * 60_000)).toEqual([{ fromMs: 0, toMs: 60_000, source: "mic" }]);
  });
});

describe("a speaker, written for the reader", () => {
  it("is Me only to the member who recorded", () => {
    expect(transcriptSpeaker("me", true)).toBe("Me");
    expect(transcriptSpeaker("me", false)).toBe("The recorder");
    expect(transcriptSpeaker("them", false)).toBe("Them");
    expect(transcriptSpeaker("s2", true)).toBe("Speaker 2");
  });
});
