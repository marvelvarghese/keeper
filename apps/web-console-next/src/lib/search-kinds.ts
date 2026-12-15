/**
 * KG-30: what quick find can be narrowed to, and how long a page has left in
 * the trash. Dependency-free.
 */

export const SEARCH_KINDS = [
  { id: "all", label: "All" },
  { id: "pages", label: "Pages" },
  { id: "meetings", label: "Meetings" },
] as const;

export type SearchKind = (typeof SEARCH_KINDS)[number]["id"];

export interface KindedResult {
  id: string;
  kind: "page" | "meeting";
}

/** The results of one kind; "all" keeps every one. */
export function filterByKind<T extends KindedResult>(results: readonly T[], kind: SearchKind): T[] {
  if (kind === "all") return [...results];
  return results.filter((r) => (kind === "meetings" ? r.kind === "meeting" : r.kind === "page"));
}

/** Whole days before a page trashed at `trashedAt` is deleted for good (never below 0). */
export function daysLeft(trashedAt: string, now: Date, retentionDays: number): number {
  const ms = new Date(trashedAt).getTime() + retentionDays * 24 * 60 * 60 * 1000 - now.getTime();
  return Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)));
}

/** "29 days left", "1 day left", "Deleted today". */
export function daysLeftLabel(days: number): string {
  if (days <= 0) return "Deleted today";
  return days === 1 ? "1 day left" : `${days} days left`;
}
