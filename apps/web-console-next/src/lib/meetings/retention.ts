/** How long transcripts are kept (KV-6), in words. Pure TypeScript, no DOM. */

import { TRANSCRIPT_DAYS_CHOICES } from "@saas/contracts/meetings";

/** The menu's value for keeping them (a select cannot hold null). */
export const KEEP = "keep";

export function keptFor(days: number | null): string {
  if (days === null) return "Keep them";
  if (days === 1) return "After 1 day";
  return days === 365 ? "After a year" : `After ${days} days`;
}

export const RETENTION_OPTIONS = [
  { value: KEEP, label: keptFor(null) },
  ...TRANSCRIPT_DAYS_CHOICES.map((days) => ({ value: String(days), label: keptFor(days) })),
];

export function daysOf(value: string): number | null {
  return value === KEEP ? null : Number(value);
}

/** Whether a change deletes sooner than now, and so may delete transcripts at once. */
export function deletesSooner(from: number | null, to: number | null): boolean {
  return to !== null && (from === null || to < from);
}

/** What the transcript panel says of a transcript that will go; null when it is kept. */
export function deletesLine(at: string | null | undefined, now: number, locale?: string): string | null {
  const time = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(time)) return null;
  // Due, and the next sweep takes it.
  if (time <= now) return "This transcript is about to be deleted.";
  return `This transcript will be deleted on ${new Date(time).toLocaleDateString(locale)}.`;
}
