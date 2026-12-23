// KS-2: a search box's text as an FTS5 expression that cannot leave its
// workspace (design §2.1). The text is never passed through as FTS syntax:
// it is split into words, each one quoted as a phrase (quotes inside dropped),
// the last one a prefix, and the whole fenced by the organization token —
// `org:o<hex> AND ("plan" "tri"*)`. Input like `x OR org:o<other>` becomes the
// phrases "x" "OR" "org:o<other>"*, which match words, not columns.

/** At most this many words are searched for. */
export const SEARCH_MAX_WORDS = 8;
/** And at most this many characters are read. */
export const SEARCH_MAX_CHARS = 200;

/** The words of a query, cleaned: no quotes, no FTS operators' punctuation alone. */
export function searchWords(q: string): string[] {
  return q
    .slice(0, SEARCH_MAX_CHARS)
    .replace(/["\u0000-\u001f]/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => /[\p{L}\p{N}]/u.test(w))
    .slice(0, SEARCH_MAX_WORDS);
}

/** The org token in kp_search_fts.org: "o" and the UUID's 32 hex digits. */
export function orgToken(orgId: string): string {
  return `o${orgId.replace(/-/g, "").toLowerCase()}`;
}

/** The MATCH expression, or null when the query has no word. `any` (KH-2) takes a page with one of them, each a prefix. */
export function buildMatch(orgId: string, q: string, mode: "all" | "any" = "all"): string | null {
  const words = searchWords(q);
  if (words.length === 0) return null;
  const phrases = words.map((w, i) => `"${w}"${mode === "any" || i === words.length - 1 ? "*" : ""}`);
  // The words match the title and body only: unscoped, a last word like "o"
  // would match every row's org token as a prefix (KS-2 review).
  return `org:${orgToken(orgId)} AND {title body}: (${phrases.join(mode === "any" ? " OR " : " ")})`;
}

/** A word with the punctuation at its ends trimmed, to find it in a block's text ("plan," → "plan"). */
export function bareWord(word: string): string {
  return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || word;
}

/** The deepest offset a cursor may carry; past it the search ends. */
export const SEARCH_MAX_OFFSET = 10_000;

/** A cursor, before it is sealed: the rank offset to read from next. All are as long. */
export function encodeSearchCursor(offset: number): string {
  return btoa(JSON.stringify({ s: offset }).padEnd(12)).replace(/=+$/, "");
}

export function decodeSearchCursor(cursor: string): number | null {
  try {
    const v = JSON.parse(atob(cursor)) as { s?: unknown };
    return typeof v.s === "number" && Number.isInteger(v.s) && v.s >= 0 && v.s <= SEARCH_MAX_OFFSET ? v.s : null;
  } catch {
    return null;
  }
}
