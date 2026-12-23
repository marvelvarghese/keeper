import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

// Sibling order is a fractional index: a short base-62 string that sorts
// between its neighbours, so a move rewrites one row instead of renumbering a
// list. Keys compare as plain byte-ordered strings — the default (BINARY)
// collation of a SQLite TEXT column, and `<` in JavaScript.

/**
 * A key strictly between `previous` and `next` (either may be null for "the
 * edge"). Returns null when no such key exists — the bounds are equal or out
 * of order, which only happens if two writers raced to the same slot.
 */
export function keyBetween(previous: string | null, next: string | null): string | null {
  try {
    return generateKeyBetween(previous, next);
  } catch {
    return null;
  }
}

/** A key after `last`, for appending to the end of a list. */
export function keyAfter(last: string | null): string {
  return keyBetween(last, null) ?? generateKeyBetween(null, null);
}

/** The first `count` keys of a list. */
export function firstKeys(count: number): string[] {
  return generateNKeysBetween(null, null, count);
}
