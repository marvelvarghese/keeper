// KY-3: the slides of a call's window, as the desktop app sends them.

import { SLIDE_EVENT, SLIDES_WINDOW_EVENT, type NativeBridge } from "@/lib/meetings/native-capture";
import { nativeSlides } from "@/lib/meetings/native-slides";
import type { Slide } from "@/lib/meetings/slide-queue";
import { slidesLine } from "@/lib/meetings/slides";

function shell(start: () => Promise<void> = async () => undefined) {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const handlers = new Map<string, (payload: unknown) => void>();
  const bridge: NativeBridge = {
    invoke: async <T,>(cmd: string, args?: Record<string, unknown>) => {
      calls.push([cmd, args]);
      if (cmd === "slides_start") await start();
      return undefined as T;
    },
    listen: async (event, handler) => {
      handlers.set(event, handler as (payload: unknown) => void);
      return async () => void handlers.delete(event);
    },
  };
  const seen: { slides: Slide[]; window: boolean[]; over: string[] } = { slides: [], window: [], over: [] };
  const capture = nativeSlides(bridge, "mtg_1", { slide: (s) => seen.slides.push(s), window: (t) => seen.window.push(t), over: (w) => seen.over.push(w) });
  return { capture, calls, handlers, seen };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

it("listens, then has the shell look, from this moment of the recording", async () => {
  const { capture, calls, handlers, seen } = shell();
  capture.start(Date.now() - 1_000, 30_000);
  await settle();
  expect(calls.map(([c]) => c)).toEqual(["slides_start"]);
  const { meetingId, offsetMs } = calls[0]![1] as { meetingId: string; offsetMs: number };
  expect(meetingId).toBe("mtg_1");
  expect(offsetMs).toBeGreaterThanOrEqual(31_000);
  expect(offsetMs).toBeLessThan(33_000);
  handlers.get(SLIDES_WINDOW_EVENT)!({ meetingId: "mtg_1", there: true });
  handlers.get(SLIDE_EVENT)!({ meetingId: "mtg_1", atMs: 35_000, hash: "ab", data: btoa("RIFF") });
  handlers.get(SLIDE_EVENT)!({ meetingId: "mtg_2", atMs: 35_000, hash: "ab", data: btoa("RIFF") });
  expect(seen.window).toEqual([true]);
  expect(seen.slides.map((s) => [s.atMs, s.hash, s.picture.type, s.picture.size])).toEqual([[35_000, "ab", "image/webp", 4]]);
  capture.stop();
  capture.stop();
  expect(calls.map(([c]) => c)).toEqual(["slides_start", "slides_stop"]);
  await settle();
  expect(handlers.size).toBe(0);
});

it("says so when the shell cannot, and stops it when it started too late", async () => {
  const refused = shell(() => Promise.reject(new Error("off")));
  refused.capture.start(Date.now(), 0);
  await settle();
  expect(refused.seen.over).toEqual(["no_window_access"]);

  let open!: () => void;
  const slow = shell(() => new Promise((resolve) => (open = resolve)));
  slow.capture.start(Date.now(), 0);
  await settle();
  slow.capture.stop();
  open();
  await settle();
  expect(slow.calls.map(([c]) => c)).toEqual(["slides_start", "slides_stop", "slides_stop"]);
  expect(slow.seen.over).toEqual([]);
});

it("the panel says when the call's window is not there", () => {
  expect(slidesLine({ kind: "on", kept: 2, looking: true })).toBe("Slides are on: looking for the call's window. 2 slides kept.");
  expect(slidesLine({ kind: "on", kept: 2, looking: false })).toBe("Keeping slides, 2 so far");
  expect(slidesLine({ kind: "none", why: "no_window_access", kept: 0 })).toMatch(/can't show Memorize/);
});
