// How the live transcript and the batch chunks share one transcript (KG-6,
// design §3: "the batch path fills only the gaps").
//
// Both are on the meeting's audio clock: a chunk starts at the sum of the
// durations of the chunks before it, a live segment at the samples the live
// session had heard before it. A chunk whose range the live segments already
// cover (≥ LIVE_COVERAGE_THRESHOLD of it, empty-text markers for silence
// included) is not transcribed again; its audio is still deleted and its
// seconds metered.
//
// Seqs. The transcript is listed by seq. A batch segment's seq is
// `chunk seq × 1000 + index` (index < 1000, in practice a few dozen). A live
// segment's is `bucket × 1000 + 500 + n`, where the bucket is its start
// divided by the 30-second chunk length and n counts the live segments
// started in that bucket (n < 500). So a transcript that mixes the two — the
// live stream dropped and the chunks filled the gap — still lists in time
// order to within a chunk; within one chunk's 30 s the batch segments come
// first. Clients that need exact order sort by startMs.

import type { LiveRange } from "@saas/db/meetings";

/** The share of a chunk's range live segments must cover for it to be skipped. */
export const LIVE_COVERAGE_THRESHOLD = 0.9;

/** The app's chunk length (KG-5), the width of a live seq bucket. */
export const LIVE_SEQ_BUCKET_MS = 30_000;
/** Live seqs start at this within their bucket; batch seqs stay below it. */
export const LIVE_SEQ_OFFSET = 500;
/** At most this many live segments per bucket; more share the last seq and are dropped. */
export const LIVE_SEQS_PER_BUCKET = 500;

/** The share of `[fromMs, toMs)` that the union of `ranges` covers, 0–1. */
export function coveredShare(ranges: readonly LiveRange[], fromMs: number, toMs: number): number {
  const span = toMs - fromMs;
  if (span <= 0) return 0;
  const clipped = ranges
    .map((range) => ({ start: Math.max(fromMs, range.startMs), end: Math.min(toMs, range.endMs) }))
    .filter((range) => range.end > range.start)
    .sort((a, b) => a.start - b.start);
  let covered = 0;
  let reach = fromMs;
  for (const range of clipped) {
    const start = Math.max(range.start, reach);
    if (range.end > start) {
      covered += range.end - start;
      reach = range.end;
    }
  }
  return covered / span;
}

/** Where a live seq counter stands: the bucket of the last live segment and how many it has. */
export interface LiveSeqState {
  bucket: number;
  next: number;
}

/** The seq for a live segment starting at `startMs`, and the counter after it. */
export function nextLiveSeq(state: LiveSeqState, startMs: number): { seq: number; state: LiveSeqState } {
  const bucket = Math.floor(Math.max(0, startMs) / LIVE_SEQ_BUCKET_MS);
  const next = bucket === state.bucket ? state.next : 0;
  const n = Math.min(next, LIVE_SEQS_PER_BUCKET - 1);
  return { seq: bucket * 1000 + LIVE_SEQ_OFFSET + n, state: { bucket, next: next + 1 } };
}
