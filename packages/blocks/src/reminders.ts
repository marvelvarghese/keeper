// Date mentions and reminders (keeper-blocks KB-7, design 2.7): the pure
// rules both editors and pages-worker share. No DOM, no BlockNote.

export const REMINDER_OFFSETS = ["at", "5m", "1h", "1d", "2d", "1w"] as const;
export type ReminderOffset = (typeof REMINDER_OFFSETS)[number];

const OFFSET_MS: Record<ReminderOffset, number> = {
  at: 0,
  "5m": 5 * 60_000,
  "1h": 60 * 60_000,
  "1d": 24 * 60 * 60_000,
  "2d": 2 * 24 * 60 * 60_000,
  "1w": 7 * 24 * 60 * 60_000,
};

/** A reminder as a date mention's `reminder` prop holds it (JSON text). */
export interface Reminder {
  /** `rem_<32 hex>`, made by the app when the reminder is set. */
  id: string;
  offset: ReminderOffset;
  /** `usr_…`: who set it and is reminded. */
  userId: string;
  /**
   * When it is due, ISO in UTC, as the app worked it out in the person's own
   * time zone. Absent, it is the date minus the offset, a date with no time
   * being taken as 09:00 UTC.
   */
  dueAt?: string;
}

const REMINDER_ID_RE = /^rem_[0-9a-f]{32}$/;
const USER_ID_RE = /^usr_[0-9a-f]{32}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** A date mention's `date` (or `endDate`) when it is well formed: `YYYY-MM-DD` or an ISO date-time with a zone. */
export function isMentionDate(value: unknown): value is string {
  return typeof value === "string" && (DATE_RE.test(value) || DATE_TIME_RE.test(value)) && Number.isFinite(Date.parse(value));
}

/** The reminder a `reminder` prop holds, or null when it holds none or one that is malformed. */
export function parseReminder(raw: unknown): Reminder | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 400) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== "string" || !REMINDER_ID_RE.test(r.id)) return null;
  if (typeof r.userId !== "string" || !USER_ID_RE.test(r.userId)) return null;
  if (typeof r.offset !== "string" || !(REMINDER_OFFSETS as readonly string[]).includes(r.offset)) return null;
  const out: Reminder = { id: r.id, offset: r.offset as ReminderOffset, userId: r.userId };
  if (typeof r.dueAt === "string" && DATE_TIME_RE.test(r.dueAt) && Number.isFinite(Date.parse(r.dueAt))) out.dueAt = new Date(r.dueAt).toISOString();
  return out;
}

/** The reminder as the prop stores it. */
export function serializeReminder(r: Reminder): string {
  return JSON.stringify(r);
}

/** When a reminder on `date` is due, ISO in UTC, or null for a date that is not one. */
export function reminderDueAt(date: unknown, reminder: Reminder): string | null {
  if (reminder.dueAt) return reminder.dueAt;
  if (!isMentionDate(date)) return null;
  const base = DATE_RE.test(date) ? Date.parse(`${date}T09:00:00Z`) : Date.parse(date);
  return new Date(base - OFFSET_MS[reminder.offset]).toISOString();
}

/** The due time the app works out in the person's own zone: the date (09:00 local without a time) minus the offset. */
export function localReminderDueAt(date: string, includeTime: boolean, offset: ReminderOffset): string | null {
  if (!isMentionDate(date)) return null;
  let at: Date;
  if (DATE_RE.test(date)) {
    const [y, m, d] = date.split("-").map(Number) as [number, number, number];
    at = new Date(y, m - 1, d, includeTime ? 0 : 9, 0, 0);
  } else {
    at = new Date(date);
  }
  return new Date(at.getTime() - OFFSET_MS[offset]).toISOString();
}

/** A date mention's text, for search and Markdown: its date, and its end date after an arrow. */
export function dateMentionText(props: { date?: unknown; endDate?: unknown }): string {
  const start = isMentionDate(props.date) ? props.date : "";
  const end = isMentionDate(props.endDate) ? props.endDate : "";
  return end ? `${start} → ${end}` : start;
}
