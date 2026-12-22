// Date mentions (KB-7): what "@today", "@next friday" or "@2026-12-24" mean,
// and how a date reads in a page. Pure, so it is unit tested.

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** `YYYY-MM-DD` of a local date. */
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDays(d: Date, n: number): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  out.setDate(out.getDate() + n);
  return out;
}

/**
 * The day a typed query names, or null: `today`, `tomorrow`, `yesterday`, a
 * weekday (the next one; `next <weekday>` the one after this week's),
 * `YYYY-MM-DD`, or `M/D` (this year).
 */
export function dateFromQuery(query: string, now: Date = new Date()): string | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (q === "today") return isoDay(now);
  if (q === "tomorrow") return isoDay(addDays(now, 1));
  if (q === "yesterday") return isoDay(addDays(now, -1));
  const wd = /^(next )?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)[a-z]*$/.exec(q);
  if (wd) {
    const target = WEEKDAYS.findIndex((w) => w.startsWith(wd[2]!.slice(0, 3)));
    let delta = (target - now.getDay() + 7) % 7;
    if (delta === 0) delta = 7;
    if (wd[1]) delta += delta < 7 ? 7 : 0;
    return isoDay(addDays(now, delta));
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(q);
  if (iso) {
    const d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return isoDay(d) === q ? q : null;
  }
  const md = /^(\d{1,2})\/(\d{1,2})$/.exec(q);
  if (md) {
    const d = new Date(now.getFullYear(), Number(md[1]) - 1, Number(md[2]));
    return d.getMonth() === Number(md[1]) - 1 ? isoDay(d) : null;
  }
  return null;
}

/** The local Date a mention's `date` stands for. */
export function mentionDate(date: string): Date | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  const t = Date.parse(date);
  return Number.isFinite(t) ? new Date(t) : null;
}

/**
 * How a date reads in a page: "Today", "Tomorrow", "Yesterday", a weekday
 * within the coming week ("Friday"), else "Dec 24" (with the year when it is
 * not this year); with ", 3:00 PM" when it has a time.
 */
export function formatMentionDate(date: string, includeTime: boolean, now: Date = new Date(), locale?: string): string {
  const d = mentionDate(date);
  if (!d) return date || "Date";
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  let day: string;
  if (days === 0) day = "Today";
  else if (days === 1) day = "Tomorrow";
  else if (days === -1) day = "Yesterday";
  else if (days > 1 && days < 7) day = d.toLocaleDateString(locale, { weekday: "long" });
  else day = d.toLocaleDateString(locale, d.getFullYear() === now.getFullYear() ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
  if (!includeTime) return day;
  return `${day}, ${d.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })}`;
}

/** A fresh reminder id: `rem_<32 hex>`. */
export function newReminderId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `rem_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export const REMINDER_OFFSET_LABELS: Record<string, string> = {
  at: "At the time",
  "5m": "5 minutes before",
  "1h": "1 hour before",
  "1d": "1 day before",
  "2d": "2 days before",
  "1w": "1 week before",
};
