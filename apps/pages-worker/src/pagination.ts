// Cursor pagination, as every worker in the baseline does it: `limit` (default
// 50, at most 100) and an opaque `cursor` that is base64 JSON.
//
// Two cursors live here because pages have two list orders. The trash lists
// newest first and reuses the baseline's (ISO instant, UUID) cursor. A page's
// children list in sidebar order, which is a fractional-index string, so that
// list carries its own (position, UUID) cursor.

const CURSOR_VERSION = 1;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// fractional-indexing keys are base-62 digits. They are short, but a key
// grows by a character or so each time something is placed into the same gap,
// so the bound is a sanity limit well above any real key, not a tight one: a
// cursor the server issued itself must always be accepted back.
const POSITION_RE = /^[0-9A-Za-z]{1,2048}$/;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; field: string; reason: string };

export function parseLimit(url: URL, fallback = DEFAULT_LIMIT): ParseResult<number> {
  const limitParam = url.searchParams.get("limit");
  if (limitParam === null) return { ok: true, value: fallback };
  const parsed = Number(limitParam);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
    return { ok: false, field: "limit", reason: "Must be an integer between 1 and 100" };
  }
  return { ok: true, value: parsed };
}

function decodeJson(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(atob(raw));
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    return record.v === CURSOR_VERSION ? record : null;
  } catch {
    return null;
  }
}

// ── (instant, id) — newest first ─────────────────────────────

export interface TimeCursor {
  at: string;
  id: string;
}

export function encodeTimeCursor(at: string, id: string): string {
  return btoa(JSON.stringify({ v: CURSOR_VERSION, t: at, i: id }));
}

export function decodeTimeCursor(raw: string): TimeCursor | null {
  const parsed = decodeJson(raw);
  if (!parsed || typeof parsed.t !== "string" || typeof parsed.i !== "string") return null;
  if (!ISO_TS_RE.test(parsed.t) || !UUID_RE.test(parsed.i)) return null;
  return { at: parsed.t, id: parsed.i };
}

// ── (position, id) — sidebar order ───────────────────────────

export interface PositionCursor {
  position: string;
  id: string;
}

export function encodePositionCursor(position: string, id: string): string {
  return btoa(JSON.stringify({ v: CURSOR_VERSION, p: position, i: id }));
}

export function decodePositionCursor(raw: string): PositionCursor | null {
  const parsed = decodeJson(raw);
  if (!parsed || typeof parsed.p !== "string" || typeof parsed.i !== "string") return null;
  if (!POSITION_RE.test(parsed.p) || !UUID_RE.test(parsed.i)) return null;
  return { position: parsed.p, id: parsed.i };
}

export function parsePageParams<C>(
  url: URL,
  decode: (raw: string) => C | null,
): ParseResult<{ limit: number; cursor: C | null }> {
  const limit = parseLimit(url);
  if (!limit.ok) return limit;
  const cursorParam = url.searchParams.get("cursor");
  let cursor: C | null = null;
  if (cursorParam !== null) {
    cursor = decode(cursorParam);
    if (!cursor) return { ok: false, field: "cursor", reason: "Invalid cursor" };
  }
  return { ok: true, value: { limit: limit.value, cursor } };
}

// ── (sort key, id) — the library (KG-23) ─────────────────────

export interface KeyCursor {
  key: string;
  id: string;
}

export function encodeKeyCursor(key: string, id: string): string {
  return btoa(unescape(encodeURIComponent(JSON.stringify({ v: CURSOR_VERSION, k: key, i: id }))));
}

export function decodeKeyCursor(raw: string): KeyCursor | null {
  let parsed: Record<string, unknown> | null = null;
  try {
    const value: unknown = JSON.parse(decodeURIComponent(escape(atob(raw))));
    if (typeof value === "object" && value !== null && (value as Record<string, unknown>).v === CURSOR_VERSION) {
      parsed = value as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  if (!parsed || typeof parsed.k !== "string" || typeof parsed.i !== "string") return null;
  if (parsed.k.length > 600 || !UUID_RE.test(parsed.i)) return null;
  return { key: parsed.k, id: parsed.i };
}
