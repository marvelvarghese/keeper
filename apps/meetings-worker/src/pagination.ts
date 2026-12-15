// Cursor pagination, as every worker in the baseline does it: `limit` (default
// 50, at most 100) and an opaque `cursor` that is base64 JSON of the last
// row's (created_at, UUID), newest first.

const CURSOR_VERSION = 1;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface TimeCursor {
  at: string;
  id: string;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; field: string; reason: string };

export function encodeTimeCursor(at: string, id: string): string {
  return btoa(JSON.stringify({ v: CURSOR_VERSION, t: at, i: id }));
}

export function decodeTimeCursor(raw: string): TimeCursor | null {
  try {
    const parsed: unknown = JSON.parse(atob(raw));
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (record.v !== CURSOR_VERSION || typeof record.t !== "string" || typeof record.i !== "string") return null;
    if (!ISO_TS_RE.test(record.t) || !UUID_RE.test(record.i)) return null;
    return { at: record.t, id: record.i };
  } catch {
    return null;
  }
}

export function parseListParams(url: URL): ParseResult<{ limit: number; cursor: TimeCursor | null }> {
  let limit = DEFAULT_LIMIT;
  const limitParam = url.searchParams.get("limit");
  if (limitParam !== null) {
    const parsed = Number(limitParam);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
      return { ok: false, field: "limit", reason: "Must be an integer between 1 and 100" };
    }
    limit = parsed;
  }
  const cursorParam = url.searchParams.get("cursor");
  let cursor: TimeCursor | null = null;
  if (cursorParam !== null) {
    cursor = decodeTimeCursor(cursorParam);
    if (!cursor) return { ok: false, field: "cursor", reason: "Invalid cursor" };
  }
  return { ok: true, value: { limit, cursor } };
}
