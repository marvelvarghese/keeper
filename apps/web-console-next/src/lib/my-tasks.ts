// KD-11: how Home's My tasks words a due date. Plain functions, no React.

import type { DateValue } from "@saas/contracts/databases";
import { formatDate, isoDay } from "./database-values";

/** True when the task was due before today (its end date, when it has one). */
export function isOverdue(due: DateValue | null, now: Date): boolean {
  if (!due) return false;
  const last = (due.end ?? due.start).slice(0, 10);
  return last < isoDay(now);
}

/** "Today", "Tomorrow", "Yesterday", else the date ("Jan 5" this year, "Jan 5, 2028" another). */
export function dueLabel(due: DateValue | null, now: Date): string {
  if (!due) return "";
  const day = due.start.slice(0, 10);
  const today = isoDay(now);
  const shift = (n: number) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, 12);
    return isoDay(d);
  };
  if (day === today) return "Today";
  if (day === shift(1)) return "Tomorrow";
  if (day === shift(-1)) return "Yesterday";
  const full = formatDate(day);
  return day.slice(0, 4) === String(now.getFullYear()) ? full.replace(/, \d{4}$/, "") : full;
}
