// A meeting's slides for a model to look at (KY-2): in Enhance, and in the
// chat. Whoever calls has checked that the member may read the transcript.
//
// The bytes are read from the bucket itself, which both Workers have, rather
// than through pages-worker: twenty pictures would be forty more requests, and
// a request has 32 Worker invocations. The file's row is asked for with the
// picture's, so one that is deleted is not read.

import type { SnapshotPicture } from "@saas/db/meetings";
import type { AudioStore } from "../audio/store.js";
import { sniffImage } from "../enhance/images.js";

/** The slides that were on screen longest, in the order they were shown. `endMs`: when the recording ended, as far as is known. */
export function longestShown<T extends { atMs: number }>(slides: readonly T[], endMs: number | null, most: number): T[] {
  const shown = slides.map((slide, i) => ({ slide, i, ms: (slides[i + 1]?.atMs ?? Math.max(endMs ?? 0, slide.atMs)) - slide.atMs }));
  return shown
    .sort((a, b) => b.ms - a.ms || a.i - b.i)
    .slice(0, most)
    .sort((a, b) => a.i - b.i)
    .map(({ slide }) => slide);
}

/** Their bytes, those that can be read, while `maxBytes` lasts. */
export async function readPictures(store: AudioStore, slides: readonly SnapshotPicture[], maxBytes: number): Promise<Array<{ slide: SnapshotPicture; bytes: Uint8Array }>> {
  const read: Array<{ slide: SnapshotPicture; bytes: Uint8Array }> = [];
  let left = maxBytes;
  for (const slide of slides) {
    if (slide.size > left) continue;
    const object = await store.get(slide.r2Key).catch(() => null);
    if (!object) continue;
    const bytes = new Uint8Array(object.bytes);
    if (bytes.byteLength > left || sniffImage(bytes) !== "image/webp") continue;
    left -= bytes.byteLength;
    read.push({ slide, bytes });
  }
  return read;
}
