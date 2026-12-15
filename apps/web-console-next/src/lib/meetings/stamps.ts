/**
 * KG-26: the times Enhance writes after a line ("[00:41]") are links to
 * `#t=00:41`. Clicking one opens the transcript at the line that time names.
 * Dependency-free.
 */

const STAMP_HREF_RE = /^#t=(\d{1,3}):([0-5]\d)$/;

/** The moment a `#t=mm:ss` link points at, in milliseconds, or null for any other link. */
export function stampFromHref(href: string | null | undefined): number | null {
  const m = STAMP_HREF_RE.exec((href ?? "").trim());
  if (!m) return null;
  return (Number(m[1]) * 60 + Number(m[2])) * 1000;
}

/** The segment that holds that moment: the last one starting at or before it (within its second). */
export function segmentAt<T extends { seq: number; startMs: number }>(segments: readonly T[], ms: number): number | null {
  let found: number | null = null;
  for (const segment of segments) {
    if (segment.startMs <= ms + 999) found = segment.seq;
    else break;
  }
  return found ?? (segments[0]?.seq ?? null);
}
