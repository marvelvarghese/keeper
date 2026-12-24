/**
 * The slides of a call's window (keeper-capture KY-3), in the desktop app: the
 * shell looks at the window of the call it noticed and sends each slide as a
 * WebP (apps/desktop/src-tauri/src/slides.rs). They go up the way the
 * browser's do (slide-queue.ts). Same shape as slide-capture.ts's.
 */

import { base64ToBytes, SLIDE_EVENT, SLIDES_WINDOW_EVENT, type NativeBridge } from "./native-capture";
import type { SlideCapture } from "./slide-capture";
import type { Slide } from "./slide-queue";

export function nativeSlides(
  bridge: NativeBridge,
  meetingId: string,
  on: {
    slide: (slide: Slide) => void;
    /** Whether the call's window is on screen; said when that changes. */
    window: (there: boolean) => void;
    over: (why: "no_window_access") => void;
  },
): SlideCapture {
  let stopped = false;
  const unlisten: Array<() => Promise<void>> = [];
  const listen = async <T extends { meetingId: string }>(event: typeof SLIDE_EVENT | typeof SLIDES_WINDOW_EVENT, handle: (payload: T) => void) => {
    const off = await bridge.listen<T>(event, (payload) => {
      if (!stopped && payload.meetingId === meetingId) handle(payload);
    });
    if (stopped) void off().catch(() => undefined);
    else unlisten.push(off);
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const off of unlisten.splice(0)) void off().catch(() => undefined);
    void bridge.invoke("slides_stop").catch(() => undefined);
  };
  return {
    start(startedAt, offsetMs) {
      void (async () => {
        await listen<{ meetingId: string; there: boolean }>(SLIDES_WINDOW_EVENT, ({ there }) => on.window(there));
        await listen<{ meetingId: string; atMs: number; hash: string; data: string }>(SLIDE_EVENT, ({ atMs, hash, data }) =>
          on.slide({ picture: new Blob([base64ToBytes(data)], { type: "image/webp" }), atMs, hash }),
        );
        if (stopped) return;
        await bridge.invoke("slides_start", { meetingId, offsetMs: Math.max(0, Math.round(offsetMs + Date.now() - startedAt)) });
        // Stopped while it started: the stop may have come too early to find it.
        if (stopped) void bridge.invoke("slides_stop").catch(() => undefined);
      })().catch(() => {
        if (stopped) return;
        stop();
        on.over("no_window_access");
      });
    },
    stop,
  };
}
